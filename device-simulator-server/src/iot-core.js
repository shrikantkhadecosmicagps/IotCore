"use strict";

require("dotenv").config();
const mqtt = require("mqtt");
const fs = require("fs");
const path = require("path");
const dynamo = require("./dynamo");
const { getMqttQoSOptions } = require("./mqtt-qos");

const endpoint = process.env.IOT_ENDPOINT || "a11wnb4cuzdnrn-ats.iot.ap-south-1.amazonaws.com";
const clientId = process.env.CLIENT_ID || "cosmica-iot-backend-01";
const rootCaPath = path.resolve(__dirname, "..", process.env.ROOT_CA || "./certificates/AmazonRootCA1.pem");
const certPath = path.resolve(__dirname, "..", process.env.DEVICE_CERT || "./certificates/device-certificate.pem.crt");
const keyPath = path.resolve(__dirname, "..", process.env.PRIVATE_KEY || "./certificates/device-private.pem.key");

let awsMqttClient = null;
let localMqttClientRef = null;
let isConnected = false;
const mqttQoS = getMqttQoSOptions("MQTT_QOS_LEVEL", 0);

// Track dynamically subscribed AWS IoT Core topics
const activeSubscriptions = new Set();

// Track recently sent/received messages to prevent loop back between AWS IoT Core and Local Broker
const recentlySentToAws = new Map();
const recentlyReceivedFromAws = new Map();

function markSentToAws(topic, payloadStr) {
  const key = topic + ":" + payloadStr;
  recentlySentToAws.set(key, Date.now());
  cleanupCache(recentlySentToAws);
}

function wasRecentlySentToAws(topic, payloadStr) {
  const key = topic + ":" + payloadStr;
  const ts = recentlySentToAws.get(key);
  return ts ? Date.now() - ts < 15000 : false;
}

function markReceivedFromAws(topic, payloadStr) {
  const key = topic + ":" + payloadStr;
  recentlyReceivedFromAws.set(key, Date.now());
  cleanupCache(recentlyReceivedFromAws);
}

function wasRecentlyReceivedFromAws(topic, payloadStr) {
  const key = topic + ":" + payloadStr;
  const ts = recentlyReceivedFromAws.get(key);
  return ts ? Date.now() - ts < 15000 : false;
}

function cleanupCache(map) {
  if (map.size > 500) {
    const now = Date.now();
    for (const [k, ts] of map.entries()) {
      if (now - ts > 15000) map.delete(k);
    }
  }
}

function setLocalMqttClient(client) {
  localMqttClientRef = client;
}

function initAwsIotCore() {
  if (!fs.existsSync(rootCaPath) || !fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    console.warn("AWS IoT Core certificate files missing. Skipping direct AWS IoT Core MQTTS connection.");
    return null;
  }

  try {
    const uniqueClientId = `${clientId}-${Math.random().toString(16).substring(2, 8)}`;
    console.log(`Connecting to AWS IoT Core MQTTS Endpoint: ${endpoint} (Client ID: ${uniqueClientId})...`);
    console.log(`Using AWS IoT Core MQTT QoS level: ${mqttQoS.qos}`);
    awsMqttClient = mqtt.connect(`mqtts://${endpoint}:8883`, {
      clientId: uniqueClientId,
      ca: fs.readFileSync(rootCaPath),
      cert: fs.readFileSync(certPath),
      key: fs.readFileSync(keyPath),
      protocol: "mqtts",
      clean: true,
      keepalive: 60,
      reconnectPeriod: 5000,
      connectTimeout: 30000,
      rejectUnauthorized: true,
    });

    awsMqttClient.on("connect", () => {
      isConnected = true;
      console.log("Successfully connected to AWS IoT Core MQTTS Broker!");

      const defaultTelemetryTopics = Array.from(new Set([
        process.env.TELEMETRY_TOPIC || "imei/+/data",
        "imei/#",
        "imei/+/data",
        "imei/+/telemetry",
        "RUT906/#",
        "RUT906/data",
        "+/data",
        "+/telemetry",
        ...activeSubscriptions,
      ]));

      defaultTelemetryTopics.forEach((t) => {
        awsMqttClient.subscribe(t, mqttQoS, (err) => {
          if (err) console.error(`Error subscribing to AWS topic ${t}:`, err.message);
          else {
            activeSubscriptions.add(t);
            console.log(`Subscribed to real device telemetry stream on AWS IoT Core: ${t}`);
          }
        });
      });
    });

    awsMqttClient.on("message", async (topic, payload) => {
      const messageText = payload.toString("utf8");

      // Loop Guard: If this message was sent to AWS from local broker by us, don't re-publish back to local broker
      if (wasRecentlySentToAws(topic, messageText)) {
        return;
      }

      markReceivedFromAws(topic, messageText);

      // Re-publish message received from AWS IoT Core to local Aedes broker so connected web clients get it live
      if (localMqttClientRef && localMqttClientRef.connected) {
        localMqttClientRef.publish(topic, messageText, { qos: 0 });
      }

      try {
        // Only decode and save telemetry for data/telemetry topics (exclude command notifications)
        if (topic.includes("/commands/") || topic.includes("/response/") || topic.includes("/responses/")) {
          return;
        }

        const parsed = JSON.parse(messageText);
        const decoded = decodeTelemetryMessage(parsed, topic);

        if (decoded && decoded.deviceId && decoded.deviceId !== "Unknown") {
          console.log(`AWS IoT Core Telemetry received [${decoded.deviceId}] from ${topic}`);
          await dynamo.saveTelemetryLog(decoded);
        }

        // Enrich the device record in DynamoDB devices table from real data
        const actualImei = decoded.deviceId;
        if (actualImei && actualImei !== "Unknown") {
          let device = (await dynamo.getDeviceByImei(actualImei)) || {};
          let cert = null;
          try {
            const certs = await dynamo.getCertificates();
            cert = certs.find((c) => c.imei === actualImei) || null;
          } catch (cErr) {}

          const thingName = cert ? cert.thingName : `Device_${actualImei}`;
          const deviceModel = thingName.replace(/^Thing_/, "").replace(/_/g, " ");

          device.imei = actualImei;
          device.name = device.name || thingName.replace(/^Thing_/, "Device ") || `Device ${actualImei}`;
          device.device_name = device.device_name || thingName || `Device_${actualImei}`;
          device.device_model = device.device_model || (decoded.networkType !== "Not available" ? decoded.networkType : deviceModel);
          device.serial_number = device.serial_number || actualImei;
          device.status = "Online";
          device.connection_status = "Active";
          device.certificate_id = cert ? cert.certificateId : (device.certificate_id || "N/A");
          device.certificate_status = cert ? (cert.certificateStatus || "ACTIVE") : (device.certificate_status || "N/A");
          device.firmware_version = device.firmware_version || (cert ? "03.25.05.rev.01" : "01.00.00.rev.00");
          device.ip_address = device.ip_address || "127.0.0.1";
          device.network_operator = decoded.cellularOperator !== "Not available" ? decoded.cellularOperator : (device.network_operator || "Not available");
          device.last_seen = new Date().toISOString();
          device.timestamp = new Date().toISOString();
          device.json_payload = messageText;
          if (!device.commands) device.commands = [];

          if (device.provisioning) {
            const comp = device.provisioning.completedSteps || [];
            device.provisioning.completedSteps = Array.from(new Set([...comp, 1, 2, 3]));
            device.provisioning.currentStep = 3;
            device.provisioning.status = "COMPLETED";
          }

          await dynamo.saveDevice(device);
        }
      } catch (err) {
        console.error(`Error parsing AWS IoT Core message from ${topic}:`, err.message);
      }
    });

    awsMqttClient.on("error", (err) => {
      console.error("AWS IoT Core MQTTS Error:", err ? (err.message || err) : "Unknown error");
    });

    awsMqttClient.on("offline", () => {
      console.warn("AWS IoT Core MQTTS client went offline.");
    });

    awsMqttClient.on("disconnect", (packet) => {
      console.warn("AWS IoT Core sent DISCONNECT packet:", packet);
    });

    awsMqttClient.on("close", () => {
      isConnected = false;
      console.log("AWS IoT Core MQTTS connection closed.");
    });
  } catch (err) {
    console.error("Failed to connect to AWS IoT Core:", err.message);
  }

  return awsMqttClient;
}

function publishCommandToDevice(imei, command, payloadObj = {}) {
  if (!awsMqttClient || !isConnected) {
    console.warn(`[AWS IoT Core] Client not connected, command ${command} fallback to local handler.`);
    return false;
  }
  const topic = `imei/${imei}/commands/${command}`;
  const payload = JSON.stringify({
    command,
    timestamp: new Date().toISOString(),
    ...payloadObj,
  });
  awsMqttClient.publish(topic, payload, mqttQoS);
  console.log(`Published command to AWS IoT Core topic: ${topic}`);
  return true;
}

function publishToAws(topic, payload, qosLevel = null) {
  if (!awsMqttClient || !isConnected) {
    console.warn(`[AWS IoT Core] Client not connected, cannot publish to ${topic}`);
    return false;
  }
  const payloadStr = typeof payload === "string" ? payload : JSON.stringify(payload);
  markSentToAws(topic, payloadStr);
  const qos = qosLevel !== null ? Number(qosLevel) : mqttQoS.qos;
  awsMqttClient.publish(topic, payloadStr, { qos });
  console.log(`Forwarded message to AWS IoT Core topic: ${topic} with QoS ${qos}`);
  return true;
}

function parseLatitudeLongitude(reported) {
  if (reported?.latlng && typeof reported.latlng === "string" && reported.latlng.includes(",")) {
    const [lat, lng] = reported.latlng.split(",");
    return {
      latitude: Number(lat.trim()) || "Not available",
      longitude: Number(lng.trim()) || "Not available",
    };
  }

  let latitude = "Not available";
  let longitude = "Not available";

  const latVal = reported?.latitude ?? reported?.lat;
  const lngVal = reported?.longitude ?? reported?.lng;

  if (latVal !== undefined && latVal !== null && latVal !== "") {
    latitude = Number(latVal);
    if (Number.isNaN(latitude)) latitude = "Not available";
  }
  if (lngVal !== undefined && lngVal !== null && lngVal !== "") {
    longitude = Number(lngVal);
    if (Number.isNaN(longitude)) longitude = "Not available";
  }

  return { latitude, longitude };
}

function decodeVoltage(val) {
  if (val === undefined || val === null || val === "") return "Not available";
  const num = Number(val);
  if (Number.isNaN(num)) return "Not available";
  const formattedVal = num > 100 ? num / 1000 : num;
  return `${formattedVal.toFixed(3)} V`;
}

function decodeBinaryStatus(value, enabledText, disabledText) {
  if (value === undefined || value === null || value === "") return "Not available";
  if (typeof value === "boolean") {
    return value ? enabledText : disabledText;
  }
  const str = String(value).trim().toLowerCase();
  if (str === "true" || str === "yes" || str === "on" || str === "1") {
    return enabledText;
  }
  if (str === "false" || str === "no" || str === "off" || str === "0") {
    return disabledText;
  }
  const num = Number(value);
  if (!Number.isNaN(num)) {
    if (num === 1) return enabledText;
    if (num === 0) return disabledText;
  }
  return `Unknown (${value})`;
}

function decodeSpeed(reported) {
  const speedVal = reported?.sp ?? reported?.speed ?? reported?.speed_kph;
  if (speedVal === undefined || speedVal === null || speedVal === "") {
    return "Not available";
  }
  const num = Number(speedVal);
  if (Number.isNaN(num)) return "Not available";
  return `${num} km/h`;
}

function decodeRfidTag(value) {
  if (value === undefined || value === null || value === "") {
    return "No RFID/iButton detected";
  }

  const rawStr = String(value).trim();
  const hexBody = rawStr.replace(/^0x/i, "");

  if (hexBody.length === 0 || /^0+$/.test(hexBody)) {
    return "No RFID/iButton detected";
  }

  if (hexBody.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hexBody)) {
    let ascii = "";
    let isPrintable = true;
    for (let i = 0; i < hexBody.length; i += 2) {
      const code = parseInt(hexBody.substr(i, 2), 16);
      if (code < 32 || code > 126) {
        isPrintable = false;
        break;
      }
      ascii += String.fromCharCode(code);
    }
    if (isPrintable && ascii.length > 0) {
      return `${ascii} (Hex: 0x${hexBody.toUpperCase()})`;
    }
  }

  return `0x${hexBody.toUpperCase()}`;
}

function parseLocalTime(localTimeStr) {
  if (!localTimeStr || typeof localTimeStr !== "string") return null;
  const parts = localTimeStr.trim().split(" ");
  if (parts.length !== 2) return null;
  const dateParts = parts[0].split("/");
  const timeParts = parts[1].split(":");
  if (dateParts.length !== 3 || timeParts.length !== 3) return null;
  const day = parseInt(dateParts[0], 10);
  const month = parseInt(dateParts[1], 10) - 1; // 0-indexed
  const year = parseInt(dateParts[2], 10);
  const hours = parseInt(timeParts[0], 10);
  const minutes = parseInt(timeParts[1], 10);
  const seconds = parseInt(timeParts[2], 10);
  const date = new Date(year, month, day, hours, minutes, seconds);
  return date.getTime() ? date.toISOString() : null;
}

function decodeTelemetryMessage(message, topic) {
  const reported = message?.state?.reported ?? message?.reported ?? message;

  // Resolve device IMEI
  let deviceId = "Unknown";
  if (message?.payload?.collection1_input1?.imei) {
    deviceId = String(message.payload.collection1_input1.imei);
  } else if (message?.collection1_input1?.imei) {
    deviceId = String(message.collection1_input1.imei);
  } else if (reported?.payload?.collection1_input1?.imei) {
    deviceId = String(reported.payload.collection1_input1.imei);
  } else if (reported?.collection1_input1?.imei) {
    deviceId = String(reported.collection1_input1.imei);
  } else if (message?.payload?.imei) {
    deviceId = String(message.payload.imei);
  } else if (message?.imei) {
    deviceId = String(message.imei);
  } else if (reported?.imei) {
    deviceId = String(reported.imei);
  } else if (message?.payload?.deviceId) {
    deviceId = String(message.payload.deviceId);
  } else if (message?.deviceId) {
    deviceId = String(message.deviceId);
  } else if (reported?.deviceId) {
    deviceId = String(reported.deviceId);
  } else if (message?.input3?.imei) {
    deviceId = String(message.input3.imei);
  } else if (message?.input3?.imsi) {
    deviceId = String(message.input3.imsi);
  } else {
    const parts = topic.split("/");
    if (parts.length >= 2 && parts[parts.length - 1] === "data") {
      const potentialImei = parts[parts.length - 2];
      if (/^\d+$/.test(potentialImei) && potentialImei.length >= 14) {
        deviceId = potentialImei;
      }
    }
  }

  // Resolve timestamp
  let timestamp = new Date().toISOString();
  const localTimeStr = message?.payload?.input1?.local_time || 
                       message?.input1?.local_time || 
                       reported?.payload?.input1?.local_time || 
                       reported?.input1?.local_time;
  const parsedLocalTime = parseLocalTime(localTimeStr);
  if (parsedLocalTime) {
    timestamp = parsedLocalTime;
  } else if (reported?.ts) {
    const tsVal = Number(reported.ts);
    const tsMs = tsVal < 99999999999 ? tsVal * 1000 : tsVal;
    timestamp = new Date(tsMs).toISOString();
  } else if (reported?.timestamp) {
    const parsedTs = new Date(reported.timestamp);
    if (!Number.isNaN(parsedTs.getTime())) {
      timestamp = parsedTs.toISOString();
    }
  } else if (message?.input1?.time_iso_8601) {
    timestamp = new Date(message.input1.time_iso_8601).toISOString();
  } else if (message?.input1?.time) {
    timestamp = new Date(Number(message.input1.time) * 1000).toISOString();
  }

  // Parse GPS coordinates
  const location = parseLatitudeLongitude(reported);

  // Parse cellular metrics for routers (like RUT906)
  const cellularOperator = message?.payload?.collection1_input1?.operator || 
                           message?.collection1_input1?.operator || 
                           reported?.payload?.collection1_input1?.operator || 
                           reported?.collection1_input1?.operator || 
                           message?.input3?.operator || 
                           "Not available";

  const rssi = message?.input3?.rssi !== undefined ? `${message.input3.rssi} dBm` : "Not available";
  const temp = message?.input3?.temp !== undefined ? `${(Number(message.input3.temp) / 10).toFixed(1)} °C` : "Not available";

  const networkType = message?.payload?.collection1_input1?.model || 
                      message?.collection1_input1?.model || 
                      reported?.payload?.collection1_input1?.model || 
                      reported?.collection1_input1?.model || 
                      message?.input3?.network || 
                      "Not available";

  const connState = message?.payload?.collection1_input1?.connstate || 
                    message?.collection1_input1?.connstate || 
                    reported?.payload?.collection1_input1?.connstate || 
                    reported?.collection1_input1?.connstate || 
                    message?.input3?.connstate || 
                    "Not available";

  const simState = message?.input3?.simstate || "Not available";

  return {
    deviceId,
    topic,
    timestamp,
    status: "ACTIVE",
    latitude: location.latitude,
    longitude: location.longitude,
    speed: decodeSpeed(reported),
    ignition: decodeBinaryStatus(reported?.["239"] ?? reported?.ignition, "ON", "OFF"),
    batteryVoltage: decodeVoltage(reported?.["67"] ?? reported?.batteryVoltage ?? reported?.battery_voltage),
    externalVoltage: decodeVoltage(reported?.["66"] ?? reported?.externalVoltage ?? reported?.external_voltage),
    movement: decodeBinaryStatus(reported?.["240"] ?? reported?.movement, "Moving", "Stopped"),
    rfid: decodeRfidTag(reported?.["78"] ?? reported?.["203"] ?? reported?.["207"] ?? reported?.rfid),
    eventId: reported?.evt ?? 1,

    // Router diagnostic fields
    cellularOperator,
    rssi,
    temp,
    networkType,
    connState,
    simState,

    rawPayload: JSON.stringify(message)
  };
}

// ---- Dynamic Subscription Management ----

/**
 * Subscribe to a topic on AWS IoT Core dynamically.
 * Supports MQTT wildcards (# and +).
 * Returns a Promise that resolves with { success, topic } or rejects.
 */
function subscribeToAwsTopic(topic) {
  return new Promise((resolve, reject) => {
    if (!awsMqttClient || !isConnected) {
      return reject(new Error("AWS IoT Core client is not connected."));
    }
    if (!topic || typeof topic !== "string" || topic.trim().length === 0) {
      return reject(new Error("Topic is required and must be a non-empty string."));
    }

    const cleanTopic = topic.trim();

    if (activeSubscriptions.has(cleanTopic)) {
      return resolve({ success: true, topic: cleanTopic, message: "Already subscribed." });
    }

    if (activeSubscriptions.size >= 50) {
      return reject(new Error("AWS IoT Core subscription limit reached (max 50 topics per connection)."));
    }

    awsMqttClient.subscribe(cleanTopic, mqttQoS, (err) => {
      if (err) {
        const errMsg = `AWS IoT Subscription failed for topic ${cleanTopic}: ${err.message || err}`;
        console.error(errMsg);
        return reject(new Error(errMsg));
      }
      activeSubscriptions.add(cleanTopic);
      console.log(`Subscribed to AWS IoT Core topic: ${cleanTopic} (active: ${activeSubscriptions.size})`);
      resolve({ success: true, topic: cleanTopic });
    });
  });
}

/**
 * Unsubscribe from a topic on AWS IoT Core.
 * Returns a Promise that resolves with { success, topic } or rejects.
 */
function unsubscribeFromAwsTopic(topic) {
  return new Promise((resolve, reject) => {
    if (!awsMqttClient || !isConnected) {
      return reject(new Error("AWS IoT Core client is not connected."));
    }
    if (!topic || typeof topic !== "string" || topic.trim().length === 0) {
      return reject(new Error("Topic is required and must be a non-empty string."));
    }

    const cleanTopic = topic.trim();

    if (!activeSubscriptions.has(cleanTopic)) {
      return resolve({ success: true, topic: cleanTopic, message: "Not currently subscribed." });
    }

    awsMqttClient.unsubscribe(cleanTopic, (err) => {
      if (err) {
        const errMsg = `AWS IoT Unsubscription failed for topic ${cleanTopic}: ${err.message || err}`;
        console.error(errMsg);
        return reject(new Error(errMsg));
      }
      activeSubscriptions.delete(cleanTopic);
      console.log(`Unsubscribed from AWS IoT Core topic: ${cleanTopic} (active: ${activeSubscriptions.size})`);
      resolve({ success: true, topic: cleanTopic });
    });
  });
}

/**
 * Get list of currently active AWS IoT Core subscriptions.
 */
function getActiveSubscriptions() {
  return Array.from(activeSubscriptions);
}

module.exports = {
  initAwsIotCore,
  publishCommandToDevice,
  publishToAws,
  setLocalMqttClient,
  isAwsConnected: () => isConnected,
  subscribeToAwsTopic,
  unsubscribeFromAwsTopic,
  getActiveSubscriptions,
  wasRecentlyReceivedFromAws,
  wasRecentlySentToAws,
};

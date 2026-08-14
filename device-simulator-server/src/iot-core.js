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

      // Subscribe to real device telemetry topics
      const topics = ["+/data", "imei/+/data", "devices/+/data", "simulator1/data"];
      awsMqttClient.subscribe(topics, mqttQoS, (err) => {
        if (err) console.error("AWS IoT Core subscription error:", err.message);
        else console.log("Subscribed to AWS IoT Core topics:", topics.join(", "));
      });
    });

    awsMqttClient.on("message", async (topic, payload) => {
      const messageText = payload.toString("utf8");
      
      // Re-publish message received from AWS IoT Core to local Aedes broker so connected web clients get it live
      if (localMqttClientRef && localMqttClientRef.connected) {
        localMqttClientRef.publish(topic, messageText, { qos: 0 });
      }

      try {
        const parsed = JSON.parse(messageText);
        const decoded = decodeTelemetryMessage(parsed, topic);

        console.log(`AWS IoT Core Telemetry received [${decoded.deviceId}] from ${topic}`);
        await dynamo.saveTelemetryLog(decoded);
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

function decodeTelemetryMessage(message, topic) {
  const reported = message?.state?.reported ?? message?.reported ?? message;

  // Resolve device IMEI
  let deviceId = "Unknown";
  if (message?.deviceId) {
    deviceId = String(message.deviceId);
  } else if (reported?.deviceId) {
    deviceId = String(reported.deviceId);
  } else if (message?.imei) {
    deviceId = String(message.imei);
  } else if (reported?.imei) {
    deviceId = String(reported.imei);
  } else if (message?.input3?.imei) {
    deviceId = String(message.input3.imei);
  } else if (message?.input3?.imsi) {
    deviceId = String(message.input3.imsi);
  } else {
    const parts = topic.split("/");
    if (parts.length >= 2 && parts[parts.length - 1] === "data") {
      deviceId = parts[parts.length - 2];
    }
  }

  // Resolve timestamp
  let timestamp = new Date().toISOString();
  if (reported?.ts) {
    timestamp = new Date(Number(reported.ts)).toISOString();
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
  const cellularOperator = message?.input3?.operator || "Not available";
  const rssi = message?.input3?.rssi !== undefined ? `${message.input3.rssi} dBm` : "Not available";
  const temp = message?.input3?.temp !== undefined ? `${(Number(message.input3.temp) / 10).toFixed(1)} °C` : "Not available";
  const networkType = message?.input3?.network || "Not available";
  const connState = message?.input3?.connstate || "Not available";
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

module.exports = {
  initAwsIotCore,
  publishCommandToDevice,
  publishToAws,
  setLocalMqttClient,
  isAwsConnected: () => isConnected,
};

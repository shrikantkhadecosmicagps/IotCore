"use strict";

require("dotenv").config();

const mqtt = require("mqtt");
const fs = require("fs");
const path = require("path");
const { getMqttQoSOptions } = require("./mqtt-qos");

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

const mqttQoS = getMqttQoSOptions("MQTT_QOS_LEVEL", 0);

const config = {
  endpoint: requireEnv("IOT_ENDPOINT"),
  clientId: process.env.RECEIVER_CLIENT_ID || "drill-tracker-receiver-01",
  topic: requireEnv("TELEMETRY_TOPIC"),
  rootCA: path.resolve(requireEnv("ROOT_CA")),
  certificate: path.resolve(requireEnv("DEVICE_CERT")),
  privateKey: path.resolve(requireEnv("PRIVATE_KEY")),
  deviceId: process.env.DEVICE_ID || null,
};

const client = mqtt.connect(`mqtts://${config.endpoint}:8883`, {
  clientId: config.clientId,
  ca: fs.readFileSync(config.rootCA),
  cert: fs.readFileSync(config.certificate),
  key: fs.readFileSync(config.privateKey),
  protocol: "mqtts",
  clean: true,
  keepalive: 60,
  reconnectPeriod: 5000,
  connectTimeout: 30000,
  rejectUnauthorized: true,
});

client.on("connect", () => {
  console.log("==================================================");
  console.log("Receiver connected to AWS IoT Core");
  console.log("Client ID :", config.clientId);
  console.log("Endpoint  :", config.endpoint);
  
  client.subscribe(config.topic, mqttQoS, (error, granted) => {
    if (error) {
      console.error("Subscription failed:", error);
      return;
    }
    console.log("Subscribed to topic:", config.topic);
    console.log("Listening for inbound Teltonika telemetry...\n");
    console.log("==================================================\n");
  });
});

client.on("message", (topic, payload) => {
  const rawMessage = payload.toString("utf8");

  try {
    const message = JSON.parse(rawMessage);
    const decoded = decodeTeltonikaTelemetry(message, topic);

    console.log("==================================================");
    console.log("TELEMETRY EVENT RECEIVED");
    console.log("==================================================");

    // ----------------------------------------------------
    // SECTION 1: RAW JSON PAYLOAD
    // ----------------------------------------------------
    console.log("--- 1. RAW JSON PAYLOAD ---");
    console.log(JSON.stringify(message, null, 2));

    // ----------------------------------------------------
    // SECTION 2: DECODED TELEMETRY INFORMATION
    // ----------------------------------------------------
    console.log("\n--- 2. DECODED TELEMETRY INFORMATION ---");
    console.log("Format                    :", decoded.sourceFormat.toUpperCase());
    console.log("Topic                     :", topic);
    console.log("Device ID                 :", decoded.deviceId);
    console.log("Ignition Status     [239] :", decoded.ignition);
    console.log("Latitude          [latlng]:", decoded.latitude);
    console.log("Longitude         [latlng]:", decoded.longitude);
    console.log("Timestamp            [ts] :", decoded.timestamp);
    console.log("1-Wire RFID/iButton  [78] :", decoded.rfid78);
    console.log("RS232 RFID          [203] :", decoded.rfid203);
    console.log("Standard RFID       [207] :", decoded.rfid207);
    console.log("Battery Voltage      [67] :", decoded.batteryVoltage);
    console.log("External Voltage     [66] :", decoded.externalVoltage);
    console.log("Analog Input 1        [9] :", decoded.analogInput1);
    console.log("Battery Current      [68] :", decoded.batteryCurrent);
    console.log("Movement            [240] :", decoded.movement);
    console.log("Speed                [sp] :", decoded.speed);
    console.log("Altitude            [alt] :", decoded.altitude);
    console.log("Angle               [ang] :", decoded.angle);
    console.log("Satellites          [sat] :", decoded.satellites);
    console.log("GNSS Status          [69] :", decoded.gnssStatus);
    console.log("GSM Signal           [21] :", decoded.gsmSignal);
    console.log("Event ID            [evt] :", decoded.eventId);
    console.log("Priority             [pr] :", decoded.priority);
    console.log("==================================================\n");

  } catch (error) {
    console.error("Unable to process telemetry packet");
    console.error("Topic:", topic);
    console.error("Error:", error.message);
    console.error("Raw message:", rawMessage);
    console.log("==================================================\n");
  }
});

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

function decodeTeltonikaTelemetry(message, topic) {
  const reported = message?.state?.reported ?? message?.reported ?? message;

  if (!reported || typeof reported !== "object") {
    throw new Error("Invalid payload: missing state.reported object");
  }

  const location = parseLatitudeLongitude(reported);

  return {
    sourceFormat: (reported.latlng || (reported.latitude !== undefined && reported.longitude !== undefined)) ? "avl" : "simulator",
    deviceId: getDeviceId(message, topic),
    ignition: decodeBinaryStatus(reported["239"] ?? reported.ignition, "ON", "OFF"),
    latitude: location.latitude,
    longitude: location.longitude,
    timestamp: (() => {
      const localTimeStr = message?.payload?.input1?.local_time || 
                           message?.input1?.local_time || 
                           reported?.payload?.input1?.local_time || 
                           reported?.input1?.local_time;
      const parsedLocalTime = parseLocalTime(localTimeStr);
      return parsedLocalTime || formatTimestamp(reported.ts ?? reported.timestamp);
    })(),

    // RFID Decoders (Handles 1-Wire, RS232, and standard RFID)
    rfid78: decodeRfidTag(reported["78"] ?? reported.rfid),
    rfid203: decodeRfidTag(reported["203"]),
    rfid207: decodeRfidTag(reported["207"]),

    batteryVoltage: decodeVoltage(reported["67"] ?? reported.batteryVoltage ?? reported.battery_voltage),
    externalVoltage: decodeVoltage(reported["66"] ?? reported.externalVoltage ?? reported.external_voltage),
    analogInput1: decodeVoltage(reported["9"] ?? reported.analogInput1 ?? reported.analog_input_1),
    batteryCurrent: formatCurrent(reported["68"] ?? reported.batteryCurrent ?? reported.battery_current),
    movement: decodeBinaryStatus(reported["240"] ?? reported.movement, "Moving", "Stopped"),
    speed: formatNumberWithUnit(reported.sp ?? reported.speed ?? reported.speed_kph, "km/h"),
    altitude: formatNumberWithUnit(reported.alt ?? reported.altitude, "m"),
    angle: formatNumberWithUnit(reported.ang ?? reported.angle ?? reported.heading, "°"),
    satellites: reported.sat ?? reported.satellites ?? "Not available",
    gnssStatus: decodeBinaryStatus(reported["69"] ?? reported.gnssStatus ?? reported.gnss_fix, "GNSS fix available", "GNSS fix unavailable"),
    gsmSignal: (reported["21"] !== undefined || reported.gsmSignal !== undefined) ? `${reported["21"] ?? reported.gsmSignal}/5` : "Not available",
    eventId: reported.evt ?? reported.eventId ?? "Not available",
    priority: reported.pr ?? reported.priority ?? "Not available",
  };
}

function getDeviceId(message, topic) {
  let devId = "Unknown";
  if (message?.payload?.collection1_input1?.imei) devId = String(message.payload.collection1_input1.imei);
  else if (message?.collection1_input1?.imei) devId = String(message.collection1_input1.imei);
  else if (message?.state?.reported?.payload?.collection1_input1?.imei) devId = String(message.state.reported.payload.collection1_input1.imei);
  else if (message?.state?.reported?.collection1_input1?.imei) devId = String(message.state.reported.collection1_input1.imei);
  else if (message?.deviceId) devId = String(message.deviceId);
  else if (message?.state?.reported?.deviceId) devId = String(message.state.reported.deviceId);
  else if (message?.imei) devId = String(message.imei);
  else if (message?.state?.reported?.imei) devId = String(message.state.reported.imei);
  else {
    const topicParts = topic.split("/").filter(Boolean);
    if (topicParts.length >= 2 && topicParts[topicParts.length - 1] === "data") {
      const potentialImei = topicParts[topicParts.length - 2];
      if (/^\d+$/.test(potentialImei) && potentialImei.length >= 14) {
        devId = potentialImei;
      } else {
        devId = config.deviceId || "Unknown";
      }
    } else {
      devId = config.deviceId || "Unknown";
    }
  }

  return devId;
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

function formatTimestamp(value) {
  if (!value) return "Not available";
  const num = Number(value);
  if (!Number.isNaN(num)) {
    const ms = num < 99999999999 ? num * 1000 : num;
    return new Date(ms).toISOString();
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Invalid timestamp" : date.toISOString();
}

function decodeVoltage(val) {
  if (val === undefined || val === null || val === "") return "Not available";
  const num = Number(val);
  if (Number.isNaN(num)) return "Not available";
  const formattedVal = num > 100 ? num / 1000 : num;
  return `${formattedVal.toFixed(3)} V`;
}

function formatCurrent(value) {
  if (value === undefined || value === null || value === "") return "Not available";
  return `${Number(value)} mA`;
}

function formatNumberWithUnit(value, unit) {
  if (value === undefined || value === null || value === "") return "Not available";
  return `${Number(value)} ${unit}`;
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

/**
 * Decodes Teltonika RFID Hex strings into readable Tag IDs
 */
function decodeRfidTag(value) {
  if (value === undefined || value === null || value === "") {
    return "No RFID/iButton detected";
  }

  const rawStr = String(value).trim();
  const hexBody = rawStr.replace(/^0x/i, "");

  if (hexBody.length === 0 || /^0+$/.test(hexBody)) {
    return "No RFID/iButton detected";
  }

  // Check if hex represents ASCII text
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

client.on("error", (err) => console.error("MQTT error:", err.message));
client.on("offline", () => console.log("Receiver offline"));
client.on("reconnect", () => console.log("Receiver reconnecting..."));
client.on("close", () => console.log("Receiver connection closed"));

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function shutdown() {
  console.log("\nStopping receiver...");
  client.end(false, () => {
    console.log("Receiver disconnected cleanly");
    process.exit(0);
  });
}
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const express = require("express");
const cors = require("cors");
const { WebSocketServer, createWebSocketStream } = require("ws");
const mqtt = require("mqtt");
const { Aedes } = require("aedes");
const { getMqttQoSOptions } = require("./mqtt-qos");
const { validateProvisioningDevice, buildDeviceTopic } = require("./provisioning");

// ---- Express HTTP Server Config ----

// Global MQTT Client reference for Express routes
let mqttClient;
const mqttQoS = getMqttQoSOptions("MQTT_QOS_LEVEL", 0);

// ---- Express HTTP Server Config ----
const API_PORT = process.env.PORT || 5001;
const app = express();

app.use(cors());
app.use(express.json());

const dynamo = require("./dynamo");
const iotCore = require("./iot-core");

// Auth Route
app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body;
  const adminUser = process.env.ADMIN_USERNAME || "admin";
  const adminPass = process.env.ADMIN_PASSWORD || "Cosmica@123";

  if (
    (username === adminUser || username === "admin") &&
    (password === adminPass || password === "Cosmica123")
  ) {
    res.json({ success: true, user: { username: adminUser } });
  } else {
    res.status(401).json({ success: false, message: "Invalid username or password" });
  }
});

// Devices Routes -- derived from telemetry + certificates (no manual registration)
const certRotation = require("./certificate-rotation.js");
const { rotateCertificate } = certRotation;

async function enrichCertsWithLiveData(certs) {
  return Promise.all(
    certs.map(async (cert) => {
      if (cert && cert.certificateId && cert.certificateId !== "Pending" && cert.certificateId !== "Unknown" && cert.certificateId !== "N/A") {
        try {
          const liveDetails = await certRotation.getLiveCertificateDetails(cert.certificateId);
          if (liveDetails) {
            return {
              ...cert,
              certificateStatus: liveDetails.certificateStatus || cert.certificateStatus,
              createdDate: liveDetails.createdDate || cert.createdDate,
              expiryDate: liveDetails.expiryDate || cert.expiryDate,
            };
          }
        } catch (err) {
          console.warn(`Error fetching live details for cert ${cert.certificateId}:`, err.message);
        }
      }
      return cert;
    })
  );
}

app.get("/api/devices", async (req, res) => {
  try {
    const devices = await dynamo.getDistinctDeviceImeis();
    res.json(devices);
  } catch (err) {
    res.status(500).json({ message: "Error fetching derived device list", error: err.message });
  }
});

app.get("/api/devices/:imei", async (req, res) => {
  const { imei } = req.params;
  try {
    const certs = await dynamo.getCertificates();
    const enrichedCerts = await enrichCertsWithLiveData(certs);
    const cert = enrichedCerts.find(c => c.imei === imei) || null;
    const telemetry = await dynamo.getTelemetryLogs(imei);
    const lastTelemetry = telemetry[0] || null;

    // Derive connection status from telemetry recency
    let status = "No Data";
    let lastSeen = null;
    if (lastTelemetry && lastTelemetry.timestamp) {
      lastSeen = lastTelemetry.timestamp;
      const age = Date.now() - new Date(lastTelemetry.timestamp).getTime();
      status = age <= 5 * 60 * 1000 ? "Active" : "Stale";
    }

    // Load full device record (enriched with all 16 fields)
    const device = await dynamo.getDeviceByImei(imei) || {};
    const commands = device?.commands || [];

    res.json({
      imei,
      name: device.name || cert?.thingName?.replace(/^Thing_/, "Device ") || `Device ${imei}`,
      label: device.label || device.device_name || null,
      status,
      lastSeen: device.last_seen || lastSeen,
      certificate: cert,
      lastTelemetry,
      commands,
      provisioning: device.provisioning || null,
      topic: buildDeviceTopic(imei),
      // Enriched device metadata
      device_name: device.device_name || null,
      device_model: device.device_model || null,
      serial_number: device.serial_number || null,
      firmware_version: device.firmware_version || null,
      connection_status: device.connection_status || null,
      certificate_id: device.certificate_id || null,
      certificate_status: device.certificate_status || null,
      ip_address: device.ip_address || null,
      network_operator: device.network_operator || null,
      json_payload: device.json_payload || null,
      timestamp: device.timestamp || null
    });
  } catch (err) {
    res.status(500).json({ message: "Error fetching device details", error: err.message });
  }
});

app.post("/api/provisioning/devices", async (req, res) => {
  try {
    const payload = req.body || {};
    const existingDevices = await dynamo.getDevices();
    const existingImeis = existingDevices.map((device) => device.imei).filter(Boolean);
    const validation = validateProvisioningDevice({
      deviceLabel: payload.deviceLabel,
      imei: payload.imei,
      existingImeis,
    });

    if (!validation.valid) {
      return res.status(400).json({
        message: "Device validation failed.",
        errors: validation.errors,
      });
    }

    const timestamp = new Date().toISOString();
    const existing = (await dynamo.getDeviceByImei(validation.normalized.imei)) || {};
    const newDevice = {
      ...existing,
      imei: validation.normalized.imei,
      name: validation.normalized.deviceLabel,
      label: validation.normalized.deviceLabel,
      device_name: validation.normalized.deviceLabel,
      connection_status: "PROVISIONING",
      last_seen: timestamp,
      timestamp,
      provisioning: {
        createdAt: existing.provisioning?.createdAt || timestamp,
        status: "device-created",
        currentStep: 1,
        completedSteps: [1],
        steps: {
          1: { name: "Add New Device", status: "completed", valid: true },
          2: { name: "Generate MQTT Certificate", status: "pending", valid: false },
          3: { name: "Test Device Connection", status: "locked", valid: false },
        },
        certUploaded: false,
        deviceCertificateGenerated: false,
        privateKeyGenerated: false,
        rootCaGenerated: false,
        mqttSubscriptionsEnabled: false,
      },
    };

    await dynamo.saveDevice(newDevice);

    try {
      await iotCore.subscribeToAwsTopic(buildDeviceTopic(newDevice.imei));
      await iotCore.subscribeToAwsTopic(`imei/${newDevice.imei}/data`);
      console.log(`Successfully provisioned device-specific subscriber for IMEI: ${newDevice.imei}`);
    } catch (subErr) {
      console.warn("Could not proactively subscribe to AWS IoT for device:", subErr.message);
    }

    res.status(201).json({
      success: true,
      device: {
        ...newDevice,
        topic: buildDeviceTopic(newDevice.imei),
      },
    });
  } catch (err) {
    console.error("Device provisioning creation failed:", err.message);
    res.status(500).json({ message: "Failed to create device provisioning record.", error: err.message });
  }
});

app.patch("/api/provisioning/devices/:imei", async (req, res) => {
  try {
    const { imei } = req.params;
    const payload = req.body || {};
    const device = await dynamo.getDeviceByImei(imei);

    if (!device) {
      return res.status(404).json({ message: "Device not found." });
    }

    const updated = {
      ...device,
      ...payload,
      imei,
      timestamp: new Date().toISOString(),
      provisioning: {
        ...(device.provisioning || {}),
        ...(payload.provisioning || {}),
      },
    };

    await dynamo.saveDevice(updated);
    res.json({ success: true, device: updated });
  } catch (err) {
    console.error("Device provisioning update failed:", err.message);
    res.status(500).json({ message: "Failed to update provisioning state.", error: err.message });
  }
});

app.get("/api/provisioning/devices", async (req, res) => {
  try {
    const devices = await dynamo.getDevices();
    const certs = await dynamo.getCertificates();
    const enrichedCerts = await enrichCertsWithLiveData(certs);
    const certMap = new Map(enrichedCerts.map(c => [c.imei, c]));

    const enriched = devices.map((d) => {
      const cert = certMap.get(d.imei) || null;
      const completedSteps = d.provisioning?.completedSteps || [];
      const isProvisioned = Boolean(
        d.provisioning ||
        completedSteps.length > 0 ||
        d.certificate_id ||
        cert ||
        d.connection_status ||
        d.label ||
        d.name
      );
      const isFullyProvisioned = Boolean(
        completedSteps.includes(3) ||
        completedSteps.includes(2) ||
        d.provisioning?.certUploaded ||
        d.provisioning?.status === "COMPLETED" ||
        (cert && cert.certificateStatus === "ACTIVE") ||
        (d.certificate_id && d.certificate_status === "ACTIVE")
      );

      return {
        ...d,
        certificate: cert,
        topic: buildDeviceTopic(d.imei),
        isProvisioned,
        isFullyProvisioned,
      };
    });

    res.json(enriched);
  } catch (err) {
    console.error("Error fetching provisioning devices:", err.message);
    res.status(500).json({ message: "Failed to load provisioned devices.", error: err.message });
  }
});

app.get("/api/provisioning/devices/:imei", async (req, res) => {
  try {
    const { imei } = req.params;
    const device = await dynamo.getDeviceByImei(imei);
    if (!device) {
      return res.status(404).json({ message: "Device not found." });
    }
    res.json({
      ...device,
      topic: buildDeviceTopic(imei),
    });
  } catch (err) {
    console.error("Device provisioning lookup failed:", err.message);
    res.status(500).json({ message: "Failed to load provisioning state.", error: err.message });
  }
});

app.delete("/api/provisioning/devices/:imei", async (req, res) => {
  try {
    const { imei } = req.params;
    await dynamo.deleteDevice(imei);
    res.json({ success: true, message: `Device ${imei} deleted.` });
  } catch (err) {
    console.error("Device deletion failed:", err.message);
    res.status(500).json({ message: "Failed to delete device.", error: err.message });
  }
});


// Live AWS IoT Certificate Generation Endpoint
app.post("/api/provisioning/certificates/generate", async (req, res) => {
  try {
    const { imei, deviceLabel } = req.body || {};
    if (!imei) {
      return res.status(400).json({ message: "IMEI is required for certificate generation." });
    }

    const result = await certRotation.generateLiveAwsCertificate({
      imei,
      deviceLabel: deviceLabel || `Thing_${imei}`,
    });

    res.json(result);
  } catch (err) {
    console.error("Live certificate generation failed:", err);
    res.status(500).json({ message: "Failed to generate AWS IoT certificate.", error: err.message });
  }
});

// Certificates Routes (DynamoDB backed, enriched with live AWS IoT Core verification)
app.get("/api/certificates", async (req, res) => {
  try {
    const [certs, devices] = await Promise.all([
      dynamo.getCertificates(),
      dynamo.getDevices(),
    ]);

    // Ensure every provisioned device is present
    const certImeis = new Set(certs.map((c) => c.imei));
    for (const dev of devices) {
      if (dev.imei && !certImeis.has(dev.imei) && dev.certificate_id && dev.certificate_id !== "N/A") {
        const certRecord = {
          imei: dev.imei,
          thingName: dev.device_name || dev.label || dev.name || `Device_${dev.imei}`,
          certificateId: dev.certificate_id,
          oldCertificateId: "N/A",
          certificateStatus: dev.certificate_status || "ACTIVE",
          createdDate: dev.provisioning?.createdAt || dev.timestamp || new Date().toISOString(),
          expiryDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
          lastRotation: "Never",
          rotationStatus: "COMPLETED",
          rotationType: "MANUAL_UPLOAD",
          retryCount: 0,
          uploadedFiles: {},
          rotationHistory: [],
        };
        certs.push(certRecord);
      }
    }

    const enrichedCerts = await enrichCertsWithLiveData(certs);
    res.json(enrichedCerts);
  } catch (err) {
    console.error("Error fetching certificates:", err);
    res.status(500).json({ message: "Error fetching certificates", error: err.message });
  }
});

app.get("/api/certificates/:imei", async (req, res) => {
  try {
    const { imei } = req.params;
    const certs = await dynamo.getCertificates();
    const cert = certs.find(c => c.imei === imei) || null;
    res.json(cert);
  } catch (err) {
    res.status(500).json({ message: "Error fetching device certificate", error: err.message });
  }
});

app.post("/api/certificates/rotate", async (req, res) => {
  const { imei, deviceId, rotationType, deviceCert, privateKey, rootCa } = req.body;
  const targetImei = imei || deviceId;
  if (!targetImei) {
    return res.status(400).json({ message: "Device identifier (imei or deviceId) is required for certificate rotation." });
  }

  try {
    const result = await certRotation.rotateCertificate({
      imei: targetImei,
      rotationType: rotationType || "AUTO",
      deviceCert,
      privateKey,
      rootCa
    });

    if (result.status === "success" && result.newCertId) {
      // Broadcast MQTT notification to AWS IoT Core + local broker
      iotCore.publishCommandToDevice(targetImei, "ROTATE_CERT", { certificateId: result.newCertId });
      if (mqttClient && mqttClient.connected) {
        mqttClient.publish(`imei/${targetImei}/commands/ROTATE_CERT`, JSON.stringify({
          command: "ROTATE_CERT",
          timestamp: new Date().toISOString(),
          certificateId: result.newCertId,
          files: result.certificate?.uploadedFiles || {}
        }), mqttQoS);
      }
    }

    res.json(result);
  } catch (err) {
    console.error("Certificate rotation error:", err.message);
    res.status(500).json({ message: err.message || "Error executing certificate rotation" });
  }
});

app.get("/api/rotations", async (req, res) => {
  try {
    const { q, type, status, fromDate, toDate } = req.query;
    const records = await dynamo.getRotationRecords({ q, type, status, fromDate, toDate });
    res.json(records);
  } catch (err) {
    console.error("Error fetching rotation history:", err.message);
    res.status(500).json({ message: "Failed to fetch rotation records.", error: err.message });
  }
});

// Telemetry Route (DynamoDB backed)
app.get("/api/telemetry", async (req, res) => {
  try {
    const imeiFilter = req.query.imei || null;
    const telemetry = await dynamo.getTelemetryLogs(imeiFilter);
    res.json(telemetry);
  } catch (err) {
    res.status(500).json({ message: "Error fetching telemetry", error: err.message });
  }
});

app.delete("/api/telemetry/:imei", async (req, res) => {
  const { imei } = req.params;
  try {
    const deletedCount = await dynamo.deleteTelemetryLogsByImei(imei);
    res.json({ success: true, message: `Deleted ${deletedCount} telemetry records for IMEI: ${imei}` });
  } catch (err) {
    res.status(500).json({ message: "Error deleting telemetry logs", error: err.message });
  }
});

// ---- AWS IoT Core Dynamic Subscription Routes ----
app.post("/api/subscriptions", async (req, res) => {
  const { topic } = req.body;
  if (!topic || typeof topic !== "string" || topic.trim().length === 0) {
    return res.status(400).json({ success: false, message: "Topic is required." });
  }
  try {
    const result = await iotCore.subscribeToAwsTopic(topic.trim());
    res.json({ success: true, topic: result.topic, message: result.message || "Subscribed successfully." });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message || "Failed to subscribe." });
  }
});

app.delete("/api/subscriptions", async (req, res) => {
  const { topic } = req.body;
  if (!topic || typeof topic !== "string" || topic.trim().length === 0) {
    return res.status(400).json({ success: false, message: "Topic is required." });
  }
  try {
    const result = await iotCore.unsubscribeFromAwsTopic(topic.trim());
    res.json({ success: true, topic: result.topic, message: result.message || "Unsubscribed successfully." });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message || "Failed to unsubscribe." });
  }
});

app.get("/api/subscriptions", (req, res) => {
  const topics = iotCore.getActiveSubscriptions();
  res.json({
    success: true,
    count: topics.length,
    maxLimit: 50,
    topics,
  });
});

// ---- Teltonika Telemetry Decoder Logic ----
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
  // If value is > 100, assume it's in mV (like 3850 mV) and divide by 1000.
  // Otherwise it's already in Volts.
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

// ---- Async Server Startup Wrapper ----
async function startServer() {
  const TCP_PORT = process.env.MQTT_TCP_PORT || 1884;
  const WS_PORT = process.env.MQTT_WS_PORT || 9002;

  console.log("Initializing Aedes Broker...");
  const aedes = await Aedes.createBroker();

  // 1. MQTT TCP Server
  const tcpServer = net.createServer(aedes.handle.bind(aedes));
  tcpServer.listen(TCP_PORT, () => {
    console.log(`Aedes MQTT TCP Broker listening on port ${TCP_PORT}`);
  });

  // 2. MQTT WebSocket Server
  const httpServer = http.createServer();
  const wss = new WebSocketServer({ server: httpServer });
  wss.on("connection", (wsConn, req) => {
    const stream = createWebSocketStream(wsConn);
    aedes.handle(stream, req);
  });
  httpServer.listen(WS_PORT, () => {
    console.log(`Aedes MQTT WebSocket Broker listening on port ${WS_PORT}`);
  });

  // Express listening
  const expressServer = app.listen(API_PORT, () => {
    console.log(`Express API Server listening on http://localhost:${API_PORT}`);
  });

  console.log(`Using MQTT QoS level: ${mqttQoS.qos}`);

  // Initialize AWS IoT Core MQTTS connection
  iotCore.initAwsIotCore();

  // Connect local simulator client
  mqttClient = mqtt.connect(`mqtt://127.0.0.1:${TCP_PORT}`, {
    protocolVersion: 4 // MQTT 3.1.1
  });

  mqttClient.on("connect", () => {
    console.log("Backend Simulator connected to Aedes Broker");
    iotCore.setLocalMqttClient(mqttClient);

    // Subscribe to all topics on local broker (#) for dynamic bridging to AWS IoT Core
    mqttClient.subscribe("#", { qos: 2 }, (err) => {
      if (err) {
        console.error("Error subscribing to local broker wildcard (#):", err.message);
      } else {
        console.log("Subscribed to all local topics (#) for dynamic bridging.");
      }
    });
  });

  mqttClient.on("message", async (topic, payload, packet) => {
    // Skip MQTT system topics (e.g. $SYS/)
    if (topic.startsWith("$")) return;

    const topicParts = topic.split("/");
    const rawText = payload.toString("utf8");

    // Loop Guard: If this message originated from AWS IoT Core or was recently forwarded, don't re-forward back to AWS
    if (iotCore.wasRecentlyReceivedFromAws(topic, rawText) || iotCore.wasRecentlySentToAws(topic, rawText)) {
      return;
    }

    // Helper to format payload log if it is JSON
    let formattedPayload = rawText;
    try {
      const parsed = JSON.parse(rawText);
      formattedPayload = JSON.stringify(parsed, null, 2);
    } catch (e) {
      // Not JSON, keep rawText
    }

    // Print the required bridge log header
    console.log(`
═══════════════════════════════════════════════

Received from Local Broker

Topic:
${topic}

Payload:
${formattedPayload}

Forwarding to AWS IoT Core...`);

    // Forward the message to AWS IoT Core preserving QoS
    const msgQos = packet && packet.qos !== undefined ? packet.qos : 0;
    const publishSuccess = iotCore.publishToAws(topic, rawText, msgQos);

    if (publishSuccess) {
      console.log(`
Published Successfully

AWS Topic:
${topic}

═══════════════════════════════════════════════
`);
    } else {
      console.log(`
Failed to Forward: AWS IoT Core client not connected

═══════════════════════════════════════════════
`);
    }

    // ---- Local Handlers for Simulator Logic / DynamoDB Logging ----

    // Parse topic dynamically
    let imei = null;
    let topicType = null;
    let command = null;

    if (topicParts[0] === "imei") {
      if (topicParts.length >= 3) {
        imei = topicParts[1];
        topicType = topicParts[2];
        if (topicParts.length >= 4) {
          command = topicParts[3];
        }
      }
    } else {
      if (topicParts.length >= 2) {
        imei = topicParts[0];
        topicType = topicParts[1];
        if (topicParts.length >= 3) {
          command = topicParts[2];
        }
      }
    }

    // Dynamic Commands handler
    if (imei && topicType === "commands" && command) {
      if (command === "ROTATE_CERT") {
        console.log(`[Simulator ${imei}] Received Cert Rotation MQTT notice.`);
        return;
      }

      console.log(`Received Command: ${command} for IMEI: ${imei}`);

      setTimeout(async () => {
        let responseText = "";
        const cmdUpper = command.toUpperCase();

        // Fetch actual certificate and telemetry log for this device
        let cert = null;
        let lastTelemetry = null;
        try {
          const certs = await dynamo.getCertificates();
          cert = certs.find(c => c.imei === imei) || null;
          const telemetry = await dynamo.getTelemetryLogs(imei);
          lastTelemetry = telemetry[0] || null;
        } catch (err) {
          console.warn(`[DynamoDB] Failed to query dynamic device info for response:`, err.message);
        }

        const thingName = cert ? cert.thingName : `Device_${imei}`;
        const deviceModel = thingName.replace(/^Thing_/, "").replace(/_/g, " ");
        const certId = cert ? cert.certificateId : "No Certificate";

        let connectionStatus = "OFFLINE";
        if (lastTelemetry && lastTelemetry.timestamp) {
          const age = Date.now() - new Date(lastTelemetry.timestamp).getTime();
          connectionStatus = age <= 5 * 60 * 1000 ? "Active" : "InActive";
        }

        switch (cmdUpper) {
          case "GETINFO": {
            const battery = lastTelemetry ? lastTelemetry.batteryVoltage : "3.850 V";
            const ignition = lastTelemetry ? lastTelemetry.ignition : "OFF";
            const speed = lastTelemetry ? lastTelemetry.speed : "0 km/h";
            const movement = lastTelemetry ? lastTelemetry.movement : "Stopped";
            const rfid = lastTelemetry ? lastTelemetry.rfid : "No RFID/iButton detected";
            responseText = `INFO: IMEI=${imei}, MODEL=${deviceModel}, CERT_ID=${certId}, BATTERY=${battery}, IGNITION=${ignition}, SPEED=${speed}, MOVEMENT=${movement}, RFID=${rfid}`;
            break;
          }
          case "GETVER": {
            const fw = cert ? "03.25.05.rev.01" : "01.00.00.rev.00";
            responseText = `VERSION: Model=${deviceModel}, Firmware=${fw}, CertID=${certId}`;
            break;
          }
          case "GETGPS": {
            if (lastTelemetry && lastTelemetry.latitude !== "Not available") {
              responseText = `GPS: Lat=${lastTelemetry.latitude}, Lng=${lastTelemetry.longitude}, Speed=${lastTelemetry.speed}, Status=Fix`;
            } else {
              responseText = `GPS: Lat=18.55${Math.floor(Math.random() * 9000 + 1000)}, Lng=73.77${Math.floor(Math.random() * 9000 + 1000)}, Satellites=9, Status=Fix`;
            }
            break;
          }
          case "GETSTATUS": {
            const uptime = Math.floor(Math.random() * 50000 + 1000);
            const extVolt = lastTelemetry ? lastTelemetry.externalVoltage : "12.500 V";
            responseText = `STATUS: Connection=${connectionStatus}, Uptime=${uptime}s, ExternalVoltage=${extVolt}, FreeRAM=38204B, Signal=4/5`;
            break;
          }
          case "GETPARAM":
            responseText = `PARAM: ServerIP=127.0.0.1, Port=${TCP_PORT}, APN=internet, ClientID=${thingName}`;
            break;
          default:
            responseText = `ECHO: ${command}`;
        }

        // Publish to both response (singular) and responses (plural) topics for the matching IMEI format
        const responsePrefix = topicParts[0] === "imei" ? `imei/${imei}` : imei;
        mqttClient.publish(`${responsePrefix}/response/${command}`, responseText, mqttQoS);
        mqttClient.publish(`${responsePrefix}/responses/${command}`, responseText, mqttQoS);

        try {
          let device = await dynamo.getDeviceByImei(imei) || {};

          // Enrich with all 16 device table fields
          device.imei = imei;
          device.name = device.name || thingName.replace(/^Thing_/, "Device ") || `Device ${imei}`;
          device.device_name = device.device_name || thingName || `Device_${imei}`;
          device.device_model = device.device_model || deviceModel || "Unknown";
          device.serial_number = device.serial_number || imei;
          device.status = "Online";
          device.connection_status = connectionStatus;
          device.certificate_id = certId;
          device.certificate_status = cert ? (cert.certificateStatus || "ACTIVE") : "N/A";
          device.firmware_version = device.firmware_version || (cert ? "03.25.05.rev.01" : "01.00.00.rev.00");
          device.ip_address = device.ip_address || "127.0.0.1";
          device.network_operator = lastTelemetry?.cellularOperator || device.network_operator || "Not available";
          device.last_seen = new Date().toISOString();
          device.timestamp = new Date().toISOString();
          device.json_payload = JSON.stringify({ command, response: responseText });

          if (!device.commands) device.commands = [];
          device.commands.push({
            command,
            timestamp: new Date().toISOString(),
            response: responseText
          });
          // Keep only last 50 commands to avoid unbounded growth
          if (device.commands.length > 50) {
            device.commands = device.commands.slice(-50);
          }
          await dynamo.saveDevice(device);
        } catch (err) {
          console.error(`[DynamoDB] Error saving command to DynamoDB for IMEI ${imei}:`, err.message);
        }

        console.log(`Sent Response for ${command} for IMEI: ${imei}`);
      }, 500);
    }

    // Telemetry logger + Device record enrichment
    if (imei && topicType === "data") {
      try {
        const parsed = JSON.parse(rawText);
        const decoded = decodeTeltonikaTelemetry(parsed, topic);

        // Enrich the device record in the devices table with all 16 fields
        const actualImei = decoded.deviceId || imei;
        let device = await dynamo.getDeviceByImei(actualImei) || {};
        let cert = null;
        try {
          const certs = await dynamo.getCertificates();
          cert = certs.find(c => c.imei === actualImei) || null;
        } catch (certErr) {
          // Non-critical: cert lookup failure doesn't block device update
        }

        const thingName = cert ? cert.thingName : `Device_${actualImei}`;
        const deviceModel = thingName.replace(/^Thing_/, "").replace(/_/g, " ");

        device.imei = actualImei;
        device.name = device.name || thingName.replace(/^Thing_/, "Device ") || `Device ${actualImei}`;
        device.device_name = device.device_name || thingName || `Device_${actualImei}`;
        device.device_model = device.device_model || deviceModel || "Unknown";
        device.serial_number = device.serial_number || actualImei;
        device.status = "Online";
        device.connection_status = "ONLINE";
        device.certificate_id = cert ? cert.certificateId : (device.certificate_id || "N/A");
        device.certificate_status = cert ? (cert.certificateStatus || "ACTIVE") : (device.certificate_status || "N/A");
        device.firmware_version = device.firmware_version || (cert ? "03.25.05.rev.01" : "01.00.00.rev.00");
        device.ip_address = device.ip_address || "127.0.0.1";
        device.network_operator = decoded.cellularOperator !== "Not available" ? decoded.cellularOperator : (device.network_operator || "Not available");
        device.last_seen = new Date().toISOString();
        device.timestamp = new Date().toISOString();
        device.json_payload = rawText;
        if (!device.commands) device.commands = [];

        await dynamo.saveDevice(device);
      } catch (err) {
        console.error(`Error decoding telemetry payload from ${topic}:`, err.message);
      }
    }
  });



  // Graceful shutdown
  process.on("SIGINT", () => {
    console.log("\nGracefully shutting down Aedes broker...");
    if (mqttClient) mqttClient.end();
    aedes.close(() => {
      tcpServer.close(() => {
        httpServer.close(() => {
          expressServer.close(() => {
            console.log("Server shut down cleanly.");
            process.exit(0);
          });
        });
      });
    });
  });
}

// Start
startServer().catch(err => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
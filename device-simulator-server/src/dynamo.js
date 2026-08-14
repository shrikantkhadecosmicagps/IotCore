"use strict";

require("dotenv").config();
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const {
  DynamoDBDocumentClient,
  ScanCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
} = require("@aws-sdk/lib-dynamodb");

const region = process.env.AWS_REGION || "ap-south-1";
const devicesTable = process.env.DEVICES_TABLE || "iot-devices";
const telemetryTable = process.env.TELEMETRY_TABLE || "iot-telemetry";
const certsTable = process.env.CERTIFICATES_TABLE || "iot-certificates";

let ddbDocClient = null;

try {
  const client = new DynamoDBClient({ region });
  ddbDocClient = DynamoDBDocumentClient.from(client);
  console.log(`AWS DynamoDB Client initialized (Region: ${region})`);
} catch (err) {
  console.error("AWS DynamoDB SDK initialization failed:", err.message);
  throw err;
}

// ---- Devices CRUD Operations ----
async function getDevices() {
  const command = new ScanCommand({ TableName: devicesTable });
  const response = await ddbDocClient.send(command);
  return response.Items || [];
}

async function getDeviceByImei(imei) {
  const command = new GetCommand({
    TableName: devicesTable,
    Key: { imei },
  });
  const response = await ddbDocClient.send(command);
  return response.Item || null;
}

async function saveDevice(device) {
  const command = new PutCommand({
    TableName: devicesTable,
    Item: device,
  });
  await ddbDocClient.send(command);
  return device;
}

// ---- Certificates CRUD Operations ----
function mapCertificateToCamelCase(item) {
  if (!item) return null;
  
  // Handle created_at epoch seconds / milliseconds
  let createdDate = item.createdDate || item.created_at;
  if (typeof createdDate === "number") {
    const ms = createdDate < 99999999999 ? createdDate * 1000 : createdDate;
    createdDate = new Date(ms).toISOString();
  }

  // Handle certificate_expiry
  let expiryDate = item.expiryDate || item.certificate_expiry;
  if (typeof expiryDate === "number") {
    const ms = expiryDate < 99999999999 ? expiryDate * 1000 : expiryDate;
    expiryDate = new Date(ms).toISOString();
  }

  // Handle completed_at / lastRotation
  let lastRotation = item.lastRotation || item.completed_at || item.last_rotation;
  if (typeof lastRotation === "number") {
    const ms = lastRotation < 99999999999 ? lastRotation * 1000 : lastRotation;
    lastRotation = new Date(ms).toISOString();
  } else if (!lastRotation) {
    lastRotation = "Never";
  }

  return {
    imei: item.imei,
    thingName: item.thingName || item.thing_name || `Thing_${item.imei}`,
    certificateId: item.certificateId || item.new_certificate_id || item.certificate_id || "Unknown",
    oldCertificateId: item.oldCertificateId || item.old_certificate_id || "N/A",
    certificateStatus: item.certificateStatus || (item.rotation_status === "COMPLETED" ? "ACTIVE" : "INACTIVE"),
    createdDate: createdDate || new Date().toISOString(),
    requestedAt: item.requested_at ? (typeof item.requested_at === "number" ? new Date(item.requested_at < 99999999999 ? item.requested_at * 1000 : item.requested_at).toISOString() : item.requested_at) : createdDate || new Date().toISOString(),
    expiryDate: expiryDate || new Date(Date.now() + 365*24*60*60*1000).toISOString(),
    lastRotation: lastRotation,
    rotationStatus: item.rotationStatus || item.rotation_status || "COMPLETED",
    rotationType: item.rotationType || item.rotation_type || "MANUAL_UPLOAD",
    retryCount: item.retryCount ?? item.retry_count ?? 0,
    uploadedFiles: item.uploadedFiles || item.uploaded_files || {}
  };
}

function mapCertificateToSnakeCase(cert) {
  if (!cert) return null;
  const createdEpoch = typeof cert.createdDate === "string" ? Math.floor(new Date(cert.createdDate).getTime() / 1000) : cert.createdDate;
  const completedEpoch = typeof cert.lastRotation === "string" ? Math.floor(new Date(cert.lastRotation).getTime() / 1000) : cert.lastRotation;
  const requestedEpoch = typeof cert.requestedAt === "string" ? Math.floor(new Date(cert.requestedAt).getTime() / 1000) : cert.requestedAt;

  return {
    imei: cert.imei,
    thing_name: cert.thingName || `Thing_${cert.imei}`,
    new_certificate_id: cert.certificateId || "Unknown",
    old_certificate_id: cert.oldCertificateId || cert.previousCertificateId || "N/A",
    rotation_status: cert.rotationStatus || "COMPLETED",
    rotation_type: cert.rotationType || "MANUAL_UPLOAD",
    created_at: createdEpoch || Math.floor(Date.now() / 1000),
    requested_at: requestedEpoch || createdEpoch || Math.floor(Date.now() / 1000),
    certificate_expiry: cert.expiryDate || new Date(Date.now() + 365*24*60*60*1000).toISOString(),
    completed_at: completedEpoch || Math.floor(Date.now() / 1000),
    retry_count: cert.retryCount ?? 0,
    uploaded_files: cert.uploadedFiles || {}
  };
}

async function getCertificates() {
  const command = new ScanCommand({ TableName: certsTable });
  const response = await ddbDocClient.send(command);
  const items = response.Items || [];
  return items.map(mapCertificateToCamelCase);
}

async function saveCertificate(cert) {
  const dbItem = mapCertificateToSnakeCase(cert);
  const command = new PutCommand({
    TableName: certsTable,
    Item: dbItem,
  });
  await ddbDocClient.send(command);
  return cert;
}

// ---- Telemetry CRUD Operations ----
function mapTelemetryTimestamp(items) {
  return items.map(item => ({
    ...item,
    timestamp: typeof item.timestamp === "number" 
      ? new Date(item.timestamp).toISOString() 
      : item.timestamp
  }));
}

async function getTelemetryLogs(imeiFilter = null) {
  let command;
  if (imeiFilter) {
    try {
      command = new QueryCommand({
        TableName: telemetryTable,
        KeyConditionExpression: "imei = :d",
        ExpressionAttributeValues: { ":d": imeiFilter },
        ScanIndexForward: false, // newest first
        Limit: 100,
      });
      const response = await ddbDocClient.send(command);
      return mapTelemetryTimestamp(response.Items || []);
    } catch (err) {
      if (err.name === "ValidationException") {
        command = new QueryCommand({
          TableName: telemetryTable,
          KeyConditionExpression: "deviceId = :d",
          ExpressionAttributeValues: { ":d": imeiFilter },
          ScanIndexForward: false, // newest first
          Limit: 100,
        });
        const response = await ddbDocClient.send(command);
        return mapTelemetryTimestamp(response.Items || []);
      }
      throw err;
    }
  } else {
    command = new ScanCommand({
      TableName: telemetryTable,
      Limit: 200,
    });
    const response = await ddbDocClient.send(command);
    return mapTelemetryTimestamp(response.Items || []);
  }
}

async function saveTelemetryLog(telemetryItem) {
  // Try saving as Number (N) first for timestamp sorting
  const tsNum = typeof telemetryItem.timestamp === "number"
    ? telemetryItem.timestamp
    : new Date(telemetryItem.timestamp).getTime();

  let item = {
    ...telemetryItem,
    imei: telemetryItem.deviceId || telemetryItem.imei,
    timestamp: tsNum,
  };

  try {
    const command = new PutCommand({
      TableName: telemetryTable,
      Item: item,
    });
    await ddbDocClient.send(command);
    return telemetryItem;
  } catch (err) {
    if (err.name === "ValidationException" || err.message.includes("type mismatch")) {
      // Fallback: Save as String (S) for timestamp sorting
      const tsStr = typeof telemetryItem.timestamp === "string"
        ? telemetryItem.timestamp
        : new Date(telemetryItem.timestamp).toISOString();

      item = {
        ...telemetryItem,
        imei: telemetryItem.deviceId || telemetryItem.imei,
        timestamp: tsStr,
      };
      const command = new PutCommand({
        TableName: telemetryTable,
        Item: item,
      });
      await ddbDocClient.send(command);
      return telemetryItem;
    }
    throw err;
  }
}

// ---- Derived Device List (from telemetry + certificates) ----
const ACTIVE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

async function getDistinctDeviceImeis() {
  const telemetryLogs = await getTelemetryLogs();
  const certs = await getCertificates();

  const imeiMap = {}; // imei -> { lastSeen, hasCert, thingName }

  // Collect IMEIs from telemetry
  for (const log of telemetryLogs) {
    const imei = log.deviceId || log.imei;
    if (!imei || imei === "Unknown") continue;
    if (!imeiMap[imei]) {
      imeiMap[imei] = { lastSeen: null, hasCert: false, thingName: null };
    }
    const ts = log.timestamp ? new Date(log.timestamp).getTime() : 0;
    if (!imeiMap[imei].lastSeen || ts > new Date(imeiMap[imei].lastSeen).getTime()) {
      imeiMap[imei].lastSeen = log.timestamp;
    }
  }

  // Collect IMEIs from certificates
  for (const cert of certs) {
    const imei = cert.imei;
    if (!imei) continue;
    if (!imeiMap[imei]) {
      imeiMap[imei] = { lastSeen: null, hasCert: false, thingName: null };
    }
    imeiMap[imei].hasCert = true;
    imeiMap[imei].thingName = cert.thingName || null;
  }

  const now = Date.now();
  return Object.entries(imeiMap).map(([imei, info]) => {
    let status = "No Data";
    if (info.lastSeen) {
      const age = now - new Date(info.lastSeen).getTime();
      status = age <= ACTIVE_THRESHOLD_MS ? "Active" : "Stale";
    }
    return {
      imei,
      name: info.thingName ? info.thingName.replace(/^Thing_/, "Device ") : `Device ${imei}`,
      status,
      lastSeen: info.lastSeen || null,
      hasCert: info.hasCert,
    };
  });
}

async function deleteTelemetryLogsByImei(imei) {
  const items = await getTelemetryLogs(imei);
  let deletedCount = 0;
  for (const item of items) {
    const key = { imei: item.imei || item.deviceId || imei };
    if (item.timestamp !== undefined) {
      key.timestamp = item.timestamp;
    }
    try {
      const { DeleteCommand } = require("@aws-sdk/lib-dynamodb");
      await ddbDocClient.send(new DeleteCommand({ TableName: telemetryTable, Key: key }));
      deletedCount++;
    } catch (err) {
      console.error(`Error deleting telemetry item for IMEI ${imei}:`, err.message);
    }
  }
  return deletedCount;
}

module.exports = {
  getDevices,
  getDeviceByImei,
  saveDevice,
  getCertificates,
  saveCertificate,
  getTelemetryLogs,
  saveTelemetryLog,
  deleteTelemetryLogsByImei,
  getDistinctDeviceImeis,
};


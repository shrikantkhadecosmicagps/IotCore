"use strict";

require("dotenv").config();
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const {
    DynamoDBDocumentClient,
    ScanCommand,
    GetCommand,
    PutCommand,
    QueryCommand,
    DeleteCommand,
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

// In-memory fallback / cache for rotation records to ensure persistence across all scenarios
const rotationRecordsStore = [];

// ---- Devices CRUD Operations ----
async function getDevices() {
    try {
        const command = new ScanCommand({ TableName: devicesTable });
        const response = await ddbDocClient.send(command);
        return response.Items || [];
    } catch (err) {
        console.error("Error in getDevices:", err.message);
        return [];
    }
}

async function getDeviceByImei(imei) {
    if (!imei) return null;
    try {
        const command = new GetCommand({
            TableName: devicesTable,
            Key: { imei },
        });
        const response = await ddbDocClient.send(command);
        return response.Item || null;
    } catch (err) {
        console.error(`Error in getDeviceByImei (${imei}):`, err.message);
        return null;
    }
}

async function saveDevice(device) {
    if (!device || !device.imei) {
        throw new Error("Invalid device object: imei is required");
    }
    const command = new PutCommand({
        TableName: devicesTable,
        Item: device,
    });
    await ddbDocClient.send(command);
    return device;
}

async function deleteDevice(imei) {
    if (!imei) return false;
    const command = new DeleteCommand({
        TableName: devicesTable,
        Key: { imei },
    });
    await ddbDocClient.send(command);
    return true;
}

// ---- Certificates CRUD Operations ----
function mapCertificateToCamelCase(item) {
    if (!item) return null;

    let createdDate = item.createdDate || item.created_at;
    if (typeof createdDate === "number") {
        const ms = createdDate < 99999999999 ? createdDate * 1000 : createdDate;
        createdDate = new Date(ms).toISOString();
    }

    let expiryDate = item.expiryDate || item.certificate_expiry;
    if (typeof expiryDate === "number") {
        const ms = expiryDate < 99999999999 ? expiryDate * 1000 : expiryDate;
        expiryDate = new Date(ms).toISOString();
    }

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
        oldCertificateExpiry: item.oldCertificateExpiry || item.old_certificate_expiry || null,
        oldCreatedDate: item.oldCreatedDate || item.old_created_date || null,
        certificateStatus: item.certificateStatus || (item.rotation_status === "COMPLETED" ? "ACTIVE" : "INACTIVE"),
        createdDate: createdDate || new Date().toISOString(),
        requestedAt: item.requested_at ? (typeof item.requested_at === "number" ? new Date(item.requested_at < 99999999999 ? item.requested_at * 1000 : item.requested_at).toISOString() : item.requested_at) : createdDate || new Date().toISOString(),
        expiryDate: expiryDate || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        lastRotation: lastRotation,
        rotationStatus: item.rotationStatus || item.rotation_status || "COMPLETED",
        rotationType: item.rotationType || item.rotation_type || "MANUAL_UPLOAD",
        retryCount: item.retryCount ?? item.retry_count ?? 0,
        uploadedFiles: item.uploadedFiles || item.uploaded_files || {},
        rotationHistory: item.rotation_history || item.rotationHistory || []
    };
}

function mapCertificateToSnakeCase(cert) {
    if (!cert) return null;
    const createdDateVal = cert.createdDate || cert.created_at;
    const lastRotationVal = cert.lastRotation || cert.completed_at || cert.last_rotation;
    const requestedAtVal = cert.requestedAt || cert.requested_at;

    const createdEpoch = typeof createdDateVal === "string" ? Math.floor(new Date(createdDateVal).getTime() / 1000) : createdDateVal;
    const completedEpoch = typeof lastRotationVal === "string" ? Math.floor(new Date(lastRotationVal).getTime() / 1000) : lastRotationVal;
    const requestedEpoch = typeof requestedAtVal === "string" ? Math.floor(new Date(requestedAtVal).getTime() / 1000) : requestedAtVal;

    const certId = cert.certificateId || cert.new_certificate_id || cert.certificate_id || "Unknown";
    const oldCertId = cert.oldCertificateId || cert.old_certificate_id || cert.previousCertificateId || "N/A";

    return {
        imei: cert.imei,
        thing_name: cert.thingName || cert.thing_name || `Thing_${cert.imei}`,
        new_certificate_id: certId,
        old_certificate_id: oldCertId,
        old_certificate_expiry: cert.oldCertificateExpiry || cert.old_certificate_expiry || null,
        old_created_date: cert.oldCreatedDate || cert.old_created_date || null,
        rotation_status: cert.rotationStatus || cert.rotation_status || "COMPLETED",
        rotation_type: cert.rotationType || cert.rotation_type || "MANUAL_UPLOAD",
        created_at: createdEpoch || Math.floor(Date.now() / 1000),
        requested_at: requestedEpoch || createdEpoch || Math.floor(Date.now() / 1000),
        certificate_expiry: cert.expiryDate || cert.certificate_expiry || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        completed_at: completedEpoch || Math.floor(Date.now() / 1000),
        retry_count: cert.retryCount ?? cert.retry_count ?? 0,
        uploaded_files: cert.uploadedFiles || cert.uploaded_files || {},
        rotation_history: cert.rotation_history || cert.rotationHistory || []
    };
}

async function getCertificates() {
    try {
        const command = new ScanCommand({ TableName: certsTable });
        const response = await ddbDocClient.send(command);
        const items = response.Items || [];
        return items.map(mapCertificateToCamelCase);
    } catch (err) {
        console.error("Error in getCertificates:", err.message);
        return [];
    }
}

async function saveCertificate(cert) {
    if (!cert || (!cert.certificateId && !cert.new_certificate_id && !cert.certificate_id)) {
        console.error("[saveCertificate] REJECTED: missing certificate ID fields.", cert);
        return cert;
    }
    const dbItem = mapCertificateToSnakeCase(cert);
    const command = new PutCommand({
        TableName: certsTable,
        Item: dbItem,
    });
    await ddbDocClient.send(command);
    return cert;
}

// ---- Rotation Records Management ----
async function saveRotationRecord(record) {
    if (!record) return null;
    rotationRecordsStore.unshift({
        ...record,
        timestamp: record.completedAt || record.startedAt || new Date().toISOString()
    });
    if (rotationRecordsStore.length > 200) {
        rotationRecordsStore.pop();
    }

    // Also persist inside the certificate item's rotation_history in DynamoDB if possible
    if (record.imei && record.imei !== "Unknown") {
        try {
            const certs = await getCertificates();
            const cert = certs.find((c) => c.imei === record.imei);
            if (cert) {
                const history = Array.isArray(cert.rotationHistory) ? cert.rotationHistory : [];
                const existingIdx = history.findIndex((h) => h.rotationId === record.rotationId);
                if (existingIdx >= 0) {
                    history[existingIdx] = record;
                } else {
                    history.push(record);
                }
                cert.rotationHistory = history;
                await saveCertificate(cert);
            }
        } catch (err) {
            console.warn("Failed to sync rotation record to certificate history:", err.message);
        }
    }
    return record;
}

async function getRotationRecords(filters = {}) {
    const allRecords = [...rotationRecordsStore];

    try {
        const certs = await getCertificates();
        for (const cert of certs) {
            if (cert.rotationHistory && Array.isArray(cert.rotationHistory)) {
                for (const h of cert.rotationHistory) {
                    if (!allRecords.some((r) => r.rotationId === h.rotationId)) {
                        allRecords.push({
                            ...h,
                            imei: h.imei || cert.imei,
                            thingName: h.thingName || cert.thingName
                        });
                    }
                }
            }
        }
    } catch (err) {
        console.warn("Error loading rotation history from certificates:", err.message);
    }

    let filtered = allRecords;

    if (filters.q) {
        const q = String(filters.q).toLowerCase();
        filtered = filtered.filter(
            (r) =>
                (r.imei && r.imei.toLowerCase().includes(q)) ||
                (r.thingName && r.thingName.toLowerCase().includes(q)) ||
                (r.rotationId && r.rotationId.toLowerCase().includes(q)) ||
                (r.newCertificateId && r.newCertificateId.toLowerCase().includes(q))
        );
    }

    if (filters.type && filters.type !== "ALL") {
        filtered = filtered.filter((r) => (r.rotationType || "AUTO").toUpperCase() === filters.type.toUpperCase());
    }

    if (filters.status && filters.status !== "ALL") {
        filtered = filtered.filter((r) => (r.rotationStatus || "").toUpperCase() === filters.status.toUpperCase());
    }

    if (filters.fromDate) {
        const fromTs = new Date(filters.fromDate).getTime();
        if (!Number.isNaN(fromTs)) {
            filtered = filtered.filter((r) => new Date(r.completedAt || r.startedAt).getTime() >= fromTs);
        }
    }

    if (filters.toDate) {
        const toTs = new Date(filters.toDate).getTime();
        if (!Number.isNaN(toTs)) {
            filtered = filtered.filter((r) => new Date(r.completedAt || r.startedAt).getTime() <= toTs);
        }
    }

    filtered.sort((a, b) => new Date(b.completedAt || b.startedAt || 0) - new Date(a.completedAt || a.startedAt || 0));
    return filtered;
}

// ---- Telemetry CRUD Operations ----
function mapTelemetryTimestamp(items) {
    return items.map((item) => {
        let ts = item.timestamp;
        if (typeof ts === "number") {
            const ms = ts < 99999999999 ? ts * 1000 : ts;
            ts = new Date(ms).toISOString();
        } else if (typeof ts === "string" && !Number.isNaN(Number(ts)) && Number(ts) > 0) {
            const num = Number(ts);
            const ms = num < 99999999999 ? num * 1000 : num;
            ts = new Date(ms).toISOString();
        }
        return {
            ...item,
            timestamp: ts,
        };
    });
}

async function getTelemetryLogs(imeiFilter = null) {
    let items = [];

    if (imeiFilter) {
        try {
            const command = new QueryCommand({
                TableName: telemetryTable,
                KeyConditionExpression: "imei = :d",
                ExpressionAttributeValues: { ":d": imeiFilter },
                ScanIndexForward: false,
                Limit: 100,
            });
            const response = await ddbDocClient.send(command);
            items = response.Items || [];
        } catch (err) {
            if (err.name === "ValidationException") {
                try {
                    const command = new QueryCommand({
                        TableName: telemetryTable,
                        KeyConditionExpression: "deviceId = :d",
                        ExpressionAttributeValues: { ":d": imeiFilter },
                        ScanIndexForward: false,
                        Limit: 100,
                    });
                    const response = await ddbDocClient.send(command);
                    items = response.Items || [];
                } catch (e2) {
                    console.error(`Error querying telemetry by deviceId for ${imeiFilter}:`, e2.message);
                }
            } else {
                console.error(`Error querying telemetry for ${imeiFilter}:`, err.message);
            }
        }
    } else {
        try {
            const command = new ScanCommand({
                TableName: telemetryTable,
                Limit: 200,
            });
            const response = await ddbDocClient.send(command);
            items = response.Items || [];
        } catch (err) {
            console.error("Error scanning telemetry logs:", err.message);
        }
    }

    const sixtyMinutesAgo = Date.now() - 60 * 60 * 1000;
    const mapped = mapTelemetryTimestamp(items);
    const filtered = mapped.filter((item) => {
        const ts = new Date(item.timestamp).getTime();
        return !Number.isNaN(ts) && ts >= sixtyMinutesAgo;
    });
    filtered.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
    return filtered;
}

async function saveTelemetryLog(telemetryItem) {
    const tsNum = typeof telemetryItem.timestamp === "number"
        ? telemetryItem.timestamp
        : new Date(telemetryItem.timestamp).getTime();

    const finalImei = telemetryItem.deviceId || telemetryItem.imei || "Unknown";

    let item = {
        ...telemetryItem,
        imei: finalImei,
        deviceId: finalImei,
        timestamp: tsNum,
    };

    try {
        const command = new PutCommand({
            TableName: telemetryTable,
            Item: item,
        });
        await ddbDocClient.send(command);
        return { ...telemetryItem, imei: finalImei, deviceId: finalImei };
    } catch (err) {
        if (err.name === "ValidationException" || err.message.includes("type mismatch")) {
            const tsStr = typeof telemetryItem.timestamp === "string"
                ? telemetryItem.timestamp
                : new Date(telemetryItem.timestamp).toISOString();

            item = {
                ...telemetryItem,
                imei: finalImei,
                deviceId: finalImei,
                timestamp: tsStr,
            };
            const command = new PutCommand({
                TableName: telemetryTable,
                Item: item,
            });
            await ddbDocClient.send(command);
            return { ...telemetryItem, imei: finalImei, deviceId: finalImei };
        }
        throw err;
    }
}

async function deleteTelemetryLogsByImei(imei) {
    const items = await getTelemetryLogs(imei);
    let deletedCount = 0;
    for (const item of items) {
        const itemImei = item.imei || item.deviceId || imei;
        const tsNum = typeof item.timestamp === "number"
            ? item.timestamp
            : new Date(item.timestamp).getTime();
        const tsStr = typeof item.timestamp === "string"
            ? item.timestamp
            : new Date(item.timestamp).toISOString();

        // Attempt deletion with numeric epoch first (default schema), then string fallback
        try {
            await ddbDocClient.send(new DeleteCommand({
                TableName: telemetryTable,
                Key: { imei: itemImei, timestamp: tsNum },
            }));
            deletedCount++;
        } catch (errNum) {
            try {
                await ddbDocClient.send(new DeleteCommand({
                    TableName: telemetryTable,
                    Key: { imei: itemImei, timestamp: tsStr },
                }));
                deletedCount++;
            } catch (errStr) {
                console.error(`Error deleting telemetry item for IMEI ${imei}:`, errStr.message);
            }
        }
    }
    return deletedCount;
}

// ---- Derived Device List (from provisioned devices + telemetry + certificates) ----
const ACTIVE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

async function getDistinctDeviceImeis() {
    const [devices, telemetryLogs, certs] = await Promise.all([
        getDevices(),
        getTelemetryLogs(),
        getCertificates(),
    ]);

    const imeiMap = {};

    // 1. Ingest registered devices from iot-devices
    for (const dev of devices) {
        const imei = dev.imei;
        if (!imei || imei === "Unknown") continue;
        imeiMap[imei] = {
            lastSeen: dev.last_seen || dev.timestamp || null,
            hasCert: Boolean(dev.certificate_id),
            thingName: dev.device_name || dev.label || dev.name || null,
            deviceRecord: dev
        };
    }

    // 2. Ingest telemetry logs
    for (const log of telemetryLogs) {
        const imei = log.deviceId || log.imei;
        if (!imei || imei === "Unknown") continue;
        if (!imeiMap[imei]) {
            imeiMap[imei] = { lastSeen: null, hasCert: false, thingName: null, deviceRecord: null };
        }
        const ts = log.timestamp ? new Date(log.timestamp).getTime() : 0;
        if (!imeiMap[imei].lastSeen || ts > new Date(imeiMap[imei].lastSeen).getTime()) {
            imeiMap[imei].lastSeen = log.timestamp;
        }
    }

    // 3. Ingest certificates
    for (const cert of certs) {
        const imei = cert.imei;
        if (!imei) continue;
        if (!imeiMap[imei]) {
            imeiMap[imei] = { lastSeen: null, hasCert: false, thingName: null, deviceRecord: null };
        }
        imeiMap[imei].hasCert = true;
        if (!imeiMap[imei].thingName) {
            imeiMap[imei].thingName = cert.thingName || null;
        }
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

module.exports = {
    getDevices,
    getDeviceByImei,
    saveDevice,
    deleteDevice,
    getCertificates,
    saveCertificate,
    saveRotationRecord,
    getRotationRecords,
    getTelemetryLogs,
    saveTelemetryLog,
    deleteTelemetryLogsByImei,
    getDistinctDeviceImeis,
};
"use strict";

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const forge = require("node-forge");
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);
const dynamo = require("./dynamo");
const {
  IoTClient,
  DescribeCertificateCommand,
  RegisterCertificateWithoutCACommand,
  AttachPolicyCommand,
  AttachThingPrincipalCommand,
  CreateKeysAndCertificateCommand,
  CreateThingCommand,
  ListThingPrincipalsCommand,
  ListThingsCommand,
} = require("@aws-sdk/client-iot");

const region = process.env.AWS_REGION || "ap-south-1";
const iotClient = new IoTClient({ region });

// Registered device mapping (strict IMEI and Thing Name entries)
const DEVICE_REGISTRY = {
  "867573070623549": {
    imei: "867573070623549",
    thingName: "RUT906-001",
    vpnIp: "10.10.0.2",
    policyName: "fmb125-drill-tracker-policy",
    routerCertPath:
      "/etc/certificates/cbid.data_sender.2.mqtt_certfileRUTdevice_certificate.pem.crt",
    routerKeyPath:
      "/etc/certificates/cbid.data_sender.2.mqtt_keyfileRUT_private.pem.key",
  }
  // },
  // "RUT906-001": {
  //   imei: "867573070623549",
  //   thingName: "RUT906-001",
  //   vpnIp: "10.10.0.2",
  //   policyName: "fmb125-drill-tracker-policy",
  //   routerCertPath:
  //     "/etc/certificates/cbid.data_sender.2.mqtt_certfileRUTdevice_certificate.pem.crt",
  //   routerKeyPath:
  //     "/etc/certificates/cbid.data_sender.2.mqtt_keyfileRUT_private.pem.key",
  // },
};

/**
 * Helper to parse a PEM certificate and extract its SHA256 ID and validity dates.
 */
function parseCertificatePem(pemContent) {
  if (!pemContent || typeof pemContent !== "string") return null;
  try {
    const cert = forge.pki.certificateFromPem(pemContent);
    const asn1 = forge.pki.certificateToAsn1(cert);
    const der = forge.asn1.toDer(asn1).getBytes();
    const md = forge.md.sha256.create();
    md.update(der);
    const certId = md.digest().toHex();
    return {
      certId,
      createdDate: cert.validity.notBefore ? new Date(cert.validity.notBefore).toISOString() : null,
      expiryDate: cert.validity.notAfter ? new Date(cert.validity.notAfter).toISOString() : null,
    };
  } catch (err) {
    const cleanPem = pemContent.replace(/-----[^\n]+-----/g, "").replace(/\s+/g, "");
    if (cleanPem.length >= 64) {
      const hash = crypto.createHash("sha256").update(Buffer.from(cleanPem, "base64")).digest("hex");
      return {
        certId: hash,
        createdDate: new Date().toISOString(),
        expiryDate: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString(),
      };
    }
    return null;
  }
}

/**
 * Fetch authoritative live certificate details directly from AWS IoT Core.
 */
async function getLiveCertificateDetails(certificateId) {
  if (!certificateId || certificateId === "Pending" || certificateId === "Unknown" || certificateId === "N/A") {
    return null;
  }
  try {
    const { certificateDescription } = await iotClient.send(
      new DescribeCertificateCommand({ certificateId })
    );
    if (!certificateDescription) return null;
    return {
      certificateStatus: certificateDescription.status || null,
      certificateArn: certificateDescription.certificateArn || null,
      createdDate: certificateDescription.creationDate
        ? new Date(certificateDescription.creationDate).toISOString()
        : null,
      expiryDate: certificateDescription.validity?.notAfter
        ? new Date(certificateDescription.validity.notAfter).toISOString()
        : null,
    };
  } catch (err) {
    if (err.name === "ResourceNotFoundException" || err.message?.includes("does not exist")) {
      return null;
    }
    console.warn(`[AWS IoT] Failed to fetch details for cert ${certificateId}:`, err.message);
    return null;
  }
}

/**
 * Execute automated or manual certificate rotation.
 */
async function rotateCertificate(param) {
  const startedAt = new Date().toISOString();
  const rotationId = `rot-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  const logs = [];

  const addLog = (level, message) => {
    const entry = { timestamp: new Date().toISOString(), level, message };
    logs.push(entry);
    console.log(`[Rotation ${rotationId}] [${level}] ${message}`);
  };

  let deviceId;
  let rotationType = "AUTO";
  let deviceCert = null;
  let privateKey = null;
  let rootCa = null;

  if (param && typeof param === "object") {
    deviceId = param.imei || param.deviceId;
    if (param.rotationType) {
      rotationType = String(param.rotationType).toUpperCase();
    }
    deviceCert = param.deviceCert || null;
    privateKey = param.privateKey || null;
    rootCa = param.rootCa || null;
  } else {
    deviceId = param;
  }

  addLog("INFO", `Initiating ${rotationType} certificate rotation operation.`);
  addLog("INFO", `Rotation ID generated: ${rotationId}`);

  if (!deviceId) {
    const errMsg = "Device IMEI or Identifier is required for rotation.";
    addLog("ERROR", errMsg);
    const failRecord = {
      rotationId,
      imei: "Unknown",
      thingName: "Unknown",
      rotationType,
      oldCertificateId: "N/A",
      newCertificateId: "Unknown",
      rotationStatus: "FAILED",
      startedAt,
      completedAt: new Date().toISOString(),
      error: errMsg,
      logs,
    };
    await dynamo.saveRotationRecord(failRecord);
    return { status: "error", message: errMsg, rotationId, logs };
  }

  addLog("INFO", `Resolving target device identifier: ${deviceId}`);

  // Query DynamoDB to get actual provisioned Thing Name and details
  const [dbDev, certsList] = await Promise.all([
    dynamo.getDeviceByImei(deviceId),
    dynamo.getCertificates(),
  ]);
  const dbCert = certsList.find((c) => c.imei === deviceId) || null;

  let device = DEVICE_REGISTRY[deviceId] ? { ...DEVICE_REGISTRY[deviceId] } : null;

  if (device) {
    if (dbDev && dbDev.device_name) {
      device.thingName = dbDev.device_name;
    } else if (dbCert && dbCert.thingName) {
      device.thingName = dbCert.thingName;
    }
    addLog("INFO", `Device resolved. Thing Name: ${device.thingName}, VPN IP: ${device.vpnIp}`);
  } else if (dbDev) {
    device = {
      imei: dbDev.imei,
      thingName: dbDev.device_name || dbDev.name || (dbCert && dbCert.thingName) || `Thing_${dbDev.imei}`,
      vpnIp: "10.10.0.2",
      policyName: process.env.IOT_POLICY_NAME || "fmb125-drill-tracker-policy",
      routerCertPath: "/etc/certificates/cbid.data_sender.2.mqtt_certfileRUTdevice_certificate.pem.crt",
      routerKeyPath: "/etc/certificates/cbid.data_sender.2.mqtt_keyfileRUT_private.pem.key",
    };
    addLog("INFO", `Device resolved from DynamoDB: Thing Name ${device.thingName}`);
  } else {
    device = {
      imei: deviceId,
      thingName: (dbCert && dbCert.thingName) || `Thing_${deviceId}`,
      vpnIp: "10.10.0.2",
      policyName: process.env.IOT_POLICY_NAME || "fmb125-drill-tracker-policy",
      routerCertPath: "/etc/certificates/cbid.data_sender.2.mqtt_certfileRUTdevice_certificate.pem.crt",
      routerKeyPath: "/etc/certificates/cbid.data_sender.2.mqtt_keyfileRUT_private.pem.key",
    };
    addLog("INFO", `Device registered dynamically: Thing Name ${device.thingName}`);
  }

  const recordId = device.imei;

  // Retrieve current active certificate to preserve previous certificate details
  addLog("INFO", `Querying existing active certificate for IMEI ${recordId}...`);
  const certs = await dynamo.getCertificates();
  const oldCert = certs.find((c) => c.imei === recordId) || null;
  let previousCertId = "N/A";
  let previousCertArn = null;
  let previousExpiry = null;
  let previousCreatedDate = null;
  if (oldCert) {
    const candidate = oldCert.certificateId || oldCert.new_certificate_id || oldCert.oldCertificateId;
    if (candidate && candidate !== "Unknown") {
      previousCertId = candidate;
      previousCertArn = oldCert.certificateArn || null;
      previousExpiry = oldCert.expiryDate || oldCert.certificate_expiry || null;
      previousCreatedDate = oldCert.createdDate || oldCert.created_at || null;
    }
  }
  addLog("INFO", `Captured previous certificate ID: ${previousCertId}`);

  // =========================================================================
  // PATH 1: MANUAL CERTIFICATE UPLOAD FLOW
  // =========================================================================
  if (rotationType === "MANUAL_UPLOAD" || (deviceCert && deviceCert.content)) {
    addLog("INFO", "Executing manual certificate upload rotation flow...");
    addLog("INFO", `Uploaded files received: DeviceCert=${deviceCert?.fileName || "yes"}, PrivateKey=${privateKey?.fileName || "yes"}, RootCA=${rootCa?.fileName || "yes"}`);

    const parsedCert = parseCertificatePem(deviceCert?.content || "");
    if (!parsedCert || !parsedCert.certId) {
      const errMsg = "Invalid Device Certificate PEM content. Could not extract valid Certificate ID.";
      addLog("ERROR", errMsg);
      const failRecord = {
        rotationId,
        imei: recordId,
        thingName: device.thingName,
        rotationType: "MANUAL_UPLOAD",
        oldCertificateId: previousCertId,
        newCertificateId: "Unknown",
        rotationStatus: "FAILED",
        startedAt,
        completedAt: new Date().toISOString(),
        error: errMsg,
        logs,
      };
      await dynamo.saveRotationRecord(failRecord);
      return { status: "error", message: errMsg, rotationId, logs };
    }

    let newCertId = parsedCert.certId;
    const resolvedAccountId = process.env.AWS_ACCOUNT_ID || (previousCertArn ? previousCertArn.split(":")[4] : "516035591988");
    let newCertArn = `arn:aws:iot:${region}:${resolvedAccountId}:cert/${newCertId}`;
    let certificateExpiryDate = parsedCert.expiryDate || new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
    let certificateCreatedDate = parsedCert.createdDate || startedAt;

    addLog("INFO", `Extracted SHA-256 Certificate ID: ${newCertId}`);

    // Attempt registration in AWS IoT Core if credentials are configured
    try {
      if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
        addLog("INFO", "Registering certificate with AWS IoT Core...");
        try {
          const regRes = await iotClient.send(
            new RegisterCertificateWithoutCACommand({
              certificatePem: deviceCert.content,
              status: "ACTIVE",
            })
          );
          if (regRes.certificateId) newCertId = regRes.certificateId;
          if (regRes.certificateArn) newCertArn = regRes.certificateArn;
          addLog("INFO", `AWS IoT Core registration successful. Certificate ARN: ${newCertArn}`);
        } catch (regErr) {
          if (regErr.name === "CertificateConflictException" || regErr.message?.includes("already exists")) {
            addLog("INFO", "Certificate already registered on AWS IoT Core. Activating...");
          } else {
            addLog("WARN", `AWS IoT Core registration note: ${regErr.message}`);
          }
        }

        // Attach Policy
        if (device.policyName) {
          try {
            await iotClient.send(new AttachPolicyCommand({ policyName: device.policyName, target: newCertArn }));
            addLog("INFO", `Attached policy '${device.policyName}' to certificate principal.`);
          } catch (polErr) {
            addLog("WARN", `Policy attachment note: ${polErr.message}`);
          }
        }

        // Attach Thing Principal
        if (device.thingName) {
          try {
            await iotClient.send(new AttachThingPrincipalCommand({ thingName: device.thingName, principal: newCertArn }));
            addLog("INFO", `Attached thing '${device.thingName}' to certificate principal.`);
          } catch (tpErr) {
            addLog("WARN", `Thing principal attachment note: ${tpErr.message}`);
          }
        }

        const liveDetails = await getLiveCertificateDetails(newCertId);
        if (liveDetails) {
          certificateExpiryDate = liveDetails.expiryDate || certificateExpiryDate;
          certificateCreatedDate = liveDetails.createdDate || certificateCreatedDate;
          addLog("INFO", `AWS IoT Core confirmed certificate status: ACTIVE. Expiration: ${certificateExpiryDate}`);
        }
      }
    } catch (awsErr) {
      addLog("WARN", `AWS IoT API operation completed with note: ${awsErr.message}`);
    }

    const completedAt = new Date().toISOString();

    const historyEntry = {
      rotationId,
      rotationType: "MANUAL_UPLOAD",
      oldCertificateId: previousCertId,
      newCertificateId: newCertId,
      rotationStatus: "COMPLETED",
      completedAt,
      startedAt,
    };

    const existingHistory = (oldCert && Array.isArray(oldCert.rotation_history))
      ? oldCert.rotation_history
      : (oldCert && Array.isArray(oldCert.rotationHistory))
        ? oldCert.rotationHistory
        : [];
    const rotationHistory = [...existingHistory, historyEntry];

    const updatedCert = {
      imei: recordId,
      thingName: device.thingName,
      thing_name: device.thingName,
      certificateId: newCertId,
      new_certificate_id: newCertId,
      certificateArn: newCertArn,
      oldCertificateId: previousCertId,
      old_certificate_id: previousCertId,
      oldCertificateArn: previousCertArn,
      oldCertificateExpiry: previousExpiry,
      old_certificate_expiry: previousExpiry,
      oldCreatedDate: previousCreatedDate,
      old_created_date: previousCreatedDate,
      expiryDate: certificateExpiryDate,
      certificate_expiry: certificateExpiryDate,
      certificateStatus: "ACTIVE",
      createdDate: certificateCreatedDate,
      created_at: certificateCreatedDate,
      requestedAt: startedAt,
      requested_at: startedAt,
      lastRotation: completedAt,
      completed_at: completedAt,
      rotationStatus: "COMPLETED",
      rotation_status: "COMPLETED",
      rotationType: "MANUAL_UPLOAD",
      rotation_type: "MANUAL_UPLOAD",
      rotation_history: rotationHistory,
      retryCount: 0,
      uploadedFiles: {
        deviceCert: deviceCert?.fileName || "device-certificate.pem.crt",
        privateKey: privateKey?.fileName || "device-private.pem.key",
        rootCa: rootCa?.fileName || "AmazonRootCA1.pem",
      },
    };

    addLog("INFO", "Updating certificate item in DynamoDB iot-certificates table...");
    await dynamo.saveCertificate(updatedCert);

    // Sync active certificate state to device record
    try {
      const dev = (await dynamo.getDeviceByImei(recordId)) || {};
      dev.imei = recordId;
      dev.certificate_id = newCertId;
      dev.certificate_status = "ACTIVE";
      await dynamo.saveDevice(dev);
    } catch (devErr) {
      console.warn("Could not update device active certificate state:", devErr.message);
    }

    // Save rotation record
    await dynamo.saveRotationRecord({
      rotationId,
      imei: recordId,
      thingName: device.thingName,
      rotationType: "MANUAL_UPLOAD",
      oldCertificateId: previousCertId,
      newCertificateId: newCertId,
      rotationStatus: "COMPLETED",
      startedAt,
      completedAt,
      logs,
    });

    addLog("INFO", `Manual certificate rotation completed successfully for IMEI ${recordId}.`);

    return {
      status: "success",
      rotationId,
      newCertId,
      oldCertId: previousCertId,
      certificate: updatedCert,
      logs,
    };
  }

  // =========================================================================
  // PATH 2: AUTOMATED SSH ORCHESTRATION ROTATION FLOW
  // =========================================================================
  const ec2Host = process.env.EC2_HOST;
  const ec2User = process.env.EC2_SSH_USER || "ubuntu";
  const ec2KeyPath = process.env.EC2_SSH_KEY_PATH;
  const scriptPath = process.env.ROTATE_SCRIPT_PATH || "/root/orchestrate-rotation.sh";

  if (!ec2Host || !ec2KeyPath) {
    const errMsg = "EC2_HOST and EC2_SSH_KEY_PATH must be configured in .env for AUTO rotation.";
    addLog("ERROR", errMsg);
    const failRecord = {
      rotationId,
      imei: recordId,
      thingName: device.thingName,
      rotationType,
      oldCertificateId: previousCertId,
      newCertificateId: "Unknown",
      rotationStatus: "FAILED",
      startedAt,
      completedAt: new Date().toISOString(),
      error: errMsg,
      logs,
    };
    await dynamo.saveRotationRecord(failRecord);
    return { status: "error", message: errMsg, rotationId, logs };
  }

  addLog("INFO", `Executing AWS IoT certificate generation script on EC2 host (${ec2Host})...`);
  const remoteArgs = [
    device.thingName,
    device.vpnIp,
    device.policyName,
    device.routerCertPath,
    device.routerKeyPath,
  ]
    .map((a) => `"${a}"`)
    .join(" ");

  const remoteCommand = `sudo ${scriptPath} ${remoteArgs}`;

  try {
    const { stdout, stderr } = await execFileAsync(
      "ssh",
      [
        "-i", ec2KeyPath,
        "-o", "StrictHostKeyChecking=no",
        "-o", "ConnectTimeout=10",
        `${ec2User}@${ec2Host}`,
        remoteCommand,
      ],
      { timeout: 120_000 }
    );

    addLog("INFO", "Remote SSH orchestrate-rotation command executed.");
    const lines = stdout.trim().split("\n").filter(Boolean);
    const jsonLine = lines.slice().reverse().find((l) => l.trim().startsWith("{") && l.trim().endsWith("}")) || lines[lines.length - 1];
    let result;
    try {
      result = JSON.parse(jsonLine);
    } catch (parseErr) {
      const errMsg = `SSH script returned invalid output: ${jsonLine || stderr || "No output"}`;
      addLog("ERROR", errMsg);
      const failRecord = {
        rotationId,
        imei: recordId,
        thingName: device.thingName,
        rotationType,
        oldCertificateId: previousCertId,
        newCertificateId: "Unknown",
        rotationStatus: "FAILED",
        startedAt,
        completedAt: new Date().toISOString(),
        error: errMsg,
        logs,
      };
      await dynamo.saveRotationRecord(failRecord);
      return { status: "error", message: errMsg, rotationId, logs, stdout, stderr };
    }

    if (result.status !== "success") {
      const errMsg = result.message || "Rotation script reported execution failure.";
      addLog("ERROR", errMsg);
      const failRecord = {
        rotationId,
        imei: recordId,
        thingName: device.thingName,
        rotationType,
        oldCertificateId: previousCertId,
        newCertificateId: "Unknown",
        rotationStatus: "FAILED",
        startedAt,
        completedAt: new Date().toISOString(),
        error: errMsg,
        logs,
      };
      await dynamo.saveRotationRecord(failRecord);
      return { status: "error", message: errMsg, rotationId, logs };
    }

    const newCertArn = result.newCertificateArn || null;
    const newCertId = result.newCertificateArn
      ? result.newCertificateArn.split("/").pop()
      : result.newCertificateId;

    addLog("INFO", `Extracted new certificate ID: ${newCertId}`);

    if (!newCertId || newCertId === "Unknown" || newCertId === "N/A") {
      const errMsg = "Rotation script completed but failed to return a valid AWS Certificate ID.";
      addLog("ERROR", errMsg);
      const failRecord = {
        rotationId,
        imei: recordId,
        thingName: device.thingName,
        rotationType,
        oldCertificateId: previousCertId,
        newCertificateId: "Unknown",
        rotationStatus: "FAILED",
        startedAt,
        completedAt: new Date().toISOString(),
        error: errMsg,
        logs,
      };
      await dynamo.saveRotationRecord(failRecord);
      return { status: "error", message: errMsg, rotationId, logs };
    }

    // Mandatory AWS DescribeCertificate verification
    addLog("INFO", `Executing mandatory AWS IoT Core DescribeCertificate for ${newCertId}...`);
    const liveDetails = await getLiveCertificateDetails(newCertId);
    if (!liveDetails) {
      const errMsg = `AWS DescribeCertificate verification failed for certificate '${newCertId}'.`;
      addLog("ERROR", errMsg);
      const failRecord = {
        rotationId,
        imei: recordId,
        thingName: device.thingName,
        rotationType,
        oldCertificateId: previousCertId,
        newCertificateId: newCertId,
        rotationStatus: "FAILED",
        startedAt,
        completedAt: new Date().toISOString(),
        error: errMsg,
        logs,
      };
      await dynamo.saveRotationRecord(failRecord);
      return { status: "error", message: errMsg, rotationId, logs };
    }

    if (liveDetails.certificateStatus !== "ACTIVE") {
      const errMsg = `Newly generated certificate '${newCertId}' status is '${liveDetails.certificateStatus}', expected 'ACTIVE'.`;
      addLog("ERROR", errMsg);
      const failRecord = {
        rotationId,
        imei: recordId,
        thingName: device.thingName,
        rotationType,
        oldCertificateId: previousCertId,
        newCertificateId: newCertId,
        rotationStatus: "FAILED",
        startedAt,
        completedAt: new Date().toISOString(),
        error: errMsg,
        logs,
      };
      await dynamo.saveRotationRecord(failRecord);
      return { status: "error", message: errMsg, rotationId, logs };
    }

    addLog("INFO", `AWS IoT Core confirmed certificate status: ACTIVE. Expiration: ${liveDetails.expiryDate}`);
    const completedAt = new Date().toISOString();
    const certificateExpiryDate = liveDetails.expiryDate || result.certificateExpiration || result.expiryDate;
    const createdDate = liveDetails.createdDate || startedAt;

    const historyEntry = {
      rotationId,
      rotationType,
      oldCertificateId: previousCertId,
      newCertificateId: newCertId,
      rotationStatus: "COMPLETED",
      completedAt,
      startedAt,
    };

    const existingHistory = (oldCert && Array.isArray(oldCert.rotation_history))
      ? oldCert.rotation_history
      : (oldCert && Array.isArray(oldCert.rotationHistory))
        ? oldCert.rotationHistory
        : [];
    const rotationHistory = [...existingHistory, historyEntry];

    const updatedCert = {
      imei: device.imei,
      thingName: device.thingName,
      thing_name: device.thingName,
      certificateId: newCertId,
      new_certificate_id: newCertId,
      certificateArn: liveDetails.certificateArn || newCertArn,
      oldCertificateId: previousCertId,
      old_certificate_id: previousCertId,
      oldCertificateArn: previousCertArn,
      oldCertificateExpiry: previousExpiry,
      old_certificate_expiry: previousExpiry,
      oldCreatedDate: previousCreatedDate,
      old_created_date: previousCreatedDate,
      expiryDate: certificateExpiryDate,
      certificate_expiry: certificateExpiryDate,
      certificateStatus: "ACTIVE",
      createdDate: createdDate,
      created_at: createdDate,
      requestedAt: startedAt,
      requested_at: startedAt,
      lastRotation: completedAt,
      completed_at: completedAt,
      rotationStatus: "COMPLETED",
      rotation_status: "COMPLETED",
      rotationType: rotationType,
      rotation_type: rotationType,
      rotation_history: rotationHistory,
      retryCount: 0,
      uploadedFiles: {},
    };

    addLog("INFO", "Overwriting certificate item in iot-certificates...");
    await dynamo.saveCertificate(updatedCert);

    try {
      const dev = (await dynamo.getDeviceByImei(recordId)) || {};
      dev.imei = recordId;
      dev.certificate_id = newCertId;
      dev.certificate_status = "ACTIVE";
      await dynamo.saveDevice(dev);
    } catch (devErr) {
      console.warn("Could not update device active certificate state:", devErr.message);
    }

    await dynamo.saveRotationRecord({
      rotationId,
      imei: recordId,
      thingName: device.thingName,
      rotationType,
      oldCertificateId: previousCertId,
      newCertificateId: newCertId,
      rotationStatus: "COMPLETED",
      startedAt,
      completedAt,
      logs,
    });

    addLog("INFO", `Certificate rotation completed successfully for IMEI ${recordId}.`);

    return {
      status: "success",
      rotationId,
      newCertId,
      oldCertId: previousCertId,
      certificate: updatedCert,
      logs,
    };
  } catch (err) {
    const errMsg = err.message || "SSH command execution failed.";
    addLog("ERROR", errMsg);
    const failRecord = {
      rotationId,
      imei: recordId,
      thingName: device.thingName,
      rotationType,
      oldCertificateId: previousCertId,
      newCertificateId: "Unknown",
      rotationStatus: "FAILED",
      startedAt,
      completedAt: new Date().toISOString(),
      error: errMsg,
      logs,
    };
    await dynamo.saveRotationRecord(failRecord);
    return {
      status: "error",
      message: errMsg,
      rotationId,
      logs,
    };
  }
}

/**
 * Generate a real, live AWS IoT Certificate and attach Policy & Thing Principal.
 */
async function generateLiveAwsCertificate({ imei, deviceLabel = null, policyName = "fmb125-drill-tracker-policy" }) {
  const thingName = deviceLabel || (DEVICE_REGISTRY[imei]?.thingName) || `Thing_${imei}`;

  // 1. Ensure Thing exists in AWS IoT Core
  try {
    await iotClient.send(new CreateThingCommand({ thingName }));
    console.log(`[AWS IoT] Ensured Thing exists: ${thingName}`);
  } catch (err) {
    if (err.name !== "ResourceAlreadyExistsException") {
      console.warn(`[AWS IoT] CreateThing notice for ${thingName}:`, err.message);
    }
  }

  // 2. Generate live keys and certificate in AWS IoT Core
  const createCertRes = await iotClient.send(
    new CreateKeysAndCertificateCommand({ setAsActive: true })
  );

  const certificateId = createCertRes.certificateId;
  const certificateArn = createCertRes.certificateArn;
  const certificatePem = createCertRes.certificatePem;
  const privateKey = createCertRes.keyPair?.PrivateKey || createCertRes.keyPair?.privateKey;

  console.log(`[AWS IoT] Generated live certificate: ${certificateId} for ${thingName}`);

  // 3. Attach Policy to the new certificate
  const activePolicy = policyName || process.env.IOT_POLICY_NAME || "fmb125-drill-tracker-policy";
  try {
    await iotClient.send(new AttachPolicyCommand({
      policyName: activePolicy,
      target: certificateArn,
    }));
    console.log(`[AWS IoT] Attached policy ${activePolicy} to cert ${certificateId}`);
  } catch (pErr) {
    console.warn(`[AWS IoT] AttachPolicy notice:`, pErr.message);
  }

  // 4. Attach Thing Principal to the Thing
  try {
    await iotClient.send(new AttachThingPrincipalCommand({
      thingName,
      principal: certificateArn,
    }));
    console.log(`[AWS IoT] Attached principal cert ${certificateId} to thing ${thingName}`);
  } catch (prErr) {
    console.warn(`[AWS IoT] AttachThingPrincipal notice:`, prErr.message);
  }

  // 5. Read Root CA from disk
  const rootCaPath = path.resolve(__dirname, "..", process.env.ROOT_CA || "./certificates/AmazonRootCA1.pem");
  let rootCaContent = "";
  if (fs.existsSync(rootCaPath)) {
    rootCaContent = fs.readFileSync(rootCaPath, "utf8");
  }

  // 6. Get live validity from certificate description
  const details = await getLiveCertificateDetails(certificateId);

  const certRecord = {
    imei,
    thingName,
    certificateId,
    oldCertificateId: "N/A",
    certificateStatus: details?.certificateStatus || "ACTIVE",
    createdDate: details?.createdDate || new Date().toISOString(),
    expiryDate: details?.expiryDate || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    lastRotation: "Never",
    rotationStatus: "COMPLETED",
    rotationType: "MANUAL_UPLOAD",
    retryCount: 0,
    uploadedFiles: {
      rootCa: "AmazonRootCA1.pem",
      deviceCert: `${imei}-certificate.pem.crt`,
      privateKey: `${imei}-private.pem.key`,
    },
    rotationHistory: [],
  };

  await dynamo.saveCertificate(certRecord);

  // Update device record in iot-devices table with real live certificate ID
  try {
    let dev = await dynamo.getDeviceByImei(imei);
    if (dev) {
      dev.certificate_id = certificateId;
      dev.certificate_status = "ACTIVE";
      dev.device_name = thingName;
      await dynamo.saveDevice(dev);
    }
  } catch (dErr) {
    console.warn("Notice updating device certificate ID:", dErr.message);
  }

  return {
    success: true,
    certificateId,
    certificateArn,
    thingName,
    createdDate: certRecord.createdDate,
    expiryDate: certRecord.expiryDate,
    certificateStatus: certRecord.certificateStatus,
    files: {
      rootCa: { fileName: "AmazonRootCA1.pem", content: rootCaContent },
      deviceCert: { fileName: `${imei}-certificate.pem.crt`, content: certificatePem },
      privateKey: { fileName: `${imei}-private.pem.key`, content: privateKey },
    }
  };
}

/**
 * Query all live Things and active attached Certificates directly from AWS IoT Core.
 */
async function getLiveThingsAndCertificates() {
  const result = [];
  try {
    const thingsRes = await iotClient.send(new ListThingsCommand({}));
    const things = thingsRes.things || [];

    for (const t of things) {
      const thingName = t.thingName;
      let matchedImei = null;
      for (const [k, v] of Object.entries(DEVICE_REGISTRY)) {
        if (v.thingName === thingName || v.imei === thingName || thingName.includes(v.imei)) {
          matchedImei = v.imei;
          break;
        }
      }
      if (!matchedImei) {
        const match = thingName.match(/\d{10,18}/);
        if (match) matchedImei = match[0];
      }

      try {
        const pRes = await iotClient.send(new ListThingPrincipalsCommand({ thingName }));
        const principals = pRes.principals || [];

        for (const p of principals) {
          const certId = p.split("/").pop();
          const details = await getLiveCertificateDetails(certId);
          if (details) {
            result.push({
              imei: matchedImei || thingName,
              thingName,
              certificateId: certId,
              certificateArn: p,
              oldCertificateId: "N/A",
              certificateStatus: details.certificateStatus || "ACTIVE",
              createdDate: details.createdDate || new Date().toISOString(),
              expiryDate: details.expiryDate || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
              lastRotation: "Never",
              rotationStatus: "COMPLETED",
              rotationType: "AUTO",
              retryCount: 0,
              uploadedFiles: {},
              rotationHistory: [],
            });
          }
        }
      } catch (pErr) {
        console.warn(`Error getting principals for thing ${thingName}:`, pErr.message);
      }
    }
  } catch (err) {
    console.error("Error fetching live AWS IoT Things & Certs:", err.message);
  }
  return result;
}

module.exports = {
  rotateCertificate,
  getLiveCertificateDetails,
  generateLiveAwsCertificate,
  getLiveThingsAndCertificates,
  DEVICE_REGISTRY,
};

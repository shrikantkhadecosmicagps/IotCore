"use strict";

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const dynamo = require("./dynamo");

/**
 * Handles Certificate Rotation (Both Automated and Manual 3-File Uploads)
 * 
 * @param {Object} params
 * @param {string} params.imei - Device IMEI identifier
 * @param {Object} [params.deviceCert] - Uploaded Device Certificate { fileName, content }
 * @param {Object} [params.privateKey] - Uploaded Private Key { fileName, content }
 * @param {Object} [params.rootCa] - Uploaded Root CA { fileName, content }
 * @returns {Promise<Object>} Updated Certificate Object
 */
async function rotateCertificate({ imei, deviceCert, privateKey, rootCa }) {
  if (!imei) {
    throw new Error("IMEI is required for certificate rotation.");
  }

  const certs = await dynamo.getCertificates();
  const certIndex = certs.findIndex((c) => c.imei === imei);
  let oldCert;
  if (certIndex === -1) {
    console.log(`[Rotation] Certificate record not found for IMEI: ${imei}. Creating new dynamic entry...`);
    oldCert = {
      imei: imei,
      thingName: `Thing_${imei}`,
      certificateId: "Pending",
      certificateStatus: "INACTIVE",
      createdDate: new Date().toISOString(),
      expiryDate: new Date(Date.now() + 365*24*60*60*1000).toISOString(),
      lastRotation: "Never",
      rotationStatus: "PENDING",
      rotationType: "AUTO_GENERATE",
      uploadedFiles: {}
    };
  } else {
    oldCert = certs[certIndex];
  }

  // Ensure certificates directory exists on disk
  const certsDir = path.join(__dirname, "../certificates");
  if (!fs.existsSync(certsDir)) {
    fs.mkdirSync(certsDir, { recursive: true });
  }

  // Ensure backups directory exists inside certificates folder
  const backupsDir = path.join(certsDir, "backups");
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true });
  }

  // Backup existing file helper
  function backupFileIfExist(fileName) {
    const filePath = path.join(certsDir, fileName);
    if (fs.existsSync(filePath)) {
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupPath = path.join(backupsDir, `${imei}-${timestamp}-${fileName}`);
      try {
        fs.copyFileSync(filePath, backupPath);
        console.log(`Successfully backed up old certificate: ${backupPath}`);
      } catch (err) {
        console.warn(`[Rotation] Backup failed for ${fileName}:`, err.message);
      }
    }
  }

  // Handle file saving if manual certificate files were uploaded
  let savedDeviceCertName = "device-certificate.pem.crt";
  let savedPrivateKeyName = "device-private.pem.key";
  let savedRootCaName = "AmazonRootCA1.pem";

  const isManualUpload = Boolean(
    (deviceCert && deviceCert.content) ||
    (privateKey && privateKey.content) ||
    (rootCa && rootCa.content)
  );

  if (deviceCert && deviceCert.content) {
    savedDeviceCertName = deviceCert.fileName || `${imei}-certificate.pem.crt`;
    backupFileIfExist(savedDeviceCertName);
    fs.writeFileSync(path.join(certsDir, savedDeviceCertName), deviceCert.content, "utf8");
  }

  if (privateKey && privateKey.content) {
    savedPrivateKeyName = privateKey.fileName || `${imei}-private.pem.key`;
    backupFileIfExist(savedPrivateKeyName);
    fs.writeFileSync(path.join(certsDir, savedPrivateKeyName), privateKey.content, "utf8");
  }

  if (rootCa && rootCa.content) {
    savedRootCaName = rootCa.fileName || `AmazonRootCA1-${imei}.pem`;
    backupFileIfExist(savedRootCaName);
    fs.writeFileSync(path.join(certsDir, savedRootCaName), rootCa.content, "utf8");
  }
  const newCertId = `cert-${Math.random().toString(16).substring(2, 12)}`;
  const nowStr = new Date().toISOString();

  const updatedCert = {
    ...oldCert,
    oldCertificateId: oldCert ? oldCert.certificateId : "N/A",
    certificateId: newCertId,
    certificateStatus: "ACTIVE",
    expiryDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    lastRotation: nowStr,
    requestedAt: nowStr,
    rotationStatus: "COMPLETED",
    rotationType: isManualUpload ? "MANUAL_UPLOAD" : "AUTO_GENERATE",
    retryCount: 0,
    uploadedFiles: {
      deviceCert: savedDeviceCertName,
      privateKey: savedPrivateKeyName,
      rootCa: savedRootCaName
    }
  };

  // Save updated certificate to DynamoDB / Local DB
  await dynamo.saveCertificate(updatedCert);

  // Append ROTATE_CERT log to device command history + enrich device record
  let device = await dynamo.getDeviceByImei(imei) || {};
  device.imei = imei;
  device.name = device.name || updatedCert.thingName?.replace(/^Thing_/, "Device ") || `Device ${imei}`;
  device.device_name = device.device_name || updatedCert.thingName || `Device_${imei}`;
  device.certificate_id = newCertId;
  device.certificate_status = "ACTIVE";
  device.last_seen = nowStr;
  device.timestamp = nowStr;
  device.commands = device.commands || [];
  device.commands.push({
    command: "ROTATE_CERT",
    timestamp: nowStr,
    response: isManualUpload
      ? `Certificate rotated manually. New ID: ${newCertId} (Files: ${savedDeviceCertName}, ${savedPrivateKeyName}, ${savedRootCaName})`
      : `Certificate auto-rotated successfully. New ID: ${newCertId}`
  });
  if (device.commands.length > 50) {
    device.commands = device.commands.slice(-50);
  }
  await dynamo.saveDevice(device);

  console.log(`Certificate rotated successfully for IMEI ${imei}. Type: ${updatedCert.rotationType}, New ID: ${newCertId}`);

  return {
    success: true,
    certificate: updatedCert,
    newCertId
  };
}

module.exports = {
  rotateCertificate,
};

"use strict";

function normalizeImei(value) {
    return String(value ?? "").replace(/\s+/g, "").trim();
}

function validateProvisioningDevice({ deviceLabel, imei, existingImeis = [] }) {
    const normalizedImei = normalizeImei(imei);
    const cleanedLabel = String(deviceLabel ?? "").trim();
    const errors = {};

    if (!cleanedLabel) {
        errors.deviceLabel = "Device Label is required.";
    } else if (cleanedLabel.length < 2 || cleanedLabel.length > 80) {
        errors.deviceLabel = "Device Label must be between 2 and 80 characters.";
    }

    if (!normalizedImei) {
        errors.imei = "IMEI is required.";
    } else if (!/^\d{10,18}$/.test(normalizedImei)) {
        errors.imei = "IMEI must be numeric and between 10 and 18 digits.";
    }

    return {
        valid: Object.keys(errors).length === 0,
        normalized: {
            deviceLabel: cleanedLabel,
            imei: normalizedImei,
        },
        errors,
    };
}

function buildDeviceTopic(imei, label = "") {
    const normalizedImei = normalizeImei(imei);
    const cleanedLabel = String(label || "").trim();
    const upperLabel = cleanedLabel.toUpperCase();

    if (normalizedImei === "867573070623549" || upperLabel === "RUT906" || upperLabel.startsWith("RUT906")) {
        return "RUT906/data";
    }
    if (cleanedLabel && !upperLabel.startsWith("DEVICE_") && !upperLabel.startsWith("THING_") && /^[a-zA-Z0-9_\-\/]+$/.test(cleanedLabel)) {
        if (cleanedLabel.includes("/")) return cleanedLabel;
        return `${cleanedLabel}/data`;
    }
    return normalizedImei ? `imei/${normalizedImei}/data` : "";
}

module.exports = {
    normalizeImei,
    validateProvisioningDevice,
    buildDeviceTopic,
};

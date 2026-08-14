"use strict";

function normalizeQoS(value, fallback = 0) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2) {
    throw new Error(`Invalid MQTT QoS value "${value}". Expected 0, 1, or 2.`);
  }

  return parsed;
}

function getMqttQoSLevel(envKey = "MQTT_QOS_LEVEL", fallback = 0) {
  return normalizeQoS(process.env[envKey], fallback);
}

function getMqttQoSOptions(envKey = "MQTT_QOS_LEVEL", fallback = 0) {
  return { qos: getMqttQoSLevel(envKey, fallback) };
}

module.exports = {
  normalizeQoS,
  getMqttQoSLevel,
  getMqttQoSOptions,
};

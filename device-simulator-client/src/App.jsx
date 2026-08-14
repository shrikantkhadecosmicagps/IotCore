import React, { useState, useEffect, useRef } from "react";
import mqtt from "mqtt";
import "./App.css";

const API_BASE = "http://localhost:5001/api";
const DEFAULT_MQTT_WS = "ws://127.0.0.1:9001";

export default function App() {
  // ---- Authentication State ----
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem("iot_demo_user");
    return saved ? JSON.parse(saved) : null;
  });
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");

  // ---- Navigation & Context Filter State ----
  const [activeTab, setActiveTab] = useState("dashboard"); // dashboard, mqtt, telemetry, certificates, detail, provisioning
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedImeiFilter, setSelectedImeiFilter] = useState(null);
  const [showSearchDropdown, setShowSearchDropdown] = useState(false);

  // ---- Loaded Data State ----
  const [devices, setDevices] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [telemetryLogs, setTelemetryLogs] = useState([]);
  const [selectedDeviceDetail, setSelectedDeviceDetail] = useState(null);
  const [selectedCertRow, setSelectedCertRow] = useState(null);

  // ---- Certificate Rotation Modal State ----
  const [showRotateCertModal, setShowRotateCertModal] = useState(false);
  const [rotateDeviceCertFile, setRotateDeviceCertFile] = useState(null);
  const [rotatePrivateKeyFile, setRotatePrivateKeyFile] = useState(null);
  const [rotateRootCaFile, setRotateRootCaFile] = useState(null);
  const [rotateSubmitting, setRotateSubmitting] = useState(false);
  const [rotateError, setRotateError] = useState("");

  // ---- MQTT Test Client State ----
  const [mqttEndpoint, setMqttEndpoint] = useState(DEFAULT_MQTT_WS);
  const [mqttClientId, setMqttClientId] = useState(() => "client-" + Math.random().toString(16).substring(2, 8));
  const [mqttConnected, setMqttConnected] = useState(false);
  const [pubTopic, setPubTopic] = useState("");
  const [pubPayload, setPubPayload] = useState("");
  const [pubQos, setPubQos] = useState(1);
  const [pubFeedback, setPubFeedback] = useState(null);
  const [subTopic, setSubTopic] = useState("imei/+/data");
  const [subscribedTopics, setSubscribedTopics] = useState(["imei/+/data"]);
  const [mqttStreamLogs, setMqttStreamLogs] = useState([]);
  const [showConnDetails, setShowConnDetails] = useState(false);
  const [mqttTab, setMqttTab] = useState("subscribe"); // subscribe, publish
  const [selectedMqttLogTopic, setSelectedMqttLogTopic] = useState(null);
  const [showAdditionalConfig, setShowAdditionalConfig] = useState(false);

  // AWS IoT Core Test Client Enhancements State
  const [mqttIsPaused, setMqttIsPaused] = useState(false);
  const mqttIsPausedRef = useRef(false);
  const [payloadDisplayFormat, setPayloadDisplayFormat] = useState("json"); // "json", "text", "hex", "base64"
  const [mqttSearchQuery, setMqttSearchQuery] = useState("");
  const [activeSubscriptionFilter, setActiveSubscriptionFilter] = useState(null);

  // ---- Command Console State ----
  const [consoleOutput, setConsoleOutput] = useState("");
  const [pendingCommand, setPendingCommand] = useState(false);
  const [terminalInputText, setTerminalInputText] = useState("");

  // ---- Payload Decode Modal State ----
  const [decodeModalData, setDecodeModalData] = useState(null); // { raw, decoded }

  // ---- Device Provisioning Wizard State ----
  const [provisionForm, setProvisionForm] = useState({ deviceLabel: "", imei: "" });
  const [provisionError, setProvisionError] = useState({});
  const [provisioningDevice, setProvisioningDevice] = useState(null);
  const [provisioningLoading, setProvisioningLoading] = useState(false);
  const [provisioningReady, setProvisioningReady] = useState(false);
  const [certificateState, setCertificateState] = useState({
    rootCa: { generated: false, downloaded: false },
    deviceCert: { generated: false, downloaded: false },
    privateKey: { generated: false, downloaded: false },
  });
  const [certUploadConfirmed, setCertUploadConfirmed] = useState(false);
  const [provisioningStep, setProvisioningStep] = useState(1);
  const [provisioningStatus, setProvisioningStatus] = useState("idle");
  const [mqttTestStatus, setMqttTestStatus] = useState("not-connected");
  const [mqttTestLogs, setMqttTestLogs] = useState([]);
  const [mqttTestTopic, setMqttTestTopic] = useState("");

  // Refs
  const mqttClientRef = useRef(null);
  const searchContainerRef = useRef(null);

  // ---- Load Data from REST API ----
  const fetchDevices = async () => {
    try {
      const res = await fetch(`${API_BASE}/devices`);
      if (res.ok) {
        const data = await res.json();
        setDevices(data);
      }
    } catch (err) {
      console.error("Error fetching devices:", err);
    }
  };

  const fetchCertificates = async () => {
    try {
      const res = await fetch(`${API_BASE}/certificates`);
      if (res.ok) {
        const data = await res.json();
        setCertificates(data);
      }
    } catch (err) {
      console.error("Error fetching certificates:", err);
    }
  };

  const fetchTelemetry = async () => {
    try {
      const res = await fetch(`${API_BASE}/telemetry`);
      if (res.ok) {
        const data = await res.json();
        setTelemetryLogs(data);
      }
    } catch (err) {
      console.error("Error fetching telemetry:", err);
    }
  };

  const fetchDeviceDetail = async (imei) => {
    try {
      const res = await fetch(`${API_BASE}/devices/${imei}`);
      if (res.ok) {
        const data = await res.json();
        setSelectedDeviceDetail(data);
      }
    } catch (err) {
      console.error("Error fetching device detail:", err);
    }
  };

  const safeJsonParse = (payload) => {
    try {
      return JSON.parse(payload);
    } catch {
      return null;
    }
  };

  const buildProvisioningState = (device) => {
    if (!device || !device.provisioning) {
      return {
        currentStep: 1,
        completedSteps: [],
        steps: {
          1: { name: "Add New Device", status: "current", valid: true },
          2: { name: "Generate MQTT Certificate", status: "pending", valid: false },
          3: { name: "Test Device Connection", status: "locked", valid: false },
        },
      };
    }

    const steps = {
      1: { name: "Add New Device", status: device.provisioning.completedSteps?.includes(1) ? "completed" : "current", valid: true },
      2: { name: "Generate MQTT Certificate", status: device.provisioning.completedSteps?.includes(2) ? "completed" : (device.provisioning.completedSteps?.includes(1) ? "current" : "pending"), valid: !!device.provisioning.certUploaded },
      3: { name: "Test Device Connection", status: device.provisioning.completedSteps?.includes(3) ? "completed" : (device.provisioning.certUploadConfirmed ? "current" : "locked"), valid: !!device.provisioning.certUploadConfirmed },
    };

    const completedSteps = device.provisioning.completedSteps || [];
    if (completedSteps.includes(1) && !completedSteps.includes(2) && device.provisioning.certUploaded) {
      completedSteps.push(2);
    }

    return { currentStep: device.provisioning.currentStep || 1, completedSteps, steps };
  };

  // Compute current provisioning state from the provisioning device
  const currentProvisioningState = buildProvisioningState(provisioningDevice);
  
  // Validation: Step 1 is valid when both label and IMEI are present and properly formatted
  const isStepOneValid = provisionForm.deviceLabel.trim().length >= 2 && /^\d{10,18}$/.test(provisionForm.imei.trim());

  // Initial load
  useEffect(() => {
    if (user) {
      fetchDevices();
      fetchCertificates();
      fetchTelemetry();
    }
  }, [user]);

  // Periodic polling for sync across devices, certs, and telemetry
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => {
      fetchDevices();
      fetchCertificates();
      fetchTelemetry();
    }, 3000);
    return () => clearInterval(interval);
  }, [user]);

  // Click outside search container close dropdown
  useEffect(() => {
    function handleClickOutside(event) {
      if (searchContainerRef.current && !searchContainerRef.current.contains(event.target)) {
        setShowSearchDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Reset terminal console output on selection change
  useEffect(() => {
    setConsoleOutput("");
  }, [selectedDeviceDetail?.imei]);

  // Keep mqttIsPausedRef in sync with state
  useEffect(() => {
    mqttIsPausedRef.current = mqttIsPaused;
  }, [mqttIsPaused]);

  // Topic wildcard matching function (AWS IoT Core standard)
  const matchMqttTopic = (filter, topic) => {
    if (!filter || !topic) return false;
    const f = filter.trim().toLowerCase();
    const t = topic.trim().toLowerCase();
    if (f === "#" || f === "*") return true;
    if (f === t) return true;

    // Bare IMEI match heuristic: "353742370125007" matches "imei/353742370125007/data" or "imei/353742370125007/responses/GET_INFO"
    if (/^\d{10,18}$/.test(f) && t.includes(f)) return true;

    const escapeRegex = (str) => str.replace(/([.*+?^=!:${}()|\[\]\/\\])/g, "\\$1");
    const pattern = "^" + f
      .split("/")
      .map((part) => {
        if (part === "+") return "[^/]+";
        if (part === "#") return ".*";
        return escapeRegex(part);
      })
      .join("/") + "$";

    try {
      return new RegExp(pattern).test(t);
    } catch (e) {
      return t.includes(f);
    }
  };

  // Helper to format payload based on active format mode
  const formatMqttPayload = (rawPayload, format) => {
    if (!rawPayload) return "";
    if (format === "text") return rawPayload;
    if (format === "hex") {
      return rawPayload.split("").map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join(" ");
    }
    if (format === "base64") {
      try {
        return btoa(rawPayload);
      } catch (e) {
        return rawPayload;
      }
    }
    // Default: json pretty print
    try {
      const parsed = JSON.parse(rawPayload);
      return JSON.stringify(parsed, null, 2);
    } catch (e) {
      return rawPayload;
    }
  };

  // ---- MQTT Setup & Lifecycle ----
  const connectMqtt = () => {
    if (mqttClientRef.current) {
      mqttClientRef.current.end();
    }

    const client = mqtt.connect(mqttEndpoint, {
      clientId: mqttClientId,
      clean: true,
      reconnectPeriod: 4000,
      connectTimeout: 10000,
    });

    client.on("connect", () => {
      setMqttConnected(true);
      console.log("MQTT Client Connected to:", mqttEndpoint);
      // Resubscribe to user-subscribed topics upon connection
      const topicsToSub = [...subscribedTopics];
      if (topicsToSub.length > 0) {
        client.subscribe(topicsToSub, { qos: 1 });
      }
    });

    client.on("message", (topic, payload) => {
      const messageText = payload.toString("utf8");

      // Store in stream logs if not paused and topic matches user subscriptions
      if (!mqttIsPausedRef.current) {
        setMqttStreamLogs((prev) => [
          {
            id: Date.now() + Math.random(),
            topic,
            payload: messageText,
            timestamp: new Date().toLocaleTimeString()
          },
          ...prev.slice(0, 99)
        ]);
      }

      const topicParts = topic.split("/");
      try {
        const parsed = JSON.parse(messageText);
        if (parsed && (parsed.reported || parsed.deviceId || parsed.state || topicParts.includes("data") || topicParts.includes("telemetry"))) {
          const decoded = decodeTeltonikaTelemetry(parsed, topic);
          setTelemetryLogs((prev) => {
            const exists = prev.some(l => l.deviceId === decoded.deviceId && l.timestamp === decoded.timestamp);
            return exists ? prev : [decoded, ...prev.slice(0, 199)];
          });
          fetchDevices();
        }
      } catch (err) {
        // Non-JSON message, skip telemetry decoding
      }

      const isResponse = (topicParts.length >= 4 && topicParts[2] === "responses") ||
        (topicParts.length >= 4 && topicParts[2] === "response") ||
        (topicParts.length === 3 && topicParts[1] === "response") ||
        (topicParts.length === 3 && topicParts[1] === "responses");

      if (isResponse) {
        let imei = "";
        let cmd = "";
        if (topicParts[0] === "imei") {
          imei = topicParts[1];
          cmd = topicParts.slice(3).join("/");
        } else {
          imei = topicParts[0];
          cmd = topicParts.slice(2).join("/");
        }

        setConsoleOutput((prev) => `${prev}\n[${new Date().toLocaleTimeString()}] ${cmd} RESPONSE:\n${messageText}\n`);
        setPendingCommand(false);
        if (selectedDeviceDetail && selectedDeviceDetail.imei === imei) {
          fetchDeviceDetail(imei);
        }
      }
    });

    client.on("close", () => {
      setMqttConnected(false);
      console.log("MQTT Connection Closed");
    });

    client.on("error", (err) => {
      console.error("MQTT Connection Error:", err);
    });

    mqttClientRef.current = client;
  };

  const disconnectMqtt = () => {
    if (mqttClientRef.current) {
      mqttClientRef.current.end(() => {
        setMqttConnected(false);
      });
    }
  };

  const publishMqtt = () => {
    if (!mqttClientRef.current || !mqttConnected) {
      setPubFeedback({ success: false, message: "Client is not connected" });
      return;
    }
    try {
      JSON.parse(pubPayload);
      mqttClientRef.current.publish(pubTopic, pubPayload, { qos: Number(pubQos) }, (err) => {
        if (err) {
          setPubFeedback({ success: false, message: "Publish error: " + err.message });
        } else {
          setPubFeedback({ success: true, message: "Published successfully to topic: " + pubTopic });
          setTimeout(() => setPubFeedback(null), 3000);
        }
      });
    } catch (err) {
      setPubFeedback({ success: false, message: "Invalid JSON: " + err.message });
    }
  };

  const subscribeMqtt = () => {
    if (!mqttClientRef.current || !mqttConnected) return;
    const topicToSub = subTopic.trim();
    if (!topicToSub) return;

    // Determine expanded topics to subscribe on MQTT broker for comprehensive IMEI support
    const topicsToRegister = [topicToSub];
    if (/^\d{10,18}$/.test(topicToSub)) {
      // It's a bare IMEI (e.g. 353742370125007)
      topicsToRegister.push(`imei/${topicToSub}/#`);
      topicsToRegister.push(`devices/${topicToSub}/#`);
      topicsToRegister.push(`${topicToSub}/#`);
    }

    mqttClientRef.current.subscribe(topicsToRegister, { qos: 1 }, (err) => {
      if (!err) {
        if (!subscribedTopics.includes(topicToSub)) {
          setSubscribedTopics((prev) => [...prev, topicToSub]);
        }
        setActiveSubscriptionFilter(topicToSub);
      }
    });
  };

  // Auto-connect MQTT on load
  useEffect(() => {
    if (user) {
      connectMqtt();
    }
    return () => {
      if (mqttClientRef.current) {
        mqttClientRef.current.end();
      }
    };
  }, [user]);

  // ---- Telemetry Decoder ----
  const decodeTeltonikaTelemetry = (message, topic) => {
    const reported = message?.state?.reported ?? message?.reported ?? message;

    // Resolve lat & lng
    let lat = "Not available";
    let lng = "Not available";
    if (reported?.latlng && typeof reported.latlng === "string" && reported.latlng.includes(",")) {
      const [la, ln] = reported.latlng.split(",");
      lat = Number(la.trim()) || "Not available";
      lng = Number(ln.trim()) || "Not available";
    } else {
      const latVal = reported?.latitude ?? reported?.lat;
      const lngVal = reported?.longitude ?? reported?.lng;
      if (latVal !== undefined && latVal !== null && latVal !== "") {
        lat = Number(latVal);
        if (Number.isNaN(lat)) lat = "Not available";
      }
      if (lngVal !== undefined && lngVal !== null && lngVal !== "") {
        lng = Number(lngVal);
        if (Number.isNaN(lng)) lng = "Not available";
      }
    }

    // Resolve device ID
    let deviceId = "Unknown";
    if (message?.deviceId) deviceId = String(message.deviceId);
    else if (reported?.deviceId) deviceId = String(reported.deviceId);
    else if (message?.imei) deviceId = String(message.imei);
    else if (reported?.imei) deviceId = String(reported.imei);
    else {
      const parts = topic.split("/");
      if (parts.length >= 2 && parts[parts.length - 1] === "data") {
        deviceId = parts[parts.length - 2];
      }
    }

    // Helper formatting
    const voltage = (val) => {
      if (val === undefined || val === null || val === "") return null;
      const num = Number(val);
      if (Number.isNaN(num)) return null;
      const formattedVal = num > 100 ? num / 1000 : num;
      return `${formattedVal.toFixed(3)} V`;
    };

    const binary = (val, on, off) => {
      if (val === undefined || val === null || val === "") return null;
      if (typeof val === "boolean") return val ? on : off;
      const str = String(val).trim().toLowerCase();
      if (str === "true" || str === "yes" || str === "on" || str === "1") return on;
      if (str === "false" || str === "no" || str === "off" || str === "0") return off;
      const num = Number(val);
      if (!Number.isNaN(num)) {
        if (num === 1) return on;
        if (num === 0) return off;
      }
      return null;
    };

    const speedVal = reported?.sp ?? reported?.speed ?? reported?.speed_kph;
    let speed = null;
    if (speedVal !== undefined && speedVal !== null && speedVal !== "") {
      const num = Number(speedVal);
      if (!Number.isNaN(num)) speed = `${num} km/h`;
    }

    // Smart RFID Decoder
    const decodeRfid = (val) => {
      if (val === undefined || val === null || val === "") return null;
      const rawStr = String(val).trim();
      const hexBody = rawStr.replace(/^0x/i, "");
      if (hexBody.length === 0 || /^0+$/.test(hexBody)) return null;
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
    };

    return {
      deviceId,
      topic,
      timestamp: reported?.ts ? new Date(Number(reported.ts)).toISOString() : (reported?.timestamp ? new Date(reported.timestamp).toISOString() : new Date().toISOString()),
      latitude: lat,
      longitude: lng,
      speed: speed,
      ignition: binary(reported?.["239"] ?? reported?.ignition, "ON", "OFF"),
      batteryVoltage: voltage(reported?.["67"] ?? reported?.batteryVoltage ?? reported?.battery_voltage),
      externalVoltage: voltage(reported?.["66"] ?? reported?.externalVoltage ?? reported?.external_voltage),
      movement: binary(reported?.["240"] ?? reported?.movement, "Moving", "Stopped"),
      rfid: decodeRfid(reported?.["78"] ?? reported?.["203"] ?? reported?.["207"] ?? reported?.rfid),
      eventId: reported?.evt ?? reported?.eventId ?? null,
      rawPayload: JSON.stringify(message)
    };
  };

  const buildDecodedFields = (row) => {
    let raw = null;
    try {
      raw = typeof row.rawPayload === "string" ? JSON.parse(row.rawPayload) : row.rawPayload || row;
    } catch {
      raw = row;
    }

    const reported = raw?.state?.reported ?? raw?.reported ?? raw;
    const v = (val) => (val !== undefined && val !== null && val !== "Not available" && val !== "" ? val : null);

    // Resolve lat & lng
    let lat = null;
    let lng = null;
    if (reported?.latlng && typeof reported.latlng === "string" && reported.latlng.includes(",")) {
      const [la, ln] = reported.latlng.split(",");
      lat = Number(la.trim()) || null;
      lng = Number(ln.trim()) || null;
    } else {
      const latVal = reported?.latitude ?? reported?.lat ?? row.latitude;
      const lngVal = reported?.longitude ?? reported?.lng ?? row.longitude;
      lat = v(latVal);
      lng = v(lngVal);
    }

    const voltage = (val) => {
      if (val === undefined || val === null || val === "" || val === "Not available") return null;
      const num = Number(val);
      if (Number.isNaN(num)) return null;
      const formattedVal = num > 100 ? num / 1000 : num;
      return `${formattedVal.toFixed(3)} V`;
    };

    const binary = (val, on, off) => {
      if (val === undefined || val === null || val === "" || val === "Not available") return null;
      if (typeof val === "boolean") return val ? on : off;
      const str = String(val).trim().toLowerCase();
      if (str === "true" || str === "yes" || str === "on" || str === "1") return on;
      if (str === "false" || str === "no" || str === "off" || str === "0") return off;
      const num = Number(val);
      if (!Number.isNaN(num)) {
        if (num === 1) return on;
        if (num === 0) return off;
      }
      return null;
    };

    const speedVal = reported?.sp ?? reported?.speed ?? reported?.speed_kph ?? row.speed;
    let speed = null;
    if (speedVal !== undefined && speedVal !== null && speedVal !== "" && speedVal !== "Not available") {
      const num = Number(speedVal);
      speed = !Number.isNaN(num) ? `${num} km/h` : speedVal;
    }

    const rfidVal = reported?.["78"] ?? reported?.["203"] ?? reported?.["207"] ?? reported?.rfid ?? row.rfid;
    let rfid = null;
    if (rfidVal && rfidVal !== "No RFID/iButton detected" && rfidVal !== "") {
      const hexBody = String(rfidVal).replace(/^0x/i, "");
      if (hexBody.length > 0 && !/^0+$/.test(hexBody)) {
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
            rfid = `${ascii} (Hex: 0x${hexBody.toUpperCase()})`;
          }
        }
        if (!rfid) rfid = `0x${hexBody.toUpperCase()}`;
      }
    }

    let deviceId = row.deviceId || row.imei || "Unknown";
    if (raw?.deviceId) deviceId = String(raw.deviceId);
    else if (reported?.deviceId) deviceId = String(reported.deviceId);
    else if (raw?.imei) deviceId = String(raw.imei);
    else if (reported?.imei) deviceId = String(reported.imei);

    return [
      { label: "Device ID", value: deviceId },
      { label: "Timestamp", value: row.timestamp ? new Date(row.timestamp).toLocaleString() : null },
      { label: "Latitude", value: lat },
      { label: "Longitude", value: lng },
      { label: "Speed", value: speed },
      { label: "Ignition", value: binary(reported?.["239"] ?? reported?.ignition, "ON", "OFF") ?? v(row.ignition) },
      { label: "Battery Voltage", value: voltage(reported?.["67"] ?? reported?.batteryVoltage ?? reported?.battery_voltage) ?? v(row.batteryVoltage) },
      { label: "External Voltage", value: voltage(reported?.["66"] ?? reported?.externalVoltage ?? reported?.external_voltage) ?? v(row.externalVoltage) },
      { label: "Movement", value: binary(reported?.["240"] ?? reported?.movement, "Moving", "Stopped") ?? v(row.movement) },
      { label: "RFID", value: rfid },
      { label: "Event ID", value: reported?.evt ?? reported?.eventId ?? v(row.eventId) },
    ];
  };

  const openDecodeModal = (row) => {
    let raw = null;
    try {
      raw = typeof row.rawPayload === "string" ? JSON.parse(row.rawPayload) : row.rawPayload || row;
    } catch {
      raw = row;
    }
    const decoded = buildDecodedFields(row);
    setDecodeModalData({ raw, decoded });
  };

  // ---- Login Handler ----
  const handleLogin = (e) => {
    e.preventDefault();
    if (loginUsername === "admin" && loginPassword === "Cosmica123") {
      const sessionUser = { username: "admin" };
      setUser(sessionUser);
      localStorage.setItem("iot_demo_user", JSON.stringify(sessionUser));
      setLoginError("");
    } else {
      setLoginError("Invalid username or password");
    }
  };

  const downloadCertificate = (filename, contents, type = "text/plain") => {
    const blob = new Blob([contents], { type });
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.URL.revokeObjectURL(url);
  };

  // Helper: Generate realistic-looking PEM certificate content for demonstration
  const generateMockCertificateContent = (type, imei) => {
    const base64Padding = "MIICpDCCAhACCQCz4GBqKxnEKzANBgkqhkiG9w0BAQsFADAVMRMwEQYDVQQDDApJ" +
      "b1RDb3JlQ2VydDAeFw0yMzEyMjEwMDAwMDBaFw0yNTEyMjEwMDAwMDBaMBUxEzAR" +
      "BgNVBAMMCklvVENvcmVDZXJ0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCQKC" +
      "AQEAyX7xWzZ9p4K8qL5vHxJ9mN3KxZrJ2pQ0K3L5R8bN7xM2rV5sH1zP4wC5qL8w" +
      "M2vK9xH3qR0T7yJ1Y9tL3hN8R5qS2U0V8zO2W3uJ9mO5nJ6pL7jP0rQ3sP1sU4tR" +
      "5wS7vT8uX9yM3vJ4oN9rL0qQ5tS2uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0qQ5tS2" +
      "uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0qQ5tS2uP1tV5uR6xT7wT8vX9yM3vJ4oN9r" +
      "L0qQ5tS2uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0jQIDAQABMA0GCSqGSIb3DQEB" +
      "AQUAA4IBAQB6vH8C5Q2K7mL9R0pN8sT1uV2wX3yM0vJ7oN8qL9pQ6rS1tU2vV3wW" +
      "4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9y" +
      "M0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7" +
      "oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL" +
      "9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6r" +
      "S1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2" +
      "vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3wW4xX9yM0vJ7oN8qL9pQ6rS1tU2vV3w";

    if (type === "rootCa") {
      return `-----BEGIN CERTIFICATE-----
MIIDQTCCAimgAwIBAgITBmyfz5m/jAo54vB4ikPmhjZQMA0GCSqGSIb3DQEBBQUAMIGUMQswCQYD
VQQGEwJVUzELMAkGA1UECAgTAkNBMRYwFAYDVQQHEw1TYW4gRnJhbmNpc2NvMRAwDgYDVQQKEwdp
bmZvcm1hMQgwBgYDVQQLEwpPcGVyYXRpb25zMRkwFwYDVQQDExBpbmZvcm1hQVdTSW9UYXDWZ2s4
sTCBnzANBgkqhkiG9w0BAQEFAAOBjQAwgYkCgYEAur/D5xF1v0NhH7ItD4eQ5oo3cO4U0hOWJyI0
${base64Padding}
-----END CERTIFICATE-----`;
    } else if (type === "deviceCert") {
      return `-----BEGIN CERTIFICATE-----
MIIDXTCCAkWgAwIBAgIJANM7xV6Q0OJMMA0GCSqGSIb3DQEBBQUAMEUxCzAJBgNVBAYTAkFVMRMw
EQYDVQQIDApTb21lLVN0YXRlMSEwHwYDVQQKDBhJbnRlcm5ldCBXaWRnaXRzIFB0eSBMdGQwHhcN
MjMxMjIxMDAwMDAwWhcNMjUxMjIxMDAwMDAwWjBFMQswCQYDVQQGEwJBVTETMBEGA1UECAwKU29t
ZS1TdGF0ZTEhMB8GA1UECgwYSW50ZXJuZXQgV2lkZ2l0cyBQdHkgTHRkMIIBIjANBgkqhkiG9w0B
AQEFAAOCAQ8AMIIBCgKCAQEAyX7xWzZ9p4K8qL5vHxJ9mN3KxZrJ2pQ0K3L5R8bN7xM2rV5sH1zP4wC5
${base64Padding}
-----END CERTIFICATE-----`;
    } else if (type === "privateKey") {
      return `-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAyX7xWzZ9p4K8qL5vHxJ9mN3KxZrJ2pQ0K3L5R8bN7xM2rV5s
H1zP4wC5qL8wM2vK9xH3qR0T7yJ1Y9tL3hN8R5qS2U0V8zO2W3uJ9mO5nJ6pL7jP
0rQ3sP1sU4tR5wS7vT8uX9yM3vJ4oN9rL0qQ5tS2uP1tV5uR6xT7wT8vX9yM3vJ4
oN9rL0qQ5tS2uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0qQ5tS2uP1tV5uR6xT7wT8v
X9yM3vJ4oN9rL0qQ5tS2uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0qQ5tS2uP1tV5uR6
${base64Padding.substring(0, 80)}
QIDAQABAoIBAHf5U7P8xZ7N3sK9qM6wO4zR5tT2uV3wX4yM1vJ8oN9rL1pQ6rS1tU2
v${base64Padding.substring(80, 160)}
AoGBAPb7U8P9yZ8O4tL0vrJ0uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0qQ5tS2uP1tV5
u${base64Padding.substring(160, 240)}
AoGBAM/8V9Q0zaZP5uM1vr1xK0r2uP1tV5uR6xT7wT8vX9yM3vJ4oN9rL0qQ5tS2u
P${base64Padding.substring(240, 320)}
AoGBALf9W+R1zbBQ6vN2ws2ywrM3vP2uW6vS7yU8xU9wY+zN4vK5pO0sM1rT3vQ2
w${base64Padding.substring(320, 400)}
AoGAJ+/X/S2zcCR7wxNzxsN4xoN4wvP3vX7vT7zV9xZ0yZ+zO5wL6pP1tR3vU4y
${base64Padding.substring(400, 480)}
-----END RSA PRIVATE KEY-----`;
    }
    return "";
  };

  const generateCertificateSet = async () => {
    if (!provisioningDevice) return;
    const imei = provisioningDevice.imei;

    const certTemplates = {
      rootCa: {
        fileName: "AmazonRootCA1.pem",
        content: generateMockCertificateContent("rootCa", imei),
      },
      deviceCert: {
        fileName: `${imei}-certificate.pem.crt`,
        content: generateMockCertificateContent("deviceCert", imei),
      },
      privateKey: {
        fileName: `${imei}-private.pem.key`,
        content: generateMockCertificateContent("privateKey", imei),
      },
    };

    const nextState = {
      rootCa: { generated: true, downloaded: false },
      deviceCert: { generated: true, downloaded: false },
      privateKey: { generated: true, downloaded: false },
    };

    setCertificateState(nextState);
    setProvisioningStatus("certificate-generated");

    try {
      await fetch(`${API_BASE}/provisioning/devices/${imei}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provisioning: {
            ...provisioningDevice.provisioning,
            currentStep: 2,
            completedSteps: [1],
            steps: {
              1: { name: "Add New Device", status: "completed", valid: true },
              2: { name: "Generate MQTT Certificate", status: "in-progress", valid: true },
              3: { name: "Test Device Connection", status: "locked", valid: false },
            },
            certUploaded: false,
            certificateFiles: certTemplates,
          },
        }),
      });
    } catch (err) {
      console.error("failed to persist certificate generation state", err);
      setProvisioningStatus("certificate-generation-failed");
    }
  };

  const handleProvisionFormChange = (field, value) => {
    setProvisionForm((prev) => ({ ...prev, [field]: value }));
    setProvisionError((prev) => ({ ...prev, [field]: "" }));
  };

  const handleCreateDevice = async (e) => {
    e.preventDefault();
    setProvisioningLoading(true);
    setProvisionError({});

    try {
      const res = await fetch(`${API_BASE}/provisioning/devices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceLabel: provisionForm.deviceLabel,
          imei: provisionForm.imei,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setProvisionError(data.errors || { form: data.message || "Unable to create device." });
        return;
      }

      const newDevice = data.device;
      setProvisioningDevice(newDevice);
      setProvisioningStep(2);
      setProvisioningReady(true);
      setProvisioningStatus("device-created");
      setActiveTab("provisioning");
      fetchDevices();
    } catch (err) {
      setProvisionError({ form: "Unable to create the device right now." });
      console.error(err);
    } finally {
      setProvisioningLoading(false);
    }
  };

  const handleCertificateDownload = (certificateKey) => {
    if (!provisioningDevice) return;

    const certTypeMap = {
      rootCa: "rootCa",
      deviceCert: "deviceCert",
      privateKey: "privateKey",
    };

    const certType = certTypeMap[certificateKey];
    const certificateMap = {
      rootCa: { fileName: "AmazonRootCA1.pem", content: generateMockCertificateContent("rootCa", provisioningDevice.imei) },
      deviceCert: { fileName: `${provisioningDevice.imei}-certificate.pem.crt`, content: generateMockCertificateContent("deviceCert", provisioningDevice.imei) },
      privateKey: { fileName: `${provisioningDevice.imei}-private.pem.key`, content: generateMockCertificateContent("privateKey", provisioningDevice.imei) },
    };

    const item = certificateMap[certificateKey];
    if (!item) return;

    downloadCertificate(item.fileName, item.content);
    setCertificateState((prev) => ({
      ...prev,
      [certificateKey]: { ...prev[certificateKey], downloaded: true, generated: true },
    }));
  };

  const handleCertUploadConfirmation = async () => {
    if (!provisioningDevice) return;
    const imei = provisioningDevice.imei;

    setCertUploadConfirmed(true);
    setProvisioningStatus("certificates-confirmed");
    setProvisioningStep(3);

    try {
      await fetch(`${API_BASE}/provisioning/devices/${imei}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provisioning: {
            ...provisioningDevice.provisioning,
            currentStep: 3,
            completedSteps: [1, 2],
            certUploadConfirmed: true,
            certUploaded: true,
            steps: {
              1: { name: "Add New Device", status: "completed", valid: true },
              2: { name: "Generate MQTT Certificate", status: "completed", valid: true },
              3: { name: "Test Device Connection", status: "current", valid: true },
            },
          },
        }),
      });
    } catch (err) {
      console.error("Failed to save certificate upload confirmation", err);
    }
  };

  const handleProvisioningSubscribe = async () => {
    if (!provisioningDevice) {
      setMqttTestStatus("device-not-found");
      setMqttTestLogs((prev) => [...prev, { topic: "", status: "error", message: "No device selected for provisioning", time: new Date().toLocaleTimeString() }]);
      return;
    }

    const topic = `imei/${provisioningDevice.imei}/data`;
    setMqttTestTopic(topic);
    setMqttTestStatus("subscribing");

    try {
      if (!mqttClientRef.current) {
        setMqttTestStatus("not-connected");
        setMqttTestLogs((prev) => [...prev, { topic, status: "error", message: "MQTT client not initialized", time: new Date().toLocaleTimeString() }]);
        return;
      }

      if (!mqttConnected) {
        setMqttTestStatus("not-connected");
        setMqttTestLogs((prev) => [...prev, { topic, status: "error", message: "MQTT broker not connected", time: new Date().toLocaleTimeString() }]);
        return;
      }

      mqttClientRef.current.subscribe(topic, { qos: 1 }, (err) => {
        if (err) {
          setMqttTestStatus("subscription-failed");
          setMqttTestLogs((prev) => [...prev, { topic, status: "error", message: `Subscription error: ${err.message}`, time: new Date().toLocaleTimeString() }]);
          return;
        }

        setMqttTestStatus("connected");
        setMqttTestLogs((prev) => [...prev, { topic, status: "success", message: `✓ Successfully subscribed to topic: ${topic}. Waiting for device messages...`, time: new Date().toLocaleTimeString() }]);
      });
    } catch (err) {
      setMqttTestStatus("subscription-failed");
      setMqttTestLogs((prev) => [...prev, { topic, status: "error", message: `Subscription exception: ${err.message}`, time: new Date().toLocaleTimeString() }]);
    }
  };

  useEffect(() => {
    if (!mqttClientRef.current || !mqttConnected || !provisioningDevice) {
      return;
    }

    const handleMessage = (topic, payload) => {
      // Check if this message is for the provisioned device
      const expectedTopic = `imei/${provisioningDevice.imei}/data`;
      const messageImei = topic.split("/")[1];
      
      if (messageImei !== provisioningDevice.imei) {
        return; // Ignore messages not for this device
      }

      const raw = payload.toString();
      let parsed = null;
      
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        // Not JSON, keep as raw text
      }

      setMqttTestLogs((prev) => [{
        topic,
        status: "message",
        time: new Date().toLocaleTimeString(),
        message: parsed ? JSON.stringify(parsed, null, 2) : raw,
      }, ...prev]);
    };

    mqttClientRef.current.on("message", handleMessage);

    return () => {
      if (mqttClientRef.current) {
        mqttClientRef.current.removeListener("message", handleMessage);
      }
    };
  }, [mqttConnected, provisioningDevice]);

  const handleLogout = () => {
    localStorage.removeItem("iot_demo_user");
    setUser(null);
    disconnectMqtt();
  };

  // ---- Filter and Search Operations ----
  const handleSelectImei = (imei) => {
    setSelectedImeiFilter(imei);
    setSearchQuery("");
    setShowSearchDropdown(false);
    fetchDeviceDetail(imei);
    setActiveTab("detail");
  };

  const handleClearImeiFilter = () => {
    setSelectedImeiFilter(null);
    setSelectedDeviceDetail(null);
    if (activeTab === "detail") {
      setActiveTab("dashboard");
    }
  };

  // Search against derived device list
  const searchResults = searchQuery
    ? devices.filter((d) => d.imei.includes(searchQuery) || d.name.toLowerCase().includes(searchQuery.toLowerCase()))
    : [];

  const filteredTelemetry = (selectedImeiFilter
    ? telemetryLogs.filter((t) => t.deviceId === selectedImeiFilter)
    : telemetryLogs
  ).slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  const filteredCertificates = selectedImeiFilter
    ? certificates.filter((c) => c.imei === selectedImeiFilter)
    : certificates;

  // ---- Certificate Rotation Actions ----
  const getTargetImei = () => {
    return selectedImeiFilter || (selectedCertRow ? selectedCertRow.imei : (certificates[0]?.imei || devices[0]?.imei || ""));
  };

  const handleAutoRotateCertificate = async () => {
    const targetImei = getTargetImei();
    if (!targetImei) {
      alert("No device or certificate found to rotate.");
      return;
    }

    try {
      const res = await fetch(`${API_BASE}/certificates/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imei: targetImei }),
      });
      if (res.ok) {
        const updated = await res.json();
        fetchCertificates();
        fetchDevices();
        if (selectedDeviceDetail && selectedDeviceDetail.imei === targetImei) {
          fetchDeviceDetail(targetImei);
        }
        setSelectedCertRow(null);
        alert(`Certificate automatically rotated for IMEI ${targetImei}!\nNew Certificate ID: ${updated.certificateId}`);
      } else {
        alert("Failed to auto-rotate certificate.");
      }
    } catch (err) {
      console.error("Error auto-rotating certificate:", err);
      alert("Error occurred while requesting certificate auto-rotation.");
    }
  };

  const openRotateCertModal = () => {
    const targetImei = getTargetImei();
    if (!targetImei) {
      alert("No device or certificate found to rotate.");
      return;
    }
    setRotateDeviceCertFile(null);
    setRotatePrivateKeyFile(null);
    setRotateRootCaFile(null);
    setRotateError("");
    setShowRotateCertModal(true);
  };

  const readFileAsText = (file) => {
    return new Promise((resolve, reject) => {
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = (e) => resolve({ fileName: file.name, content: e.target.result });
      reader.onerror = (err) => reject(err);
      reader.readAsText(file);
    });
  };

  const handleManualRotateSubmit = async (e) => {
    e.preventDefault();
    const targetImei = getTargetImei();
    if (!targetImei) return;

    if (!rotateDeviceCertFile || !rotatePrivateKeyFile || !rotateRootCaFile) {
      setRotateError("Please select all 3 required security certificate files.");
      return;
    }

    setRotateSubmitting(true);
    setRotateError("");

    try {
      const [deviceCert, privateKey, rootCa] = await Promise.all([
        readFileAsText(rotateDeviceCertFile),
        readFileAsText(rotatePrivateKeyFile),
        readFileAsText(rotateRootCaFile)
      ]);

      const res = await fetch(`${API_BASE}/certificates/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imei: targetImei,
          deviceCert,
          privateKey,
          rootCa
        }),
      });

      if (res.ok) {
        fetchCertificates();
        fetchDevices();
        if (selectedDeviceDetail && selectedDeviceDetail.imei === targetImei) {
          fetchDeviceDetail(targetImei);
        }
        setSelectedCertRow(null);
        setShowRotateCertModal(false);
        alert(`Certificate successfully rotated for IMEI ${targetImei} with uploaded files!`);
      } else {
        const errData = await res.json();
        setRotateError(errData.message || "Failed to rotate certificate");
      }
    } catch (err) {
      console.error("Error rotating certificate:", err);
      setRotateError("Error reading files or submitting request.");
    } finally {
      setRotateSubmitting(false);
    }
  };

  // ---- Command Console Publisher ----
  const sendDeviceCommand = (command) => {
    const imei = selectedDeviceDetail?.imei;
    if (!imei) return;

    if (!mqttClientRef.current || !mqttConnected) {
      setConsoleOutput((prev) => `${prev}\nERROR: Cannot send command. MQTT client is disconnected!\n`);
      return;
    }

    setConsoleOutput((prev) => `${prev}\n[${new Date().toLocaleTimeString()}] SENT COMMAND: ${command}\n`);
    setPendingCommand(true);

    mqttClientRef.current.publish(`imei/${imei}/commands/${command}`, JSON.stringify({
      command,
      timestamp: Date.now()
    }), { qos: 1 });
  };

  // ---- Status Badge Helper ----
  const getStatusBadgeClass = (status) => {
    if (status === "Active") return "badge-online";
    if (status === "Stale") return "badge-stale";
    if (status === "No Data") return "badge-nodata";
    if (status === "Online") return "badge-online";
    return "badge-offline";
  };

  // ---- Dashboard Stats (derived) ----
  const activeDeviceCount = devices.filter((d) => d.status === "Active").length;

  // ---- Render Login ----
  if (!user) {
    return (
      <div className="login-container">
        <form className="login-card" onSubmit={handleLogin}>
          <div className="login-header">
            <img src="/brand-logo.png" alt="IoT Tracker Dashboard" className="login-logo-img" style={{ maxWidth: '280px', width: '100%', marginBottom: '8px' }} />
          </div>
          {loginError && <div className="login-error">{loginError}</div>}
          <div className="form-group">
            <label className="form-label">Username</label>
            <input
              type="text"
              className="form-input"
              value={loginUsername}
              onChange={(e) => setLoginUsername(e.target.value)}
              placeholder=""
              required
            />
          </div>
          <div className="form-group">
            <label className="form-label">Password</label>
            <input
              type="password"
              className="form-input"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder=""
              required
            />
          </div>
          <button type="submit" className="btn btn-primary" style={{ width: "100%", marginTop: "10px" }}>
            Log In
          </button>
        </form>
      </div>
    );
  }

  // ---- Render Main App ----
  return (
    <div className="app-container">
      {/* Sidebar */}
      <aside className="sidebar">
        <div className="sidebar-content">
          <div className="sidebar-header">
            <img src="/brand-logo.png" alt="Cosmica GPS" className="sidebar-logo-img" />
          </div>

          <nav className="sidebar-menu">
            <div
              className={`menu-item ${activeTab === "dashboard" ? "active" : ""}`}
              onClick={() => setActiveTab("dashboard")}
            >
              Dashboard
            </div>
            <div
              className={`menu-item ${activeTab === "mqtt" ? "active" : ""}`}
              onClick={() => setActiveTab("mqtt")}
            >
              MQTT Test Client
            </div>
            <div
              className={`menu-item ${activeTab === "telemetry" ? "active" : ""}`}
              onClick={() => setActiveTab("telemetry")}
            >
              Device Telemetry
            </div>
            <div
              className={`menu-item ${activeTab === "certificates" ? "active" : ""}`}
              onClick={() => setActiveTab("certificates")}
            >
              Certificate Status
            </div>
            <div
              className={`menu-item ${activeTab === "provisioning" ? "active" : ""}`}
              onClick={() => setActiveTab("provisioning")}
            >
              Device Provisioning System
            </div>
            <div
              className={`menu-item ${activeTab === "detail" ? "active" : ""}`}
              onClick={() => {
                if (selectedImeiFilter) {
                  fetchDeviceDetail(selectedImeiFilter);
                }
                setActiveTab("detail");
              }}
            >
              Device Details
            </div>
          </nav>

          <div className="sidebar-footer">
            <div style={{ color: "#64748b", fontSize: "12px" }}>Logged in as: <strong style={{ color: "#0f172a" }}>{user.username}</strong></div>
            <div
              onClick={handleLogout}
              style={{
                marginTop: "8px",
                color: "#ef4444",
                cursor: "pointer",
                fontWeight: "600",
                fontSize: "13px",
                display: "inline-block"
              }}
            >
              Logout
            </div>
          </div>
        </div>
      </aside>

      {/* Main Layout */}
      <main className="main-layout">
        {/* Navbar */}
        <header className="navbar">
          <div className="navbar-left">
            <h2 className="navbar-title">
              {activeTab === "dashboard" && "Dashboard Stats"}
              {activeTab === "mqtt" && "MQTT Test Client"}
              {activeTab === "telemetry" && "Incoming Telemetry Logs"}
              {activeTab === "certificates" && "AWS IoT Certificate Registry"}
              {activeTab === "detail" && `Device Details (${selectedImeiFilter})`}
            </h2>
            {selectedImeiFilter && (
              <div className="imei-filter-indicator">
                <span>Filter IMEI: {selectedImeiFilter}</span>
                <button className="clear-filter-btn" onClick={handleClearImeiFilter}>
                  x
                </button>
              </div>
            )}
          </div>

          <div className="navbar-right">
            {(activeTab === "certificates" || activeTab === "detail") && (
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  className="btn btn-primary"
                  onClick={handleAutoRotateCertificate}
                  title="Automatically generate new certificate ID and trigger MQTT rotation"
                >
                  Auto-Rotate Certificate
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={openRotateCertModal}
                  title="Manually upload 3 security certificate files (.crt, .key, .pem)"
                >
                  Manual Upload & Rotate
                </button>
              </div>
            )}

            <div className="status-indicator">
              <div className={`status-dot ${mqttConnected ? "connected" : "disconnected"}`} />
              <span>MQTT Broker: {mqttConnected ? "Connected" : "Disconnected"}</span>
            </div>
          </div>
        </header>

        {/* Content Area */}
        <section className="content-area">
          {/* TAB 1: DASHBOARD */}
          {activeTab === "dashboard" && (
            <div>
              <div className="dashboard-grid">
                <div className="stat-card">
                  <span className="stat-label">Discovered Devices</span>
                  <span className="stat-value">{devices.length}</span>
                  <span className="stat-desc">Unique IMEIs from telemetry and certificates</span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">Active Connections</span>
                  <span className="stat-value">{activeDeviceCount}</span>
                  <span className="stat-desc">Devices seen in the last 5 minutes</span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">Received Packets</span>
                  <span className="stat-value">{telemetryLogs.length}</span>
                  <span className="stat-desc">Telemetry logs stored</span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">Registered Certificates</span>
                  <span className="stat-value">{certificates.length}</span>
                  <span className="stat-desc">Security credentials tracked</span>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">System Overview</h3>
                </div>
                <div className="card-body">
                  <p style={{ marginBottom: "12px" }}>
                    This dashboard connects to <strong>AWS IoT Core</strong> and receives real
                    Teltonika-style AVL GPS telemetry over MQTT. Devices are automatically discovered
                    when they publish telemetry data.
                  </p>
                  <ul style={{ paddingLeft: "20px", marginBottom: "20px" }}>
                    <li>Search a device IMEI in the sidebar to view its latest telemetry, connection status, certificate info, and send console commands.</li>
                    <li>Use the <strong>MQTT Test Client</strong> to observe live publish/subscribe topics or test custom payloads.</li>
                    <li>Rotate security certificates manually via the <strong>Certificate Status</strong> page.</li>
                  </ul>
                  <div style={{ display: "flex", gap: "10px" }}>
                    <button className="btn btn-primary" onClick={() => setActiveTab("telemetry")}>
                      View Telemetry Feed
                    </button>
                    <button className="btn btn-secondary" onClick={() => setActiveTab("mqtt")}>
                      Open MQTT Terminal
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: MQTT TEST CLIENT (AWS IoT Core Styled) */}
          {activeTab === "mqtt" && (
            <div style={{ padding: "8px", color: "var(--color-text)" }}>
              {/* Header Info */}
              <div style={{ marginBottom: "20px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <h2 style={{ margin: 0, fontSize: "24px", fontWeight: "600" }}>MQTT test client</h2>
                  <a href="#" onClick={(e) => e.preventDefault()} style={{ color: "#3b82f6", fontSize: "14px", textDecoration: "none" }}>Info</a>
                </div>
                <p style={{ color: "#9ca3af", fontSize: "14px", marginTop: "8px", marginBottom: 0, lineHeight: "1.5" }}>
                  You can use the MQTT test client to monitor the MQTT messages being passed in your AWS account. Devices publish MQTT messages that are identified by topics to communicate their state to AWS IoT. AWS IoT also publishes MQTT messages to inform devices and apps of changes and events. You can subscribe to MQTT message topics and publish MQTT messages to topics by using the MQTT test client.
                </p>
              </div>

              {/* Collapsible Connection Details */}
              <div className="card" style={{ marginBottom: "20px", border: "1px solid var(--color-border)" }}>
                <div
                  className="card-header"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    cursor: "pointer",
                    padding: "12px 16px",
                    backgroundColor: "var(--color-bg-sidebar)"
                  }}
                  onClick={() => setShowConnDetails(!showConnDetails)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span style={{ fontSize: "12px", color: "#9ca3af", marginRight: "4px" }}>{showConnDetails ? "▼" : "▶"}</span>
                    <h4 style={{ margin: 0, fontSize: "15px", fontWeight: "600" }}>
                      Connection details
                    </h4>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginLeft: "16px" }}>
                      <div className={`status-dot ${mqttConnected ? "connected" : "disconnected"}`} />
                      <span style={{ fontSize: "13px", fontWeight: "500", color: mqttConnected ? "#10b981" : "#ef4444" }}>
                        {mqttConnected ? "Connected" : "Disconnected"}
                      </span>
                    </div>
                  </div>
                  <button
                    className={`btn ${mqttConnected ? "btn-secondary" : "btn-primary"}`}
                    style={{
                      padding: "6px 16px",
                      fontSize: "14px",
                      height: "auto",
                      borderColor: mqttConnected ? "var(--color-border)" : "#ec7211",
                      backgroundColor: mqttConnected ? "transparent" : "#ec7211",
                      color: mqttConnected ? "var(--color-text)" : "#ffffff"
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      mqttConnected ? disconnectMqtt() : connectMqtt();
                    }}
                  >
                    {mqttConnected ? "Disconnect" : "Connect"}
                  </button>
                </div>

                {showConnDetails && (
                  <div className="card-body" style={{ borderTop: "1px solid var(--color-border)", padding: "16px" }}>
                    <p style={{ color: "#9ca3af", fontSize: "13px", marginBottom: "16px" }}>
                      To disconnect from the MQTT test client, choose Disconnect. To re-establish a connection, you can update the details and choose Connect.
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "20px" }}>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">WS MQTT Broker URL</label>
                        <input
                          type="text"
                          className="form-input"
                          value={mqttEndpoint}
                          onChange={(e) => setMqttEndpoint(e.target.value)}
                          disabled={mqttConnected}
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">Client ID</label>
                        <input
                          type="text"
                          className="form-input"
                          value={mqttClientId}
                          onChange={(e) => setMqttClientId(e.target.value)}
                          disabled={mqttConnected}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Sub-navigation tabs */}
              <div style={{ display: "flex", borderBottom: "1px solid var(--color-border)", marginBottom: "20px" }}>
                <button
                  style={{
                    padding: "10px 20px",
                    background: "none",
                    border: "none",
                    borderBottom: mqttTab === "subscribe" ? "2px solid #ec7211" : "none",
                    color: mqttTab === "subscribe" ? "#ec7211" : "#9ca3af",
                    cursor: "pointer",
                    fontWeight: "600",
                    fontSize: "14px"
                  }}
                  onClick={() => setMqttTab("subscribe")}
                >
                  Subscribe to a topic
                </button>
                <button
                  style={{
                    padding: "10px 20px",
                    background: "none",
                    border: "none",
                    borderBottom: mqttTab === "publish" ? "2px solid #ec7211" : "none",
                    color: mqttTab === "publish" ? "#ec7211" : "#9ca3af",
                    cursor: "pointer",
                    fontWeight: "600",
                    fontSize: "14px"
                  }}
                  onClick={() => setMqttTab("publish")}
                >
                  Publish to a topic
                </button>

              </div>

              {/* Active Tab Panel */}
              <div className="card" style={{ marginBottom: "20px", border: "1px solid var(--color-border)" }}>
                {mqttTab === "subscribe" ? (
                  <div className="card-body" style={{ padding: "20px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <h4 style={{ margin: 0, fontSize: "16px", fontWeight: "600" }}>Subscribe to a topic</h4>
                      <a href="#" onClick={(e) => e.preventDefault()} style={{ color: "#3b82f6", fontSize: "13px", textDecoration: "none" }}>Info</a>
                    </div>

                    <div className="form-group" style={{ marginTop: "16px", marginBottom: "16px" }}>
                      <label className="form-label" style={{ fontWeight: "600" }}>Topic filter</label>
                      <p style={{ color: "#9ca3af", fontSize: "13px", margin: "4px 0 8px 0" }}>
                        Enter a topic filter (e.g., <code style={{ color: "#ec7211" }}>imei/+/data</code>, <code style={{ color: "#ec7211" }}>#</code>) or a specific IMEI (e.g., <code style={{ color: "#ec7211" }}>353742370125007</code>) to subscribe to all topics for that device.
                      </p>
                      <div style={{ display: "flex", gap: "12px", maxWidth: "650px" }}>
                        <input
                          type="text"
                          className="form-input"
                          placeholder="e.g. imei/+/data or 353742370125007"
                          value={subTopic}
                          onChange={(e) => setSubTopic(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && subscribeMqtt()}
                          style={{ flex: 1 }}
                        />
                        <button
                          className="btn"
                          style={{
                            backgroundColor: "#ec7211",
                            color: "#ffffff",
                            padding: "8px 24px",
                            fontSize: "14px",
                            fontWeight: "600",
                            whiteSpace: "nowrap"
                          }}
                          onClick={subscribeMqtt}
                          disabled={!mqttConnected}
                        >
                          Subscribe
                        </button>
                      </div>
                    </div>

                    {/* Additional Configuration */}
                    <div style={{ marginBottom: "10px" }}>
                      <div
                        style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", fontSize: "14px", color: "var(--color-text)" }}
                        onClick={() => setShowAdditionalConfig(!showAdditionalConfig)}
                      >
                        <span style={{ fontSize: "10px" }}>{showAdditionalConfig ? "▼" : "▶"}</span>
                        <span>Additional configuration</span>
                      </div>
                      {showAdditionalConfig && (
                        <div style={{ padding: "12px 16px", border: "1px solid var(--color-border)", borderRadius: "4px", marginTop: "8px", maxWidth: "600px" }}>
                          <p style={{ margin: 0, fontSize: "13px", color: "#9ca3af" }}>
                            Quality of Service (QoS) for subscriptions is matched automatically to the publisher QoS (QoS 0 or QoS 1 as supported by AWS IoT Core).
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="card-body" style={{ padding: "20px" }}>
                    <h4 style={{ margin: "0 0 16px 0", fontSize: "16px", fontWeight: "600" }}>Publish to a topic</h4>

                    {pubFeedback && (
                      <div
                        style={{
                          padding: "8px 12px",
                          borderRadius: "4px",
                          marginBottom: "16px",
                          fontSize: "13px",
                          backgroundColor: pubFeedback.success ? "#10b98115" : "#ef444415",
                          color: pubFeedback.success ? "#10b981" : "#ef4444",
                          border: `1px solid ${pubFeedback.success ? "#10b98130" : "#ef444430"}`
                        }}
                      >
                        {pubFeedback.message}
                      </div>
                    )}

                    <div className="form-group" style={{ marginBottom: "16px" }}>
                      <label className="form-label" style={{ fontWeight: "600" }}>Topic</label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="e.g. imei/353742370125007/data"
                        value={pubTopic}
                        onChange={(e) => setPubTopic(e.target.value)}
                        style={{ maxWidth: "600px" }}
                      />
                    </div>

                    <div className="form-group" style={{ marginBottom: "16px" }}>
                      <label className="form-label" style={{ fontWeight: "600" }}>Quality of Service (QoS)</label>
                      <select
                        className="form-select"
                        value={pubQos}
                        onChange={(e) => setPubQos(Number(e.target.value))}
                        style={{ maxWidth: "600px" }}
                      >
                        <option value={0}>0 - At most once</option>
                        <option value={1}>1 - At least once</option>
                      </select>
                      <p style={{ fontSize: "12px", color: "#9ca3af", margin: "4px 0 0 0" }}>
                        Note: AWS IoT Core does not support QoS 2.
                      </p>
                    </div>

                    {/* Quick Payload Templates */}
                    <div style={{ marginBottom: "16px" }}>
                      <label className="form-label" style={{ fontWeight: "600", fontSize: "13px" }}>Insert Sample Payload Template:</label>
                      <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: "4px 10px", fontSize: "12px" }}
                          onClick={() => {
                            setPubTopic("imei/353742370125007/data");
                            setPubPayload(JSON.stringify({
                              deviceId: "353742370125007",
                              reported: {
                                ts: Date.now(),
                                latlng: "18.554277,73.770478",
                                sp: 45,
                                239: 1,
                                66: 12500,
                                evt: 1
                              }
                            }, null, 2));
                          }}
                        >
                          Telemetry Sample
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: "4px 10px", fontSize: "12px" }}
                          onClick={() => {
                            setPubTopic("imei/353742370125007/status");
                            setPubPayload(JSON.stringify({
                              deviceId: "353742370125007",
                              status: "ONLINE",
                              timestamp: new Date().toISOString()
                            }, null, 2));
                          }}
                        >
                          Status Sample
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: "4px 10px", fontSize: "12px" }}
                          onClick={() => {
                            setPubTopic("imei/353742370125007/responses/GET_INFO");
                            setPubPayload(JSON.stringify({
                              command: "GET_INFO",
                              response: "IMEI: 353742370125007, Model: FMM003, FW: 03.25.05.rev.01, Status: Connected",
                              timestamp: new Date().toISOString()
                            }, null, 2));
                          }}
                        >
                          Command Response Sample
                        </button>
                      </div>
                    </div>

                    <div className="form-group" style={{ marginBottom: "20px" }}>
                      <label className="form-label" style={{ fontWeight: "600" }}>JSON Payload</label>
                      <textarea
                        className="form-textarea"
                        value={pubPayload}
                        onChange={(e) => setPubPayload(e.target.value)}
                        style={{ minHeight: "140px", fontFamily: "monospace", fontSize: "13px", maxWidth: "800px" }}
                      />
                    </div>

                    <button
                      className="btn"
                      style={{
                        backgroundColor: "#ec7211",
                        color: "#ffffff",
                        padding: "8px 24px",
                        fontSize: "14px",
                        fontWeight: "600"
                      }}
                      onClick={publishMqtt}
                      disabled={!mqttConnected}
                    >
                      Publish
                    </button>
                  </div>
                )}
              </div>

              {/* AWS IoT Core Subscriptions Drawer Bar */}
              <div style={{ marginBottom: "16px", border: "1px solid var(--color-border)", borderRadius: "6px", backgroundColor: "var(--color-bg-sidebar)", padding: "12px 16px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                  <label className="form-label" style={{ fontWeight: "600", margin: 0, fontSize: "14px" }}>
                    Subscriptions Drawer ({subscribedTopics.length})
                  </label>
                  <span style={{ fontSize: "12px", color: "#9ca3af" }}>
                    Click a subscription tab to filter live stream
                  </span>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                  {/* All Subscriptions Pill */}
                  <button
                    style={{
                      backgroundColor: activeSubscriptionFilter === null ? "#ec7211" : "rgba(255,255,255,0.05)",
                      color: activeSubscriptionFilter === null ? "#ffffff" : "#9ca3af",
                      border: `1px solid ${activeSubscriptionFilter === null ? "#ec7211" : "var(--color-border)"}`,
                      padding: "5px 12px",
                      borderRadius: "16px",
                      fontSize: "13px",
                      fontWeight: "500",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px"
                    }}
                    onClick={() => setActiveSubscriptionFilter(null)}
                  >
                    <span>All Subscriptions</span>
                    <span style={{ backgroundColor: "rgba(0,0,0,0.25)", padding: "1px 6px", borderRadius: "10px", fontSize: "11px" }}>
                      {mqttStreamLogs.length}
                    </span>
                  </button>

                  {/* Subscribed Topic Pills */}
                  {subscribedTopics.map((topic) => {
                    const matchCount = mqttStreamLogs.filter(log => matchMqttTopic(topic, log.topic)).length;
                    const isActive = activeSubscriptionFilter === topic;
                    return (
                      <div
                        key={topic}
                        style={{
                          backgroundColor: isActive ? "#ec7211" : "rgba(236,114,17,0.1)",
                          color: isActive ? "#ffffff" : "#ec7211",
                          border: `1px solid ${isActive ? "#ec7211" : "#ec721140"}`,
                          padding: "5px 12px",
                          borderRadius: "16px",
                          fontSize: "13px",
                          fontWeight: "500",
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: "8px"
                        }}
                        onClick={() => setActiveSubscriptionFilter(topic)}
                      >
                        <span>{topic}</span>
                        <span style={{ backgroundColor: isActive ? "rgba(0,0,0,0.25)" : "#ec721125", color: isActive ? "#ffffff" : "#ec7211", padding: "1px 6px", borderRadius: "10px", fontSize: "11px" }}>
                          {matchCount}
                        </span>
                        <button
                          style={{
                            background: "none",
                            border: "none",
                            color: isActive ? "#ffffff" : "#9ca3af",
                            cursor: "pointer",
                            fontSize: "12px",
                            padding: 0,
                            lineHeight: 1
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (mqttClientRef.current) {
                              mqttClientRef.current.unsubscribe(topic, (err) => {
                                if (!err) {
                                  setSubscribedTopics((prev) => prev.filter((t) => t !== topic));
                                  if (activeSubscriptionFilter === topic) {
                                    setActiveSubscriptionFilter(null);
                                  }
                                }
                              });
                            }
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Received Messages Stream Output */}
              <div
                style={{
                  border: "1px solid var(--color-border)",
                  borderRadius: "6px",
                  overflow: "hidden",
                  minHeight: "450px"
                }}
              >
                <div style={{ padding: "14px", display: "flex", flexDirection: "column", backgroundColor: "#0d1117", minHeight: "450px" }}>
                  {(() => {
                    const filteredLogs = mqttStreamLogs.filter((log) => {
                      // Subscription Filter
                      if (activeSubscriptionFilter !== null) {
                        if (!matchMqttTopic(activeSubscriptionFilter, log.topic)) return false;
                      }
                      // Keyword Search Filter
                      if (mqttSearchQuery.trim() !== "") {
                        const q = mqttSearchQuery.toLowerCase();
                        const inTopic = log.topic.toLowerCase().includes(q);
                        const inPayload = log.payload.toLowerCase().includes(q);
                        if (!inTopic && !inPayload) return false;
                      }
                      return true;
                    });

                    return filteredLogs.length > 0 ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                        {filteredLogs.map((log) => {
                          const formattedPayload = formatMqttPayload(log.payload, payloadDisplayFormat);
                          return (
                            <div
                              key={log.id}
                              style={{
                                border: "1px solid #30363d",
                                borderRadius: "6px",
                                overflow: "hidden"
                              }}
                            >
                              <div style={{ backgroundColor: "#161b22", padding: "8px 14px", borderBottom: "1px solid #30363d", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", color: "#8b949e" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                  <span style={{ backgroundColor: "#ec721120", color: "#ec7211", border: "1px solid #ec721140", padding: "2px 8px", borderRadius: "4px", fontWeight: "600", fontFamily: "monospace" }}>
                                    {log.topic}
                                  </span>
                                </div>
                                <span>{log.timestamp}</span>
                              </div>
                              <pre
                                style={{
                                  margin: 0,
                                  padding: "14px",
                                  backgroundColor: "#0d1117",
                                  color: "#c9d1d9",
                                  fontFamily: "monospace",
                                  fontSize: "13px",
                                  overflowX: "auto",
                                  whiteSpace: "pre-wrap"
                                }}
                              >
                                {formattedPayload}
                              </pre>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div style={{ flex: 1, minHeight: "400px", display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", color: "#8b949e", fontSize: "14px", gap: "8px" }}>
                        <div>Listening for incoming MQTT messages on subscribed topics...</div>
                        <div style={{ fontSize: "12px", color: "#6e7681" }}>
                          (Publish a message from the Publish tab, or run any device simulator cycle)
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: TELEMETRY TABLE */}
          {activeTab === "telemetry" && (
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">GPS AVL Telemetry Feed</h3>
              </div>
              <div className="card-body">
                <div className="table-container">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Device ID (IMEI)</th>
                        <th>Timestamp</th>
                        <th>Connection Status</th>
                        <th>Topic / Event</th>
                        <th>Payload</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTelemetry.length > 0 ? (
                        filteredTelemetry.map((row, idx) => {
                          // Derive connection status per row based on timestamp recency
                          let rowStatus = "ACTIVE";
                          if (row.timestamp) {
                            const age = Date.now() - new Date(row.timestamp).getTime();
                            rowStatus = age <= 5 * 60 * 1000 ? "ACTIVE" : "STALE";
                          }
                          return (
                            <tr key={idx}>
                              <td style={{ fontWeight: 600, fontFamily: "monospace" }}>{row.deviceId}</td>
                              <td style={{ fontSize: "12px", whiteSpace: "nowrap" }}>
                                {new Date(row.timestamp).toLocaleString()}
                              </td>
                              <td>
                                <span
                                  className={`badge ${rowStatus === "STALE" ? "badge-stale" : "badge-online"}`}
                                >
                                  {rowStatus}
                                </span>
                              </td>
                              <td style={{ fontSize: "12px", fontFamily: "monospace" }}>
                                {row.topic || `Event #${row.eventId ?? "1"}`}
                              </td>
                              <td>
                                <button
                                  className="btn btn-secondary"
                                  style={{ padding: "4px 8px", fontSize: "11px" }}
                                  onClick={() => openDecodeModal(row)}
                                >
                                  View Raw
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={5} style={{ textAlign: "center", color: "#9ca3af", padding: "24px" }}>
                            No telemetry logs found. Active devices publishing via AWS IoT Core will appear here.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: CERTIFICATE STATUS */}
          {activeTab === "certificates" && (
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">IoT Things & Security Credentials Registry</h3>
              </div>
              <div className="card-body">
                <div className="table-container">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Thing Name</th>
                        <th>Certificate ID</th>
                        <th>Certificate Status</th>
                        <th>Created Date</th>
                        <th>Expiry Date</th>
                        <th>Last Manual Rotation</th>
                        <th>Rotation Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCertificates.map((cert) => (
                        <tr
                          key={cert.thingName}
                          className={`clickable ${selectedCertRow && selectedCertRow.thingName === cert.thingName ? "selected" : ""
                            }`}
                          onClick={() => setSelectedCertRow(cert)}
                        >
                          <td style={{ fontWeight: 600 }}>{cert.thingName}</td>
                          <td style={{ fontFamily: "monospace", fontSize: "12px" }}>
                            {cert.certificateId}
                          </td>
                          <td>
                            <span
                              className={`badge ${cert.certificateStatus === "ACTIVE" ? "badge-online" : "badge-warning"
                                }`}
                            >
                              {cert.certificateStatus}
                            </span>
                          </td>
                          <td style={{ fontSize: "12px" }}>
                            {new Date(cert.createdDate).toLocaleDateString()}
                          </td>
                          <td style={{ fontSize: "12px" }}>
                            {new Date(cert.expiryDate).toLocaleDateString()}
                          </td>
                          <td style={{ fontSize: "12px" }}>
                            {cert.lastRotation === "Never"
                              ? "Never"
                              : new Date(cert.lastRotation).toLocaleString()}
                          </td>
                          <td>
                            <span
                              className={`badge ${cert.rotationStatus === "COMPLETED" ? "badge-active" : "badge-warning"
                                }`}
                            >
                              {cert.rotationStatus}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: DEVICE PROVISIONING SYSTEM */}
          {activeTab === "provisioning" && (
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Device Provisioning System</h3>
              </div>
              <div className="card-body">
                <div style={{ maxWidth: "800px" }}>
                  {/* STEP 1: Add New Device */}
                  <div style={{ marginBottom: 40 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: "#0f172a", marginBottom: 16, display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, borderRadius: "50%", background: provisioningDevice ? "#10b981" : "#ec7211", color: "white", fontSize: 16, fontWeight: "bold" }}>
                        {provisioningDevice ? "✓" : "1"}
                      </span>
                      <span>Add New Device</span>
                    </div>

                    {!provisioningDevice ? (
                      <form onSubmit={handleCreateDevice}>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginBottom: 16 }}>
                          <div className="form-group">
                            <label className="form-label">Device Label</label>
                            <input
                              className="form-input"
                              value={provisionForm.deviceLabel}
                              onChange={(e) => handleProvisionFormChange("deviceLabel", e.target.value)}
                              placeholder="e.g. RUT906-001"
                            />
                            {provisionError.deviceLabel && <div style={{ color: "#b91c1c", fontSize: 12, marginTop: 6 }}>{provisionError.deviceLabel}</div>}
                          </div>
                          <div className="form-group">
                            <label className="form-label">IMEI (10-18 digits)</label>
                            <input
                              className="form-input"
                              value={provisionForm.imei}
                              onChange={(e) => handleProvisionFormChange("imei", e.target.value)}
                              placeholder="e.g. 353742370125007"
                            />
                            {provisionError.imei && <div style={{ color: "#b91c1c", fontSize: 12, marginTop: 6 }}>{provisionError.imei}</div>}
                          </div>
                        </div>

                        {provisionError.form && (
                          <div style={{ padding: 12, background: "#fef2f2", color: "#b91c1c", border: "1px solid #fecaca", borderRadius: 6, marginBottom: 16, fontSize: 13 }}>
                            {provisionError.form}
                          </div>
                        )}

                        <button type="submit" className="btn btn-primary" disabled={provisioningLoading || !isStepOneValid}>
                          {provisioningLoading ? "Creating Device..." : "Create Device & Continue"}
                        </button>
                      </form>
                    ) : (
                      <div style={{ padding: 12, background: "#ecfdf5", border: "1px solid #d1fae5", borderRadius: 6, color: "#065f46", fontSize: 14 }}>
                        <div style={{ fontWeight: 600, marginBottom: 4 }}>✓ Device Created</div>
                        <div><strong>{provisioningDevice.label || provisioningDevice.name}</strong> ({provisioningDevice.imei})</div>
                      </div>
                    )}
                  </div>

                  {/* STEP 2: Generate Certificate */}
                  {provisioningDevice && (
                    <div style={{ marginBottom: 40 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#0f172a", marginBottom: 16, display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, borderRadius: "50%", background: certUploadConfirmed ? "#10b981" : "#ec7211", color: "white", fontSize: 16, fontWeight: "bold" }}>
                          {certUploadConfirmed ? "✓" : "2"}
                        </span>
                        <span>Generate MQTT Certificate</span>
                      </div>

                      {!certUploadConfirmed ? (
                        <>
                          <div style={{ marginBottom: 16 }}>
                            <button type="button" className="btn btn-primary" onClick={generateCertificateSet} style={{ marginBottom: 12 }}>
                              Generate Certificates
                            </button>
                            <div style={{ fontSize: 12, color: "#64748b", marginTop: 8 }}>Click to generate the required MQTT certificates for this device</div>
                          </div>

                          {certificateState.rootCa.generated && (
                            <div style={{ display: "grid", gap: 10, marginBottom: 16 }}>
                              {[
                                { key: "rootCa", label: "Amazon Root CA", fileName: "AmazonRootCA1.pem" },
                                { key: "deviceCert", label: "Device Certificate", fileName: `${provisioningDevice.imei}-certificate.pem.crt` },
                                { key: "privateKey", label: "Private Key", fileName: `${provisioningDevice.imei}-private.pem.key` },
                              ].map((cert) => (
                                <div key={cert.key} style={{ padding: 12, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 6, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                  <div>
                                    <div style={{ fontWeight: 600, fontSize: 14 }}>{cert.label}</div>
                                    <div style={{ fontSize: 12, color: "#64748b" }}>{cert.fileName}</div>
                                  </div>
                                  <button type="button" className="btn btn-secondary" onClick={() => handleCertificateDownload(cert.key)}>
                                    Download
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          <label style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 600, padding: 12, background: "#fef3c7", border: "1px solid #fcd34d", borderRadius: 6 }}>
                            <input type="checkbox" checked={certUploadConfirmed} onChange={handleCertUploadConfirmation} />
                            I have uploaded all certificates to the device
                          </label>
                        </>
                      ) : (
                        <div style={{ padding: 12, background: "#ecfdf5", border: "1px solid #d1fae5", borderRadius: 6, color: "#065f46", fontSize: 14 }}>
                          <div style={{ fontWeight: 600 }}>✓ Certificates Generated & Uploaded</div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* STEP 3: Test Connection */}
                  {provisioningDevice && certUploadConfirmed && (
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#0f172a", marginBottom: 16, display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, borderRadius: "50%", background: "#ec7211", color: "white", fontSize: 16, fontWeight: "bold" }}>
                          3
                        </span>
                        <span>Test Device Connection</span>
                      </div>

                      <div style={{ marginBottom: 16 }}>
                        <button type="button" className="btn btn-primary" onClick={handleProvisioningSubscribe} disabled={!mqttConnected}>
                          {mqttConnected ? "Subscribe to Device Topic" : "Connect MQTT Broker First"}
                        </button>
                        <div style={{ fontSize: 12, color: "#64748b", marginTop: 8 }}>
                          Topic: <code style={{ background: "#f1f5f9", padding: "2px 6px", borderRadius: 4 }}>imei/{provisioningDevice.imei}/data</code>
                        </div>
                        <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                          Status: <strong style={{ color: mqttTestStatus === "connected" ? "#10b981" : "#ef4444" }}>{mqttTestStatus}</strong>
                        </div>
                      </div>

                      {mqttTestLogs.length > 0 && (
                        <div style={{ padding: 12, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 6, maxHeight: 300, overflowY: "auto" }}>
                          <div style={{ fontWeight: 600, marginBottom: 12, fontSize: 13 }}>Device Messages Received:</div>
                          {mqttTestLogs.map((entry, index) => (
                            <div key={index} style={{ marginBottom: 12, paddingBottom: 12, borderBottom: index < mqttTestLogs.length - 1 ? "1px solid #e5e7eb" : "none" }}>
                              <div style={{ fontSize: 11, color: "#64748b", marginBottom: 4 }}>{entry.time} • {entry.topic}</div>
                              <pre style={{ whiteSpace: "pre-wrap", margin: 0, fontFamily: "monospace", fontSize: 12, color: entry.status === "error" ? "#b91c1c" : "#0f172a", maxHeight: 150, overflowY: "auto" }}>
                                {entry.message}
                              </pre>
                            </div>
                          ))}
                        </div>
                      )}

                      {mqttTestLogs.length === 0 && (
                        <div style={{ padding: 12, background: "#f0fdf4", border: "1px solid #dcfce7", borderRadius: 6, color: "#15803d", fontSize: 13 }}>
                          Waiting for device messages on topic <code style={{ background: "rgba(0,0,0,0.1)", padding: "2px 6px", borderRadius: 4 }}>imei/{provisioningDevice.imei}/data</code>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: DEVICE DETAIL VIEW */}
          {activeTab === "detail" && (
            <div>
              {/* Search Bar at the top of Device Details tab */}
              <div className="card" style={{ marginBottom: "20px" }}>
                <div className="card-body">
                  <div style={{ position: "relative", maxWidth: "600px", margin: "0 auto" }} ref={searchContainerRef}>
                    <label className="form-label" style={{ fontWeight: 600, marginBottom: "8px", display: "block" }}>
                      Search and Select Device IMEI
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Enter 15-digit Device IMEI..."
                      value={searchQuery}
                      onFocus={() => setShowSearchDropdown(true)}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setShowSearchDropdown(true);
                      }}
                      style={{ fontSize: "14px", padding: "10px 12px" }}
                    />
                    {showSearchDropdown && searchQuery && (
                      <div
                        style={{
                          position: "absolute",
                          top: "65px",
                          left: 0,
                          right: 0,
                          backgroundColor: "#ffffff",
                          border: "1px solid #e5e7eb",
                          borderRadius: "6px",
                          zIndex: 100,
                          maxHeight: "200px",
                          overflowY: "auto",
                          boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1)"
                        }}
                      >
                        {searchResults.length > 0 ? (
                          searchResults.map((device) => (
                            <div
                              key={device.imei}
                              style={{
                                padding: "10px 12px",
                                cursor: "pointer",
                                borderBottom: "1px solid #f1f5f9",
                                fontSize: "13px"
                              }}
                              onClick={() => handleSelectImei(device.imei)}
                              onMouseEnter={(e) => (e.target.style.backgroundColor = "#f1f5f9")}
                              onMouseLeave={(e) => (e.target.style.backgroundColor = "transparent")}
                            >
                              <div style={{ fontWeight: 600, color: "#0f172a", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <span style={{ fontFamily: "monospace" }}>{device.imei}</span>
                                <span className={`badge ${getStatusBadgeClass(device.status)}`} style={{ fontSize: "10px", padding: "1px 6px" }}>{device.status}</span>
                              </div>
                              <div style={{ fontSize: "11px", color: "#94a3b8" }}>{device.name}</div>
                            </div>
                          ))
                        ) : (
                          <div style={{ padding: "10px 12px", fontSize: "13px", color: "#94a3b8" }}>No device found</div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {selectedDeviceDetail ? (
                <div className="device-detail-grid">
                  {/* Left Column: Device Attributes */}
                  <div>
                    <div className="card">
                      <div className="card-header">
                        <h3 className="card-title">Device: {selectedDeviceDetail.name}</h3>
                      </div>
                      <div className="card-body">
                        <div className="detail-section">
                          <h4 className="detail-section-title">Connection & Telemetry</h4>
                          <div className="detail-row">
                            <span className="detail-label">IMEI Identifier:</span>
                            <span className="detail-value" style={{ fontFamily: "monospace" }}>
                              {selectedDeviceDetail.imei}
                            </span>
                          </div>
                          <div className="detail-row">
                            <span className="detail-label">Connection Status:</span>
                            <span className="detail-value">
                              <span className={`badge ${getStatusBadgeClass(selectedDeviceDetail.status)}`}>
                                {selectedDeviceDetail.status}
                              </span>
                            </span>
                          </div>
                          <div className="detail-row">
                            <span className="detail-label">Last Seen:</span>
                            <span className="detail-value">
                              {selectedDeviceDetail.lastSeen
                                ? new Date(selectedDeviceDetail.lastSeen).toLocaleString()
                                : "--"}
                            </span>
                          </div>
                        </div>

                        {/* Latest Telemetry Snapshot (decoded) */}
                        <div className="detail-section">
                          <h4 className="detail-section-title">Latest Telemetry Snapshot</h4>
                          {selectedDeviceDetail.lastTelemetry ? (
                            <>
                              {buildDecodedFields(selectedDeviceDetail.lastTelemetry).map((field, i) => (
                                <div className="detail-row" key={i}>
                                  <span className="detail-label">{field.label}:</span>
                                  <span className="detail-value" style={!field.value ? { color: "#cbd5e1", fontStyle: "italic" } : {}}>
                                    {field.value ?? "--"}
                                  </span>
                                </div>
                              ))}
                            </>
                          ) : (
                            <p style={{ fontSize: "13px", color: "#9ca3af" }}>No telemetry data received for this device yet.</p>
                          )}
                        </div>

                        {/* Certificate Status */}
                        <div className="detail-section">
                          <h4 className="detail-section-title">Security Credentials Status</h4>
                          {selectedDeviceDetail.certificate ? (
                            <>
                              <div className="detail-row">
                                <span className="detail-label">Attached Thing Name:</span>
                                <span className="detail-value">{selectedDeviceDetail.certificate.thingName}</span>
                              </div>
                              <div className="detail-row">
                                <span className="detail-label">Certificate ID:</span>
                                <span className="detail-value" style={{ fontFamily: "monospace" }}>
                                  {selectedDeviceDetail.certificate.certificateId}
                                </span>
                              </div>
                              <div className="detail-row">
                                <span className="detail-label">Certificate Status:</span>
                                <span className="detail-value">
                                  <span className={`badge ${selectedDeviceDetail.certificate.certificateStatus === "ACTIVE" ? "badge-online" : "badge-warning"}`}>
                                    {selectedDeviceDetail.certificate.certificateStatus}
                                  </span>
                                </span>
                              </div>
                              <div className="detail-row">
                                <span className="detail-label">Expiry Date:</span>
                                <span className="detail-value">
                                  {new Date(selectedDeviceDetail.certificate.expiryDate).toLocaleDateString()}
                                </span>
                              </div>
                              <div className="detail-row">
                                <span className="detail-label">Last Rotation Date:</span>
                                <span className="detail-value">
                                  {selectedDeviceDetail.certificate.lastRotation === "Never"
                                    ? "Never"
                                    : new Date(selectedDeviceDetail.certificate.lastRotation).toLocaleString()}
                                </span>
                              </div>
                            </>
                          ) : (
                            <p style={{ fontSize: "13px", color: "#9ca3af" }}>No certificate attached.</p>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Right Column: Console & Command Logs */}
                  <div>
                    {/* Command Console */}
                    <div className="card">
                      <div className="card-header">
                        <h3 className="card-title">Teltonika Command Terminal</h3>
                      </div>
                      <div className="card-body">
                        <div className="console-output-box" style={{ marginTop: 0 }}>
                          <div className="terminal-history">
                            {consoleOutput || "No commands sent in this session."}
                            {pendingCommand && "\n⏳ Awaiting device response..."}
                          </div>
                          <div className="terminal-input-line">
                            <span className="terminal-prompt">{selectedDeviceDetail.imei}#</span>
                            <input
                              type="text"
                              className="terminal-input"
                              value={terminalInputText}
                              onChange={(e) => setTerminalInputText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && terminalInputText.trim()) {
                                  sendDeviceCommand(terminalInputText.trim());
                                  setTerminalInputText("");
                                }
                              }}
                              placeholder="Type command (e.g. GETGPS) & press Enter..."
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Command History */}
                    <div className="card">
                      <div className="card-header">
                        <h3 className="card-title">Command History Log</h3>
                      </div>
                      <div className="card-body">
                        <div className="history-list">
                          {selectedDeviceDetail.commands && selectedDeviceDetail.commands.length > 0 ? (
                            [...selectedDeviceDetail.commands].reverse().map((item, idx) => (
                              <div key={idx} className="history-item">
                                <div className="history-item-header">
                                  <span className="history-item-cmd">{item.command}</span>
                                  <span>{new Date(item.timestamp).toLocaleString()}</span>
                                </div>
                                <div className="history-item-resp">{item.response}</div>
                              </div>
                            ))
                          ) : (
                            <div style={{ color: "#9ca3af", textAlign: "center", fontSize: "13px" }}>
                              No command history recorded for this device.
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="card">
                  <div className="card-body">
                    <div className="empty-state">
                      <div className="empty-state-title">No device selected</div>
                      <div className="empty-state-desc">
                        Search and select a device IMEI above to inspect its details, telemetry history, and security credentials.
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {/* Side-by-Side Decode Modal */}
      {decodeModalData && (
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: "1000px", width: "95%" }}>
            <div className="modal-header">
              <h3 className="modal-title">Payload Inspector</h3>
              <button className="modal-close-btn" onClick={() => setDecodeModalData(null)}>
                x
              </button>
            </div>
            <div className="modal-body">
              <div className="decode-modal-grid">
                {/* Left: Raw JSON */}
                <div className="decode-panel">
                  <div className="decode-panel-title">Raw JSON</div>
                  <pre className="raw-pre" style={{ flex: 1, margin: 0 }}>
                    {JSON.stringify(decodeModalData.raw, null, 2)}
                  </pre>
                </div>

                {/* Right: Decoded View */}
                <div className="decode-panel">
                  <div className="decode-panel-title">Decoded Telemetry</div>
                  <div>
                    {decodeModalData.decoded.map((field, i) => (
                      <div className="decode-field-row" key={i}>
                        <span className="decode-field-label">{field.label}</span>
                        <span className={`decode-field-value ${field.value == null ? "missing" : ""}`}>
                          {field.value ?? "--"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <div
              style={{
                padding: "16px 20px",
                borderTop: "1px solid #e5e7eb",
                display: "flex",
                justifyContent: "flex-end"
              }}
            >
              <button className="btn btn-secondary" onClick={() => setDecodeModalData(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rotate Certificate File Upload Modal */}
      {showRotateCertModal && (
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: "550px" }}>
            <div className="modal-header">
              <h3 className="modal-title">Manual Certificate Rotation</h3>
              <button className="modal-close-btn" onClick={() => setShowRotateCertModal(false)}>
                x
              </button>
            </div>
            <form onSubmit={handleManualRotateSubmit}>
              <div className="modal-body">
                <div style={{ marginBottom: "16px", padding: "10px 14px", backgroundColor: "#f8fafc", borderRadius: "6px", border: "1px solid #e2e8f0" }}>
                  <div style={{ fontSize: "12px", color: "#64748b" }}>Target IMEI:</div>
                  <div style={{ fontSize: "14px", fontWeight: "700", color: "#0f172a", fontFamily: "monospace" }}>
                    {getTargetImei()}
                  </div>
                </div>

                {rotateError && (
                  <div style={{ padding: "10px", backgroundColor: "#fef2f2", color: "#b91c1c", borderRadius: "6px", fontSize: "13px", marginBottom: "14px", border: "1px solid #fca5a5" }}>
                    {rotateError}
                  </div>
                )}

                <div className="form-group">
                  <label className="form-label">1. Device Certificate (<code>.pem.crt</code> / <code>.crt</code>)</label>
                  <input
                    type="file"
                    accept=".crt,.pem,.pem.crt"
                    className="form-input"
                    onChange={(e) => setRotateDeviceCertFile(e.target.files[0] || null)}
                    required
                  />
                  {rotateDeviceCertFile && (
                    <div style={{ fontSize: "11px", color: "#059669", marginTop: "4px" }}>
                      Selected: <strong>{rotateDeviceCertFile.name}</strong> ({Math.round(rotateDeviceCertFile.size / 1024)} KB)
                    </div>
                  )}
                </div>

                <div className="form-group">
                  <label className="form-label">2. Private Key (<code>.pem.key</code> / <code>.key</code>)</label>
                  <input
                    type="file"
                    accept=".key,.pem,.pem.key"
                    className="form-input"
                    onChange={(e) => setRotatePrivateKeyFile(e.target.files[0] || null)}
                    required
                  />
                  {rotatePrivateKeyFile && (
                    <div style={{ fontSize: "11px", color: "#059669", marginTop: "4px" }}>
                      Selected: <strong>{rotatePrivateKeyFile.name}</strong> ({Math.round(rotatePrivateKeyFile.size / 1024)} KB)
                    </div>
                  )}
                </div>

                <div className="form-group">
                  <label className="form-label">3. Root CA Certificate (<code>AmazonRootCA1.pem</code>)</label>
                  <input
                    type="file"
                    accept=".pem,.crt"
                    className="form-input"
                    onChange={(e) => setRotateRootCaFile(e.target.files[0] || null)}
                    required
                  />
                  {rotateRootCaFile && (
                    <div style={{ fontSize: "11px", color: "#059669", marginTop: "4px" }}>
                      Selected: <strong>{rotateRootCaFile.name}</strong> ({Math.round(rotateRootCaFile.size / 1024)} KB)
                    </div>
                  )}
                </div>

                <p style={{ fontSize: "12px", color: "#64748b", marginTop: "12px", lineHeight: "1.4" }}>
                  Uploading these 3 security credentials will replace the device certificates, issue an updated Certificate ID, and trigger the MQTT rotation command.
                </p>
              </div>
              <div
                style={{
                  padding: "16px 20px",
                  borderTop: "1px solid #e5e7eb",
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: "10px"
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowRotateCertModal(false)}
                  disabled={rotateSubmitting}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={rotateSubmitting}>
                  {rotateSubmitting ? "Uploading & Rotating..." : "Upload & Rotate Certificate"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

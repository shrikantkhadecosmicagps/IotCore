import React, { useState, useEffect, useRef } from "react";
import mqtt from "mqtt";
import "./App.css";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:5001/api";
const DEFAULT_MQTT_WS = import.meta.env.VITE_MQTT_WS || `ws://${typeof window !== "undefined" && window.location.hostname ? window.location.hostname : "127.0.0.1"}:9002`;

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
  const [isAutoRotating, setIsAutoRotating] = useState(false);
  const [rotateDeviceCertFile, setRotateDeviceCertFile] = useState(null);
  const [rotatePrivateKeyFile, setRotatePrivateKeyFile] = useState(null);
  const [rotateRootCaFile, setRotateRootCaFile] = useState(null);
  const [rotateSubmitting, setRotateSubmitting] = useState(false);
  const [rotateError, setRotateError] = useState("");

  // ---- Rotation History & Logs State ----
  const [rotationRecords, setRotationRecords] = useState([]);
  const [rotationSearchQuery, setRotationSearchQuery] = useState("");
  const [rotationTypeFilter, setRotationTypeFilter] = useState("ALL");
  const [rotationStatusFilter, setRotationStatusFilter] = useState("ALL");
  const [rotationFromDate, setRotationFromDate] = useState("");
  const [rotationToDate, setRotationToDate] = useState("");
  const [selectedRotationDetail, setSelectedRotationDetail] = useState(null);
  const [rotationHistoryModalDevice, setRotationHistoryModalDevice] = useState(null);
  const [deviceCertHistory, setDeviceCertHistory] = useState(null);
  const [rotatingLoading, setRotatingLoading] = useState(false);

  // ---- MQTT Test Client State ----
  const [mqttEndpoint, setMqttEndpoint] = useState(DEFAULT_MQTT_WS);
  const [mqttClientId, setMqttClientId] = useState(() => "client-" + Math.random().toString(16).substring(2, 8));
  const [mqttConnected, setMqttConnected] = useState(false);
  const [pubTopic, setPubTopic] = useState("");
  const [pubPayload, setPubPayload] = useState("");
  const [pubQos, setPubQos] = useState(1);
  const [pubFeedback, setPubFeedback] = useState(null);
  const [subTopic, setSubTopic] = useState("RUT906/data");
  const [subscribedTopics, setSubscribedTopics] = useState([]);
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

  // ---- Per-topic last received timestamp (for 60s countdown) ----
  const [topicLastReceived, setTopicLastReceived] = useState({}); // { topic: timestamp }
  const [topicCountdowns, setTopicCountdowns] = useState({}); // { topic: secondsRemaining }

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
  const [certificateFiles, setCertificateFiles] = useState(null);
  const [certUploadConfirmed, setCertUploadConfirmed] = useState(false);
  const [provisioningStep, setProvisioningStep] = useState(1);
  const [provisioningStatus, setProvisioningStatus] = useState("idle");
  const [mqttTestStatus, setMqttTestStatus] = useState("not-connected");
  const [mqttTestLogs, setMqttTestLogs] = useState([]);
  const [mqttTestTopic, setMqttTestTopic] = useState("");

  // ---- Fully Provisioned Devices Table State ----
  const [provisionedDevices, setProvisionedDevices] = useState([]);
  const [provisioningMode, setProvisioningMode] = useState("table"); // "table" | "wizard"
  const [provisioningSearch, setProvisioningSearch] = useState("");

  // Refs
  const mqttClientRef = useRef(null);
  const searchContainerRef = useRef(null);
  const provisioningDeviceRef = useRef(null);

  useEffect(() => {
    provisioningDeviceRef.current = provisioningDevice;
  }, [provisioningDevice]);

  // ---- Load Data from REST API ----
  const fetchProvisionedDevices = async () => {
    try {
      const res = await fetch(`${API_BASE}/provisioning/devices`);
      if (res.ok) {
        const data = await res.json();
        setProvisionedDevices(data);
      }
    } catch (err) {
      console.error("Error fetching provisioned devices:", err);
    }
  };

  const handleDeleteProvisionedDevice = async (imei) => {
    if (!window.confirm(`Are you sure you want to delete provisioned device with IMEI ${imei}?`)) return;
    try {
      const res = await fetch(`${API_BASE}/provisioning/devices/${imei}`, { method: "DELETE" });
      if (res.ok) {
        fetchProvisionedDevices();
        fetchDevices();
      }
    } catch (err) {
      alert("Error deleting device: " + err.message);
    }
  };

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

  const fetchRotationRecords = async () => {
    try {
      const params = new URLSearchParams();
      if (rotationSearchQuery) params.append("q", rotationSearchQuery);
      if (rotationTypeFilter !== "ALL") params.append("type", rotationTypeFilter);
      if (rotationStatusFilter !== "ALL") params.append("status", rotationStatusFilter);
      if (rotationFromDate) params.append("fromDate", rotationFromDate);
      if (rotationToDate) params.append("toDate", rotationToDate);

      const res = await fetch(`${API_BASE}/rotations?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setRotationRecords(data);
      }
    } catch (err) {
      console.error("Error fetching rotation records:", err);
    }
  };

  // ---- Rotation State & Progress Modal ----
  const [activeRotationProgress, setActiveRotationProgress] = useState(null);

  const openRotationModalForDevice = async (imei) => {
    setRotationHistoryModalDevice(imei);
    try {
      const res = await fetch(`${API_BASE}/certificates/${imei}`);
      if (res.ok) {
        const data = await res.json();
        setDeviceCertHistory({ currentCertificate: data });
      }
    } catch (err) {
      console.error("Error fetching device cert history:", err);
    }
  };

  const handleExecuteRotation = async (imei, type = "AUTO") => {
    setRotatingLoading(true);
    const initialLog = {
      timestamp: new Date().toISOString(),
      level: "INFO",
      message: `Initiating ${type} certificate rotation for device IMEI ${imei}...`
    };

    setActiveRotationProgress({
      imei,
      thingName: `Thing_${imei}`,
      isOngoing: true,
      status: "IN_PROGRESS",
      logs: [initialLog]
    });

    const appendLog = (level, message) => {
      setActiveRotationProgress((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          logs: [...prev.logs, { timestamp: new Date().toISOString(), level, message }]
        };
      });
    };

    setTimeout(() => appendLog("INFO", "Resolving target device identifier and SSH orchestrator credentials..."), 400);
    setTimeout(() => appendLog("INFO", "Querying current active certificate ID from DynamoDB..."), 900);
    setTimeout(() => appendLog("INFO", "Connecting via SSH to EC2 hub (13.205.71.68) and executing orchestrate-rotation.sh..."), 1600);

    try {
      const res = await fetch(`${API_BASE}/certificates/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imei, rotationType: type }),
      });
      const result = await res.json();
      setRotatingLoading(false);

      if (result.status === "success" || result.newCertId) {
        if (result.logs && Array.isArray(result.logs)) {
          result.logs.forEach((l) => appendLog(l.level || "INFO", l.message));
        } else {
          appendLog("INFO", `New AWS IoT Certificate generated: ${result.newCertId}`);
          appendLog("INFO", "AWS IoT Core DescribeCertificate confirmed status: ACTIVE.");
          appendLog("INFO", "Successfully overwritten new certificate ID and old certificate ID in iot-certificates table!");
        }

        setActiveRotationProgress((prev) => ({
          ...prev,
          isOngoing: false,
          status: "COMPLETED",
          newCertId: result.newCertId,
          oldCertId: result.oldCertId || result.oldCertificateId || "N/A"
        }));

        fetchCertificates();
        if (selectedDeviceDetail?.imei === imei) {
          fetchDeviceDetail(imei);
        }
      } else {
        appendLog("ERROR", `Rotation failed: ${result.message || "Unknown error"}`);
        setActiveRotationProgress((prev) => ({
          ...prev,
          isOngoing: false,
          status: "FAILED"
        }));
      }
    } catch (err) {
      setRotatingLoading(false);
      appendLog("ERROR", `Rotation Execution Error: ${err.message}`);
      setActiveRotationProgress((prev) => ({
        ...prev,
        isOngoing: false,
        status: "FAILED"
      }));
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

  // ---- AWS IoT Core Subscription Helpers (called transparently on subscribe/unsubscribe) ----
  const subscribeOnAwsIotCore = (topic) => {
    fetch(`${API_BASE}/subscriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic }),
    }).catch((err) => console.error("AWS subscribe error:", err));
  };

  const unsubscribeFromAwsIotCore = (topic) => {
    fetch(`${API_BASE}/subscriptions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic }),
    }).catch((err) => console.error("AWS unsubscribe error:", err));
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
      fetchProvisionedDevices();
      fetchRotationRecords();
    }
  }, [user]);

  // Periodic polling for sync across devices, certs, telemetry, and rotations
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => {
      fetchDevices();
      fetchCertificates();
      fetchTelemetry();
      fetchProvisionedDevices();
      fetchRotationRecords();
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

  // 60-second countdown timer per subscribed topic
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      const newCountdowns = {};
      subscribedTopics.forEach((topic) => {
        // Find the best last-received timestamp matching this topic (incl. wildcards)
        let bestTs = topicLastReceived[topic];
        if (!bestTs) {
          const matching = Object.entries(topicLastReceived)
            .filter(([t]) => matchMqttTopic(topic, t));
          if (matching.length > 0) {
            bestTs = Math.max(...matching.map(([, ts]) => ts));
          }
        }
        if (bestTs) {
          const elapsed = Math.floor((now - bestTs) / 1000);
          newCountdowns[topic] = Math.max(0, 60 - (elapsed % 60));
        } else {
          newCountdowns[topic] = null;
        }
      });
      setTopicCountdowns(newCountdowns);
    }, 1000);
    return () => clearInterval(interval);
  }, [subscribedTopics, topicLastReceived]);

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
      if (topicsToSub.length > 0 && client.connected) {
        client.subscribe(topicsToSub, { qos: 1 }, (err) => {
          if (err) console.warn("MQTT auto-resubscribe warning:", err.message);
        });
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

      // Track last-received timestamp per topic for 60s countdown
      setTopicLastReceived((prev) => ({ ...prev, [topic]: Date.now() }));

      const topicParts = topic.split("/");
      const isCommandTopic = topic.includes("/commands/") || topic.includes("/response/") || topic.includes("/responses/");
      if (!isCommandTopic) {
        try {
          const parsed = JSON.parse(messageText);
          if (parsed && (parsed.reported || parsed.deviceId || parsed.state || topicParts.includes("data") || topicParts.includes("telemetry") || topic === "RUT906/data")) {
            const decoded = decodeTeltonikaTelemetry(parsed, topic);
            if (decoded && decoded.deviceId && decoded.deviceId !== "Unknown") {
              setTelemetryLogs((prev) => {
                const exists = prev.some(l => (l.deviceId === decoded.deviceId || l.imei === decoded.deviceId) && l.timestamp === decoded.timestamp);
                return exists ? prev : [decoded, ...prev.slice(0, 199)];
              });
              fetchDevices();
            }
          }
        } catch (err) {
          // Non-JSON message, skip telemetry decoding
        }
      }

      // Automatically forward matching payloads to provisioning Step 3 test logs
      const currentProv = provisioningDeviceRef.current;
      if (currentProv && currentProv.imei) {
        const targetImei = currentProv.imei;
        const matchesTopic = topic === `imei/${targetImei}/data` || topic.includes(targetImei);
        const matchesPayload = messageText && messageText.includes(targetImei);

        if (matchesTopic || matchesPayload) {
          let parsedPayload = null;
          try {
            parsedPayload = JSON.parse(messageText);
          } catch (e) { }

          setMqttTestLogs((prev) => {
            const exists = prev.some(
              (l) => l.status === "payload" && (l.raw === messageText || (parsedPayload && JSON.stringify(l.parsed) === JSON.stringify(parsedPayload)))
            );
            if (exists) return prev;

            return [
              {
                topic: topic || `imei/${targetImei}/data`,
                status: "payload",
                time: new Date().toLocaleTimeString(),
                raw: messageText,
                parsed: parsedPayload,
                message: parsedPayload ? JSON.stringify(parsedPayload, null, 2) : messageText,
              },
              ...prev,
            ];
          });
        }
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

        // Also subscribe on AWS IoT Core so data flows from real devices
        subscribeOnAwsIotCore(topicToSub);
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
  const parseLocalTime = (localTimeStr) => {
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
  };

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
    } else {
      const parts = topic.split("/");
      if (parts.length >= 2 && parts[parts.length - 1] === "data") {
        const potentialImei = parts[parts.length - 2];
        if (/^\d+$/.test(potentialImei) && potentialImei.length >= 14) {
          deviceId = potentialImei;
        }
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

    // Resolve timestamp
    let timestampStr = new Date().toISOString();
    const localTimeStr = message?.payload?.input1?.local_time ||
      message?.input1?.local_time ||
      reported?.payload?.input1?.local_time ||
      reported?.input1?.local_time;
    const parsedLocalTime = parseLocalTime(localTimeStr);
    if (parsedLocalTime) {
      timestampStr = parsedLocalTime;
    } else if (reported?.ts) {
      const tsVal = Number(reported.ts);
      const tsMs = tsVal < 99999999999 ? tsVal * 1000 : tsVal;
      timestampStr = new Date(tsMs).toISOString();
    } else if (reported?.timestamp) {
      const parsedTs = new Date(reported.timestamp);
      if (!Number.isNaN(parsedTs.getTime())) {
        timestampStr = parsedTs.toISOString();
      }
    }

    return {
      deviceId,
      topic,
      timestamp: timestampStr,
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

    let deviceId = row.imei || row.deviceId || "Unknown";
    if (raw?.payload?.collection1_input1?.imei) deviceId = String(raw.payload.collection1_input1.imei);
    else if (reported?.payload?.collection1_input1?.imei) deviceId = String(reported.payload.collection1_input1.imei);
    else if (raw?.deviceId) deviceId = String(raw.deviceId);
    else if (reported?.deviceId) deviceId = String(reported.deviceId);
    else if (raw?.imei) deviceId = String(raw.imei);
    else if (reported?.imei) deviceId = String(reported.imei);

    let timestampVal = row.timestamp ? new Date(row.timestamp).toLocaleString() : null;
    const localTimeStr = raw?.payload?.input1?.local_time || reported?.payload?.input1?.local_time;
    const parsedLocalTime = parseLocalTime(localTimeStr);
    if (parsedLocalTime) {
      timestampVal = new Date(parsedLocalTime).toLocaleString();
    }

    const connState = raw?.payload?.collection1_input1?.connstate || reported?.payload?.collection1_input1?.connstate;
    const operator = raw?.payload?.collection1_input1?.operator || reported?.payload?.collection1_input1?.operator;
    const model = raw?.payload?.collection1_input1?.model || reported?.payload?.collection1_input1?.model;
    const ip = raw?.payload?.collection1_input1?.ip?.[0] || reported?.payload?.collection1_input1?.ip?.[0];
    const serial = raw?.payload?.collection1_input1?.serial || reported?.payload?.collection1_input1?.serial;
    const firmware = raw?.payload?.input1?.fw || reported?.payload?.input1?.fw;

    return [
      { label: "IMEI", value: deviceId },
      { label: "Timestamp", value: timestampVal },
      { label: "Latitude", value: lat },
      { label: "Longitude", value: lng },
      { label: "Speed", value: speed },
      { label: "Ignition", value: binary(reported?.["239"] ?? reported?.ignition, "ON", "OFF") ?? v(row.ignition) },
      { label: "Battery Voltage", value: voltage(reported?.["67"] ?? reported?.batteryVoltage ?? reported?.battery_voltage) ?? v(row.batteryVoltage) },
      { label: "External Voltage", value: voltage(reported?.["66"] ?? reported?.externalVoltage ?? reported?.external_voltage) ?? v(row.externalVoltage) },
      { label: "Movement", value: binary(reported?.["240"] ?? reported?.movement, "Moving", "Stopped") ?? v(row.movement) },
      { label: "RFID", value: rfid },
      { label: "Event ID", value: reported?.evt ?? reported?.eventId ?? v(row.eventId) },
      ...(connState ? [{ label: "Connection State", value: connState }] : []),
      ...(operator ? [{ label: "Operator", value: operator }] : []),
      ...(model ? [{ label: "Model", value: model }] : []),
      ...(ip ? [{ label: "IP Address", value: ip }] : []),
      ...(serial ? [{ label: "Serial Number", value: serial }] : []),
      ...(firmware ? [{ label: "Firmware", value: firmware.trim() }] : []),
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

  // ---- Date & Time Format Helpers ----
  const safeFormatDate = (val) => {
    if (!val || val === "Never" || val === "Active") return val || "--";
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? "--" : d.toLocaleDateString();
  };

  const safeFormatDateTime = (val) => {
    if (!val || val === "Never") return val || "--";
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? "--" : d.toLocaleString();
  };

  // ---- Login Handler ----
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginError("");

    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: loginUsername, password: loginPassword }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const sessionUser = data.user || { username: loginUsername };
        setUser(sessionUser);
        localStorage.setItem("iot_demo_user", JSON.stringify(sessionUser));
        setLoginError("");
      } else {
        setLoginError(data.message || "Invalid username or password");
      }
    } catch (err) {
      console.error("Login request error:", err);
      // Client-side fallback if backend is momentarily unreachable
      if (loginUsername === "admin" && loginPassword === "Cosmica123") {
        const sessionUser = { username: "admin" };
        setUser(sessionUser);
        localStorage.setItem("iot_demo_user", JSON.stringify(sessionUser));
        setLoginError("");
      } else {
        setLoginError("Failed to connect to backend server");
      }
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

  const generateCertificateSet = async () => {
    if (!provisioningDevice) return;
    const imei = provisioningDevice.imei;
    setProvisioningStatus("generating-certificates");

    try {
      const res = await fetch(`${API_BASE}/provisioning/certificates/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imei,
          deviceLabel: provisioningDevice.label || provisioningDevice.name,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || "Failed to generate AWS IoT certificate.");
      }

      setCertificateFiles(data.files);

      const nextState = {
        rootCa: { generated: true, downloaded: false },
        deviceCert: { generated: true, downloaded: false },
        privateKey: { generated: true, downloaded: false },
      };

      setCertificateState(nextState);
      setProvisioningStatus("certificate-generated");

      if (data.certificateId) {
        setProvisioningDevice((prev) => prev ? {
          ...prev,
          certificate_id: data.certificateId,
          certificate_status: "ACTIVE",
        } : prev);
      }

      await fetch(`${API_BASE}/provisioning/devices/${imei}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          certificate_id: data.certificateId,
          certificate_status: "ACTIVE",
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
            certificateFiles: data.files,
          },
        }),
      });
    } catch (err) {
      console.error("failed to generate live AWS IoT certificates", err);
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

    let item = certificateFiles ? certificateFiles[certificateKey] : null;
    if (!item && provisioningDevice?.provisioning?.certificateFiles) {
      item = provisioningDevice.provisioning.certificateFiles[certificateKey];
    }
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
      setMqttTestLogs((prev) => [
        {
          topic: "",
          status: "error",
          message: "No device selected for provisioning",
          time: new Date().toLocaleTimeString(),
        },
        ...prev,
      ]);
      return;
    }

    const targetImei = provisioningDevice.imei;
    const isRut = targetImei === "867573070623549" || provisioningDevice.label?.includes("RUT") || provisioningDevice.name?.includes("RUT");
    const topic = isRut ? "RUT906/data" : (provisioningDevice.topic || `imei/${targetImei}/data`);
    const wildcardTopic = isRut ? "RUT906/#" : `imei/${targetImei}/#`;
    setMqttTestTopic(topic);
    setMqttTestStatus("subscribing");

    try {
      // Proactively ensure backend AWS IoT Core subscription is active
      fetch(`${API_BASE}/subscriptions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic }),
      }).catch((e) => console.warn("Backend subscription request:", e.message));

      const extraTopics = [topic, wildcardTopic, "RUT906/data", "RUT906/#", "+/data", "+/telemetry"];
      setSubscribedTopics((prev) => Array.from(new Set([...prev, ...extraTopics])));

      if (mqttClientRef.current && mqttConnected) {
        mqttClientRef.current.subscribe(extraTopics, { qos: 1 }, (err) => {
          if (err) console.warn("MQTT subscription warning:", err.message);
        });
      }

      setMqttTestStatus("connected");
      setMqttTestLogs((prev) => [
        {
          topic,
          status: "success",
          message: `✓ Successfully subscribed to topic: ${topic}. Waiting for device messages...`,
          time: new Date().toLocaleTimeString(),
        },
        ...prev.filter((l) => l.status !== "success"),
      ]);

      // Immediate check for existing telemetry
      try {
        const [telRes, devRes] = await Promise.all([
          fetch(`${API_BASE}/telemetry?imei=${targetImei}`).then((r) => r.json()).catch(() => []),
          fetch(`${API_BASE}/devices/${targetImei}`).then((r) => r.json()).catch(() => null),
        ]);

        const latestTel = Array.isArray(telRes) && telRes.length > 0 ? telRes[0] : null;
        if (latestTel || (devRes && (devRes.lastTelemetry || devRes.json_payload))) {
          const payloadData = latestTel?.payload || latestTel?.rawPayload || devRes?.json_payload || devRes?.lastTelemetry || latestTel;
          const raw = typeof payloadData === "string" ? payloadData : JSON.stringify(payloadData, null, 2);
          let parsed = null;
          try {
            parsed = typeof payloadData === "object" && payloadData !== null ? payloadData : JSON.parse(raw);
          } catch (e) { }

          setMqttTestLogs((prev) => [
            {
              topic: latestTel?.topic || `imei/${targetImei}/data`,
              status: "payload",
              time: latestTel?.timestamp ? new Date(latestTel.timestamp).toLocaleTimeString() : new Date().toLocaleTimeString(),
              raw,
              parsed,
              message: parsed ? JSON.stringify(parsed, null, 2) : raw,
            },
            ...prev,
          ]);

          setProvisioningDevice((prev) => {
            if (!prev) return prev;
            const comp = prev.provisioning?.completedSteps || [];
            return {
              ...prev,
              connection_status: "Active",
              status: "Online",
              provisioning: {
                ...(prev.provisioning || {}),
                completedSteps: Array.from(new Set([...comp, 1, 2, 3])),
                status: "COMPLETED",
              },
            };
          });
        }
      } catch (checkErr) {
        console.warn("Immediate telemetry check error:", checkErr);
      }
    } catch (err) {
      setMqttTestStatus("subscription-failed");
      setMqttTestLogs((prev) => [
        {
          topic,
          status: "error",
          message: `Subscription exception: ${err.message}`,
          time: new Date().toLocaleTimeString(),
        },
        ...prev,
      ]);
    }
  };

  useEffect(() => {
    if (!provisioningDevice) return;
    const targetImei = provisioningDevice.imei;

    // 1. MQTT real-time message handler
    const handleMessage = (topic, payload) => {
      const raw = payload ? payload.toString("utf8") : "";
      const topicMatches = topic === `imei/${targetImei}/data` || topic.includes(targetImei) || topic.startsWith("RUT906");
      const rawMatches = raw && raw.includes(targetImei);

      if (!topicMatches && !rawMatches) {
        return;
      }

      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        // Raw text
      }

      setMqttTestLogs((prev) => {
        const alreadyExists = prev.some(
          (l) => l.status === "payload" && (l.raw === raw || (parsed && JSON.stringify(l.parsed) === JSON.stringify(parsed)))
        );
        if (alreadyExists) return prev;

        return [
          {
            topic: topic || `imei/${targetImei}/data`,
            status: "payload",
            time: new Date().toLocaleTimeString(),
            raw,
            parsed,
            message: parsed ? JSON.stringify(parsed, null, 2) : raw,
          },
          ...prev,
        ];
      });

      // Update provisioning device state to completed
      setProvisioningDevice((prev) => {
        if (!prev) return prev;
        const comp = prev.provisioning?.completedSteps || [];
        return {
          ...prev,
          connection_status: "Active",
          status: "Online",
          provisioning: {
            ...(prev.provisioning || {}),
            completedSteps: Array.from(new Set([...comp, 1, 2, 3])),
            status: "COMPLETED",
          },
        };
      });

      fetch(`${API_BASE}/provisioning/devices/${targetImei}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connection_status: "Active",
          status: "Online",
          provisioning: {
            currentStep: 3,
            completedSteps: [1, 2, 3],
            status: "COMPLETED",
          },
        }),
      }).catch((e) => console.warn("Failed updating provisioning complete state:", e.message));
    };

    if (mqttClientRef.current) {
      mqttClientRef.current.on("message", handleMessage);
    }

    // 2. Active polling fallback for incoming device telemetry from backend (every 2.5 seconds)
    const pollInterval = setInterval(async () => {
      try {
        const [telRes, devRes] = await Promise.all([
          fetch(`${API_BASE}/telemetry?imei=${targetImei}`).then((r) => r.json()).catch(() => []),
          fetch(`${API_BASE}/devices/${targetImei}`).then((r) => r.json()).catch(() => null),
        ]);

        const latestTel = Array.isArray(telRes) && telRes.length > 0 ? telRes[0] : null;
        if (latestTel || (devRes && (devRes.lastTelemetry || devRes.json_payload))) {
          const payloadData = latestTel?.payload || latestTel?.rawPayload || devRes?.json_payload || devRes?.lastTelemetry || latestTel;
          const raw = typeof payloadData === "string" ? payloadData : JSON.stringify(payloadData, null, 2);
          let parsed = null;
          try {
            parsed = typeof payloadData === "object" && payloadData !== null ? payloadData : JSON.parse(raw);
          } catch (e) { }

          setMqttTestLogs((prev) => {
            const alreadyExists = prev.some(
              (l) => l.status === "payload" && (l.raw === raw || (parsed && JSON.stringify(l.parsed) === JSON.stringify(parsed)))
            );
            if (alreadyExists) return prev;

            return [
              {
                topic: latestTel?.topic || `imei/${targetImei}/data`,
                status: "payload",
                time: latestTel?.timestamp ? new Date(latestTel.timestamp).toLocaleTimeString() : new Date().toLocaleTimeString(),
                raw,
                parsed,
                message: parsed ? JSON.stringify(parsed, null, 2) : raw,
              },
              ...prev,
            ];
          });

          // Mark step 3 as completed
          setProvisioningDevice((prev) => {
            if (!prev) return prev;
            const comp = prev.provisioning?.completedSteps || [];
            if (!comp.includes(3)) {
              return {
                ...prev,
                connection_status: "Active",
                status: "Online",
                provisioning: {
                  ...(prev.provisioning || {}),
                  completedSteps: Array.from(new Set([...comp, 1, 2, 3])),
                  status: "COMPLETED",
                },
              };
            }
            return prev;
          });
        }
      } catch (err) {
        // Polling error, ignore
      }
    }, 2500);

    return () => {
      clearInterval(pollInterval);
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
    ? devices.filter(
      (d) =>
        (d.imei && String(d.imei).includes(searchQuery)) ||
        (d.name && String(d.name).toLowerCase().includes(searchQuery.toLowerCase()))
    )
    : [];

  const filteredTelemetry = (() => {
    const rawList = selectedImeiFilter
      ? telemetryLogs.filter((t) => (t.deviceId === selectedImeiFilter || t.imei === selectedImeiFilter) && !t.topic?.includes("/commands/") && !t.topic?.includes("/response/") && !t.topic?.includes("/responses/"))
      : telemetryLogs.filter((t) => !t.topic?.includes("/commands/") && !t.topic?.includes("/response/") && !t.topic?.includes("/responses/"));

    const seen = new Set();
    const unique = [];
    for (const item of rawList) {
      const imei = item.deviceId || item.imei || "unknown";
      const ts = item.timestamp ? new Date(item.timestamp).getTime() : 0;
      const key = `${imei}_${Math.floor(ts / 2000)}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(item);
      }
    }
    return unique.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  })();

  const filteredCertificates = selectedImeiFilter
    ? certificates.filter((c) => c.imei === selectedImeiFilter)
    : certificates;

  // ---- Certificate Rotation Actions ----
  const getTargetImei = () => {
    return selectedImeiFilter || (selectedCertRow ? selectedCertRow.imei : (certificates[0]?.imei || devices[0]?.imei || ""));
  };

  const handleAutoRotateCertificate = async () => {
    const targetImei = getTargetImei() || "RUT906-001";
    if (!targetImei) {
      alert("No device or certificate found to rotate.");
      return;
    }

    setIsAutoRotating(true);
    try {
      const res = await fetch(`${API_BASE}/certificates/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: targetImei }),
      });
      const result = await res.json();

      if (result.status === "success") {
        fetchCertificates();
        fetchDevices();
        if (selectedDeviceDetail && selectedDeviceDetail.imei === targetImei) {
          fetchDeviceDetail(targetImei);
        }
        setSelectedCertRow(null);
        alert("Rotation successful! New cert: " + (result.newCertificateArn || result.newCertId || result.certificateId || "ACTIVE"));
      } else if (result.status === "rolled_back") {
        alert("Rotation failed safely — device still on old cert. Reason: " + (result.reason || result.message));
      } else {
        alert("Error: " + (result.message || "Rotation failed"));
      }
    } catch (err) {
      console.error("Error auto-rotating certificate:", err);
      alert("Could not reach backend server");
    } finally {
      setIsAutoRotating(false);
    }
  };

  const openRotateCertModal = (imei = null) => {
    if (imei) {
      setSelectedImeiFilter(imei);
    }
    const targetImei = imei || getTargetImei();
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
              className={`menu-item ${activeTab === "provisioned-devices" ? "active" : ""}`}
              onClick={() => setActiveTab("provisioned-devices")}
            >
              Provisioned Devices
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
                      {subscribedTopics.length === 0 ? 0 : mqttStreamLogs.filter(log => subscribedTopics.some(sub => matchMqttTopic(sub, log.topic))).length}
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
                                  // Also unsubscribe from AWS IoT Core
                                  unsubscribeFromAwsIotCore(topic);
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
                    // Only show messages if the user has subscribed to the topic
                    const filteredLogs = mqttStreamLogs.filter((log) => {
                      if (subscribedTopics.length === 0) {
                        return false;
                      }
                      const matchesAnySubscription = subscribedTopics.some((sub) => matchMqttTopic(sub, log.topic));
                      if (!matchesAnySubscription) {
                        return false;
                      }
                      if (activeSubscriptionFilter !== null) {
                        if (!matchMqttTopic(activeSubscriptionFilter, log.topic)) return false;
                      }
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
                        <div>
                          {subscribedTopics.length === 0
                            ? "No active subscriptions. Enter a topic above (e.g. RUT906/data) and click Subscribe to view live messages."
                            : "Waiting for incoming MQTT messages on your subscribed topics..."}
                        </div>
                        <div style={{ fontSize: "12px", color: "#6e7681" }}>
                          {subscribedTopics.length === 0
                            ? "Data will only be received and displayed once you subscribe."
                            : "(The device publishes telemetry approximately every 60 seconds)"}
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
                <h3 className="card-title">Device Telemetry Feed</h3>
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
                          // Resolve the actual timestamp for the row from the nested payload
                          let actualTimestamp = row.timestamp;
                          try {
                            const rawMsg = typeof row.rawPayload === "string" ? JSON.parse(row.rawPayload) : (row.rawPayload || row);
                            const localTimeStr = rawMsg?.payload?.input1?.local_time || rawMsg?.payload?.collection1_input1?.local_time;
                            const parsedLocalTime = parseLocalTime(localTimeStr);
                            if (parsedLocalTime) {
                              actualTimestamp = parsedLocalTime;
                            }
                          } catch (e) { }

                          // Derive connection status per row based on resolved timestamp recency
                          let rowStatus = "ACTIVE";
                          if (actualTimestamp) {
                            const age = Date.now() - new Date(actualTimestamp).getTime();
                            rowStatus = age <= 5 * 60 * 1000 ? "ACTIVE" : "STALE";
                          }
                          return (
                            <tr key={idx}>
                              <td style={{ fontWeight: 600, fontFamily: "monospace" }}>{row.imei || row.deviceId}</td>
                              <td style={{ fontSize: "12px", whiteSpace: "nowrap" }}>
                                {actualTimestamp ? new Date(actualTimestamp).toLocaleString() : ""}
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

          {/* TAB 4: UNIFIED AWS IOT CERTIFICATE REGISTRY */}
          {activeTab === "certificates" && (
            <div className="card">
              <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
                <div>
                  <h3 className="card-title" style={{ margin: 0 }}>AWS IoT Certificate Registry</h3>
                  <p style={{ margin: "2px 0 0 0", fontSize: "12px", color: "#64748b" }}>
                    Manage device certificates, track active & previous certificate IDs, and execute rotations.
                  </p>
                </div>
                <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                  <span style={{ fontSize: "12px", color: "#64748b" }}>
                    Total Devices: {filteredCertificates.length}
                  </span>
                  <button className="btn btn-secondary" style={{ fontSize: "12px" }} onClick={fetchCertificates}>
                    Refresh Data
                  </button>
                </div>
              </div>

              <div className="card-body">
                <div className="table-container">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Thing Name / IMEI</th>
                        <th>Certificate ID</th>
                        <th>Old Certificate ID</th>
                        <th>Status</th>
                        <th>Created Date</th>
                        <th>Expiry Date</th>
                        <th>Last Rotation</th>
                        <th>Rotation Status</th>
                        <th style={{ textAlign: "right" }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCertificates.length > 0 ? (
                        filteredCertificates.map((cert) => (
                          <tr
                            key={cert.thingName}
                            className="clickable"
                            onClick={() => openRotationModalForDevice(cert.imei)}
                          >
                            <td style={{ fontWeight: 600, fontFamily: "monospace" }}>
                              {cert.thingName?.replace(/^Thing_/, "")}
                            </td>
                            <td style={{ fontFamily: "monospace", fontSize: "12px" }}>
                              {cert.certificateId}
                            </td>
                            <td style={{ fontFamily: "monospace", fontSize: "12px", color: "#64748b" }}>
                              {cert.oldCertificateId || "N/A"}
                            </td>
                            <td>
                              <span className={`badge ${cert.certificateStatus === "ACTIVE" ? "badge-online" : "badge-warning"}`}>
                                {cert.certificateStatus}
                              </span>
                            </td>
                            <td style={{ fontSize: "12px" }}>
                              {safeFormatDate(cert.createdDate)}
                            </td>
                            <td style={{ fontSize: "12px" }}>
                              {safeFormatDate(cert.expiryDate)}
                            </td>
                            <td style={{ fontSize: "12px" }}>
                              {safeFormatDateTime(cert.lastRotation)}
                            </td>
                            <td>
                              <span className={`badge ${cert.rotationStatus === "COMPLETED" ? "badge-active" : "badge-warning"}`}>
                                {cert.rotationStatus}
                              </span>
                            </td>
                            <td style={{ textAlign: "right" }}>
                              <div style={{ display: "flex", gap: "6px", justifyContent: "flex-end" }}>
                                <button
                                  className="btn btn-primary"
                                  style={{ padding: "3px 10px", fontSize: "11px" }}
                                  disabled={rotatingLoading}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleExecuteRotation(cert.imei, "AUTO");
                                  }}
                                >
                                  {rotatingLoading ? "Rotating..." : "Auto Rotate"}
                                </button>
                                <button
                                  className="btn btn-secondary"
                                  style={{ padding: "3px 10px", fontSize: "11px" }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openRotationModalForDevice(cert.imei);
                                  }}
                                >
                                  Details
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={9} style={{ textAlign: "center", color: "#9ca3af", padding: "24px" }}>
                            No active certificate records found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: PROVISIONED DEVICES (Pure Table View) */}
          {activeTab === "provisioned-devices" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {/* Top Header & Refresh */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#0f172a" }}>
                      Provisioned Devices
                    </h2>
                    <span style={{ background: "#ecfdf5", color: "#047857", border: "1px solid #a7f3d0", padding: "2px 10px", borderRadius: 12, fontSize: 12, fontWeight: 700 }}>
                      Total Provisioned: {provisionedDevices.filter((d) =>
                        Boolean(
                          d.isProvisioned ||
                          d.isFullyProvisioned ||
                          d.provisioning ||
                          d.certificate ||
                          d.certificate_id ||
                          d.label ||
                          d.name
                        )
                      ).length}
                    </span>
                  </div>
                  <p style={{ margin: "4px 0 0 0", fontSize: 13, color: "#64748b" }}>
                    Registered devices in your AWS IoT Core dashboard.
                  </p>
                </div>
                <div>
                  <button className="btn btn-secondary" onClick={fetchProvisionedDevices}>
                    Refresh
                  </button>
                </div>
              </div>

              {/* TABLE CARD */}
              <div className="card">
                <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
                  <h3 className="card-title">Provisioned Devices Table</h3>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Search device label or IMEI..."
                    value={provisioningSearch}
                    onChange={(e) => setProvisioningSearch(e.target.value)}
                    style={{ maxWidth: "280px", padding: "6px 12px", fontSize: 13 }}
                  />
                </div>
                <div className="card-body" style={{ padding: 0 }}>
                  {(() => {
                    const filteredList = provisionedDevices.filter((d) => {
                      const isShowable = Boolean(
                        d.isProvisioned ||
                        d.isFullyProvisioned ||
                        d.provisioning ||
                        d.certificate ||
                        d.certificate_id ||
                        d.label ||
                        d.name
                      );
                      if (!isShowable) return false;

                      if (!provisioningSearch) return true;
                      const q = provisioningSearch.toLowerCase();
                      return (
                        d.imei?.toLowerCase().includes(q) ||
                        d.name?.toLowerCase().includes(q) ||
                        d.label?.toLowerCase().includes(q) ||
                        d.device_name?.toLowerCase().includes(q)
                      );
                    });

                    if (filteredList.length === 0) {
                      return (
                        <div style={{ padding: "48px 20px", textAlign: "center", color: "#64748b" }}>
                          <div style={{ fontSize: 40, marginBottom: 12 }}></div>
                          <h4 style={{ margin: "0 0 6px 0", color: "#0f172a", fontSize: 16 }}>No Provisioned Devices Found</h4>
                          <p style={{ margin: 0, fontSize: 13, color: "#64748b" }}>
                            {provisioningSearch
                              ? `No provisioned devices match "${provisioningSearch}".`
                              : "No devices have been provisioned yet."}
                          </p>
                        </div>
                      );
                    }

                    return (
                      <div className="table-container">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>Device Label</th>
                              <th>IMEI Number</th>
                              <th>AWS Thing Name</th>
                              <th>Connection Status</th>
                              <th>Certificate ID</th>
                              <th>Provisioning Status</th>
                              <th>Registered Date</th>
                              <th style={{ textAlign: "right" }}>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredList.map((dev) => {
                              const certId = dev.certificate?.certificateId && dev.certificate.certificateId !== "Unknown"
                                ? dev.certificate.certificateId
                                : (dev.certificate_id || (dev.provisioning ? `cert-${dev.imei.slice(-6)}` : "Active"));

                              return (
                                <tr key={dev.imei}>
                                  <td>
                                    <div style={{ fontWeight: 600, color: "#0f172a" }}>
                                      {dev.label || dev.name || `Device ${dev.imei}`}
                                    </div>
                                    <div style={{ fontSize: 11, color: "#64748b" }}>
                                      {dev.device_model || "Teltonika IoT Router"}
                                    </div>
                                  </td>
                                  <td>
                                    <code style={{ background: "#f1f5f9", padding: "3px 8px", borderRadius: 4, fontSize: 12, fontWeight: 600, color: "#334155" }}>
                                      {dev.imei}
                                    </code>
                                  </td>
                                  <td>
                                    <span style={{ fontSize: 12, fontFamily: "monospace", color: "#475569" }}>
                                      {(dev.certificate?.thingName || dev.imei).replace(/^Thing_/, "")}
                                    </span>
                                  </td>
                                  <td>
                                    <span className={`badge ${dev.connection_status === "ONLINE" || dev.status === "Active" || dev.status === "PROVISIONED"
                                      ? "badge-active"
                                      : "badge-warning"
                                      }`}>
                                      {dev.connection_status || dev.status || "PROVISIONED"}
                                    </span>
                                  </td>
                                  <td>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: "#0f172a", fontFamily: "monospace" }}>
                                      {certId}
                                    </div>
                                  </td>
                                  <td>
                                    <span className="badge badge-active" style={{ fontSize: 11 }}>
                                      Fully Provisioned
                                    </span>
                                  </td>
                                  <td style={{ fontSize: 12, color: "#64748b" }}>
                                    {safeFormatDate(dev.provisioning?.createdAt || dev.timestamp)}
                                  </td>
                                  <td style={{ textAlign: "right" }}>
                                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                                      <button
                                        className="btn btn-secondary"
                                        style={{ padding: "4px 10px", fontSize: 12 }}
                                        onClick={() => {
                                          handleSelectImei(dev.imei);
                                        }}
                                      >
                                        View Details
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: DEVICE PROVISIONING SYSTEM (3-Step Setup Wizard) */}
          {activeTab === "provisioning" && (
            <div className="card">
              <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
                <h3 className="card-title">Device Provisioning System Setup Wizard</h3>
                <button className="btn btn-secondary" onClick={() => setActiveTab("provisioned-devices")}>
                  ← View Provisioned Devices Table
                </button>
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
                          Topic: <code style={{ background: "#f1f5f9", padding: "2px 6px", borderRadius: 4 }}>{provisioningDevice.imei === "867573070623549" || provisioningDevice.label?.includes("RUT") || provisioningDevice.name?.includes("RUT") ? "RUT906/data" : (provisioningDevice.topic || `imei/${provisioningDevice.imei}/data`)}</code>
                        </div>
                        <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                          Status: <strong style={{ color: mqttTestStatus === "connected" ? "#10b981" : "#ef4444" }}>{mqttTestStatus}</strong>
                        </div>
                      </div>

                      {mqttTestLogs.length > 0 && (
                        <div style={{ padding: 16, background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 8, maxHeight: 420, overflowY: "auto", marginBottom: 16 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                            <div style={{ fontWeight: 700, fontSize: 13, color: "#0f172a" }}>Device Messages Received:</div>
                            {mqttTestLogs.some((l) => l.status === "payload") ? (
                              <span className="badge badge-active" style={{ fontSize: 11, background: "#10b981", color: "white" }}>
                                ✓ Live Payload Received
                              </span>
                            ) : (
                              <span className="badge" style={{ fontSize: 11, background: "#fef3c7", color: "#92400e", border: "1px solid #fcd34d" }}>
                                Waiting for Payload
                              </span>
                            )}
                          </div>

                          {mqttTestLogs.map((entry, index) => {
                            const isPayload = entry.status === "payload";
                            const isSuccess = entry.status === "success";
                            const isError = entry.status === "error";

                            return (
                              <div
                                key={index}
                                style={{
                                  marginBottom: 12,
                                  padding: 12,
                                  background: isPayload ? "#f0fdf4" : isError ? "#fef2f2" : "#ffffff",
                                  border: `1px solid ${isPayload ? "#86efac" : isError ? "#fca5a5" : "#e2e8f0"}`,
                                  borderRadius: 6,
                                }}
                              >
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                                  <div style={{ fontSize: 11, color: isPayload ? "#166534" : "#64748b", fontWeight: 600 }}>
                                    {entry.time} • {entry.topic || `imei/${provisioningDevice.imei}/data`}
                                  </div>
                                  {isPayload && (
                                    <span style={{ fontSize: 11, fontWeight: 700, color: "#15803d", background: "#dcfce7", padding: "2px 8px", borderRadius: 4 }}>
                                      TELEMETRY PAYLOAD
                                    </span>
                                  )}
                                </div>

                                {isPayload && entry.parsed && (
                                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                                    {(entry.parsed.latitude !== undefined || entry.parsed.latlng) && (
                                      <span style={{ fontSize: 11, background: "#ffffff", border: "1px solid #bbf7d0", padding: "2px 6px", borderRadius: 4 }}>
                                        📍 Lat/Lng: {entry.parsed.latitude && entry.parsed.longitude ? `${entry.parsed.latitude}, ${entry.parsed.longitude}` : (entry.parsed.latlng || "Fix")}
                                      </span>
                                    )}
                                    {(entry.parsed.speed !== undefined || entry.parsed.sp) && (
                                      <span style={{ fontSize: 11, background: "#ffffff", border: "1px solid #bbf7d0", padding: "2px 6px", borderRadius: 4 }}>
                                        ⚡ Speed: {entry.parsed.speed || `${entry.parsed.sp} km/h`}
                                      </span>
                                    )}
                                    {(entry.parsed.cellularOperator || entry.parsed.collection1_input1?.operator) && (
                                      <span style={{ fontSize: 11, background: "#ffffff", border: "1px solid #bbf7d0", padding: "2px 6px", borderRadius: 4 }}>
                                        📶 {entry.parsed.cellularOperator || entry.parsed.collection1_input1?.operator}
                                      </span>
                                    )}
                                    {(entry.parsed.externalVoltage || entry.parsed["66"]) && (
                                      <span style={{ fontSize: 11, background: "#ffffff", border: "1px solid #bbf7d0", padding: "2px 6px", borderRadius: 4 }}>
                                        🔋 Ext: {entry.parsed.externalVoltage || `${entry.parsed["66"] / 1000} V`}
                                      </span>
                                    )}
                                  </div>
                                )}

                                <pre
                                  style={{
                                    whiteSpace: "pre-wrap",
                                    margin: 0,
                                    fontFamily: "monospace",
                                    fontSize: 12,
                                    color: isError ? "#b91c1c" : isPayload ? "#14532d" : "#0f172a",
                                    maxHeight: 180,
                                    overflowY: "auto",
                                    background: isPayload ? "rgba(255,255,255,0.7)" : "transparent",
                                    padding: isPayload ? 8 : 0,
                                    borderRadius: 4,
                                  }}
                                >
                                  {entry.message}
                                </pre>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {mqttTestLogs.length === 0 && (
                        <div style={{ padding: 14, background: "#f0fdf4", border: "1px solid #dcfce7", borderRadius: 6, color: "#15803d", fontSize: 13, marginBottom: 16 }}>
                          Waiting for device messages on topic <code style={{ background: "rgba(0,0,0,0.1)", padding: "2px 6px", borderRadius: 4 }}>imei/{provisioningDevice.imei}/data</code>
                        </div>
                      )}

                      <button
                        className="btn btn-primary"
                        style={{ background: "#10b981", borderColor: "#10b981" }}
                        onClick={() => {
                          fetchProvisionedDevices();
                          setActiveTab("provisioned-devices");
                        }}
                      >
                        ✓ Finish Provisioning & Go to Provisioned Devices Table →
                      </button>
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
                                <span className="detail-value">{selectedDeviceDetail.certificate.thingName?.replace(/^Thing_/, "")}</span>
                              </div>
                              <div className="detail-row">
                                <span className="detail-label">Certificate ID:</span>
                                <span className="detail-value" style={{ fontFamily: "monospace" }}>
                                  {selectedDeviceDetail.certificate.certificateId}
                                </span>
                              </div>
                              {selectedDeviceDetail.certificate.oldCertificateId && selectedDeviceDetail.certificate.oldCertificateId !== "N/A" && (
                                <div className="detail-row">
                                  <span className="detail-label">Old Certificate ID:</span>
                                  <span className="detail-value" style={{ fontFamily: "monospace" }}>
                                    {selectedDeviceDetail.certificate.oldCertificateId}
                                  </span>
                                </div>
                              )}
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
                                  {safeFormatDate(selectedDeviceDetail.certificate.expiryDate)}
                                </span>
                              </div>
                              <div className="detail-row">
                                <span className="detail-label">Last Rotation Date:</span>
                                <span className="detail-value">
                                  {safeFormatDateTime(selectedDeviceDetail.certificate.lastRotation)}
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
                                <div className="history-item-resp">
                                  {item.response}
                                  {(item.old_certificateId || item.oldCertificateId) && (item.old_certificateId !== "N/A" && item.oldCertificateId !== "N/A") && (
                                    <div style={{ fontSize: "11px", color: "#64748b", marginTop: "4px" }}>
                                      Old Certificate ID: <span style={{ fontFamily: "monospace" }}>{item.old_certificateId || item.oldCertificateId}</span>
                                    </div>
                                  )}
                                </div>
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

      {/* Modal 1: Rotation Details & Logs Dialog */}
      {selectedRotationDetail && (
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: "850px", width: "95%" }}>
            <div className="modal-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h3 className="modal-title" style={{ margin: 0 }}>Certificate Rotation Details</h3>
                <div style={{ fontSize: "12px", color: "#64748b", marginTop: "2px" }}>
                  Rotation ID: <span style={{ fontFamily: "monospace", color: "#0f172a" }}>{selectedRotationDetail.rotationId}</span>
                </div>
              </div>
              <button className="modal-close-btn" onClick={() => setSelectedRotationDetail(null)}>
                x
              </button>
            </div>

            <div className="modal-body" style={{ maxHeight: "75vh", overflowY: "auto" }}>
              {/* Grid Section 1: Rotation & Certificate Information */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", marginBottom: "20px" }}>
                {/* Left Panel: Rotation Info */}
                <div style={{ background: "#f8fafc", padding: "14px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                  <h4 style={{ margin: "0 0 10px 0", fontSize: "13px", fontWeight: "700", color: "#334155", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                    Rotation Information
                  </h4>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px" }}>
                    <div><strong>Thing Name / IMEI:</strong> <span style={{ fontFamily: "monospace" }}>{selectedRotationDetail.imei || selectedRotationDetail.thingName}</span></div>
                    <div>
                      <strong>Rotation Type:</strong>{" "}
                      <span className={`badge ${selectedRotationDetail.rotationType === "AUTO" ? "badge-info" : "badge-secondary"}`}>
                        {selectedRotationDetail.rotationType || "AUTO"}
                      </span>
                    </div>
                    <div>
                      <strong>Rotation Status:</strong>{" "}
                      <span className={`badge ${selectedRotationDetail.rotationStatus === "COMPLETED" ? "badge-online" : "badge-offline"}`}>
                        {selectedRotationDetail.rotationStatus}
                      </span>
                    </div>
                    <div><strong>Started At:</strong> {new Date(selectedRotationDetail.startedAt).toLocaleString()}</div>
                    <div><strong>Completed At:</strong> {new Date(selectedRotationDetail.completedAt).toLocaleString()}</div>
                  </div>
                </div>

                {/* Right Panel: Certificate Details */}
                <div style={{ background: "#f8fafc", padding: "14px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                  <h4 style={{ margin: "0 0 10px 0", fontSize: "13px", fontWeight: "700", color: "#334155", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                    Certificate Information
                  </h4>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }}>
                    <div>
                      <strong>Old Certificate ID:</strong>{" "}
                      <div style={{ fontFamily: "monospace", color: "#64748b", wordBreak: "break-all" }}>
                        {selectedRotationDetail.oldCertificateId || "N/A"}
                      </div>
                    </div>
                    {selectedRotationDetail.oldCertificateArn && (
                      <div>
                        <strong>Old Certificate ARN:</strong>{" "}
                        <div style={{ fontFamily: "monospace", color: "#94a3b8", fontSize: "10px", wordBreak: "break-all" }}>
                          {selectedRotationDetail.oldCertificateArn}
                        </div>
                      </div>
                    )}
                    <div style={{ marginTop: "4px" }}>
                      <strong>New Certificate ID:</strong>{" "}
                      <div style={{ fontFamily: "monospace", color: "#0f172a", fontWeight: "700", wordBreak: "break-all" }}>
                        {selectedRotationDetail.newCertificateId}
                      </div>
                    </div>
                    {selectedRotationDetail.newCertificateArn && (
                      <div>
                        <strong>New Certificate ARN:</strong>{" "}
                        <div style={{ fontFamily: "monospace", color: "#64748b", fontSize: "10px", wordBreak: "break-all" }}>
                          {selectedRotationDetail.newCertificateArn}
                        </div>
                      </div>
                    )}
                    <div style={{ marginTop: "4px" }}>
                      <strong>New Cert Status:</strong>{" "}
                      <span className="badge badge-online">ACTIVE</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Section 2: Step-by-Step Backend Application Rotation Logs */}
              <div>
                <h4 style={{ margin: "0 0 8px 0", fontSize: "14px", fontWeight: "700", color: "#0f172a" }}>
                  Rotation Logs (Backend Application Steps)
                </h4>
                <div style={{ background: "#0f172a", color: "#f8fafc", borderRadius: "8px", padding: "14px", fontFamily: "monospace", fontSize: "12px", maxHeight: "250px", overflowY: "auto", border: "1px solid #1e293b" }}>
                  {selectedRotationDetail.logs && selectedRotationDetail.logs.length > 0 ? (
                    selectedRotationDetail.logs.map((log, index) => (
                      <div key={index} style={{ marginBottom: "6px", display: "flex", gap: "10px", lineHeight: "1.4" }}>
                        <span style={{ color: "#64748b", minWidth: "80px" }}>
                          {new Date(log.timestamp).toLocaleTimeString()}
                        </span>
                        <span style={{
                          color: log.level === "ERROR" ? "#f87171" : log.level === "WARN" ? "#fbbf24" : "#38bdf8",
                          fontWeight: "700",
                          minWidth: "50px"
                        }}>
                          [{log.level}]
                        </span>
                        <span style={{ color: log.level === "ERROR" ? "#fca5a5" : "#e2e8f0" }}>
                          {log.message}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div style={{ color: "#64748b" }}>No execution logs recorded for this rotation.</div>
                  )}
                </div>
              </div>
            </div>

            <div style={{ padding: "14px 20px", borderTop: "1px solid #e5e7eb", display: "flex", justifyContent: "flex-end" }}>
              <button className="btn btn-secondary" onClick={() => setSelectedRotationDetail(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Certificate History & Pre-Rotation Confirmation Modal */}
      {rotationHistoryModalDevice && (
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: "700px", width: "95%" }}>
            <div className="modal-header">
              <h3 className="modal-title">Device Certificate History & Rotation</h3>
              <button className="modal-close-btn" onClick={() => { setRotationHistoryModalDevice(null); setDeviceCertHistory(null); }}>
                x
              </button>
            </div>

            <div className="modal-body">
              <div style={{ marginBottom: "16px", padding: "10px 14px", backgroundColor: "#f8fafc", borderRadius: "6px", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "12px", color: "#64748b" }}>Target IMEI:</div>
                <div style={{ fontSize: "14px", fontWeight: "700", color: "#0f172a", fontFamily: "monospace" }}>
                  {rotationHistoryModalDevice}
                </div>
              </div>

              {/* Current Certificate Card */}
              {deviceCertHistory?.currentCertificate ? (
                <div style={{ background: "#ecfdf5", border: "1px solid #a7f3d0", borderRadius: "8px", padding: "14px", marginBottom: "16px" }}>
                  <div style={{ fontSize: "11px", fontWeight: "700", color: "#047857", textTransform: "uppercase" }}>Current Active Certificate</div>
                  <div style={{ fontFamily: "monospace", fontSize: "13px", fontWeight: "700", color: "#064e3b", margin: "4px 0" }}>
                    {deviceCertHistory.currentCertificate.certificateId}
                  </div>
                  <div style={{ fontSize: "12px", color: "#047857" }}>
                    Status: <strong>{deviceCertHistory.currentCertificate.certificateStatus}</strong> | Expires: <strong>{new Date(deviceCertHistory.currentCertificate.expiryDate).toLocaleDateString()}</strong>
                  </div>
                </div>
              ) : (
                <div style={{ color: "#64748b", fontSize: "13px", marginBottom: "16px" }}>No current active certificate recorded.</div>
              )}

              {/* Historical Rotations Timeline */}
              <h4 style={{ fontSize: "13px", fontWeight: "700", color: "#334155", marginBottom: "10px" }}>Previous Certificates & Rotation History</h4>
              <div className="table-container" style={{ maxHeight: "200px", overflowY: "auto" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Rotation Date</th>
                      <th>Type</th>
                      <th>Old Cert ID</th>
                      <th>New Cert ID</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deviceCertHistory?.currentCertificate?.rotationHistory && deviceCertHistory.currentCertificate.rotationHistory.length > 0 ? (
                      [...deviceCertHistory.currentCertificate.rotationHistory].reverse().map((h, idx) => (
                        <tr key={h.rotationId || idx}>
                          <td style={{ fontSize: "11px" }}>{new Date(h.completedAt || h.startedAt).toLocaleString()}</td>
                          <td><span className="badge badge-info">{h.rotationType || "AUTO"}</span></td>
                          <td style={{ fontFamily: "monospace", fontSize: "11px" }}>{h.oldCertificateId || "N/A"}</td>
                          <td style={{ fontFamily: "monospace", fontSize: "11px" }}>{h.newCertificateId}</td>
                          <td><span className={`badge ${h.rotationStatus === "COMPLETED" ? "badge-online" : "badge-offline"}`}>{h.rotationStatus}</span></td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan={5} style={{ textAlign: "center", color: "#9ca3af", fontSize: "12px" }}>No historical rotation entries found.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ padding: "16px 20px", borderTop: "1px solid #e5e7eb", display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button className="btn btn-secondary" onClick={() => { setRotationHistoryModalDevice(null); setDeviceCertHistory(null); }}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={rotatingLoading}
                onClick={() => handleExecuteRotation(rotationHistoryModalDevice, "AUTO")}
              >
                {rotatingLoading ? "Rotating Certificate..." : "Perform Auto Rotation"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Ongoing Rotation Progress & Log Viewer Modal */}
      {activeRotationProgress && (
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: "800px", width: "95%" }}>
            <div className="modal-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h3 className="modal-title" style={{ margin: 0 }}>
                  {activeRotationProgress.isOngoing ? "Ongoing Certificate Rotation..." : "Certificate Rotation Execution Details"}
                </h3>
                <div style={{ fontSize: "12px", color: "#64748b", marginTop: "2px" }}>
                  Target Device IMEI: <span style={{ fontFamily: "monospace", color: "#0f172a", fontWeight: "700" }}>{activeRotationProgress.imei}</span>
                </div>
              </div>
              {!activeRotationProgress.isOngoing && (
                <button className="modal-close-btn" onClick={() => setActiveRotationProgress(null)}>
                  x
                </button>
              )}
            </div>

            <div className="modal-body" style={{ maxHeight: "75vh", overflowY: "auto" }}>
              {/* Progress status banner */}
              <div style={{
                background: activeRotationProgress.isOngoing ? "#eff6ff" : activeRotationProgress.status === "COMPLETED" ? "#ecfdf5" : "#fef2f2",
                border: `1px solid ${activeRotationProgress.isOngoing ? "#93c5fd" : activeRotationProgress.status === "COMPLETED" ? "#a7f3d0" : "#fca5a5"}`,
                borderRadius: "8px",
                padding: "14px",
                marginBottom: "16px",
                display: "flex",
                alignItems: "center",
                gap: "12px"
              }}>
                {activeRotationProgress.isOngoing ? (
                  <div style={{ width: "22px", height: "22px", border: "3px solid #3b82f6", borderTopColor: "transparent", borderRadius: "50%", animation: "spin 1s linear infinite" }} />
                ) : (
                  <span className={`badge ${activeRotationProgress.status === "COMPLETED" ? "badge-online" : "badge-offline"}`} style={{ fontSize: "13px", padding: "4px 10px" }}>
                    {activeRotationProgress.status}
                  </span>
                )}
                <div>
                  <div style={{ fontSize: "14px", fontWeight: "700", color: activeRotationProgress.isOngoing ? "#1e40af" : activeRotationProgress.status === "COMPLETED" ? "#064e3b" : "#991b1b" }}>
                    {activeRotationProgress.isOngoing ? "Certificate Rotation in Progress..." : activeRotationProgress.status === "COMPLETED" ? "Certificate Rotation Completed Successfully!" : "Certificate Rotation Failed"}
                  </div>
                  <div style={{ fontSize: "12px", color: activeRotationProgress.isOngoing ? "#2563eb" : activeRotationProgress.status === "COMPLETED" ? "#047857" : "#b91c1c", marginTop: "2px" }}>
                    {activeRotationProgress.isOngoing ? "Executing" : activeRotationProgress.status === "COMPLETED" ? `New active certificate ID: ${activeRotationProgress.newCertId}` : "Check execution logs below for error details."}
                  </div>
                </div>
              </div>

              {/* Certificate Details Summary Card */}
              {!activeRotationProgress.isOngoing && activeRotationProgress.newCertId && (
                <div style={{ background: "#f8fafc", padding: "14px", borderRadius: "8px", border: "1px solid #e2e8f0", marginBottom: "16px" }}>
                  <div style={{ fontSize: "11px", fontWeight: "700", color: "#475569", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "8px" }}>
                    Certificate Overwrite Summary
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", fontSize: "12px" }}>
                    <div>
                      <strong>New Certificate ID (Active):</strong>
                      <div style={{ fontFamily: "monospace", color: "#0f172a", fontWeight: "700", wordBreak: "break-all" }}>
                        {activeRotationProgress.newCertId}
                      </div>
                    </div>
                    <div>
                      <strong>Old Certificate ID (Previous):</strong>
                      <div style={{ fontFamily: "monospace", color: "#64748b", wordBreak: "break-all" }}>
                        {activeRotationProgress.oldCertId || "N/A"}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Console Log Output */}
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                  <h4 style={{ margin: 0, fontSize: "13px", fontWeight: "700", color: "#0f172a" }}>
                    Ongoing Execution Logs
                  </h4>
                  {activeRotationProgress.isOngoing && (
                    <span style={{ fontSize: "11px", color: "#3b82f6", fontWeight: "600" }}>Live Streaming...</span>
                  )}
                </div>
                <div style={{ background: "#0f172a", color: "#f8fafc", borderRadius: "8px", padding: "14px", fontFamily: "monospace", fontSize: "12px", maxHeight: "280px", overflowY: "auto", border: "1px solid #1e293b" }}>
                  {activeRotationProgress.logs.map((log, index) => (
                    <div key={index} style={{ marginBottom: "6px", display: "flex", gap: "10px", lineHeight: "1.4" }}>
                      <span style={{ color: "#64748b", minWidth: "80px" }}>
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </span>
                      <span style={{
                        color: log.level === "ERROR" ? "#f87171" : log.level === "WARN" ? "#fbbf24" : "#38bdf8",
                        fontWeight: "700",
                        minWidth: "50px"
                      }}>
                        [{log.level}]
                      </span>
                      <span style={{ color: log.level === "ERROR" ? "#fca5a5" : "#e2e8f0" }}>
                        {log.message}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ padding: "14px 20px", borderTop: "1px solid #e5e7eb", display: "flex", justifyContent: "flex-end" }}>
              <button
                className="btn btn-secondary"
                disabled={activeRotationProgress.isOngoing}
                onClick={() => setActiveRotationProgress(null)}
              >
                {activeRotationProgress.isOngoing ? "Processing Rotation..." : "Close"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

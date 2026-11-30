const APPS_SCRIPT_URL = "";
const DB_NAME = "poliseguridad_campo_db";
let db;
let currentRecord = null;
let camStream = null;
let gpsData = { lat: null, lon: null, alt: null };

let clockState = {
  baseEpochMs: Date.now(),
  basePerfMs: performance.now(),
  lastDeviceMs: Date.now(),
  hasNetworkSync: false
};

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains("reports")) d.createObjectStore("reports", { keyPath: "code" });
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = reject;
  });
}

function dbPut(store, val) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(val);
    tx.oncomplete = resolve;
    tx.onerror = reject;
  });
}

function dbGet(store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const r = tx.objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = reject;
  });
}

function dbAll(store) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result || []);
    r.onerror = reject;
  });
}

async function fetchNetworkEpochMs() {
  const endpoints = [
    "https://timeapi.io/api/time/current/zone?timeZone=America%2FGuayaquil",
    "https://worldtimeapi.org/api/timezone/America/Guayaquil"
  ];

  for (const url of endpoints) {
    try {
      const t0 = performance.now();
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      const rawDate = data.dateTime || data.datetime;
      if (!rawDate) continue;
      const serverMs = new Date(rawDate).getTime();
      if (!Number.isFinite(serverMs)) continue;
      const t1 = performance.now();
      return serverMs + (t1 - t0) / 2;
    } catch (_) {}
  }
  return null;
}

async function saveTimeAnchor(currentMs) {
  await dbPut("meta", {
    key: "time_anchor",
    baseEpochMs: currentMs,
    lastDeviceMs: Date.now(),
    hasNetworkSync: clockState.hasNetworkSync
  });
}

async function initTimeProtection() {
  const nowPerf = performance.now();
  const nowDevice = Date.now();
  const saved = await dbGet("meta", "time_anchor");

  if (saved && typeof saved.baseEpochMs === "number") {
    clockState.hasNetworkSync = !!saved.hasNetworkSync;
    clockState.baseEpochMs = saved.baseEpochMs;
    clockState.basePerfMs = nowPerf;
    clockState.lastDeviceMs = nowDevice;
  } else {
    clockState.baseEpochMs = nowDevice;
    clockState.basePerfMs = nowPerf;
    clockState.lastDeviceMs = nowDevice;
  }

  if (navigator.onLine) {
    const netNow = await fetchNetworkEpochMs();
    if (netNow) {
      clockState.baseEpochMs = netNow;
      clockState.basePerfMs = performance.now();
      clockState.hasNetworkSync = true;
    }
  }

  const currentMs = getProtectedDate().getTime();
  clockState.baseEpochMs = currentMs;
  clockState.basePerfMs = performance.now();
  clockState.lastDeviceMs = Date.now();
  await saveTimeAnchor(currentMs);

  setInterval(async () => {
    const tickMs = getProtectedDate().getTime();
    clockState.baseEpochMs = tickMs;
    clockState.basePerfMs = performance.now();
    clockState.lastDeviceMs = Date.now();
    await saveTimeAnchor(tickMs);
  }, 5000);
}

function getProtectedDate() {
  const elapsedPerfMs = Math.max(0, performance.now() - clockState.basePerfMs);
  return new Date(clockState.baseEpochMs + elapsedPerfMs);
}

function detectClockTamper(nowDeviceMs) {
  const expectedFromAnchorMs =
    clockState.baseEpochMs + Math.max(0, performance.now() - clockState.basePerfMs);
  return Math.abs(nowDeviceMs - expectedFromAnchorMs) > 90000;
}

function requestGPS() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      gpsData = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        alt: pos.coords.altitude
      };
    },
    () => {},
    { enableHighAccuracy: true, timeout: 8000, maximumAge: 15000 }
  );
}

function savePuesto() {
  const val = document.getElementById("puestoSelect").value;
  const isOther = val === "Otro";
  document.getElementById("puestoCustom").classList.toggle("hidden", !isOther);
  document.getElementById("ciudadCustom").classList.toggle("hidden", !isOther);
  localStorage.setItem("pol_puesto", val);
}

function loadPuesto() {
  const saved = localStorage.getItem("pol_puesto");
  if (saved) document.getElementById("puestoSelect").value = saved;
  savePuesto();
}

function getSelectedPuesto() {
  const val = document.getElementById("puestoSelect").value;
  if (val === "Otro") {
    const customPuesto = document.getElementById("puestoCustom").value.trim();
    const customCiudad = document.getElementById("ciudadCustom").value.trim();
    return {
      puesto: customPuesto || "Santo Domingo Plaza",
      ciudad: customCiudad || "Santo Domingo"
    };
  }
  const [puesto, ciudad] = val.split("|");
  return { puesto, ciudad };
}

function genCode14() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const arr = new Uint8Array(14);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join("");
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function formatCoords(lat, lon) {
  if (lat === null || lon === null) return "GPS no disponible";
  const ns = lat >= 0 ? "°N" : "°S";
  const ew = lon >= 0 ? "°E" : "°W";
  return `${Math.abs(lat).toFixed(6)}${ns}, ${Math.abs(lon).toFixed(6)}${ew}`;
}

function formatSpanishDate(d) {
  const days = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${days[d.getDay()]}${String(d.getDate()).padStart(2, "0")} de ${months[d.getMonth()]}${d.getFullYear()}`;
}

async function openLiveCamera() {
  requestGPS();
  const video = document.getElementById("videoLive");
  const snapBtn = document.getElementById("btnSnapCam");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert("Usa el botón de cámara de abajo para tomar la foto.");
    return;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    video.srcObject = camStream;
    video.classList.remove("hidden");
    snapBtn.classList.remove("hidden");
  } catch (_) {
    alert("Usa el botón de cámara de abajo para tomar la foto.");
  }
}

function stopLiveCamera() {
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
  document.getElementById("videoLive").classList.add("hidden");
  document.getElementById("btnSnapCam").classList.add("hidden");
}

async function stampSourceImage(sourceEl, srcW, srcH, mediaType, mediaBlob) {
  const canvas = document.getElementById("previewCanvas");
  const ctx = canvas.getContext("2d");

  const targetW = 720;
  const scale = targetW / (srcW || 720);
  const targetH = Math.min(1280, Math.max(480, Math.round((srcH || 960) * scale)));
  canvas.width = targetW;
  canvas.height = targetH;

  ctx.drawImage(sourceEl, 0, 0, targetW, targetH);

  const nowDeviceMs = Date.now();
  const clockSuspect = detectClockTamper(nowDeviceMs);
  const nowDate = getProtectedDate();
  const hhmm = `${String(nowDate.getHours()).padStart(2, "0")}:${String(nowDate.getMinutes()).padStart(2, "0")}`;
  const dateStr = formatSpanishDate(nowDate);
  const { puesto, ciudad } = getSelectedPuesto();
  const nota = document.getElementById("notaInput").value.trim() || "Todo sin novedad";
  const code = genCode14();
  const coordsText = formatCoords(gpsData.lat, gpsData.lon);
  const altText = gpsData.alt !== null ? `${gpsData.alt.toFixed(1)}m` : "N/D";  ctx.fillStyle = "rgba(0,0,0,0.45)"; ctx.fillRect(targetW - 165, 14, 151, 42); ctx.fillStyle = "#ffffff"; ctx.font = "bold 15px Arial"; ctx.textAlign = "right"; ctx.fillText("Poliseguridad", targetW - 22, 33); ctx.font = "11px Arial"; ctx.fillText("Foto 100\% Real", targetW - 22, 49);  ctx.save(); ctx.translate(targetW - 10, targetH * 0.52); ctx.rotate(-Math.PI / 2); ctx.fillStyle = "rgba(0,0,0,0.42)"; ctx.fillRect(-125, -9, 250, 18); ctx.fillStyle = "#f8fafc"; ctx.font = "10px monospace"; ctx.textAlign = "center"; ctx.fillText(`🛡 ${code}  Poliseguridad Verified`, 0, 3);
  ctx.restore();

  const boxX = 18;
  const boxW = 330;
  const boxH = 220;
  const boxY = targetH - boxH - 18;

  ctx.fillStyle = "rgba(18, 22, 28, 0.78)";
  ctx.fillRect(boxX, boxY, boxW, boxH);

  ctx.fillStyle = "#facc15";
  ctx.fillRect(boxX + 12, boxY + 12, 40, 40);
  ctx.fillStyle = "#111";
  ctx.font = "bold 17px Arial";
  ctx.textAlign = "left";
  ctx.fillText("POL", boxX + 15, boxY + 38);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 21px Arial";
  ctx.fillText("Poliseguridad", boxX + 62, boxY + 39);

  ctx.fillStyle = "#eab308";
  ctx.fillRect(boxX + 12, boxY + 60, boxW - 24, 3);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 35px Arial";
  ctx.fillText(hhmm, boxX + 12, boxY + 99);

  ctx.font = "bold 13px Arial";
  ctx.fillText(dateStr, boxX + 114, boxY + 85);
  ctx.font = "11px Arial";
  ctx.fillStyle = clockSuspect ? "#fca5a5" : "#cbd5e1";
  ctx.fillText(clockSuspect ? "Hora sin validar (cambio reloj)" : "Hora verificada", boxX + 114, boxY + 101);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "13px Arial";
  ctx.fillText(`▪ Puesto: ${puesto}`, boxX + 12, boxY + 125); ctx.fillText(`▪ ${ciudad} • ${nota}`, boxX + 12, boxY + 145); ctx.fillText(`▪ ${coordsText}`, boxX + 12, boxY + 165);
  ctx.fillText(`▪ Altitud ${altText}`, boxX + 12, boxY + 185);  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.78)); const buf = await blob.arrayBuffer(); const hash = await sha256Hex(buf);  currentRecord = { code, hash, mediaType: mediaType \vert{}\vert{} "image", extraBlob: mediaBlob \vert{}\vert{} null, puesto, ciudad, nota, timestampIso: nowDate.toISOString(), displayTime: `${

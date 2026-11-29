const APPS_SCRIPT_URL = "";
const DB_NAME = "poliseguridad_campo_db";
let db;
let currentRecord = null;
let camStream = null;
let gpsData = { lat: null, lon: null, alt: null };

let clockAnchor = {
  baseEpochMs: Date.now(),
  basePerfMs: performance.now(),
  offsetMs: 0,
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

async function initTimeProtection() {
  const saved = await dbGet("meta", "time_anchor");
  const nowPerf = performance.now();
  const nowDevice = Date.now();

  if (saved) {
    clockAnchor.offsetMs = typeof saved.offsetMs === "number" ? saved.offsetMs : 0;
    clockAnchor.hasNetworkSync = !!saved.hasNetworkSync;

    if (!navigator.onLine && typeof saved.lastGoodEpochMs === "number" && typeof saved.lastDeviceMs === "number") {
      const deviceDiff = nowDevice - saved.lastDeviceMs;
      if (deviceDiff < -60000 || deviceDiff > 86400000) {
        clockAnchor.baseEpochMs = saved.lastGoodEpochMs;
        clockAnchor.basePerfMs = nowPerf;
      } else {
        clockAnchor.baseEpochMs = nowDevice + clockAnchor.offsetMs;
        clockAnchor.basePerfMs = nowPerf;
      }
    } else {
      clockAnchor.baseEpochMs = nowDevice + clockAnchor.offsetMs;
      clockAnchor.basePerfMs = nowPerf;
    }
  } else {
    clockAnchor.baseEpochMs = nowDevice;
    clockAnchor.basePerfMs = nowPerf;
  }

  if (navigator.onLine) {
    try {
      const t0 = performance.now();
      const res = await fetch("https://worldtimeapi.org/api/timezone/America/Guayaquil", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        const serverMs = new Date(data.datetime).getTime();
        const t1 = performance.now();
        const approxNow = serverMs + (t1 - t0) / 2;

        clockAnchor.offsetMs = approxNow - Date.now();
        clockAnchor.hasNetworkSync = true;
        clockAnchor.baseEpochMs = approxNow;
        clockAnchor.basePerfMs = performance.now();
      }
    } catch (_) {}
  }

  const persistTick = async () => {
    const currentProtectedMs = getProtectedDate().getTime();
    await dbPut("meta", {
      key: "time_anchor",
      offsetMs: clockAnchor.offsetMs,
      hasNetworkSync: clockAnchor.hasNetworkSync,
      lastGoodEpochMs: currentProtectedMs,
      lastDeviceMs: Date.now()
    });
  };

  await persistTick();
  setInterval(persistTick, 10000);
}

function getProtectedDate() {
  const elapsedMs = Math.max(0, performance.now() - clockAnchor.basePerfMs);
  return new Date(clockAnchor.baseEpochMs + elapsedMs);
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
  return `${days[d.getDay()]} ${String(d.getDate()).padStart(2, "0")} de ${months[d.getMonth()]} ${d.getFullYear()}`;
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

  const nowDate = getProtectedDate();
  const hhmm = `${String(nowDate.getHours()).padStart(2, "0")}:${String(nowDate.getMinutes()).padStart(2, "0")}`;
  const dateStr = formatSpanishDate(nowDate);
  const { puesto, ciudad } = getSelectedPuesto();
  const nota = document.getElementById("notaInput").value.trim() || "Todo sin novedad";
  const code = genCode14();
  const coordsText = formatCoords(gpsData.lat, gpsData.lon);
  const altText = gpsData.alt !== null ? `${gpsData.alt.toFixed(1)}m` : "N/D";

  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fillRect(targetW - 165, 14, 151, 42);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 15px Arial";
  ctx.textAlign = "right";
  ctx.fillText("Poliseguridad", targetW - 22, 33);
  ctx.font = "11px Arial";
  ctx.fillText("Foto 100% Real", targetW - 22, 49);

  ctx.save();
  ctx.translate(targetW - 10, targetH * 0.52);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = "rgba(0,0,0,0.42)";
  ctx.fillRect(-125, -9, 250, 18);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "10px monospace";
  ctx.textAlign = "center";
  ctx.fillText(`🛡 ${code}  Poliseguridad Verified`, 0, 3);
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
  ctx.fillStyle = "#cbd5e1";
  ctx.fillText("Hora verificada", boxX + 114, boxY + 101);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "13px Arial";
  ctx.fillText(`▪ Puesto: ${puesto}`, boxX + 12, boxY + 125);
  ctx.fillText(`▪ ${ciudad} • ${nota}`, boxX + 12, boxY + 145);
  ctx.fillText(`▪ ${coordsText}`, boxX + 12, boxY + 165);
  ctx.fillText(`▪ Altitud ${altText}`, boxX + 12, boxY + 185);

  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.78));
  const buf = await blob.arrayBuffer();
  const hash = await sha256Hex(buf);

  currentRecord = {
    code,
    hash,
    mediaType: mediaType || "image",
    extraBlob: mediaBlob || null,
    puesto,
    ciudad,
    nota,
    timestampIso: nowDate.toISOString(),
    displayTime: `${hhmm} — ${dateStr}`,
    coords: coordsText,
    alt: altText,
    synced: false,
    blob
  };

  await dbPut("reports", currentRecord);
  renderQueue();
  syncPending();
}

async function snapFromLiveCamera() {
  const video = document.getElementById("videoLive");
  if (!video.videoWidth) return;
  await stampSourceImage(video, video.videoWidth, video.videoHeight, "image", null);
  stopLiveCamera();
}

async function processMedia(file) {
  if (!file) return;
  requestGPS();

  if (file.type && file.type.startsWith("video/")) {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    video.src = url;
    video.muted = true;
    video.playsInline = true;
    video.onloadeddata = async () => {
      await stampSourceImage(video, video.videoWidth, video.videoHeight, "video", file);
      URL.revokeObjectURL(url);
    };
    return;
  }

  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = async () => {
    await stampSourceImage(img, img.width, img.height, "image", null);
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

async function shareToWhatsApp() {
  if (!currentRecord) {
    alert("Primero toma una fotografía.");
    return;
  }

  const fileName = `POL_${currentRecord.code}.jpg`;
  const files = [new File([currentRecord.blob], fileName, { type: "image/jpeg" })];
  if (currentRecord.mediaType === "video" && currentRecord.extraBlob) {
    files.push(new File([currentRecord.extraBlob], `POL_${currentRecord.code}.mp4`, { type: currentRecord.extraBlob.type || "video/mp4" }));
  }

  const text =
    `*POLISEGURIDAD - REPORTE*\n` +
    `Puesto: ${currentRecord.puesto} (${currentRecord.ciudad})\n` +
    `Hora: ${currentRecord.displayTime}\n` +
    `GPS: ${currentRecord.coords}\n` +
    `Nota: ${currentRecord.nota}\n` +
    `Código: ${currentRecord.code}`;

  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: "Reporte Poliseguridad", text });
      return;
    } catch (_) {}
  }

  try {
    const dlUrl = URL.createObjectURL(currentRecord.blob);
    const link = document.createElement("a");
    link.href = dlUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);
  } catch (_) {}

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); } catch (_) {}
  }

  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
}

async function syncPending() {
  if (!navigator.onLine) {
    renderQueue();
    return;
  }
  const all = await dbAll("reports");
  for (const r of all) {
    if (!r.synced && APPS_SCRIPT_URL) {
      try {
        const fd = new FormData();
        fd.append("code", r.code);
        fd.append("hash", r.hash);
        fd.append("mediaType", r.mediaType || "image");
        fd.append("puesto", r.puesto);
        fd.append("ciudad", r.ciudad);
        fd.append("nota", r.nota);
        fd.append("timestampIso", r.timestampIso);
        fd.append("coords", r.coords);
        fd.append("alt", r.alt);
        fd.append("photo", r.blob, `${r.code}.jpg`);
        if (r.extraBlob) {
          fd.append("video", r.extraBlob, `${r.code}.mp4`);
        }

        const res = await fetch(APPS_SCRIPT_URL, { method: "POST", body: fd });
        if (res.ok) {
          r.synced = true;
          await dbPut("reports", r);
        }
      } catch (_) {}
    }
  }
  renderQueue();
}

async function renderQueue() {
  const all = (await dbAll("reports")).reverse();
  const pendingCount = all.filter((r) => !r.synced).length;
  document.getElementById("queueInfo").textContent =
    pendingCount > 0
      ? `Reportes en espera de envío al registro: ${pendingCount}`
      : "Registro al día.";

  const box = document.getElementById("queueList");
  if (!all.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = all.slice(0, 10).map((r) => `
    <div class="item">
      <div>
        <b>${r.code}</b> • ${r.puesto}<br>
        <span>${r.displayTime}</span>
      </div>
      <button type="button" class="small sec" data-code="${r.code}">Ver</button>
    </div>
  `).join("");

  box.querySelectorAll("button[data-code]").forEach((btn) => {
    btn.addEventListener("click", () => loadFromHistory(btn.getAttribute("data-code")));
  });
}

async function loadFromHistory(code) {
  const rec = await dbGet("reports", code);
  if (!rec) return;
  currentRecord = rec;
  const img = new Image();
  const url = URL.createObjectURL(rec.blob);
  img.onload = () => {
    const canvas = document.getElementById("previewCanvas");
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext("2d").drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

document.getElementById("puestoSelect").addEventListener("change", savePuesto);
document.getElementById("btnOpenCam").addEventListener("click", openLiveCamera);
document.getElementById("btnSnapCam").addEventListener("click", snapFromLiveCamera);
document.getElementById("cameraInput").addEventListener("change", (e) => processMedia(e.target.files[0]));
document.getElementById("btnWhatsApp").addEventListener("click", shareToWhatsApp);
document.getElementById("btnSync").addEventListener("click", syncPending);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

window.addEventListener("online", () => { initTimeProtection(); syncPending(); });

(async () => {
  await openDB();
  loadPuesto();
  await initTimeProtection();
  requestGPS();
  renderQueue();
})();

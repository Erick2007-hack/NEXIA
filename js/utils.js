export function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden", "error");
  if (isError) el.classList.add("error");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 3600);
}

export function formatCOP(value) {
  const num = Number(value) || 0;
  return new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0
  }).format(num);
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function toDateObj(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === "function") return ts.toDate();
  if (ts instanceof Date) return ts;
  return new Date(ts);
}

export function formatDate(ts) {
  const d = toDateObj(ts);
  if (!d || Number.isNaN(d.getTime())) return "Sin fecha";
  return d.toLocaleDateString("es-CO", {
    year: "numeric",
    month: "short",
    day: "numeric"
  });
}

function getEndOfDayMs(ts) {
  const exp = toDateObj(ts);
  if (!exp || Number.isNaN(exp.getTime())) return null;
  return new Date(
    exp.getFullYear(),
    exp.getMonth(),
    exp.getDate(),
    23,
    59,
    59,
    999
  ).getTime();
}

export function isAccountExpired(userData) {
  if (!userData?.accountExpiresAt) return false;
  const endMs = getEndOfDayMs(userData.accountExpiresAt);
  if (endMs === null) return false;
  return Date.now() > endMs;
}

export function daysUntilExpiration(userData) {
  if (!userData?.accountExpiresAt) return null;
  const endMs = getEndOfDayMs(userData.accountExpiresAt);
  if (endMs === null) return null;
  const diffMs = endMs - Date.now();
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

/**
 * Comprime imágenes en el navegador antes de subirlas a Firestore.
 * Mantiene cada documento entre ~40 KB y ~140 KB para no gastar espacio ni superar 1 MB.
 */
export async function compressImageToBase64(file, maxDim = 920, initialQuality = 0.65) {
  if (!file) throw new Error("Archivo inválido");

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("No se pudo leer la imagen"));
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("Formato de imagen no soportado"));
    i.src = dataUrl;
  });

  const renderCompressed = (limitDim, quality) => {
    let { width, height } = img;
    if (width > limitDim || height > limitDim) {
      if (width >= height) {
        height = Math.round((height * limitDim) / width);
        width = limitDim;
      } else {
        width = Math.round((width * limitDim) / height);
        height = limitDim;
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, width, height);

    let result = canvas.toDataURL("image/webp", quality);
    if (!result.startsWith("data:image/webp")) {
      result = canvas.toDataURL("image/jpeg", quality);
    }
    return result;
  };

  let compressed = renderCompressed(maxDim, initialQuality);
  // Si supera ~180 KB en base64, baja resolución y calidad automáticamente
  if (compressed.length > 240000) {
    compressed = renderCompressed(700, 0.45);
  }
  return compressed;
}
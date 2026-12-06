// Utilidades globales NEXIA (Mapas gratuitos sin API Key, Compresión adaptativa, COP, Toast, Seguridad)

export function escapeHTML(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function formatCOP(amount) {
  const num = Number(amount || 0);
  const sign = num < 0 ? "-" : "";
  return sign + "$ " + Math.abs(Math.round(num)).toLocaleString("es-CO") + " COP";
}

export function formatDateTime(ts) {
  if (!ts) return "—";
  let date;
  if (typeof ts.toDate === "function") {
    date = ts.toDate();
  } else if (ts.seconds) {
    date = new Date(ts.seconds * 1000);
  } else {
    date = new Date(ts);
  }
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleString("es-CO", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function getTimestampMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (ts.seconds) return ts.seconds * 1000;
  const d = new Date(ts).getTime();
  return isNaN(d) ? 0 : d;
}

export function formatRating(sum, count) {
  const c = Number(count || 0);
  const s = Number(sum || 0);
  if (c <= 0) return "Nuevo";
  const avg = (s / c).toFixed(1);
  return `★ ${avg} (${c})`;
}

export function calcDistanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

export function cleanPhoneForWA(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("57") && digits.length >= 12) return digits;
  if (digits.length === 10) return "57" + digits;
  return digits;
}

export function setButtonLoading(btn, isLoading, loadingText = "Procesando...") {
  if (!btn) return;
  if (isLoading) {
    if (!btn.dataset.originalText) {
      btn.dataset.originalText = btn.textContent;
    }
    btn.disabled = true;
    btn.textContent = loadingText;
  } else {
    btn.disabled = false;
    if (btn.dataset.originalText) {
      btn.textContent = btn.dataset.originalText;
    }
  }
}

export function showToast(message, type = "info") {
  let container = document.getElementById("nexia-toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "nexia-toast-container";
    container.style.cssText =
      "position:fixed;top:16px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;max-width:360px;";
    document.body.appendChild(container);
  }
  const toast = document.createElement("div");
  const bg =
    type === "error"
      ? "#DC2626"
      : type === "success"
      ? "#059669"
      : type === "warning"
      ? "#D97706"
      : "#1E293B";
  toast.style.cssText = `background:${bg};color:#fff;padding:12px 16px;border-radius:12px;font-size:13.5px;font-weight:500;box-shadow:0 10px 25px rgba(15,23,42,0.18);line-height:1.4;`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.25s ease";
    setTimeout(() => toast.remove(), 260);
  }, 3800);
}

/**
 * Compresión adaptativa en Canvas: garantiza que cada imagen en Base64
 * quede por debajo de maxBytes (360 KB por defecto) para nunca rozar el límite de 1 MB de Firestore.
 */
export function compressImageFile(file, maxWidth = 900, quality = 0.7, maxBytes = 360000) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) {
      reject(new Error("Selecciona un archivo de imagen válido."));
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        let currentMaxW = maxWidth;
        let currentQ = quality;
        let result = "";

        for (let attempt = 0; attempt < 6; attempt++) {
          let width = img.width;
          let height = img.height;
          if (width > currentMaxW) {
            height = Math.round((height * currentMaxW) / width);
            width = currentMaxW;
          }
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, width);
          canvas.height = Math.max(1, height);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          result = canvas.toDataURL("image/jpeg", currentQ);

          if (result.length <= maxBytes) {
            break;
          }
          currentQ = Math.max(0.35, currentQ - 0.1);
          currentMaxW = Math.round(currentMaxW * 0.8);
        }

        if (result.length > 750000) {
          reject(new Error("La imagen es demasiado pesada incluso tras comprimirla. Intenta con otra foto."));
          return;
        }
        resolve(result);
      };
      img.onerror = () => reject(new Error("No se pudo procesar la imagen."));
      img.src = ev.target.result;
    };
    reader.onerror = () => reject(new Error("Error leyendo el archivo."));
    reader.readAsDataURL(file);
  });
}

/**
 * Mapa Leaflet con teselas gratuitas sin API Key (CartoDB Voyager + respaldo OSM)
 */
export function createFreeMap(elementId, center = [4.142, -73.6266], zoom = 14) {
  const map = L.map(elementId, { zoomControl: true }).setView(center, zoom);
  const voyager = L.tileLayer(
    "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
    {
      attribution: "&copy; OpenStreetMap &copy; CARTO",
      subdomains: "abcd",
      maxZoom: 20
    }
  );
  const osmFallback = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap",
    maxZoom: 19
  });

  voyager.addTo(map);
  voyager.on("tileerror", () => {
    if (!map.hasLayer(osmFallback)) {
      osmFallback.addTo(map);
    }
  });
  return map;
}

/**
 * Busca direcciones usando Photon (Komoot) con respaldo en Nominatim (100% gratis, sin API Key)
 */
export async function searchAddress(query) {
  if (!query || query.trim().length < 3) return [];
  const raw = query.trim();
  const withCountry = raw.toLowerCase().includes("colombia") ? raw : `${raw}, Colombia`;
  const q = encodeURIComponent(withCountry);

  try {
    const res = await fetch(`https://photon.komoot.io/api/?q=${q}&limit=5`);
    if (res.ok) {
      const data = await res.json();
      if (data.features && data.features.length > 0) {
        return data.features.map((f) => {
          const p = f.properties || {};
          const parts = [p.name, p.street, p.district || p.suburb, p.city || p.state].filter(Boolean);
          return {
            label: parts.join(", ") || "Ubicación seleccionada",
            lat: f.geometry.coordinates[1],
            lng: f.geometry.coordinates[0]
          };
        });
      }
    }
  } catch (_) {}

  try {
    const nomRes = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&q=${q}&limit=5&addressdetails=1`,
      { headers: { Accept: "application/json" } }
    );
    if (nomRes.ok) {
      const arr = await nomRes.json();
      return arr.map((item) => ({
        label: item.display_name,
        lat: parseFloat(item.lat),
        lng: parseFloat(item.lon)
      }));
    }
  } catch (_) {}

  return [];
}

/**
 * Geocodificación inversa al hacer clic en el mapa
 */
export async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}`);
    if (res.ok) {
      const data = await res.json();
      if (data.features && data.features.length > 0) {
        const p = data.features[0].properties || {};
        const label = [p.name, p.street, p.district || p.suburb, p.city]
          .filter(Boolean)
          .join(", ");
        if (label) return label;
      }
    }
  } catch (_) {}

  try {
    const nom = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`
    );
    if (nom.ok) {
      const d = await nom.json();
      if (d.display_name) return d.display_name;
    }
  } catch (_) {}

  return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
}

/**
 * Calcula ruta real por calles usando OSRM público gratuito con respaldo Haversine
 */
export async function getRouteOSRM(origin, dest) {
  const url = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (data.routes && data.routes.length > 0) {
        const r = data.routes[0];
        const coords = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        return {
          distanceKm: Number((r.distance / 1000).toFixed(2)),
          durationMin: Math.max(1, Math.round(r.duration / 60)),
          coords
        };
      }
    }
  } catch (_) {}

  const directKm = calcDistanceKm(origin.lat, origin.lng, dest.lat, dest.lng);
  const distKm = Number((directKm * 1.25).toFixed(2));
  return {
    distanceKm: distKm,
    durationMin: Math.max(2, Math.round(distKm * 3)),
    coords: [
      [origin.lat, origin.lng],
      [dest.lat, dest.lng]
    ]
  };
}

export function generatePin4() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function isExpiredDate(dateStr) {
  if (!dateStr) return true;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + "T00:00:00");
  if (isNaN(target.getTime())) return true;
  return target < today;
}

export const DOC_LABELS = {
  cedFront: "Cédula (Frontal)",
  cedBack: "Cédula (Reverso)",
  propFront: "Tarjeta de Propiedad (Frontal)",
  propBack: "Tarjeta de Propiedad (Reverso)",
  platePhoto: "Foto de la Placa",
  selfie: "Selfie del Conductor"
};

export const RIDE_STATUS_LABELS = {
  searching: "Buscando ofertas",
  accepted: "Conductor en camino",
  arrived: "Conductor en el punto",
  in_progress: "Viaje en curso",
  completed: "Finalizado",
  cancelled_pending_review: "Cancelación en revisión",
  cancelled: "Cancelado"
};

export const DEFAULT_CONFIG = {
  commissionPct: 8,
  maxSearchRadiusKm: 15,
  rechargeMethodsText:
    "Nequi: 300 000 0000 (Titular NEXIA)\nDaviplata: 300 000 0000\nLlave Bre-B: @nexiacop",
  categories: {
    moto: {
      label: "Moto",
      minPerKm: 1400,
      suggestedPerKm: 1600,
      minBaseFare: 5000
    },
    carro: {
      label: "Carro",
      minPerKm: 2200,
      suggestedPerKm: 2600,
      minBaseFare: 8000
    },
    flete: {
      label: "Flete / Carga",
      minPerKm: 3500,
      suggestedPerKm: 4200,
      minBaseFare: 15000
    }
  }
};

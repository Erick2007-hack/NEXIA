// firebase-config.js - Configuración central, Long Polling móvil y utilidades compartidas
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const NEXIA_CONFIG = {
  projectId: "nexia-fb351",
  tarifaRecomendadaKm: 1800,
  tarifaMinimaKm: 1500,
  tarifaIntercityRecomendadaKm: 1800,
  tarifaIntercityMinimaKm: 1600,
  recargoPorParada: 1500,
  comisionPlataforma: 0.1,
  incrementoKmMayor15: 200,
  umbralKmExtra: 15,
  bonoInvitarPasajero: 200,
  horasVerificacionKYC: 8,
  centroMapaPorDefecto: [4.142, -73.6266],
  claveMaestraAdmin: "NEXIA-ADMIN-2026"
};

const firebaseConfig = {
  apiKey: "AIzaSyCc6kciPm92pS4ms9-rFAbGZuE-GjwxYaE",
  authDomain: "nexia-fb351.firebaseapp.com",
  projectId: "nexia-fb351",
  storageBucket: "nexia-fb351.firebasestorage.app",
  messagingSenderId: "4201739899",
  appId: "1:4201739899:web:f9ea535e226be6531914de"
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  useFetchStreams: false
});

export function formatearCOP(valor) {
  return "$" + Math.round(Number(valor) || 0).toLocaleString("es-CO");
}

export function estaVencidaFecha(fechaStr) {
  if (!fechaStr) return false;
  const vence = new Date(fechaStr + "T23:59:59");
  if (Number.isNaN(vence.getTime())) return false;
  return Date.now() > vence.getTime();
}

export function normalizarCedula(val) {
  return String(val || "").replace(/\D+/g, "").trim();
}

export function normalizarPlaca(val) {
  return String(val || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function escaparHTML(texto) {
  return String(texto ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function comprimirArchivoImagen(
  file,
  maxAncho = 640,
  calidadInicial = 0.62,
  maxBytesBase64 = 110000
) {
  if (!file) return "";
  const dataUrlOriginal = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("No se pudo leer el archivo " + file.name));
    reader.readAsDataURL(file);
  });

  if (!file.type || !file.type.startsWith("image/")) {
    return dataUrlOriginal;
  }

  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const ancho = Math.min(img.width, maxAncho);
      const alto = Math.max(1, Math.round(img.height * (ancho / img.width)));
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      canvas.width = Math.max(1, ancho);
      canvas.height = alto;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      let q = calidadInicial;
      let out = canvas.toDataURL("image/jpeg", q);
      while (out.length > maxBytesBase64 && q > 0.25) {
        q = Number((q - 0.1).toFixed(2));
        out = canvas.toDataURL("image/jpeg", q);
      }

      if (out.length > maxBytesBase64) {
        canvas.width = Math.max(1, Math.round(ancho * 0.65));
        canvas.height = Math.max(1, Math.round(alto * 0.65));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        out = canvas.toDataURL("image/jpeg", 0.5);
      }

      resolve(out || dataUrlOriginal);
    };
    img.onerror = () => resolve(dataUrlOriginal);
    img.src = dataUrlOriginal;
  });
}
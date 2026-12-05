// firebase-config.js - Configuración central con Long Polling compatible con móviles
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const NEXIA_CONFIG = {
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

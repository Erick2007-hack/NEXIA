// firebase-config.js - Configuración central de Nexia (edición maestra v3)
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const NEXIA_CONFIG = {
  tarifaRecomendadaKm: 1800,
  tarifaMinimaKm: 1500,
  comisionPlataforma: 0.1,
  incrementoKmMayor15: 200,
  umbralKmExtra: 15,
  bonoInvitarPasajero: 200,
  horasVerificacionKYC: 8,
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
export const db = getFirestore(app);

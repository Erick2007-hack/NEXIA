// firebase-config.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

// REEMPLAZA ESTOS DATOS CON LOS DE TU PROYECTO EN FIREBASE
const firebaseConfig = {
  apiKey: "TU_API_KEY",
  authDomain: "TU_PROYECTO.firebaseapp.com",
  projectId: "TU_PROYECTO_ID",
  storageBucket: "TU_PROYECTO.appspot.com",
  messagingSenderId: "TU_SENDER_ID",
  appId: "TU_APP_ID"
};

// Inicializar Firebase
const app = initializeApp(firebaseConfig);

// Exportar servicios para usarlos en cada módulo
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);

// Configuración global de tarifas Nexia (valores base por defecto)
export const NEXIA_CONFIG = {
  tarifaRecomendadaKm: 1600, // $1.600 COP por km (oferta sugerida)
  tarifaMinimaKm: 1400,      // $1.400 COP por km (piso mínimo no negociable hacia abajo)
  comisionPlataforma: 0.10,  // 10% de comisión por viaje completado
  horasVerificacionKYC: 8    // Plazo máximo de revisión manual
};

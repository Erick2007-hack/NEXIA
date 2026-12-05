// firebase-config.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

// Configuración real de Firebase para Nexia
const firebaseConfig = {
  apiKey: "AIzaSyCc6kciPm92pS4ms9-rFAbGZuE-GjwxYaE",
  authDomain: "nexia-fb351.firebaseapp.com",
  projectId: "nexia-fb351",
  storageBucket: "nexia-fb351.firebasestorage.app",
  messagingSenderId: "4201739899",
  appId: "1:4201739899:web:f9ea535e226be6531914de"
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

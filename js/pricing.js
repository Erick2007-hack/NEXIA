import { db } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

export const DEFAULT_CONFIG = {
  brebKey: "CONFIGURAR-LLAVE-BREB",
  brebHolder: "Administrador Nexia",
  commissionRate: 0.10,
  pricing: {
    moto: {
      minFare: 5000,
      basePerKm: 1600,
      minPerKm: 1400,
      longTripPerKm: 1700
    },
    carro: {
      minFare: 7000,
      basePerKm: 1700,
      minPerKm: 1600,
      longTripPerKm: 1800
    }
  }
};

let cachedConfig = structuredClone(DEFAULT_CONFIG);

export async function loadAppConfig() {
  try {
    const snap = await getDoc(doc(db, "settings", "config"));
    if (snap.exists()) {
      const data = snap.data();
      cachedConfig = {
        brebKey: data.brebKey || DEFAULT_CONFIG.brebKey,
        brebHolder: data.brebHolder || DEFAULT_CONFIG.brebHolder,
        commissionRate: Number(data.commissionRate) > 0 ? Number(data.commissionRate) : DEFAULT_CONFIG.commissionRate,
        pricing: {
          moto: { ...DEFAULT_CONFIG.pricing.moto, ...(data.pricing?.moto || {}) },
          carro: { ...DEFAULT_CONFIG.pricing.carro, ...(data.pricing?.carro || {}) }
        }
      };
    }
  } catch (err) {
    console.warn("Usando configuración local por defecto:", err.message);
  }
  return cachedConfig;
}

export function getAppConfig() {
  return cachedConfig;
}

/**
 * Calcula tarifa sugerida y piso mínimo SIN mostrar fórmulas al usuario.
 */
export function calculateTripQuote(vehicleType, distanceKm, stopsCount = 0) {
  const rules = cachedConfig.pricing[vehicleType] || cachedConfig.pricing.carro;
  const km = Math.max(0.5, Number(distanceKm) || 0);

  // Incremento fijo si supera los 15 km sin paradas intermedias
  const activeBaseRate = (km > 15 && stopsCount === 0)
    ? Number(rules.longTripPerKm)
    : Number(rules.basePerKm);

  const rawSuggested = km * activeBaseRate;
  const rawMin = km * Number(rules.minPerKm);

  const round100 = (n) => Math.round(n / 100) * 100;
  const minFare = Number(rules.minFare) || 5000;

  const suggestedPrice = Math.max(minFare, round100(rawSuggested));
  const minAllowedPrice = Math.min(
    suggestedPrice,
    Math.max(minFare, round100(rawMin))
  );

  return { suggestedPrice, minAllowedPrice };
}
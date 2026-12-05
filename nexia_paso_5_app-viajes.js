// app-viajes.js - Mapa, cálculo de distancia, oferta recomendada ($1.600/km), mínima ($1.400/km) y solicitudes en Firestore
import { db, NEXIA_CONFIG } from "./firebase-config.js";
import { currentUserProfile, openAuthModal } from "./auth-kyc.js";
import {
  collection,
  addDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Inicializar mapa centrado en Villavicencio / Meta por defecto
const map = L.map("map", { zoomControl: false }).setView([4.142, -73.6266], 13);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap"
}).addTo(map);

let originCoords = null;
let destCoords = null;
let originMarker = null;
let destMarker = null;
let routeLine = null;

let distanciaKm = 0;
let tarifaRecomendada = 0;
let tarifaMinima = 0;
let ofertaActual = 0;
let servicioSeleccionado = "ciudad";

const inputOrigin = document.getElementById("input-origin");
const inputDestination = document.getElementById("input-destination");
const distanceDisplay = document.getElementById("distance-display");
const recommendedLabel = document.getElementById("recommended-label");
const inputOffer = document.getElementById("input-offer");
const btnDecrease = document.getElementById("btn-decrease-fare");
const btnIncrease = document.getElementById("btn-increase-fare");
const btnSetMin = document.getElementById("btn-set-min");
const btnSetRec = document.getElementById("btn-set-rec");
const fareWarning = document.getElementById("fare-warning");
const btnRequestRide = document.getElementById("btn-request-ride");
const btnLocate = document.getElementById("btn-locate");

// Fórmula Haversine para calcular distancia en kilómetros entre dos puntos GPS
function calcularDistanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  // Factor vial 1.25x para aproximar calles reales sobre línea recta
  return Number((R * c * 1.25).toFixed(2));
}

function redondearA500(valor) {
  return Math.round(valor / 500) * 500;
}

function actualizarTarifas() {
  if (!originCoords || !destCoords) {
    distanciaKm = 0;
    tarifaRecomendada = 0;
    tarifaMinima = 0;
    ofertaActual = 0;
    distanceDisplay.textContent = "Distancia: 0.0 km";
    recommendedLabel.textContent = "Recomendada: $0";
    btnSetMin.textContent = "Aplicar tarifa mínima ($0)";
    inputOffer.value = 0;
    return;
  }

  distanciaKm = calcularDistanciaKm(
    originCoords.lat,
    originCoords.lng,
    destCoords.lat,
    destCoords.lng
  );

  // Evitar distancias irrisorias menores a 0.5 km
  if (distanciaKm < 0.5) distanciaKm = 0.5;

  tarifaRecomendada = Math.max(
    500,
    redondearA500(distanciaKm * NEXIA_CONFIG.tarifaRecomendadaKm)
  );
  tarifaMinima = Math.max(
    500,
    redondearA500(distanciaKm * NEXIA_CONFIG.tarifaMinimaKm)
  );

  // Por defecto se sugiere la tarifa recomendada ($1.600/km)
  ofertaActual = tarifaRecomendada;

  distanceDisplay.textContent = `Distancia: ${distanciaKm} km`;
  recommendedLabel.textContent = `Recomendada: $${tarifaRecomendada.toLocaleString("es-CO")}`;
  btnSetMin.textContent = `Mínima ($${tarifaMinima.toLocaleString("es-CO")})`;
  btnSetRec.textContent = `Rec. ($1.600/km)`;

  refrescarVistaOferta();
}

function refrescarVistaOferta() {
  // Bloqueo estricto: nunca permitir bajar de tarifaMinima ($1.400/km)
  if (ofertaActual < tarifaMinima) {
    ofertaActual = tarifaMinima;
  }

  inputOffer.value = ofertaActual;
  btnDecrease.disabled = ofertaActual <= tarifaMinima || tarifaMinima === 0;

  if (ofertaActual <= tarifaMinima && tarifaMinima > 0) {
    fareWarning.textContent = `Tope mínimo alcanzado ($1.400/km = $${tarifaMinima.toLocaleString("es-CO")})`;
    fareWarning.style.color = "#B26A00";
    btnSetMin.classList.add("active");
    btnSetRec.classList.remove("active");
  } else {
    fareWarning.textContent = `Piso protegido: $${tarifaMinima.toLocaleString("es-CO")} ($1.400/km)`;
    fareWarning.style.color = "#68737D";
    btnSetMin.classList.remove("active");
    if (ofertaActual === tarifaRecomendada) {
      btnSetRec.classList.add("active");
    } else {
      btnSetRec.classList.remove("active");
    }
  }
}

// Controles de oferta del pasajero
btnDecrease?.addEventListener("click", () => {
  const siguiente = ofertaActual - 500;
  ofertaActual = siguiente < tarifaMinima ? tarifaMinima : siguiente;
  refrescarVistaOferta();
});

btnIncrease?.addEventListener("click", () => {
  if (!originCoords || !destCoords) return;
  ofertaActual += 500;
  refrescarVistaOferta();
});

btnSetMin?.addEventListener("click", () => {
  if (!tarifaMinima) return;
  ofertaActual = tarifaMinima;
  refrescarVistaOferta();
});

btnSetRec?.addEventListener("click", () => {
  if (!tarifaRecomendada) return;
  ofertaActual = tarifaRecomendada;
  refrescarVistaOferta();
});

// Selección en el mapa: primer toque = origen, segundo toque = destino
map.on("click", (e) => {
  const { lat, lng } = e.latlng;
  const textoCoord = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

  if (!originCoords || (originCoords && destCoords)) {
    // Reiniciar origen
    originCoords = { lat, lng };
    destCoords = null;
    if (originMarker) map.removeLayer(originMarker);
    if (destMarker) map.removeLayer(destMarker);
    if (routeLine) map.removeLayer(routeLine);

    originMarker = L.circleMarker([lat, lng], {
      radius: 8,
      color: "#1B5E20",
      fillColor: "#2E7D32",
      fillOpacity: 1
    }).addTo(map);

    if (!inputOrigin.value.trim()) {
      inputOrigin.value = `Origen (${textoCoord})`;
    }
    inputDestination.value = "";
    actualizarTarifas();
  } else {
    // Fijar destino
    destCoords = { lat, lng };
    destMarker = L.circleMarker([lat, lng], {
      radius: 8,
      color: "#0D47A1",
      fillColor: "#1565C0",
      fillOpacity: 1
    }).addTo(map);

    if (!inputDestination.value.trim()) {
      inputDestination.value = `Destino (${textoCoord})`;
    }

    routeLine = L.polyline(
      [
        [originCoords.lat, originCoords.lng],
        [destCoords.lat, destCoords.lng]
      ],
      { color: "#14171A", weight: 4, dashArray: "6, 6" }
    ).addTo(map);

    map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
    actualizarTarifas();
  }
});

// Botón ubicarme con GPS
btnLocate?.addEventListener("click", () => {
  if (!navigator.geolocation) {
    alert("Tu dispositivo no soporta geolocalización.");
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      map.setView([latitude, longitude], 15);
      originCoords = { lat: latitude, lng: longitude };
      if (originMarker) map.removeLayer(originMarker);
      originMarker = L.circleMarker([latitude, longitude], {
        radius: 8,
        color: "#1B5E20",
        fillColor: "#2E7D32",
        fillOpacity: 1
      }).addTo(map);
      inputOrigin.value = "Mi ubicación actual";
      actualizarTarifas();
    },
    () => alert("No se pudo obtener tu ubicación actual.")
  );
});

// Cambiar categoría de servicio (Ciudad / Ciudad a ciudad / Envíos)
document.querySelectorAll("[data-service]").forEach((el) => {
  el.addEventListener("click", () => {
    servicioSeleccionado = el.dataset.service;
    document.querySelectorAll(".tab-chip").forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.service === servicioSeleccionado);
    });
    document.querySelectorAll(".drawer-nav .nav-item[data-service]").forEach((nav) => {
      nav.classList.toggle("active", nav.dataset.service === servicioSeleccionado);
    });
    document.getElementById("drawer-overlay")?.classList.add("hidden");
    document.getElementById("side-drawer")?.classList.remove("open");
  });
});

// Publicar solicitud de viaje en Firestore
btnRequestRide?.addEventListener("click", async () => {
  if (!currentUserProfile) {
    alert("Primero inicia sesión o regístrate con verificación KYC.");
    openAuthModal();
    return;
  }

  if (currentUserProfile.kycEstado !== "approved") {
    alert("Tu cuenta aún está en revisión manual (máximo 8 horas). Podrás solicitar viajes cuando sea aprobada.");
    openAuthModal();
    return;
  }

  if (!originCoords || !destCoords) {
    alert("Selecciona el punto de recogida y el destino en el mapa.");
    return;
  }

  if (ofertaActual < tarifaMinima) {
    alert(`La oferta no puede ser menor a $${tarifaMinima.toLocaleString("es-CO")} ($1.400/km).`);
    return;
  }

  btnRequestRide.disabled = true;
  btnRequestRide.textContent = "Publicando solicitud...";

  try {
    const comisionEstimada = Math.round(ofertaActual * NEXIA_CONFIG.comisionPlataforma);
    const gananciaNetaConductor = ofertaActual - comisionEstimada;

    await addDoc(collection(db, "viajes"), {
      pasajeroUid: currentUserProfile.uid,
      pasajeroNombre: currentUserProfile.nombre,
      pasajeroTelefono: currentUserProfile.telefono,
      tipoServicio: servicioSeleccionado, // ciudad | intermunicipal | envios
      origenTexto: inputOrigin.value.trim(),
      destinoTexto: inputDestination.value.trim(),
      origenCoords,
      destinoCoords,
      distanciaKm,
      tarifaRecomendada,
      tarifaMinima,
      ofertaPasajero: ofertaActual,
      comisionPlataformaPorcentaje: NEXIA_CONFIG.comisionPlataforma,
      comisionEstimada,
      gananciaNetaConductor,
      estado: "buscando_conductor", // buscando_conductor | en_negociacion | aceptado | en_curso | finalizado | cancelado
      conductorUid: null,
      creadoEn: serverTimestamp()
    });

    alert(
      `Solicitud publicada por $${ofertaActual.toLocaleString("es-CO")}.
` +
      `Comisión Nexia (10%): $${comisionEstimada.toLocaleString("es-CO")}`
    );
  } catch (err) {
    console.error("Error creando viaje:", err);
    alert("No se pudo publicar la solicitud: " + err.message);
  } finally {
    btnRequestRide.disabled = false;
    btnRequestRide.textContent = "Solicitar viaje en Nexia";
  }
});

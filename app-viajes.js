// app-viajes.js - Cuenta obligatoria, piso $1.600/km en ciudad a ciudad, negociación en vivo e historial limpio
import { auth, db, NEXIA_CONFIG } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { currentUserProfile, openAuthModal } from "./auth-kyc.js";
import {
  collection,
  addDoc,
  doc,
  getDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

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
let tarifaRecomendadaKm = NEXIA_CONFIG.tarifaRecomendadaKm || 1600;
let tarifaMinimaKm = NEXIA_CONFIG.tarifaMinimaKm || 1400;
let comisionPorcentaje = NEXIA_CONFIG.comisionPlataforma || 0.1;
let tarifaRecomendada = 0;
let tarifaMinima = 0;
let ofertaActual = 0;
let servicioSeleccionado = "ciudad";

let unsubscribePassengerRide = null;
let unsubscribeHistory = null;
let activePassengerRideId = null;
let activeUid = null;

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
const ridePanel = document.getElementById("ride-panel");

// Bloqueo de acceso hasta tener cuenta logueada
const authGateBanner = document.createElement("div");
authGateBanner.id = "passenger-auth-gate";
authGateBanner.style.cssText =
  "background:#FFF8E1;border:1px solid #F5C400;border-radius:12px;padding:12px;margin-bottom:10px;font-size:12px;";
authGateBanner.innerHTML = `
  <div style="font-weight:800;margin-bottom:4px;">Inicia sesión o crea tu cuenta para usar Nexia</div>
  <div style="color:#555;margin-bottom:8px;">Debes ingresar con tu cuenta registrada para pedir viajes, negociar y ver tu historial.</div>
  <div style="display:flex;gap:8px;">
    <button type="button" id="gate-btn-login" class="mini-pill-btn active">Iniciar sesión</button>
    <button type="button" id="gate-btn-register" class="mini-pill-btn">Crear cuenta KYC</button>
  </div>
`;
ridePanel?.insertBefore(authGateBanner, ridePanel.firstChild);

document.getElementById("gate-btn-login")?.addEventListener("click", () => openAuthModal("login"));
document.getElementById("gate-btn-register")?.addEventListener("click", () => openAuthModal("register"));

const liveStatusBox = document.createElement("div");
liveStatusBox.id = "passenger-live-status";
liveStatusBox.className = "fare-box hidden";
liveStatusBox.style.cssText = "margin-top:10px;background:#FAFFF0;border-color:#14171A;";
ridePanel?.insertBefore(liveStatusBox, btnRequestRide);

const clientHistoryBox = document.createElement("div");
clientHistoryBox.id = "passenger-history-section";
clientHistoryBox.style.cssText =
  "margin-top:14px;padding-top:12px;border-top:1px solid var(--border);display:none;";
clientHistoryBox.innerHTML = `
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
    <strong style="font-size:13px;">Mis viajes</strong>
    <span id="client-history-count" style="font-size:11px;color:var(--text-muted);">0</span>
  </div>
  <div id="client-history-list" style="display:flex;flex-direction:column;gap:8px;"></div>
`;
ridePanel?.appendChild(clientHistoryBox);

function formatearCOP(valor) {
  return "$" + Math.round(valor || 0).toLocaleString("es-CO");
}

function obtenerPisoKmEfectivo() {
  if (servicioSeleccionado === "intercity") {
    return Math.max(1600, tarifaMinimaKm);
  }
  return tarifaMinimaKm;
}

function obtenerRecomendadaKmEfectiva() {
  if (servicioSeleccionado === "intercity") {
    return Math.max(1600, tarifaRecomendadaKm);
  }
  return tarifaRecomendadaKm;
}

function sincronizarBloqueoSesion(uid) {
  const logged = Boolean(uid);
  authGateBanner.style.display = logged ? "none" : "block";
  clientHistoryBox.style.display = logged ? "block" : "none";
  if (!logged) {
    btnRequestRide.textContent = "Inicia sesión para solicitar viaje";
  } else if (!activePassengerRideId) {
    btnRequestRide.textContent = "Solicitar viaje en Nexia";
  }
}

async function cargarConfiguracionGlobal() {
  try {
    const cfgSnap = await getDoc(doc(db, "configuracion", "nexia"));
    if (cfgSnap.exists()) {
      const d = cfgSnap.data();
      if (d.tarifaRecomendadaKm) tarifaRecomendadaKm = Number(d.tarifaRecomendadaKm);
      if (d.tarifaMinimaKm) tarifaMinimaKm = Number(d.tarifaMinimaKm);
      if (d.comisionPorcentaje != null) comisionPorcentaje = Number(d.comisionPorcentaje) / 100;
      actualizarTarifas();
    }
  } catch (err) {
    console.warn("Usando tarifas base:", err);
  }
}

cargarConfiguracionGlobal();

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
  return Number((R * c * 1.25).toFixed(2));
}

function redondearA500(valor) {
  return Math.round(valor / 500) * 500;
}

function actualizarTarifas() {
  const pisoKm = obtenerPisoKmEfectivo();
  const recKm = obtenerRecomendadaKmEfectiva();

  if (!originCoords || !destCoords) {
    distanciaKm = 0;
    tarifaRecomendada = 0;
    tarifaMinima = 0;
    ofertaActual = 0;
    distanceDisplay.textContent = "Distancia: 0.0 km";
    recommendedLabel.textContent = `Base: $${recKm.toLocaleString("es-CO")}/km`;
    btnSetMin.textContent = `Mínima ($${pisoKm.toLocaleString("es-CO")}/km)`;
    inputOffer.value = 0;
    fareWarning.textContent =
      servicioSeleccionado === "intercity"
        ? "Ciudad a ciudad: piso mínimo $1.600/km"
        : `Piso mínimo: $${pisoKm.toLocaleString("es-CO")}/km`;
    return;
  }

  distanciaKm = calcularDistanciaKm(
    originCoords.lat,
    originCoords.lng,
    destCoords.lat,
    destCoords.lng
  );
  if (distanciaKm < 0.5) distanciaKm = 0.5;

  tarifaRecomendada = Math.max(500, redondearA500(distanciaKm * recKm));
  tarifaMinima = Math.max(500, redondearA500(distanciaKm * pisoKm));
  if (tarifaMinima > tarifaRecomendada) {
    tarifaRecomendada = tarifaMinima;
  }

  ofertaActual = tarifaRecomendada;

  distanceDisplay.textContent = `Distancia: ${distanciaKm} km`;
  recommendedLabel.textContent = `Sugerida: ${formatearCOP(tarifaRecomendada)}`;
  btnSetMin.textContent = `Mínima (${formatearCOP(tarifaMinima)})`;
  btnSetRec.textContent = `Sugerida (${formatearCOP(tarifaRecomendada)})`;

  refrescarVistaOferta();
}

function refrescarVistaOferta() {
  const pisoKm = obtenerPisoKmEfectivo();
  if (ofertaActual < tarifaMinima) {
    ofertaActual = tarifaMinima;
  }

  inputOffer.value = ofertaActual;
  btnDecrease.disabled = ofertaActual <= tarifaMinima || tarifaMinima === 0;

  if (ofertaActual <= tarifaMinima && tarifaMinima > 0) {
    fareWarning.textContent = `Piso mínimo: ${formatearCOP(tarifaMinima)} ($${pisoKm.toLocaleString("es-CO")}/km)`;
    fareWarning.style.color = "#B26A00";
    btnSetMin.classList.add("active");
    btnSetRec.classList.remove("active");
  } else {
    fareWarning.textContent = `Mínimo permitido: ${formatearCOP(tarifaMinima)} ($${pisoKm.toLocaleString("es-CO")}/km)`;
    fareWarning.style.color = "#68737D";
    btnSetMin.classList.remove("active");
    btnSetRec.classList.toggle("active", ofertaActual === tarifaRecomendada);
  }
}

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

map.on("click", (e) => {
  const { lat, lng } = e.latlng;
  const textoCoord = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

  if (!originCoords || (originCoords && destCoords)) {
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
    actualizarTarifas();
  });
});

function renderHistorialCliente(rides) {
  const countEl = document.getElementById("client-history-count");
  const listEl = document.getElementById("client-history-list");
  if (!countEl || !listEl) return;

  countEl.textContent = `${rides.length}`;

  if (rides.length === 0) {
    listEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);">Aún no tienes viajes registrados.</div>`;
    return;
  }

  listEl.innerHTML = rides
    .slice(0, 6)
    .map((r) => {
      const monto = r.precioFinal || r.precioAcordado || r.ofertaPasajero || 0;
      const yaReportado = Boolean(r.incidencia);
      return `
        <div style="background:var(--bg-light);border:1px solid var(--border);border-radius:12px;padding:10px;font-size:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong style="text-transform:uppercase;">${r.estado || "viaje"} · ${r.tipoServicio || "ciudad"}</strong>
            <strong>${formatearCOP(monto)}</strong>
          </div>
          <div style="color:var(--text-muted);margin-bottom:6px;">
            ${r.origenTexto || "Origen"} → ${r.destinoTexto || "Destino"} (${r.distanciaKm || 0} km)<br/>
            ${r.conductorNombre ? `Conductor: <strong>${r.conductorNombre}</strong> (${r.conductorPlaca || "-"})` : "Sin conductor asignado"}
          </div>
          ${
            yaReportado
              ? `<span style="color:#C62828;font-weight:700;">Reportado: ${r.incidencia.motivo}</span>`
              : `<button type="button" class="mini-pill-btn btn-report-ride" data-ride-id="${r.id}" style="color:#C62828;border-color:#EF9A9A;">
                   Reportar problema
                 </button>`
          }
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll(".btn-report-ride").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uidActual = auth.currentUser?.uid || currentUserProfile?.uid;
      if (!uidActual) {
        openAuthModal("login");
        return;
      }
      const rideId = btn.dataset.rideId;
      const motivo = prompt("Motivo del reporte:");
      if (!motivo || !motivo.trim()) return;
      const detalle = prompt("Detalle breve:") || "";

      await updateDoc(doc(db, "viajes", rideId), {
        incidencia: {
          motivo: motivo.trim(),
          detalle: detalle.trim(),
          reportadoPorUid: uidActual,
          estado: "abierta",
          reportadoEnISO: new Date().toISOString()
        }
      });

      alert("Reporte enviado al administrador.");
    });
  });
}

function escucharViajeDelPasajero(uid) {
  if (unsubscribePassengerRide) {
    unsubscribePassengerRide();
    unsubscribePassengerRide = null;
  }

  const qRide = query(
    collection(db, "viajes"),
    where("pasajeroUid", "==", uid),
    where("estado", "in", ["buscando_conductor", "aceptado"])
  );

  unsubscribePassengerRide = onSnapshot(qRide, (snapshot) => {
    if (snapshot.empty) {
      activePassengerRideId = null;
      liveStatusBox.classList.add("hidden");
      liveStatusBox.innerHTML = "";
      btnRequestRide.disabled = false;
      btnRequestRide.textContent = "Solicitar viaje en Nexia";
      return;
    }

    const docSnap = snapshot.docs[0];
    activePassengerRideId = docSnap.id;
    const ride = docSnap.data();

    liveStatusBox.classList.remove("hidden");
    btnRequestRide.disabled = true;

    if (ride.estado === "buscando_conductor") {
      btnRequestRide.textContent = "Buscando conductor...";
      const contraoferta = ride.contraofertaConductor;
      const tieneContraoferta = Boolean(contraoferta && ride.contraofertaPorUid);

      liveStatusBox.innerHTML = `
        <div style="font-size:13px;font-weight:800;margin-bottom:4px;">
          ${tieneContraoferta ? `Contraoferta del conductor: ${formatearCOP(contraoferta)}` : "Buscando conductor..."}
        </div>
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">
          Tu oferta: <strong>${formatearCOP(ride.ofertaPasajero)}</strong> · ${ride.origenTexto} → ${ride.destinoTexto}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${
            tieneContraoferta
              ? `<button type="button" id="btn-accept-counter" class="mini-pill-btn active" style="background:var(--primary);border-color:var(--dark);">
                   Aceptar ${formatearCOP(contraoferta)}
                 </button>`
              : `<button type="button" id="btn-bump-offer" class="mini-pill-btn">
                   Subir +$500
                 </button>`
          }
          <button type="button" id="btn-cancel-ride" class="mini-pill-btn" style="color:var(--danger);border-color:var(--danger);">
            Cancelar
          </button>
        </div>
      `;

      document.getElementById("btn-accept-counter")?.addEventListener("click", async () => {
        const comisionEst = Math.round(contraoferta * comisionPorcentaje);
        await updateDoc(doc(db, "viajes", activePassengerRideId), {
          ofertaPasajero: contraoferta,
          comisionEstimada: comisionEst,
          gananciaNetaConductor: contraoferta - comisionEst,
          contraofertaConductor: null
        });
      });

      document.getElementById("btn-bump-offer")?.addEventListener("click", async () => {
        const nueva = Number(ride.ofertaPasajero || 0) + 500;
        const comisionEst = Math.round(nueva * comisionPorcentaje);
        await updateDoc(doc(db, "viajes", activePassengerRideId), {
          ofertaPasajero: nueva,
          comisionEstimada: comisionEst,
          gananciaNetaConductor: nueva - comisionEst
        });
      });

      document.getElementById("btn-cancel-ride")?.addEventListener("click", async () => {
        await updateDoc(doc(db, "viajes", activePassengerRideId), {
          estado: "cancelado",
          canceladoEn: serverTimestamp()
        });
      });
    } else if (ride.estado === "aceptado") {
      btnRequestRide.textContent = "Conductor en camino";
      liveStatusBox.innerHTML = `
        <div style="font-size:13px;font-weight:800;color:#1B5E20;margin-bottom:4px;">
          Conductor: ${ride.conductorNombre || "Asignado"}
        </div>
        <div style="font-size:12px;">
          Placa: <strong>${ride.conductorPlaca || "-"}</strong> · Tarifa: <strong>${formatearCOP(ride.precioAcordado || ride.ofertaPasajero)}</strong>
        </div>
      `;
    }
  });
}

function escucharHistorialDelPasajero(uid) {
  if (unsubscribeHistory) {
    unsubscribeHistory();
    unsubscribeHistory = null;
  }

  const qHist = query(collection(db, "viajes"), where("pasajeroUid", "==", uid));
  unsubscribeHistory = onSnapshot(qHist, (snapshot) => {
    const lista = [];
    snapshot.forEach((d) => lista.push({ id: d.id, ...d.data() }));
    lista.sort((a, b) => (b.creadoEn?.seconds || 0) - (a.creadoEn?.seconds || 0));
    renderHistorialCliente(lista);
  });
}

onAuthStateChanged(auth, (user) => {
  const uid = user?.uid || null;
  activeUid = uid;
  sincronizarBloqueoSesion(uid);

  if (uid) {
    escucharViajeDelPasajero(uid);
    escucharHistorialDelPasajero(uid);
  } else {
    if (unsubscribePassengerRide) {
      unsubscribePassengerRide();
      unsubscribePassengerRide = null;
    }
    if (unsubscribeHistory) {
      unsubscribeHistory();
      unsubscribeHistory = null;
    }
    liveStatusBox.classList.add("hidden");
    renderHistorialCliente([]);
  }
});

btnRequestRide?.addEventListener("click", async () => {
  const user = auth.currentUser;
  if (!user) {
    openAuthModal("login");
    return;
  }

  let perfil = currentUserProfile;
  if (!perfil) {
    const snap = await getDoc(doc(db, "usuarios", user.uid));
    perfil = snap.exists() ? { uid: user.uid, ...snap.data() } : null;
  }

  if (!perfil) {
    alert("Tu cuenta no tiene perfil en Firestore. Crea tu cuenta o verifica el registro.");
    openAuthModal("register");
    return;
  }

  if (perfil.kycEstado !== "approved") {
    alert("Tu cuenta aún está en revisión KYC (máximo 8 horas). Podrás pedir viajes al ser aprobada.");
    openAuthModal("login");
    return;
  }

  if (!originCoords || !destCoords) {
    alert("Selecciona origen y destino en el mapa.");
    return;
  }

  if (ofertaActual < tarifaMinima) {
    alert(`La oferta mínima permitida es ${formatearCOP(tarifaMinima)}.`);
    return;
  }

  btnRequestRide.disabled = true;
  btnRequestRide.textContent = "Publicando solicitud...";

  try {
    const comisionEstimada = Math.round(ofertaActual * comisionPorcentaje);
    const gananciaNetaConductor = ofertaActual - comisionEstimada;

    await addDoc(collection(db, "viajes"), {
      pasajeroUid: perfil.uid,
      pasajeroNombre: perfil.nombre || perfil.email || "Pasajero",
      pasajeroTelefono: perfil.telefono || "",
      tipoServicio: servicioSeleccionado,
      origenTexto: inputOrigin.value.trim(),
      destinoTexto: inputDestination.value.trim(),
      origenCoords,
      destinoCoords,
      distanciaKm,
      tarifaRecomendada,
      tarifaMinima,
      ofertaPasajero: ofertaActual,
      comisionPlataformaPorcentaje: comisionPorcentaje,
      comisionEstimada,
      gananciaNetaConductor,
      estado: "buscando_conductor",
      conductorUid: null,
      creadoEn: serverTimestamp()
    });

    escucharViajeDelPasajero(perfil.uid);
    escucharHistorialDelPasajero(perfil.uid);
  } catch (err) {
    console.error("Error creando viaje:", err);
    alert("No se pudo publicar el viaje: " + err.message);
    btnRequestRide.disabled = false;
    btnRequestRide.textContent = "Solicitar viaje en Nexia";
  }
});

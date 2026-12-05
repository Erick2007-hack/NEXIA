// app-viajes.js - Paradas múltiples, solicitudes en línea, sin ruta visible para el cliente y control de permisos
import { auth, db, NEXIA_CONFIG } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  currentUserProfile,
  openAuthModal,
  cuentaOperativaActiva,
  fechaPapelesVencida
} from "./auth-kyc.js";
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
let extraStops = []; // { id, texto, coords, marker }
let originMarker = null;
let destMarker = null;

let distanciaKm = 0;
let tarifaRecomendadaKm = NEXIA_CONFIG.tarifaRecomendadaKm || 1800;
let tarifaMinimaKm = NEXIA_CONFIG.tarifaMinimaKm || 1500;
let comisionPorcentaje = NEXIA_CONFIG.comisionPlataforma || 0.1;
let tarifaRecomendada = 0;
let tarifaMinima = 0;
let ofertaActual = 0;
let servicioSeleccionado = "ciudad";

let unsubscribePassengerRide = null;
let unsubscribeHistory = null;
let activePassengerRideId = null;

const inputOrigin = document.getElementById("input-origin");
const inputDestination = document.getElementById("input-destination");
const extraStopsContainer = document.getElementById("extra-stops-container");
const btnAddStop = document.getElementById("btn-add-stop");
const stopsCountLabel = document.getElementById("stops-count-label");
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

// Cliente sin detalle de distancia ni línea de ruta en pantalla
if (distanceDisplay) {
  distanceDisplay.style.display = "none";
}

const authGateBanner = document.createElement("div");
authGateBanner.id = "passenger-auth-gate";
authGateBanner.style.cssText =
  "background:#FFF8E1;border:1px solid #F5C400;border-radius:12px;padding:12px;margin-bottom:10px;font-size:12px;";
authGateBanner.innerHTML = `
  <div style="font-weight:800;margin-bottom:4px;">Inicia sesión o regístrate como pasajero</div>
  <div style="color:#555;margin-bottom:8px;">Ingresa con tu cuenta para pedir viajes, agregar paradas y subir solicitudes en línea.</div>
  <div style="display:flex;gap:8px;">
    <button type="button" id="gate-btn-login" class="mini-pill-btn active">Iniciar sesión</button>
    <button type="button" id="gate-btn-register" class="mini-pill-btn">Registro pasajero</button>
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
    <strong style="font-size:13px;">Mis solicitudes y viajes</strong>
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
    return Math.max(1800, tarifaRecomendadaKm);
  }
  return tarifaRecomendadaKm;
}

function sincronizarBloqueoSesion(uid) {
  const logged = Boolean(uid);
  authGateBanner.style.display = logged ? "none" : "block";
  clientHistoryBox.style.display = logged ? "block" : "none";
  if (!logged) {
    btnRequestRide.textContent = "Inicia sesión para solicitar";
  } else if (!activePassengerRideId) {
    btnRequestRide.textContent = "Subir solicitud en línea";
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

function distanciaEntrePuntos(p1, p2) {
  const R = 6371;
  const dLat = ((p2.lat - p1.lat) * Math.PI) / 180;
  const dLon = ((p2.lng - p1.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((p1.lat * Math.PI) / 180) *
      Math.cos((p2.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c * 1.25;
}

function calcularDistanciaTotalKm() {
  if (!originCoords || !destCoords) return 0;
  const puntos = [originCoords];
  extraStops.forEach((s) => {
    if (s.coords) puntos.push(s.coords);
  });
  puntos.push(destCoords);

  let total = 0;
  for (let i = 0; i < puntos.length - 1; i++) {
    total += distanciaEntrePuntos(puntos[i], puntos[i + 1]);
  }
  return Number(Math.max(0.5, total).toFixed(2));
}

function redondearA500(valor) {
  return Math.round(valor / 500) * 500;
}

function renderParadasExtra() {
  if (!extraStopsContainer) return;
  if (stopsCountLabel) {
    stopsCountLabel.textContent = `Paradas extra: ${extraStops.length}`;
  }

  extraStopsContainer.innerHTML = extraStops
    .map(
      (stop, idx) => `
      <div class="route-row stop-row">
        <span class="dot dot-stop"></span>
        <input type="text" data-stop-idx="${idx}" value="${stop.texto}" placeholder="Parada ${idx + 1}" />
        <button type="button" class="remove-stop-btn" data-remove-stop="${idx}" aria-label="Quitar parada">✕</button>
      </div>
    `
    )
    .join("");

  extraStopsContainer.querySelectorAll("input[data-stop-idx]").forEach((inp) => {
    inp.addEventListener("input", (e) => {
      const i = Number(e.target.dataset.stopIdx);
      if (extraStops[i]) extraStops[i].texto = e.target.value;
    });
  });

  extraStopsContainer.querySelectorAll("button[data-remove-stop]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = Number(btn.dataset.removeStop);
      const item = extraStops[i];
      if (item?.marker) map.removeLayer(item.marker);
      extraStops.splice(i, 1);
      renderParadasExtra();
      actualizarTarifas();
    });
  });
}

btnAddStop?.addEventListener("click", () => {
  if (extraStops.length >= 4) {
    alert("Máximo 4 paradas adicionales por solicitud.");
    return;
  }
  const centro = destCoords || originCoords || map.getCenter();
  const stopCoords = {
    lat: Number((centro.lat + 0.004 * (extraStops.length + 1)).toFixed(4)),
    lng: Number((centro.lng + 0.004 * (extraStops.length + 1)).toFixed(4))
  };
  const marker = L.circleMarker([stopCoords.lat, stopCoords.lng], {
    radius: 7,
    color: "#E65100",
    fillColor: "#F57C00",
    fillOpacity: 1
  }).addTo(map);

  extraStops.push({
    id: "stop_" + Date.now() + "_" + extraStops.length,
    texto: `Parada ${extraStops.length + 1} (${stopCoords.lat}, ${stopCoords.lng})`,
    coords: stopCoords,
    marker
  });
  renderParadasExtra();
  actualizarTarifas();
});

function actualizarTarifas() {
  const pisoKm = obtenerPisoKmEfectivo();
  const recKm = obtenerRecomendadaKmEfectiva();

  if (!originCoords || !destCoords) {
    distanciaKm = 0;
    tarifaRecomendada = 0;
    tarifaMinima = 0;
    ofertaActual = 0;
    recommendedLabel.textContent = `Base: $${recKm.toLocaleString("es-CO")}/km`;
    btnSetMin.textContent = `Mínima ($${pisoKm.toLocaleString("es-CO")}/km)`;
    inputOffer.value = 0;
    fareWarning.textContent =
      servicioSeleccionado === "intercity"
        ? "Ciudad a ciudad: piso mínimo $1.600/km"
        : `Piso mínimo: $${pisoKm.toLocaleString("es-CO")}/km`;
    return;
  }

  distanciaKm = calcularDistanciaTotalKm();
  const recargoParadas = extraStops.length * 1500;
  const umbralKm = Number(NEXIA_CONFIG.umbralKmExtra || 15);
  const incMayor15 = Number(NEXIA_CONFIG.incrementoKmMayor15 || 200);
  const kmAdicionales = distanciaKm > umbralKm ? Math.ceil(distanciaKm - umbralKm) : 0;
  const recargoMayor15Km = kmAdicionales * incMayor15;

  tarifaRecomendada = Math.max(500, redondearA500(distanciaKm * recKm + recargoParadas + recargoMayor15Km));
  tarifaMinima = Math.max(500, redondearA500(distanciaKm * pisoKm + recargoParadas + recargoMayor15Km));
  if (tarifaMinima > tarifaRecomendada) {
    tarifaRecomendada = tarifaMinima;
  }

  ofertaActual = tarifaRecomendada;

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

    map.setView([lat, lng], 14);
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
    listEl.innerHTML = `<div style="font-size:12px;color:var(--text-muted);">Aún no tienes solicitudes registradas.</div>`;
    return;
  }

  listEl.innerHTML = rides
    .slice(0, 6)
    .map((r) => {
      const monto = r.precioFinal || r.precioAcordado || r.ofertaPasajero || 0;
      const yaReportado = Boolean(r.incidencia);
      const paradasTxt =
        Array.isArray(r.paradas) && r.paradas.length > 0
          ? `<br/>Paradas: ${r.paradas.map((p) => p.texto).join(" · ")}`
          : "";
      return `
        <div style="background:var(--bg-light);border:1px solid var(--border);border-radius:12px;padding:10px;font-size:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong style="text-transform:uppercase;">${r.estado || "solicitud"} · ${r.tipoServicio || "ciudad"}</strong>
            <strong>${formatearCOP(monto)}</strong>
          </div>
          <div style="color:var(--text-muted);margin-bottom:6px;">
            ${r.origenTexto || "Origen"} → ${r.destinoTexto || "Destino"}${paradasTxt}<br/>
            ${r.conductorNombre ? `Conductor: <strong>${r.conductorNombre}</strong> (${r.conductorPlaca || "-"})` : "Esperando conductor"}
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
      btnRequestRide.textContent = "Subir solicitud en línea";
      return;
    }

    const docSnap = snapshot.docs[0];
    activePassengerRideId = docSnap.id;
    const ride = docSnap.data();

    liveStatusBox.classList.remove("hidden");
    btnRequestRide.disabled = true;

    if (ride.estado === "buscando_conductor") {
      btnRequestRide.textContent = "Solicitud activa en línea...";
      const contraoferta = ride.contraofertaConductor;
      const tieneContraoferta = Boolean(contraoferta && ride.contraofertaPorUid);

      const codigo4 = ride.codigoAbordaje || "----";
      const labelCod = servicioSeleccionado === "envios" ? "Código de recogida" : "Código para subir";
      liveStatusBox.innerHTML = `
        <div style="font-size:13px;font-weight:800;margin-bottom:4px;">
          ${tieneContraoferta ? `Contraoferta del conductor: ${formatearCOP(contraoferta)}` : "Solicitud publicada en línea..."}
        </div>
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">
          Tu oferta: <strong>${formatearCOP(ride.ofertaPasajero)}</strong> · ${ride.origenTexto} → ${ride.destinoTexto}
        </div>
        <div style="background:#FFF8E1;border:1px solid #F5C400;border-radius:10px;padding:7px 10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:11px;font-weight:700;">${labelCod} (4 dígitos):</span>
          <strong style="font-size:16px;letter-spacing:2px;">${codigo4}</strong>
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
      renderPreviewChatPasajero(ride);
    } else if (ride.estado === "aceptado") {
      renderPreviewChatPasajero(ride);
      btnRequestRide.textContent = "Conductor asignado";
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
    alert("Tu cuenta no tiene perfil en Firestore.");
    openAuthModal("register");
    return;
  }

  if (perfil.rol === "conductor" && fechaPapelesVencida(perfil)) {
    alert(`Tus papeles vencieron el ${perfil.fechaVencimientoPapeles}. Contacta al administrador para renovar.`);
    return;
  }

  if (!cuentaOperativaActiva(perfil)) {
    alert("Tu cuenta aún está pendiente de verificación o suspendida.");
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
  btnRequestRide.textContent = "Subiendo solicitud...";

  try {
    const comisionEstimada = Math.round(ofertaActual * comisionPorcentaje);
    const gananciaNetaConductor = ofertaActual - comisionEstimada;
    const paradasSerializadas = extraStops.map((s) => ({
      texto: s.texto,
      coords: s.coords
    }));

    await addDoc(collection(db, "viajes"), {
      pasajeroUid: perfil.uid,
      pasajeroNombre: perfil.nombre || perfil.email || "Pasajero",
      pasajeroTelefono: perfil.telefono || "",
      tipoServicio: servicioSeleccionado,
      origenTexto: inputOrigin.value.trim(),
      destinoTexto: inputDestination.value.trim(),
      paradas: paradasSerializadas,
      origenCoords,
      destinoCoords,
      distanciaKm,
      tarifaRecomendada,
      tarifaMinima,
      ofertaPasajero: ofertaActual,
      comisionPlataformaPorcentaje: comisionPorcentaje,
      comisionEstimada,
      gananciaNetaConductor,
      codigoAbordaje: String(Math.floor(1000 + Math.random() * 9000)),
      codigoVerificado: false,
      mensajesChat: [],
      ultimaUbicacionCompartida: null,
      estado: "buscando_conductor",
      conductorUid: null,
      creadoEn: serverTimestamp()
    });

    escucharViajeDelPasajero(perfil.uid);
    escucharHistorialDelPasajero(perfil.uid);
  } catch (err) {
    console.error("Error subiendo solicitud:", err);
    alert("No se pudo subir la solicitud: " + err.message);
    btnRequestRide.disabled = false;
    btnRequestRide.textContent = "Subir solicitud en línea";
  }
});


// Previsualización de Chat, Ubicación, Mensajes rápidos y Botón Invitar Pasajeros
const pasajeroCommBox = document.createElement("div");
pasajeroCommBox.id = "passenger-comm-preview";
pasajeroCommBox.className = "invite-box";
pasajeroCommBox.innerHTML = `
  <div style="font-size:12px;font-weight:800;margin-bottom:6px;">Chat · Ubicación · Mensajes rápidos</div>
  <div id="passenger-quick-msgs" class="quick-msg-row" style="margin-bottom:6px;"></div>
  <div id="passenger-comm-feed" class="comm-feed-box" style="margin-bottom:6px;">Sin mensajes en este viaje aún.</div>
  <div class="comm-input-row">
    <input type="text" id="passenger-chat-input" placeholder="Escribir al conductor..." />
    <button type="button" id="btn-passenger-send-msg" class="mini-pill-btn active">Enviar</button>
    <button type="button" id="btn-passenger-send-loc" class="mini-pill-btn">Ubicación</button>
  </div>
`;
ridePanel?.insertBefore(pasajeroCommBox, clientHistoryBox);

const MENSAGES_RAPIDOS_PASAJERO = [
  "Estoy en el punto de recogida",
  "Salgo en 2 minutos",
  "Confirmo el código de 4 dígitos"
];

const quickWrapP = document.getElementById("passenger-quick-msgs");
if (quickWrapP) {
  quickWrapP.innerHTML = MENSAGES_RAPIDOS_PASAJERO.map(
    (txt) => `<button type="button" class="mini-pill-btn p-quick-btn" data-qmsg="${txt}">${txt}</button>`
  ).join("");
  quickWrapP.querySelectorAll(".p-quick-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!activePassengerRideId) return;
      await enviarMensajeViaje(activePassengerRideId, "Pasajero", b.dataset.qmsg, "rapido");
    });
  });
}

async function enviarMensajeViaje(rideId, autor, texto, tipo = "chat") {
  if (!rideId || !texto || !texto.trim()) return;
  const snap = await getDoc(doc(db, "viajes", rideId));
  if (!snap.exists()) return;
  const actual = Array.isArray(snap.data().mensajesChat) ? snap.data().mensajesChat : [];
  actual.push({
    autor,
    texto: texto.trim(),
    tipo,
    hora: new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })
  });
  await updateDoc(doc(db, "viajes", rideId), { mensajesChat: actual });
}

document.getElementById("btn-passenger-send-msg")?.addEventListener("click", async () => {
  const inp = document.getElementById("passenger-chat-input");
  if (!inp || !activePassengerRideId) return;
  await enviarMensajeViaje(activePassengerRideId, "Pasajero", inp.value, "chat");
  inp.value = "";
});

document.getElementById("btn-passenger-send-loc")?.addEventListener("click", async () => {
  if (!activePassengerRideId) return;
  const coordsTxt = originCoords
    ? `Ubicación compartida: ${originCoords.lat.toFixed(4)}, ${originCoords.lng.toFixed(4)}`
    : "Ubicación compartida desde el mapa";
  await updateDoc(doc(db, "viajes", activePassengerRideId), {
    ultimaUbicacionCompartida: originCoords || null
  });
  await enviarMensajeViaje(activePassengerRideId, "Pasajero", coordsTxt, "ubicacion");
});

function renderPreviewChatPasajero(ride) {
  const feed = document.getElementById("passenger-comm-feed");
  if (!feed) return;
  const msgs = Array.isArray(ride?.mensajesChat) ? ride.mensajesChat : [];
  if (msgs.length === 0) {
    feed.innerHTML = `<div>Previsualización lista: usa un mensaje rápido, envía tu ubicación o escribe en el chat.</div>`;
    return;
  }
  feed.innerHTML = msgs
    .slice(-6)
    .map((m) => `<div class="comm-msg-item"><strong>${m.autor}</strong> (${m.hora || ""}): ${m.texto}</div>`)
    .join("");
}

document.getElementById("btn-invite-passenger")?.addEventListener("click", async () => {
  const uid = auth.currentUser?.uid || currentUserProfile?.uid;
  if (!uid) {
    openAuthModal("login");
    return;
  }
  const bono = Number(NEXIA_CONFIG.bonoInvitarPasajero || 200);
  const baseUrl = window.location.origin + window.location.pathname;
  const linkInv = `${baseUrl}?ref=${encodeURIComponent(uid)}`;
  const box = document.getElementById("invite-link-preview");
  if (box) {
    box.classList.remove("hidden");
    box.innerHTML = `Enlace de invitación (${formatearCOP(bono)} de micro-bono por referido dentro del 10%): <strong>${linkInv}</strong>`;
  }
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(linkInv); } catch (e) {}
  }
  alert(`Enlace listo. Micro-bono por invitado: ${formatearCOP(bono)} (cubierto con el margen del 10%).`);
});

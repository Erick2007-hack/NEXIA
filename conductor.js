// conductor.js - Solicitudes disponibles, Paso 2 (4 fotos), código de 4 dígitos, recargas y chat en ruta
import { auth, db, NEXIA_CONFIG, formatearCOP, estaVencidaFecha, normalizarPlaca, escaparHTML, comprimirArchivoImagen } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, doc, getDoc, getDocFromServer, updateDoc, onSnapshot, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const balancePill = document.getElementById("driver-balance");
const alertBox = document.getElementById("driver-kyc-alert");
const ridesList = document.getElementById("available-rides");
const docsSection = document.getElementById("driver-docs-section");
const docsStatusBadge = document.getElementById("driver-docs-status");
const topupSection = document.getElementById("driver-topup-section");
const topupStatusBox = document.getElementById("driver-topup-status");
const commSection = document.getElementById("driver-comm-preview");

let currentDriver = null, ridesCache = [];
let unsubscribeDriverProfile = null, unsubscribeRides = null;
let comisionGlobalPct = NEXIA_CONFIG.comisionPlataforma || 0.1;
let bonoReferidoGlobal = NEXIA_CONFIG.bonoInvitarPasajero || 200;
let viajeSeleccionadoCommId = null;

function esSuperAdmin(driver) {
  if (!driver) return false;
  return String(driver.rol || "").trim().toLowerCase() === "admin" && (driver.superAdminAutorizado === true || driver.superAdminAutorizado === "true");
}

function puedeOperarConductor(driver) {
  if (!driver) return false;
  if (esSuperAdmin(driver)) return true;
  return driver.rol === "conductor" && driver.kycEstado === "approved" && !estaVencidaFecha(driver.fechaVencimientoPapeles);
}

function vincularPreviewDriver(inId, lblId, imgId) {
  const inp = document.getElementById(inId), lbl = document.getElementById(lblId), img = document.getElementById(imgId);
  if (!inp || !lbl || !img) return;
  inp.addEventListener("change", () => {
    const f = inp.files?.[0];
    if (!f) { lbl.textContent = "Toca para elegir foto"; img.classList.add("hidden"); img.removeAttribute("src"); return; }
    lbl.textContent = f.name; img.src = URL.createObjectURL(f); img.classList.remove("hidden");
  });
}
vincularPreviewDriver("drv-photo-doc-front", "lbl-drv-doc-front", "prev-drv-doc-front");
vincularPreviewDriver("drv-photo-doc-back", "lbl-drv-doc-back", "prev-drv-doc-back");
vincularPreviewDriver("drv-photo-selfie", "lbl-drv-doc-selfie", "prev-drv-doc-selfie");
vincularPreviewDriver("drv-photo-vehicle", "lbl-drv-doc-vehicle", "prev-drv-doc-vehicle");

function renderSeccionesPerfilConductor(driver) {
  if (!driver) { docsSection?.classList.add("hidden"); topupSection?.classList.add("hidden"); return; }
  const adminModo = esSuperAdmin(driver), esConductorAprobado = driver.rol === "conductor" && driver.kycEstado === "approved";

  if (docsSection) {
    docsSection.classList.toggle("hidden", adminModo || esConductorAprobado);
    const vehIn = document.getElementById("drv-vehiculo-input"), plaIn = document.getElementById("drv-placa-input");
    if (vehIn && !vehIn.value && driver.vehiculo) vehIn.value = driver.vehiculo;
    if (plaIn && !plaIn.value && driver.placa) plaIn.value = driver.placa;
    if (docsStatusBadge) {
      if (driver.solicitudConductorPendiente) { docsStatusBadge.textContent = "4 fotos enviadas (En revisión)"; docsStatusBadge.className = "kyc-tag pending"; }
      else if (driver.kycEstado === "rejected") { docsStatusBadge.textContent = "Rechazado (Reenviar)"; docsStatusBadge.className = "kyc-tag unverified"; }
      else { docsStatusBadge.textContent = "Pendiente"; docsStatusBadge.className = "kyc-tag pending"; }
    }
  }

  if (topupSection) {
    const verRecargas = adminModo || driver.rol === "conductor";
    topupSection.classList.toggle("hidden", !verRecargas);
    if (verRecargas && topupStatusBox) {
      const sol = driver.solicitudRecarga;
      if (sol && sol.estado) {
        topupStatusBox.classList.remove("hidden");
        if (sol.estado === "pendiente") { topupStatusBox.className = "status-banner warning"; topupStatusBox.textContent = `Recarga pendiente: ${formatearCOP(sol.monto)} (${sol.referencia || "Sin ref."})`; }
        else if (sol.estado === "aprobada") { topupStatusBox.className = "status-banner success"; topupStatusBox.textContent = `Última recarga aprobada: ${formatearCOP(sol.monto)}`; }
        else { topupStatusBox.className = "status-banner danger"; topupStatusBox.textContent = `Última recarga rechazada (${formatearCOP(sol.monto)}).`; }
      } else topupStatusBox.classList.add("hidden");
    }
  }
}

async function acreditarBonoReferidoSiAplica(pasajeroUid) {
  if (!pasajeroUid) return;
  try {
    const passRef = doc(db, "usuarios", pasajeroUid), passSnap = await getDoc(passRef);
    if (!passSnap.exists()) return;
    const passData = passSnap.data();
    if (!passData.referidoPorUid || passData.bonoReferidoAcreditado === true || passData.referidoPorUid === pasajeroUid) return;
    const refUserRef = doc(db, "usuarios", passData.referidoPorUid);
    await runTransaction(db, async (tx) => {
      const pSnap = await tx.get(passRef), rSnap = await tx.get(refUserRef);
      if (!pSnap.exists() || !rSnap.exists() || pSnap.data().bonoReferidoAcreditado === true) return;
      tx.update(rSnap.ref, { saldoBonoReferido: Number(rSnap.data().saldoBonoReferido || 0) + Number(bonoReferidoGlobal || 200), ultimoBonoReferidoEn: serverTimestamp() });
      tx.update(pSnap.ref, { bonoReferidoAcreditado: true, bonoReferidoAcreditadoEn: serverTimestamp() });
    });
  } catch (err) { console.warn("Bono de referido diferido:", err.message); }
}

function renderViajesDisponibles() {
  if (!ridesList) return;
  if (!currentDriver) { ridesList.innerHTML = `<div class="empty-state">Inicia sesión para ver las solicitudes disponibles.</div>`; return; }
  if (!esSuperAdmin(currentDriver) && currentDriver.rol !== "conductor") {
    ridesList.innerHTML = `<div class="empty-state">Aún tienes perfil de <strong>pasajero</strong>. Completa el <strong>Paso 2</strong> arriba enviando tus 4 fotos para postularte como conductor.</div>`;
    return;
  }
  if (currentDriver.rol === "conductor" && estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) {
    ridesList.innerHTML = `<div class="empty-state" style="color:#C62828;font-weight:700;">Cuenta bloqueada: los papeles (${escaparHTML(currentDriver.placa || "sin placa")}) vencieron el ${escaparHTML(currentDriver.fechaVencimientoPapeles)}.</div>`;
    return;
  }

  const disponibles = ridesCache.filter((r) => r.estado === "buscando_conductor");
  const mios = ridesCache.filter((r) => r.conductorUid === currentDriver.uid && ["aceptado", "en_camino", "en_parada"].includes(r.estado));
  const habilitado = puedeOperarConductor(currentDriver), saldoActual = Number(currentDriver.saldoConductor || 0);
  const adminModo = esSuperAdmin(currentDriver), tieneViajeActivo = mios.length > 0;
  let html = "";

  if (mios.length > 0) {
    html += mios.map((r) => {
      const tarifa = Number(r.precioAcordado || r.ofertaPasajero || 0);
      const pct = Number(r.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1);
      const comision = Math.round(tarifa * pct), neto = tarifa - comision;
      const paradasTxt = Array.isArray(r.paradas) && r.paradas.length > 0 ? `<br/><strong>Paradas:</strong> ${r.paradas.map((p) => escaparHTML(p.texto)).join(" → ")}` : "";
      let botones = "";
      if (r.estado === "aceptado") botones = `<button class="btn-accept" data-step-ride="${r.id}" data-next-state="en_camino">Verificar código 4 dígitos e iniciar ruta</button>`;
      else if (r.estado === "en_camino") botones = `<button class="btn-counter" data-step-ride="${r.id}" data-next-state="en_parada">En parada</button><button class="btn-accept" data-finish-ride="${r.id}">Finalizar viaje</button>`;
      else botones = `<button class="btn-counter" data-step-ride="${r.id}" data-next-state="en_camino">Reanudar ruta</button><button class="btn-accept" data-finish-ride="${r.id}">Finalizar viaje</button>`;

      return `
        <div class="ride-card" style="border-color:#2E7D32;">
          <div class="ride-card-top">
            <div><span class="role-badge" style="background:#E8F5E9;color:#1B5E20;">ACTIVO · ${escaparHTML(r.estado.toUpperCase())}</span><div style="font-size:14px;font-weight:800;margin-top:4px;">${escaparHTML(r.origenTexto)} → ${escaparHTML(r.destinoTexto)}</div></div>
            <strong style="font-size:16px;">${formatearCOP(tarifa)}</strong>
          </div>
          <div class="expediente-meta">
            <strong>Pasajero:</strong> ${escaparHTML(r.pasajeroNombre || "-")} · Tel: ${escaparHTML(r.pasajeroTelefono || "-")}${paradasTxt}<br/>
            <strong>Placa:</strong> ${escaparHTML(r.conductorPlaca || currentDriver.placa || "-")}<br/>
            <strong>Comisión (${Math.round(pct * 100)}%):</strong> ${formatearCOP(comision)} · <strong>Ganancia neta:</strong> ${formatearCOP(neto)}
          </div>
          <div class="ride-actions">${botones}</div>
        </div>`;
    }).join("");
  }

  if (disponibles.length === 0) {
    html += `<div class="empty-state">No hay solicitudes disponibles en este momento.</div>`;
  } else {
    html += disponibles.map((r) => {
      const oferta = Number(r.ofertaPasajero || 0), pct = Number(r.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1);
      const comEst = Math.round(oferta * pct), neto = oferta - comEst, tieneSaldo = adminModo || saldoActual >= comEst;
      const paradasTxt = Array.isArray(r.paradas) && r.paradas.length > 0 ? `<br/><strong>Paradas (${r.paradas.length}):</strong> ${r.paradas.map((p) => escaparHTML(p.texto)).join(" · ")}` : "";
      const puedeTomar = habilitado && tieneSaldo && !tieneViajeActivo;
      const txtBtn = !habilitado ? "Cuenta no habilitada" : tieneViajeActivo ? "Finaliza tu viaje activo" : !tieneSaldo ? `Saldo insuficiente (req. ${formatearCOP(comEst)})` : "Tomar solicitud";

      return `
        <div class="ride-card">
          <div class="ride-card-top">
            <div><span class="role-badge">SOLICITUD · ${escaparHTML(r.tipoServicio || "ciudad")}</span><div style="font-size:14px;font-weight:800;margin-top:4px;">${escaparHTML(r.origenTexto)} → ${escaparHTML(r.destinoTexto)}</div></div>
            <strong style="font-size:16px;">${formatearCOP(oferta)}</strong>
          </div>
          <div class="expediente-meta">
            <strong>Pasajero:</strong> ${escaparHTML(r.pasajeroNombre || "Cliente")}${paradasTxt}<br/>
            <strong>Comisión (${Math.round(pct * 100)}%):</strong> ${formatearCOP(comEst)} · <strong>Recibes neto:</strong> ${formatearCOP(neto)}
            ${r.contraofertaConductor ? `<br/><strong>Contraoferta enviada:</strong> ${formatearCOP(r.contraofertaConductor)}` : ""}
          </div>
          <div class="ride-actions">
            <button class="btn-accept" data-accept-ride="${r.id}" ${!puedeTomar ? "disabled" : ""}>${txtBtn}</button>
            <button class="btn-counter" data-counter-ride="${r.id}" ${!habilitado || tieneViajeActivo ? "disabled" : ""}>Contraofertar</button>
          </div>
        </div>`;
    }).join("");
  }

  ridesList.innerHTML = html;

  ridesList.querySelectorAll("button[data-accept-ride]").forEach((b) => b.addEventListener("click", () => tomarSolicitud(b.dataset.acceptRide)));

  ridesList.querySelectorAll("button[data-step-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rideId = btn.dataset.stepRide, nextState = btn.dataset.nextState, rideObj = ridesCache.find((i) => i.id === rideId);
      if (!rideObj) return;
      if (nextState === "en_camino" && !rideObj.codigoVerificado && rideObj.codigoAbordaje) {
        const cod = prompt(rideObj.tipoServicio === "envios" ? "Ingresa el código de 4 dígitos para recoger el envío:" : "Ingresa el código de 4 dígitos del pasajero:");
        if (!cod || cod.trim() !== String(rideObj.codigoAbordaje).trim()) { alert("Código de 4 dígitos incorrecto."); return; }
      }
      try {
        await updateDoc(doc(db, "viajes", rideId), { estado: nextState, codigoVerificado: nextState === "en_camino" ? true : Boolean(rideObj.codigoVerificado), actualizadoEn: serverTimestamp() });
      } catch (err) { alert("Error actualizando viaje: " + err.message); }
    });
  });

  ridesList.querySelectorAll("button[data-counter-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ride = ridesCache.find((i) => i.id === btn.dataset.counterRide);
      if (!ride) return;
      const entrada = prompt("Ingresa tu contraoferta en COP:", String(Number(ride.ofertaPasajero || 0) + 1000));
      if (!entrada) return;
      const valor = Number(entrada);
      if (Number.isNaN(valor) || valor < Number(ride.tarifaMinima || 0)) { alert(`No puede ser menor al mínimo (${formatearCOP(ride.tarifaMinima || 0)}).`); return; }
      try {
        await updateDoc(doc(db, "viajes", ride.id), { contraofertaConductor: valor, contraofertaPorUid: currentDriver.uid, contraofertaNombre: currentDriver.nombre || currentDriver.email || "Conductor" });
        alert("Contraoferta enviada al pasajero.");
      } catch (err) { alert("Error enviando contraoferta: " + err.message); }
    });
  });

  ridesList.querySelectorAll("button[data-finish-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ride = ridesCache.find((i) => i.id === btn.dataset.finishRide);
      if (!ride) return;
      if (!ride.codigoVerificado && ride.codigoAbordaje) { alert("Verifica primero el código de 4 dígitos antes de finalizar."); return; }
      const precioFinal = Number(ride.precioAcordado || ride.ofertaPasajero || 0);
      const pct = Number(ride.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1);
      const comisionCobrada = Math.round(precioFinal * pct);
      try {
        await updateDoc(doc(db, "viajes", ride.id), { estado: "finalizado", precioFinal, comisionCobrada, gananciaNetaConductor: precioFinal - comisionCobrada, finalizadoEn: serverTimestamp() });
        await acreditarBonoReferidoSiAplica(ride.pasajeroUid);
        alert("Viaje finalizado con éxito.");
      } catch (err) { alert("Error finalizando viaje: " + err.message); }
    });
  });
}

async function tomarSolicitud(rideId) {
  if (!currentDriver) return;
  if (currentDriver.rol === "conductor" && estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) { alert(`Tus papeles vencieron el ${currentDriver.fechaVencimientoPapeles}.`); return; }
  if (!puedeOperarConductor(currentDriver)) { alert("Tu cuenta aún no está aprobada o está suspendida."); return; }

  try {
    await runTransaction(db, async (tx) => {
      const rideRef = doc(db, "viajes", rideId), driverRef = doc(db, "usuarios", currentDriver.uid);
      const rideSnap = await tx.get(rideRef), driverSnap = await tx.get(driverRef);
      if (!rideSnap.exists()) throw new Error("La solicitud ya no existe.");
      if (!driverSnap.exists()) throw new Error("Perfil no encontrado.");
      const rideData = rideSnap.data(), driverData = driverSnap.data();
      if (rideData.estado !== "buscando_conductor") throw new Error("Otro conductor ya tomó esta solicitud.");
      if (estaVencidaFecha(driverData.fechaVencimientoPapeles)) throw new Error("Los papeles del vehículo están vencidos.");

      const tarifa = Number(rideData.ofertaPasajero || 0), pct = Number(rideData.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1);
      const comision = Math.round(tarifa * pct), saldo = Number(driverData.saldoConductor || 0), adminModo = esSuperAdmin(driverData);
      if (!adminModo && saldo < comision) throw new Error(`Saldo insuficiente. Necesitas ${formatearCOP(comision)}.`);
      if (!adminModo) tx.update(driverRef, { saldoConductor: saldo - comision, ultimoCobroComisionEn: serverTimestamp() });

      tx.update(rideRef, {
        estado: "aceptado", conductorUid: currentDriver.uid, conductorNombre: driverData.nombre || driverData.email || "Conductor",
        conductorPlaca: driverData.placa || "", precioAcordado: tarifa, comisionCobrada: comision, gananciaNetaConductor: tarifa - comision,
        contraofertaConductor: null, contraofertaPorUid: null, contraofertaNombre: null, aceptadoEn: serverTimestamp()
      });
    });
    alert("Solicitud tomada con éxito.");
  } catch (err) { alert("No se pudo tomar la solicitud: " + err.message); }
}

function aplicarPerfilConductorUI(uid, data) {
  currentDriver = { uid, ...data };
  if (balancePill) balancePill.textContent = `Saldo: ${formatearCOP(currentDriver.saldoConductor || 0)}`;
  if (alertBox) {
    if (esSuperAdmin(currentDriver)) { alertBox.style.color = "#1B5E20"; alertBox.textContent = "Modo Super Admin autorizado — control completo."; }
    else if (currentDriver.rol !== "conductor") { alertBox.style.color = "#B26A00"; alertBox.textContent = currentDriver.solicitudConductorPendiente ? "Postulación enviada (4 fotos). Esperando aprobación del Admin." : "Cuenta de pasajero: sube tus 4 fotos abajo (Paso 2)."; }
    else if (estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) { alertBox.style.color = "#C62828"; alertBox.textContent = `Papeles vencidos (${currentDriver.fechaVencimientoPapeles}). Cuenta bloqueada.`; }
    else if (currentDriver.kycEstado !== "approved") { alertBox.style.color = "#B26A00"; alertBox.textContent = "Cuenta pendiente de aprobación KYC."; }
    else { alertBox.style.color = "#1B5E20"; alertBox.textContent = `Conductor verificado · Placa: ${currentDriver.placa || "-"}${currentDriver.fechaVencimientoPapeles ? ` · Vigencia: ${currentDriver.fechaVencimientoPapeles}` : ""}`; }
  }
  renderSeccionesPerfilConductor(currentDriver); renderViajesDisponibles(); refrescarPreviewConductor();
}

function iniciarEscuchaViajes() {
  if (unsubscribeRides) { unsubscribeRides(); unsubscribeRides = null; }
  unsubscribeRides = onSnapshot(collection(db, "viajes"), (snapshot) => {
    ridesCache = []; snapshot.forEach((d) => ridesCache.push({ id: d.id, ...d.data() }));
    ridesCache.sort((a, b) => (b.creadoEn?.seconds || 0) - (a.creadoEn?.seconds || 0));
    renderViajesDisponibles(); refrescarPreviewConductor();
  }, (err) => {
    if (ridesList) ridesList.innerHTML = `<div class="empty-state">Error cargando solicitudes (${escaparHTML(err.code || err.message)}).</div>`;
  });
}

onAuthStateChanged(auth, (user) => {
  if (unsubscribeDriverProfile) { unsubscribeDriverProfile(); unsubscribeDriverProfile = null; }
  if (unsubscribeRides) { unsubscribeRides(); unsubscribeRides = null; }
  if (!user) {
    currentDriver = null; ridesCache = [];
    if (balancePill) balancePill.textContent = "Saldo: $0";
    if (alertBox) { alertBox.style.color = ""; alertBox.textContent = "Inicia sesión en la app principal para continuar."; }
    renderSeccionesPerfilConductor(null); renderViajesDisponibles(); refrescarPreviewConductor();
    return;
  }

  iniciarEscuchaViajes();
  getDocFromServer(doc(db, "usuarios", user.uid)).then((snap) => { if (snap.exists()) aplicarPerfilConductorUI(user.uid, snap.data()); }).catch(() => {});
  unsubscribeDriverProfile = onSnapshot(doc(db, "usuarios", user.uid), (snap) => {
    if (snap.exists()) aplicarPerfilConductorUI(user.uid, snap.data());
  }, (err) => { if (alertBox) alertBox.textContent = "Error leyendo perfil: " + (err.code || err.message); });
});

onSnapshot(doc(db, "configuracion", "nexia"), (snap) => {
  if (snap.exists()) {
    const d = snap.data();
    if (d.comisionPorcentaje != null) comisionGlobalPct = Number(d.comisionPorcentaje) / 100;
    if (d.bonoInvitarPasajero != null) bonoReferidoGlobal = Number(d.bonoInvitarPasajero);
  }
  const box = document.getElementById("driver-banks-list");
  if (box) {
    const bancos = snap.exists() && Array.isArray(snap.data().bancosRecarga) ? snap.data().bancosRecarga : [];
    box.innerHTML = bancos.length === 0 ? "Bancos de recarga: coordina directamente con el Super Admin."
      : "<strong>Bancos habilitados para recarga:</strong><br/>" + bancos.map((b) => `• ${escaparHTML(b.banco)} — Cuenta/Llave: <strong>${escaparHTML(b.cuenta)}</strong> (${escaparHTML(b.titular || "Admin")})`).join("<br/>");
  }
  renderViajesDisponibles();
});

const MENSAJES_RAPIDOS_CONDUCTOR = ["Voy en camino al punto de recogida", "Ya llegué, por favor verifica el código", "Confirmo recogida / inicio de ruta"];
const qWrapD = document.getElementById("driver-quick-replies");
if (qWrapD) {
  qWrapD.innerHTML = MENSAJES_RAPIDOS_CONDUCTOR.map((m) => `<button type="button" class="mini-pill-btn d-quick-btn" data-dmsg="${escaparHTML(m)}">${escaparHTML(m)}</button>`).join("");
  qWrapD.querySelectorAll(".d-quick-btn").forEach((b) => b.addEventListener("click", () => viajeSeleccionadoCommId && enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", b.dataset.dmsg, "rapido")));
}

async function enviarMensajeConductor(rideId, autor, texto, tipo = "chat") {
  if (!rideId || !texto || !texto.trim()) return;
  const targetRef = doc(db, "viajes", rideId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(targetRef);
    if (!snap.exists()) return;
    const actual = Array.isArray(snap.data().mensajesChat) ? [...snap.data().mensajesChat] : [];
    actual.push({ autor, texto: texto.trim(), tipo, hora: new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" }) });
    tx.update(targetRef, { mensajesChat: actual });
  });
}

document.getElementById("btn-driver-send-msg")?.addEventListener("click", async () => {
  const inp = document.getElementById("driver-chat-input");
  if (!inp || !viajeSeleccionadoCommId) return;
  await enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", inp.value, "chat");
  inp.value = "";
});

document.getElementById("btn-driver-send-loc")?.addEventListener("click", async () => {
  if (!viajeSeleccionadoCommId) return;
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      await updateDoc(doc(db, "viajes", viajeSeleccionadoCommId), { ultimaUbicacionConductor: coords });
      await enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", `Ubicación en vivo: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`, "ubicacion");
    }, () => enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", "Ubicación en ruta compartida", "ubicacion"));
  } else await enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", "Ubicación en ruta compartida", "ubicacion");
});

function refrescarPreviewConductor() {
  const feed = document.getElementById("driver-comm-feed");
  if (!feed || !commSection) return;
  const activo = currentDriver && ridesCache.find((r) => r.conductorUid === currentDriver.uid && ["aceptado", "en_camino", "en_parada"].includes(r.estado));
  if (!activo) { viajeSeleccionadoCommId = null; commSection.classList.add("hidden"); return; }
  viajeSeleccionadoCommId = activo.id; commSection.classList.remove("hidden");
  const msgs = Array.isArray(activo.mensajesChat) ? activo.mensajesChat : [];
  const head = `<div style="font-weight:800;">Viaje #${escaparHTML(activo.id.slice(0, 6))} (${escaparHTML(activo.origenTexto || "-")} → ${escaparHTML(activo.destinoTexto || "-")})</div>`;
  feed.innerHTML = head + (msgs.length === 0 ? `<div>Listo para enviar mensajes rápidos, ubicación o chat.</div>`
    : msgs.slice(-8).map((m) => `<div class="comm-msg-item"><strong>${escaparHTML(m.autor)}</strong> (${escaparHTML(m.hora || "")}): ${escaparHTML(m.texto)}</div>`).join(""));
  feed.scrollTop = feed.scrollHeight;
}

document.getElementById("btn-send-driver-4photos")?.addEventListener("click", async () => {
  if (!auth.currentUser) { alert("Inicia sesión primero."); return; }
  const vehiculo = (document.getElementById("drv-vehiculo-input")?.value || "").trim();
  const placa = normalizarPlaca(document.getElementById("drv-placa-input")?.value || "");
  const f1 = document.getElementById("drv-photo-doc-front")?.files?.[0], f2 = document.getElementById("drv-photo-doc-back")?.files?.[0];
  const f3 = document.getElementById("drv-photo-selfie")?.files?.[0], f4 = document.getElementById("drv-photo-vehicle")?.files?.[0];
  if (!vehiculo || !placa) { alert("Ingresa el vehículo y la placa."); return; }
  if (!f1 || !f2 || !f3 || !f4) { alert("Selecciona las 4 fotos obligatorias."); return; }

  const btn = document.getElementById("btn-send-driver-4photos");
  btn.disabled = true; btn.textContent = "Comprimiendo 4 fotos...";
  try {
    const [docFrenteUrl, docReversoUrl, selfieUrl, vehiculoUrl] = await Promise.all([
      comprimirArchivoImagen(f1, 640, 0.58, 105000), comprimirArchivoImagen(f2, 640, 0.58, 105000),
      comprimirArchivoImagen(f3, 560, 0.58, 105000), comprimirArchivoImagen(f4, 640, 0.58, 105000)
    ]);
    await updateDoc(doc(db, "usuarios", auth.currentUser.uid), {
      kycEstado: "pending", solicitudConductorPendiente: true, vehiculo, placa, placaNormalizada: placa,
      kycDocumentoUrl: docFrenteUrl, kycDocumentoReversoUrl: docReversoUrl, kycSelfieUrl: selfieUrl, kycVehiculoFotoUrl: vehiculoUrl,
      actualizadoDocumentosConductorEn: serverTimestamp()
    });
    if (docsStatusBadge) { docsStatusBadge.textContent = "4 fotos enviadas (En revisión)"; docsStatusBadge.className = "kyc-tag pending"; }
    alert("Las 4 fotos y datos fueron enviados para revisión del Super Admin.");
  } catch (err) { alert("Error enviando las 4 fotos: " + err.message); }
  finally { btn.disabled = false; btn.textContent = "Comprimir y enviar 4 fotos"; }
});

document.getElementById("btn-request-topup")?.addEventListener("click", async () => {
  if (!auth.currentUser) { alert("Inicia sesión primero."); return; }
  const monto = Number(document.getElementById("topup-amount-input")?.value || 0);
  const refTxt = (document.getElementById("topup-ref-input")?.value || "").trim();
  if (Number.isNaN(monto) || monto < 1000) { alert("Ingresa un monto válido (mínimo $1.000 COP)."); return; }
  try {
    await updateDoc(doc(db, "usuarios", auth.currentUser.uid), {
      solicitudRecarga: { monto, referencia: refTxt || "Sin referencia", estado: "pendiente", solicitadaEnISO: new Date().toISOString() }
    });
    alert(`Solicitud de recarga por ${formatearCOP(monto)} enviada al Super Admin.`);
  } catch (err) { alert("No se pudo enviar la solicitud: " + err.message); }
});

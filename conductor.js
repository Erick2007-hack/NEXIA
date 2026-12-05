// conductor.js - Solicitudes disponibles, Paso 2 (4 fotos), código de 4 dígitos, recargas y chat en ruta
import {
  auth,
  db,
  NEXIA_CONFIG,
  formatearCOP,
  estaVencidaFecha,
  normalizarPlaca,
  escaparHTML
} from "./firebase-config.js";
import { comprimirArchivoImagen } from "./auth-kyc.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const balancePill = document.getElementById("driver-balance");
const alertBox = document.getElementById("driver-kyc-alert");
const ridesList = document.getElementById("available-rides");

const docsSection = document.getElementById("driver-docs-section");
const docsStatusBadge = document.getElementById("driver-docs-status");
const topupSection = document.getElementById("driver-topup-section");
const topupStatusBox = document.getElementById("driver-topup-status");
const commSection = document.getElementById("driver-comm-preview");

let currentDriver = null;
let ridesCache = [];
let unsubscribeDriverProfile = null;
let unsubscribeRides = null;
let comisionGlobalPct = NEXIA_CONFIG.comisionPlataforma || 0.1;
let bonoReferidoGlobal = NEXIA_CONFIG.bonoInvitarPasajero || 200;
let viajeSeleccionadoCommId = null;

function esSuperAdmin(driver) {
  return Boolean(driver && driver.rol === "admin" && driver.superAdminAutorizado === true);
}

function puedeOperarConductor(driver) {
  if (!driver) return false;
  if (esSuperAdmin(driver)) return true;
  if (driver.rol !== "conductor") return false;
  if (driver.kycEstado !== "approved") return false;
  if (estaVencidaFecha(driver.fechaVencimientoPapeles)) return false;
  return true;
}

function vincularPreviewDriver(inputId, labelId, imgId) {
  const input = document.getElementById(inputId);
  const label = document.getElementById(labelId);
  const img = document.getElementById(imgId);
  if (!input || !label || !img) return;

  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) {
      label.textContent = "Toca para elegir foto";
      img.classList.add("hidden");
      img.removeAttribute("src");
      return;
    }
    label.textContent = file.name;
    img.src = URL.createObjectURL(file);
    img.classList.remove("hidden");
  });
}

vincularPreviewDriver("drv-photo-doc-front", "lbl-drv-doc-front", "prev-drv-doc-front");
vincularPreviewDriver("drv-photo-doc-back", "lbl-drv-doc-back", "prev-drv-doc-back");
vincularPreviewDriver("drv-photo-selfie", "lbl-drv-doc-selfie", "prev-drv-doc-selfie");
vincularPreviewDriver("drv-photo-vehicle", "lbl-drv-doc-vehicle", "prev-drv-doc-vehicle");

function renderSeccionesPerfilConductor(driver) {
  if (!driver) {
    docsSection?.classList.add("hidden");
    topupSection?.classList.add("hidden");
    return;
  }

  const adminModo = esSuperAdmin(driver);
  const esConductorAprobado = driver.rol === "conductor" && driver.kycEstado === "approved";

  if (docsSection) {
    docsSection.classList.toggle("hidden", adminModo || esConductorAprobado);

    const vehInput = document.getElementById("drv-vehiculo-input");
    const placaInput = document.getElementById("drv-placa-input");
    if (vehInput && !vehInput.value && driver.vehiculo) vehInput.value = driver.vehiculo;
    if (placaInput && !placaInput.value && driver.placa) placaInput.value = driver.placa;

    if (docsStatusBadge) {
      if (driver.solicitudConductorPendiente) {
        docsStatusBadge.textContent = "4 fotos enviadas (En revisión)";
        docsStatusBadge.className = "kyc-tag pending";
      } else if (driver.kycEstado === "rejected") {
        docsStatusBadge.textContent = "Rechazado (Reenviar)";
        docsStatusBadge.className = "kyc-tag unverified";
      } else {
        docsStatusBadge.textContent = "Pendiente";
        docsStatusBadge.className = "kyc-tag pending";
      }
    }
  }

  if (topupSection) {
    const verRecargas = adminModo || driver.rol === "conductor";
    topupSection.classList.toggle("hidden", !verRecargas);

    if (verRecargas && topupStatusBox) {
      const sol = driver.solicitudRecarga;
      if (sol && sol.estado) {
        topupStatusBox.classList.remove("hidden");
        if (sol.estado === "pendiente") {
          topupStatusBox.className = "status-banner warning";
          topupStatusBox.textContent = `Recarga pendiente de aprobación: ${formatearCOP(sol.monto)} (${sol.referencia || "Sin ref."})`;
        } else if (sol.estado === "aprobada") {
          topupStatusBox.className = "status-banner success";
          topupStatusBox.textContent = `Última recarga aprobada: ${formatearCOP(sol.monto)}`;
        } else {
          topupStatusBox.className = "status-banner danger";
          topupStatusBox.textContent = `Última recarga rechazada (${formatearCOP(sol.monto)}). Verifica con el Admin.`;
        }
      } else {
        topupStatusBox.classList.add("hidden");
      }
    }
  }
}

async function acreditarBonoReferidoSiAplica(pasajeroUid) {
  if (!pasajeroUid) return;
  try {
    const passRef = doc(db, "usuarios", pasajeroUid);
    const passSnap = await getDoc(passRef);
    if (!passSnap.exists()) return;
    const passData = passSnap.data();

    if (!passData.referidoPorUid || passData.bonoReferidoAcreditado === true) return;

    const refUid = passData.referidoPorUid;
    if (refUid === pasajeroUid) return;

    const refUserRef = doc(db, "usuarios", refUid);
    await runTransaction(db, async (tx) => {
      const pSnap = await tx.get(passRef);
      const rSnap = await tx.get(refUserRef);
      if (!pSnap.exists() || !rSnap.exists()) return;
      if (pSnap.data().bonoReferidoAcreditado === true) return;

      const bonoActual = Number(rSnap.data().saldoBonoReferido || 0);
      tx.update(rSnap.ref, {
        saldoBonoReferido: bonoActual + Number(bonoReferidoGlobal || 200),
        ultimoBonoReferidoEn: serverTimestamp()
      });
      tx.update(pSnap.ref, {
        bonoReferidoAcreditado: true,
        bonoReferidoAcreditadoEn: serverTimestamp()
      });
    });
  } catch (err) {
    console.warn("Bono de referido diferido:", err.message);
  }
}

function renderViajesDisponibles() {
  if (!ridesList) return;

  if (!currentDriver) {
    ridesList.innerHTML = `<div class="empty-state">Inicia sesión para ver las solicitudes disponibles.</div>`;
    return;
  }

  if (!esSuperAdmin(currentDriver) && currentDriver.rol !== "conductor") {
    ridesList.innerHTML = `
      <div class="empty-state">
        Aún tienes perfil de <strong>pasajero</strong>. Completa el <strong>Paso 2</strong> arriba enviando tus 4 fotos para que el Super Admin te habilite como conductor.
      </div>
    `;
    return;
  }

  if (currentDriver.rol === "conductor" && estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) {
    ridesList.innerHTML = `
      <div class="empty-state" style="color:#C62828;font-weight:700;">
        Cuenta bloqueada: los papeles del vehículo (${escaparHTML(currentDriver.placa || "sin placa")}) vencieron el ${escaparHTML(currentDriver.fechaVencimientoPapeles)}.
      </div>
    `;
    return;
  }

  const disponibles = ridesCache.filter((r) => r.estado === "buscando_conductor");
  const mios = ridesCache.filter(
    (r) =>
      r.conductorUid === currentDriver.uid &&
      ["aceptado", "en_camino", "en_parada"].includes(r.estado)
  );

  const habilitado = puedeOperarConductor(currentDriver);
  const saldoActual = Number(currentDriver.saldoConductor || 0);
  const adminModo = esSuperAdmin(currentDriver);
  const tieneViajeActivo = mios.length > 0;

  let html = "";

  if (mios.length > 0) {
    html += mios
      .map((r) => {
        const tarifaAcordada = Number(r.precioAcordado || r.ofertaPasajero || 0);
        const comisionPct = Number(
          r.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1
        );
        const comisionCobrada = Math.round(tarifaAcordada * comisionPct);
        const gananciaNeta = tarifaAcordada - comisionCobrada;
        const paradasTxt =
          Array.isArray(r.paradas) && r.paradas.length > 0
            ? `<br/><strong>Paradas:</strong> ${r.paradas.map((p) => escaparHTML(p.texto)).join(" → ")}`
            : "";

        let botonesRuta = "";
        if (r.estado === "aceptado") {
          botonesRuta = `
            <button class="btn-accept" data-step-ride="${r.id}" data-next-state="en_camino">
              Verificar código 4 dígitos e iniciar ruta
            </button>
          `;
        } else if (r.estado === "en_camino") {
          botonesRuta = `
            <button class="btn-counter" data-step-ride="${r.id}" data-next-state="en_parada">En parada</button>
            <button class="btn-accept" data-finish-ride="${r.id}">Finalizar viaje</button>
          `;
        } else if (r.estado === "en_parada") {
          botonesRuta = `
            <button class="btn-counter" data-step-ride="${r.id}" data-next-state="en_camino">Reanudar ruta</button>
            <button class="btn-accept" data-finish-ride="${r.id}">Finalizar viaje</button>
          `;
        }

        return `
          <div class="ride-card" style="border-color:#2E7D32;">
            <div class="ride-card-top">
              <div>
                <span class="role-badge" style="background:#E8F5E9;color:#1B5E20;">ACTIVO · ${escaparHTML(r.estado.toUpperCase())}</span>
                <div style="font-size:14px;font-weight:800;margin-top:4px;">${escaparHTML(r.origenTexto)} → ${escaparHTML(r.destinoTexto)}</div>
              </div>
              <strong style="font-size:16px;">${formatearCOP(tarifaAcordada)}</strong>
            </div>
            <div class="expediente-meta">
              <strong>Pasajero:</strong> ${escaparHTML(r.pasajeroNombre || "-")} · Tel: ${escaparHTML(r.pasajeroTelefono || "-")}${paradasTxt}<br/>
              <strong>Placa asignada:</strong> ${escaparHTML(r.conductorPlaca || currentDriver.placa || "-")}<br/>
              <strong>Comisión (${Math.round(comisionPct * 100)}%):</strong> ${formatearCOP(comisionCobrada)} ·
              <strong>Ganancia neta:</strong> ${formatearCOP(gananciaNeta)}
            </div>
            <div class="ride-actions">
              ${botonesRuta}
            </div>
          </div>
        `;
      })
      .join("");
  }

  if (disponibles.length === 0) {
    html += `<div class="empty-state">No hay solicitudes disponibles en este momento.</div>`;
  } else {
    html += disponibles
      .map((r) => {
        const oferta = Number(r.ofertaPasajero || 0);
        const comisionPct = Number(
          r.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1
        );
        const comisionEst = Math.round(oferta * comisionPct);
        const gananciaNeta = oferta - comisionEst;
        const tieneSaldo = adminModo || saldoActual >= comisionEst;
        const paradasTxt =
          Array.isArray(r.paradas) && r.paradas.length > 0
            ? `<br/><strong>Paradas (${r.paradas.length}):</strong> ${r.paradas.map((p) => escaparHTML(p.texto)).join(" · ")}`
            : "";

        const puedeTomar = habilitado && tieneSaldo && !tieneViajeActivo;
        const textoBoton = !habilitado
          ? "Cuenta no habilitada"
          : tieneViajeActivo
          ? "Finaliza tu viaje activo"
          : !tieneSaldo
          ? `Saldo insuficiente (req. ${formatearCOP(comisionEst)})`
          : "Tomar solicitud";

        return `
          <div class="ride-card">
            <div class="ride-card-top">
              <div>
                <span class="role-badge">SOLICITUD DISPONIBLE · ${escaparHTML(r.tipoServicio || "ciudad")}</span>
                <div style="font-size:14px;font-weight:800;margin-top:4px;">${escaparHTML(r.origenTexto)} → ${escaparHTML(r.destinoTexto)}</div>
              </div>
              <strong style="font-size:16px;">${formatearCOP(oferta)}</strong>
            </div>

            <div class="expediente-meta">
              <strong>Pasajero:</strong> ${escaparHTML(r.pasajeroNombre || "Cliente")}${paradasTxt}<br/>
              <strong>Comisión estimada (${Math.round(comisionPct * 100)}%):</strong> ${formatearCOP(comisionEst)} ·
              <strong>Recibes neto:</strong> ${formatearCOP(gananciaNeta)}<br/>
              ${
                r.contraofertaConductor
                  ? `<strong>Contraoferta enviada:</strong> ${formatearCOP(r.contraofertaConductor)}`
                  : ""
              }
            </div>

            <div class="ride-actions">
              <button
                class="btn-accept"
                data-accept-ride="${r.id}"
                ${!puedeTomar ? "disabled" : ""}
              >
                ${textoBoton}
              </button>
              <button
                class="btn-counter"
                data-counter-ride="${r.id}"
                ${!habilitado || tieneViajeActivo ? "disabled" : ""}
              >
                Contraofertar
              </button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  ridesList.innerHTML = html;

  ridesList.querySelectorAll("button[data-accept-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await tomarSolicitud(btn.dataset.acceptRide);
    });
  });

  ridesList.querySelectorAll("button[data-step-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rideId = btn.dataset.stepRide;
      const nextState = btn.dataset.nextState;
      const rideObj = ridesCache.find((item) => item.id === rideId);
      if (!rideObj) return;

      if (nextState === "en_camino" && !rideObj.codigoVerificado && rideObj.codigoAbordaje) {
        const codigoIngresado = prompt(
          rideObj.tipoServicio === "envios"
            ? "Ingresa el código de 4 dígitos para recoger el envío:"
            : "Ingresa el código de 4 dígitos del pasajero para iniciar:"
        );
        if (!codigoIngresado || codigoIngresado.trim() !== String(rideObj.codigoAbordaje).trim()) {
          alert("Código de 4 dígitos incorrecto. Verifícalo con el pasajero o remitente.");
          return;
        }
      }

      try {
        await updateDoc(doc(db, "viajes", rideId), {
          estado: nextState,
          codigoVerificado: nextState === "en_camino" ? true : Boolean(rideObj.codigoVerificado),
          actualizadoEn: serverTimestamp()
        });
      } catch (err) {
        alert("No se pudo actualizar el estado del viaje: " + err.message);
      }
    });
  });

  ridesList.querySelectorAll("button[data-counter-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rideId = btn.dataset.counterRide;
      const ride = ridesCache.find((item) => item.id === rideId);
      if (!ride) return;
      const base = Number(ride.ofertaPasajero || 0);
      const entrada = prompt("Ingresa tu contraoferta en COP:", String(base + 1000));
      if (!entrada) return;
      const valor = Number(entrada);
      if (Number.isNaN(valor) || valor < Number(ride.tarifaMinima || 0)) {
        alert(`La contraoferta no puede ser menor al mínimo (${formatearCOP(ride.tarifaMinima || 0)}).`);
        return;
      }

      try {
        await updateDoc(doc(db, "viajes", rideId), {
          contraofertaConductor: valor,
          contraofertaPorUid: currentDriver.uid,
          contraofertaNombre: currentDriver.nombre || currentDriver.email || "Conductor"
        });
        alert("Contraoferta enviada al pasajero.");
      } catch (err) {
        alert("Error enviando contraoferta: " + err.message);
      }
    });
  });

  ridesList.querySelectorAll("button[data-finish-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rideId = btn.dataset.finishRide;
      const ride = ridesCache.find((item) => item.id === rideId);
      if (!ride) return;
      if (!ride.codigoVerificado && ride.codigoAbordaje) {
        alert("Debes verificar primero el código de 4 dígitos antes de finalizar.");
        return;
      }

      const precioFinal = Number(ride.precioAcordado || ride.ofertaPasajero || 0);
      const comisionPct = Number(
        ride.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1
      );
      const comisionCobrada = Math.round(precioFinal * comisionPct);

      try {
        await updateDoc(doc(db, "viajes", rideId), {
          estado: "finalizado",
          precioFinal,
          comisionCobrada,
          gananciaNetaConductor: precioFinal - comisionCobrada,
          finalizadoEn: serverTimestamp()
        });

        await acreditarBonoReferidoSiAplica(ride.pasajeroUid);
        alert("Viaje finalizado con éxito.");
      } catch (err) {
        alert("Error al finalizar el viaje: " + err.message);
      }
    });
  });
}

async function tomarSolicitud(rideId) {
  if (!currentDriver) return;
  if (currentDriver.rol === "conductor" && estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) {
    alert(`Tus papeles vencieron el ${currentDriver.fechaVencimientoPapeles}. No puedes tomar viajes.`);
    return;
  }
  if (!puedeOperarConductor(currentDriver)) {
    alert("Tu cuenta aún no está aprobada o está suspendida.");
    return;
  }

  try {
    await runTransaction(db, async (tx) => {
      const rideRef = doc(db, "viajes", rideId);
      const driverRef = doc(db, "usuarios", currentDriver.uid);

      const rideSnap = await tx.get(rideRef);
      const driverSnap = await tx.get(driverRef);

      if (!rideSnap.exists()) throw new Error("La solicitud ya no existe.");
      if (!driverSnap.exists()) throw new Error("Perfil no encontrado.");

      const rideData = rideSnap.data();
      const driverData = driverSnap.data();

      if (rideData.estado !== "buscando_conductor") {
        throw new Error("Otro conductor ya tomó esta solicitud.");
      }
      if (estaVencidaFecha(driverData.fechaVencimientoPapeles)) {
        throw new Error("Los papeles del vehículo están vencidos.");
      }

      const tarifa = Number(rideData.ofertaPasajero || 0);
      const comisionPct = Number(
        rideData.comisionPlataformaPorcentaje ?? comisionGlobalPct ?? 0.1
      );
      const comisionCobrada = Math.round(tarifa * comisionPct);
      const saldoActual = Number(driverData.saldoConductor || 0);
      const adminModo = esSuperAdmin(driverData);

      if (!adminModo && saldoActual < comisionCobrada) {
        throw new Error(`Saldo insuficiente. Necesitas ${formatearCOP(comisionCobrada)}.`);
      }

      if (!adminModo) {
        tx.update(driverRef, {
          saldoConductor: saldoActual - comisionCobrada,
          ultimoCobroComisionEn: serverTimestamp()
        });
      }

      tx.update(rideRef, {
        estado: "aceptado",
        conductorUid: currentDriver.uid,
        conductorNombre: driverData.nombre || driverData.email || "Conductor",
        conductorPlaca: driverData.placa || "",
        precioAcordado: tarifa,
        comisionCobrada,
        gananciaNetaConductor: tarifa - comisionCobrada,
        contraofertaConductor: null,
        contraofertaPorUid: null,
        contraofertaNombre: null,
        aceptadoEn: serverTimestamp()
      });
    });

    alert("Solicitud tomada con éxito.");
  } catch (err) {
    console.error("Error tomando solicitud:", err);
    alert("No se pudo tomar la solicitud: " + err.message);
  }
}

function iniciarEscuchaViajes() {
  if (unsubscribeRides) {
    unsubscribeRides();
    unsubscribeRides = null;
  }

  unsubscribeRides = onSnapshot(
    collection(db, "viajes"),
    (snapshot) => {
      ridesCache = [];
      snapshot.forEach((d) => ridesCache.push({ id: d.id, ...d.data() }));
      ridesCache.sort((a, b) => (b.creadoEn?.seconds || 0) - (a.creadoEn?.seconds || 0));
      renderViajesDisponibles();
      refrescarPreviewConductor();
    },
    (err) => {
      console.error("Error escuchando viajes:", err);
      if (ridesList) {
        ridesList.innerHTML = `<div class="empty-state">No se pudieron cargar las solicitudes en línea.</div>`;
      }
    }
  );
}

onAuthStateChanged(auth, (user) => {
  if (unsubscribeDriverProfile) {
    unsubscribeDriverProfile();
    unsubscribeDriverProfile = null;
  }
  if (unsubscribeRides) {
    unsubscribeRides();
    unsubscribeRides = null;
  }

  if (!user) {
    currentDriver = null;
    ridesCache = [];
    if (balancePill) balancePill.textContent = "Saldo: $0";
    if (alertBox) {
      alertBox.className = "driver-alert";
      alertBox.style.color = "";
      alertBox.textContent = "Inicia sesión para ver solicitudes o postularte como conductor.";
    }
    renderSeccionesPerfilConductor(null);
    renderViajesDisponibles();
    refrescarPreviewConductor();
    return;
  }

  iniciarEscuchaViajes();

  unsubscribeDriverProfile = onSnapshot(
    doc(db, "usuarios", user.uid),
    (snap) => {
      if (!snap.exists()) return;
      currentDriver = { uid: user.uid, ...snap.data() };
      const saldo = Number(currentDriver.saldoConductor || 0);
      if (balancePill) balancePill.textContent = `Saldo: ${formatearCOP(saldo)}`;

      if (alertBox) {
        if (esSuperAdmin(currentDriver)) {
          alertBox.className = "driver-alert";
          alertBox.style.color = "#1B5E20";
          alertBox.textContent = "Modo Super Admin autorizado — control completo de solicitudes disponibles.";
        } else if (currentDriver.rol !== "conductor") {
          alertBox.className = "driver-alert";
          alertBox.style.color = "#B26A00";
          alertBox.textContent = currentDriver.solicitudConductorPendiente
            ? "Postulación de conductor enviada (4 fotos). Esperando revisión del Super Admin."
            : "Cuenta de pasajero: sube tus 4 fotos abajo (Paso 2) para postularte como conductor.";
        } else if (estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) {
          alertBox.className = "driver-alert";
          alertBox.style.color = "#C62828";
          alertBox.textContent = `Papeles vencidos (${currentDriver.fechaVencimientoPapeles}). Cuenta bloqueada para tomar viajes.`;
        } else if (currentDriver.kycEstado !== "approved") {
          alertBox.className = "driver-alert";
          alertBox.style.color = "#B26A00";
          alertBox.textContent = "Tu cuenta está pendiente de aprobación KYC para tomar solicitudes.";
        } else {
          alertBox.className = "driver-alert";
          alertBox.style.color = "#1B5E20";
          const venceTxt = currentDriver.fechaVencimientoPapeles
            ? ` · Vigencia papeles: ${currentDriver.fechaVencimientoPapeles}`
            : "";
          alertBox.textContent = `Conductor verificado · Placa: ${currentDriver.placa || "-"}${venceTxt}`;
        }
      }

      renderSeccionesPerfilConductor(currentDriver);
      renderViajesDisponibles();
      refrescarPreviewConductor();
    },
    (err) => {
      console.error("Error escuchando perfil conductor:", err);
    }
  );
});

// Sincronización de bancos y configuración global desde Admin
onSnapshot(doc(db, "configuracion", "nexia"), (snap) => {
  if (snap.exists()) {
    const d = snap.data();
    if (d.comisionPorcentaje != null) comisionGlobalPct = Number(d.comisionPorcentaje) / 100;
    if (d.bonoInvitarPasajero != null) bonoReferidoGlobal = Number(d.bonoInvitarPasajero);
  }

  const box = document.getElementById("driver-banks-list");
  if (box) {
    const bancos = snap.exists() && Array.isArray(snap.data().bancosRecarga) ? snap.data().bancosRecarga : [];
    if (bancos.length === 0) {
      box.innerHTML = "Bancos de recarga: consulta o coordina directamente con el Super Admin.";
    } else {
      box.innerHTML =
        "<strong>Bancos habilitados para recarga:</strong><br/>" +
        bancos
          .map(
            (b) =>
              `• ${escaparHTML(b.banco)} — Cuenta/Llave: <strong>${escaparHTML(b.cuenta)}</strong> (${escaparHTML(b.titular || "Admin")})`
          )
          .join("<br/>");
    }
  }

  renderViajesDisponibles();
});

// Comunicación en ruta (solo para viajes activos asignados al conductor)
const MENSAJES_RAPIDOS_CONDUCTOR = [
  "Voy en camino al punto de recogida",
  "Ya llegué, por favor verifica el código",
  "Confirmo recogida / inicio de ruta"
];

const qWrapD = document.getElementById("driver-quick-replies");
if (qWrapD) {
  qWrapD.innerHTML = MENSAJES_RAPIDOS_CONDUCTOR.map(
    (m) => `<button type="button" class="mini-pill-btn d-quick-btn" data-dmsg="${escaparHTML(m)}">${escaparHTML(m)}</button>`
  ).join("");
  qWrapD.querySelectorAll(".d-quick-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!viajeSeleccionadoCommId) return;
      await enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", b.dataset.dmsg, "rapido");
    });
  });
}

async function enviarMensajeConductor(rideId, autor, texto, tipo = "chat") {
  if (!rideId || !texto || !texto.trim()) return;
  const targetRef = doc(db, "viajes", rideId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(targetRef);
    if (!snap.exists()) return;
    const actual = Array.isArray(snap.data().mensajesChat) ? [...snap.data().mensajesChat] : [];
    actual.push({
      autor,
      texto: texto.trim(),
      tipo,
      hora: new Date().toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })
    });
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
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        await updateDoc(doc(db, "viajes", viajeSeleccionadoCommId), {
          ultimaUbicacionConductor: coords
        });
        await enviarMensajeConductor(
          viajeSeleccionadoCommId,
          "Conductor",
          `Ubicación en vivo: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`,
          "ubicacion"
        );
      },
      async () => {
        await enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", "Ubicación en ruta compartida", "ubicacion");
      }
    );
  } else {
    await enviarMensajeConductor(viajeSeleccionadoCommId, "Conductor", "Ubicación en ruta compartida", "ubicacion");
  }
});

function refrescarPreviewConductor() {
  const feed = document.getElementById("driver-comm-feed");
  if (!feed || !commSection) return;

  const activo =
    currentDriver &&
    ridesCache.find(
      (r) =>
        r.conductorUid === currentDriver.uid &&
        ["aceptado", "en_camino", "en_parada"].includes(r.estado)
    );

  if (!activo) {
    viajeSeleccionadoCommId = null;
    commSection.classList.add("hidden");
    feed.innerHTML = "Toma un viaje para activar el chat y compartir ubicación.";
    return;
  }

  viajeSeleccionadoCommId = activo.id;
  commSection.classList.remove("hidden");

  const msgs = Array.isArray(activo.mensajesChat) ? activo.mensajesChat : [];
  const headerTxt = `<div style="font-weight:800;">Viaje #${escaparHTML(activo.id.slice(0, 6))} (${escaparHTML(activo.origenTexto || "-")} → ${escaparHTML(activo.destinoTexto || "-")})</div>`;

  if (msgs.length === 0) {
    feed.innerHTML = `${headerTxt}<div>Listo para enviar mensajes rápidos, ubicación o chat.</div>`;
    return;
  }
  feed.innerHTML =
    headerTxt +
    msgs
      .slice(-8)
      .map(
        (m) =>
          `<div class="comm-msg-item"><strong>${escaparHTML(m.autor)}</strong> (${escaparHTML(m.hora || "")}): ${escaparHTML(m.texto)}</div>`
      )
      .join("");
  feed.scrollTop = feed.scrollHeight;
}

// Envío de 4 fotos comprimidas + vehículo y placa para postulación de conductor (Paso 2)
document.getElementById("btn-send-driver-4photos")?.addEventListener("click", async () => {
  if (!auth.currentUser) {
    alert("Inicia sesión primero.");
    return;
  }

  const vehiculo = (document.getElementById("drv-vehiculo-input")?.value || "").trim();
  const placa = normalizarPlaca(document.getElementById("drv-placa-input")?.value || "");

  const f1 = document.getElementById("drv-photo-doc-front")?.files?.[0];
  const f2 = document.getElementById("drv-photo-doc-back")?.files?.[0];
  const f3 = document.getElementById("drv-photo-selfie")?.files?.[0];
  const f4 = document.getElementById("drv-photo-vehicle")?.files?.[0];

  if (!vehiculo || !placa) {
    alert("Ingresa el tipo/marca de vehículo y la placa.");
    return;
  }

  if (!f1 || !f2 || !f3 || !f4) {
    alert("Debes seleccionar las 4 fotos obligatorias.");
    return;
  }

  const btn = document.getElementById("btn-send-driver-4photos");
  btn.disabled = true;
  btn.textContent = "Comprimiendo 4 fotos...";

  try {
    const [docFrenteUrl, docReversoUrl, selfieUrl, vehiculoUrl] = await Promise.all([
      comprimirArchivoImagen(f1, 640, 0.58, 105000),
      comprimirArchivoImagen(f2, 640, 0.58, 105000),
      comprimirArchivoImagen(f3, 560, 0.58, 105000),
      comprimirArchivoImagen(f4, 640, 0.58, 105000)
    ]);

    await updateDoc(doc(db, "usuarios", auth.currentUser.uid), {
      kycEstado: "pending",
      solicitudConductorPendiente: true,
      vehiculo,
      placa,
      placaNormalizada: placa,
      kycDocumentoUrl: docFrenteUrl,
      kycDocumentoReversoUrl: docReversoUrl,
      kycSelfieUrl: selfieUrl,
      kycVehiculoFotoUrl: vehiculoUrl,
      actualizadoDocumentosConductorEn: serverTimestamp()
    });

    if (docsStatusBadge) {
      docsStatusBadge.textContent = "4 fotos enviadas (En revisión)";
      docsStatusBadge.className = "kyc-tag pending";
    }
    alert("Las 4 fotos y datos del vehículo fueron comprimidos y enviados para revisión del Super Admin.");
  } catch (err) {
    alert("Error enviando las 4 fotos: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Comprimir y enviar 4 fotos";
  }
});

// Solicitud de recarga de saldo
document.getElementById("btn-request-topup")?.addEventListener("click", async () => {
  if (!auth.currentUser) {
    alert("Inicia sesión primero.");
    return;
  }
  const monto = Number(document.getElementById("topup-amount-input")?.value || 0);
  const refTxt = (document.getElementById("topup-ref-input")?.value || "").trim();
  if (Number.isNaN(monto) || monto < 1000) {
    alert("Ingresa un monto de recarga válido (mínimo $1.000 COP).");
    return;
  }

  try {
    await updateDoc(doc(db, "usuarios", auth.currentUser.uid), {
      solicitudRecarga: {
        monto,
        referencia: refTxt || "Sin referencia",
        estado: "pendiente",
        solicitadaEnISO: new Date().toISOString()
      }
    });
    alert(`Solicitud de recarga por ${formatearCOP(monto)} enviada al Super Admin.`);
  } catch (err) {
    alert("No se pudo enviar la solicitud de recarga: " + err.message);
  }
});

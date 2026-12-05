// conductor.js - Solicitudes disponibles, paradas, acciones de ruta y validación estricta de permisos/papeles
import { auth, db, NEXIA_CONFIG } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  doc,
  updateDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const balancePill = document.getElementById("driver-balance");
const alertBox = document.getElementById("driver-kyc-alert");
const ridesList = document.getElementById("available-rides");

let currentDriver = null;
let ridesCache = [];

function formatearCOP(valor) {
  return "$" + Math.round(valor || 0).toLocaleString("es-CO");
}

function estaVencidaFecha(fechaStr) {
  if (!fechaStr) return false;
  const vence = new Date(fechaStr + "T23:59:59");
  if (Number.isNaN(vence.getTime())) return false;
  return Date.now() > vence.getTime();
}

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

function renderViajesDisponibles() {
  if (!ridesList) return;

  if (!currentDriver) {
    ridesList.innerHTML = `<div class="empty-state">Inicia sesión para ver las solicitudes disponibles.</div>`;
    return;
  }

  if (!esSuperAdmin(currentDriver) && currentDriver.rol !== "conductor") {
    ridesList.innerHTML = `<div class="empty-state">Esta sección es exclusiva para conductores autorizados.</div>`;
    return;
  }

  if (currentDriver.rol === "conductor" && estaVencidaFecha(currentDriver.fechaVencimientoPapeles)) {
    ridesList.innerHTML = `
      <div class="empty-state" style="color:#C62828;font-weight:700;">
        Cuenta bloqueada: los papeles del vehículo (${currentDriver.placa || "sin placa"}) vencieron el ${currentDriver.fechaVencimientoPapeles}.
      </div>
    `;
    return;
  }

  const disponibles = ridesCache.filter((r) => r.estado === "buscando_conductor");
  const mios = ridesCache.filter(
    (r) => r.conductorUid === currentDriver.uid && ["aceptado", "en_camino", "en_parada"].includes(r.estado)
  );

  const habilitado = puedeOperarConductor(currentDriver);
  const saldoActual = Number(currentDriver.saldoConductor || 0);
  const adminModo = esSuperAdmin(currentDriver);

  let html = "";

  if (mios.length > 0) {
    html += mios
      .map((r) => {
        const tarifaAcordada = Number(r.precioAcordado || r.ofertaPasajero || 0);
        const comisionPct = Number(
          r.comisionPlataformaPorcentaje ?? NEXIA_CONFIG.comisionPlataforma ?? 0.1
        );
        const comisionCobrada = Math.round(tarifaAcordada * comisionPct);
        const gananciaNeta = tarifaAcordada - comisionCobrada;
        const paradasTxt =
          Array.isArray(r.paradas) && r.paradas.length > 0
            ? `<br/><strong>Paradas:</strong> ${r.paradas.map((p) => p.texto).join(" → ")}`
            : "";

        return `
          <div class="ride-card" style="border-color:#2E7D32;">
            <div class="ride-card-top">
              <div>
                <span class="role-badge" style="background:#E8F5E9;color:#1B5E20;">ACTIVO · ${r.estado.toUpperCase()}</span>
                <div style="font-size:14px;font-weight:800;margin-top:4px;">${r.origenTexto} → ${r.destinoTexto}</div>
              </div>
              <strong style="font-size:16px;">${formatearCOP(tarifaAcordada)}</strong>
            </div>
            <div class="expediente-meta">
              <strong>Pasajero:</strong> ${r.pasajeroNombre || "-"} · Tel: ${r.pasajeroTelefono || "-"}${paradasTxt}<br/>
              <strong>Placa asignada:</strong> ${r.conductorPlaca || currentDriver.placa || "-"}<br/>
              <strong>Comisión (${Math.round(comisionPct * 100)}%):</strong> ${formatearCOP(comisionCobrada)} ·
              <strong>Ganancia neta:</strong> ${formatearCOP(gananciaNeta)}
            </div>
            <div class="ride-actions">
              <button class="btn-counter" data-step-ride="${r.id}" data-next-state="en_camino">En camino</button>
              <button class="btn-counter" data-step-ride="${r.id}" data-next-state="en_parada">En parada</button>
              <button class="btn-accept" data-finish-ride="${r.id}">Finalizar viaje</button>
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
          r.comisionPlataformaPorcentaje ?? NEXIA_CONFIG.comisionPlataforma ?? 0.1
        );
        const comisionEst = Math.round(oferta * comisionPct);
        const gananciaNeta = oferta - comisionEst;
        const tieneSaldo = adminModo || saldoActual >= comisionEst;
        const paradasTxt =
          Array.isArray(r.paradas) && r.paradas.length > 0
            ? `<br/><strong>Paradas (${r.paradas.length}):</strong> ${r.paradas.map((p) => p.texto).join(" · ")}`
            : "";

        return `
          <div class="ride-card">
            <div class="ride-card-top">
              <div>
                <span class="role-badge">SOLICITUD DISPONIBLE · ${r.tipoServicio || "ciudad"}</span>
                <div style="font-size:14px;font-weight:800;margin-top:4px;">${r.origenTexto} → ${r.destinoTexto}</div>
              </div>
              <strong style="font-size:16px;">${formatearCOP(oferta)}</strong>
            </div>

            <div class="expediente-meta">
              <strong>Pasajero:</strong> ${r.pasajeroNombre || "Cliente"}${paradasTxt}<br/>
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
                ${!habilitado || !tieneSaldo ? "disabled style='opacity:0.5;cursor:not-allowed;'" : ""}
              >
                ${
                  !habilitado
                    ? "Cuenta no habilitada"
                    : !tieneSaldo
                    ? `Saldo insuficiente (req. ${formatearCOP(comisionEst)})`
                    : "Tomar solicitud"
                }
              </button>
              <button
                class="btn-counter"
                data-counter-ride="${r.id}"
                ${!habilitado ? "disabled" : ""}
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

      if (nextState === "en_camino" && rideObj?.codigoAbordaje) {
        const codigoIngresado = prompt(
          rideObj.tipoServicio === "envios"
            ? "Ingresa el código de 4 dígitos para recoger el domicilio/envío:"
            : "Ingresa el código de 4 dígitos para subir al pasajero:"
        );
        if (!codigoIngresado || codigoIngresado.trim() !== String(rideObj.codigoAbordaje).trim()) {
          alert("Código de 4 dígitos incorrecto. Verifícalo con el pasajero o quien entrega.");
          return;
        }
      }

      await updateDoc(doc(db, "viajes", rideId), {
        estado: nextState,
        codigoVerificado: nextState === "en_camino" ? true : Boolean(rideObj?.codigoVerificado),
        actualizadoEn: serverTimestamp()
      });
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

      await updateDoc(doc(db, "viajes", rideId), {
        contraofertaConductor: valor,
        contraofertaPorUid: currentDriver.uid,
        contraofertaNombre: currentDriver.nombre || currentDriver.email || "Conductor"
      });
      alert("Contraoferta enviada al pasajero.");
    });
  });

  ridesList.querySelectorAll("button[data-finish-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rideId = btn.dataset.finishRide;
      const ride = ridesCache.find((item) => item.id === rideId);
      if (!ride) return;
      const precioFinal = Number(ride.precioAcordado || ride.ofertaPasajero || 0);
      const comisionPct = Number(
        ride.comisionPlataformaPorcentaje ?? NEXIA_CONFIG.comisionPlataforma ?? 0.1
      );
      const comisionCobrada = Math.round(precioFinal * comisionPct);

      await updateDoc(doc(db, "viajes", rideId), {
        estado: "finalizado",
        precioFinal,
        comisionCobrada,
        gananciaNetaConductor: precioFinal - comisionCobrada,
        finalizadoEn: serverTimestamp()
      });
      alert("Viaje finalizado.");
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
        rideData.comisionPlataformaPorcentaje ?? NEXIA_CONFIG.comisionPlataforma ?? 0.1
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
        aceptadoEn: serverTimestamp()
      });
    });

    alert("Solicitud tomada con éxito.");
  } catch (err) {
    console.error("Error tomando solicitud:", err);
    alert("No se pudo tomar la solicitud: " + err.message);
  }
}

onAuthStateChanged(auth, (user) => {
  if (!user) {
    currentDriver = null;
    if (balancePill) balancePill.textContent = "Saldo: $0";
    if (alertBox) {
      alertBox.className = "driver-alert";
      alertBox.textContent = "Inicia sesión para ver solicitudes disponibles.";
    }
    renderViajesDisponibles();
    return;
  }

  onSnapshot(doc(db, "usuarios", user.uid), (snap) => {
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
        alertBox.style.color = "#C62828";
        alertBox.textContent = "Acceso restringido: solo conductores autorizados.";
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

    renderViajesDisponibles();
  });
});

onSnapshot(collection(db, "viajes"), (snapshot) => {
  ridesCache = [];
  snapshot.forEach((d) => ridesCache.push({ id: d.id, ...d.data() }));
  ridesCache.sort((a, b) => (b.creadoEn?.seconds || 0) - (a.creadoEn?.seconds || 0));
  renderViajesDisponibles();
  refrescarPreviewConductor();
});


import { comprimirArchivoImagen } from "./auth-kyc.js";

const MENSAJES_RAPIDOS_CONDUCTOR = [
  "Voy en camino al punto de recogida",
  "Ya llegué, por favor verifica el código",
  "Confirmo recogida / inicio de ruta"
];

let viajeSeleccionadoCommId = null;

const qWrapD = document.getElementById("driver-quick-replies");
if (qWrapD) {
  qWrapD.innerHTML = MENSAJES_RAPIDOS_CONDUCTOR.map(
    (m) => `<button type="button" class="mini-pill-btn d-quick-btn" data-dmsg="${m}">${m}</button>`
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
    const actual = Array.isArray(snap.data().mensajesChat) ? snap.data().mensajesChat : [];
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
  if (!feed) return;
  const activo = ridesCache.find(
    (r) => currentDriver && r.conductorUid === currentDriver.uid && ["aceptado", "en_camino", "en_parada"].includes(r.estado)
  ) || ridesCache.find((r) => r.estado === "buscando_conductor");

  if (!activo) {
    viajeSeleccionadoCommId = null;
    feed.innerHTML = "No hay viajes activos ni disponibles para previsualizar.";
    return;
  }

  viajeSeleccionadoCommId = activo.id;
  const msgs = Array.isArray(activo.mensajesChat) ? activo.mensajesChat : [];
  const codTxt = activo.codigoAbordaje ? ` · Código 4 dígitos: <strong>${activo.codigoAbordaje}</strong>` : "";
  const headerTxt = `<div style="font-weight:800;">Viaje #${activo.id.slice(0, 6)} (${activo.origenTexto || "-"} → ${activo.destinoTexto || "-"})${codTxt}</div>`;

  if (msgs.length === 0) {
    feed.innerHTML = `${headerTxt}<div>Listo para enviar mensajes rápidos, ubicación o chat.</div>`;
    return;
  }
  feed.innerHTML =
    headerTxt +
    msgs
      .slice(-6)
      .map((m) => `<div class="comm-msg-item"><strong>${m.autor}</strong> (${m.hora || ""}): ${m.texto}</div>`)
      .join("");
}

// Envío de 4 fotos comprimidas para solicitud de conductor (después de crear pasajero)
document.getElementById("btn-send-driver-4photos")?.addEventListener("click", async () => {
  if (!auth.currentUser) {
    alert("Inicia sesión primero.");
    return;
  }
  const f1 = document.getElementById("drv-photo-doc-front")?.files?.[0];
  const f2 = document.getElementById("drv-photo-doc-back")?.files?.[0];
  const f3 = document.getElementById("drv-photo-selfie")?.files?.[0];
  const f4 = document.getElementById("drv-photo-vehicle")?.files?.[0];

  if (!f1 || !f2 || !f3 || !f4) {
    alert("Debes seleccionar las 4 fotos obligatorias.");
    return;
  }

  const btn = document.getElementById("btn-send-driver-4photos");
  btn.disabled = true;
  btn.textContent = "Comprimiendo 4 fotos...";

  try {
    const [docFrenteUrl, docReversoUrl, selfieUrl, vehiculoUrl] = await Promise.all([
      comprimirArchivoImagen(f1, 720, 0.6),
      comprimirArchivoImagen(f2, 720, 0.6),
      comprimirArchivoImagen(f3, 640, 0.6),
      comprimirArchivoImagen(f4, 720, 0.6)
    ]);

    await updateDoc(doc(db, "usuarios", auth.currentUser.uid), {
      kycEstado: "pending",
      solicitudConductorPendiente: true,
      kycDocumentoUrl: docFrenteUrl,
      kycDocumentoReversoUrl: docReversoUrl,
      kycSelfieUrl: selfieUrl,
      kycVehiculoFotoUrl: vehiculoUrl,
      actualizadoDocumentosConductorEn: serverTimestamp()
    });

    const st = document.getElementById("driver-docs-status");
    if (st) {
      st.textContent = "4 fotos enviadas";
      st.className = "kyc-tag pending";
    }
    alert("Las 4 fotos fueron comprimidas y enviadas para revisión del Admin.");
  } catch (err) {
    alert("Error enviando las 4 fotos: " + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Comprimir y enviar 4 fotos";
  }
});

// Bancos configurados por Admin y solicitud de recarga
onSnapshot(doc(db, "configuracion", "nexia"), (snap) => {
  const box = document.getElementById("driver-banks-list");
  if (!box) return;
  const bancos = snap.exists() && Array.isArray(snap.data().bancosRecarga) ? snap.data().bancosRecarga : [];
  if (bancos.length === 0) {
    box.innerHTML = "Bancos de recarga: consulta o coordina directamente con el Super Admin.";
  } else {
    box.innerHTML =
      "<strong>Bancos habilitados para recarga:</strong><br/>" +
      bancos.map((b) => `• ${b.banco} — Cuenta/Llave: <strong>${b.cuenta}</strong> (${b.titular || "Admin"})`).join("<br/>");
  }
});

document.getElementById("btn-request-topup")?.addEventListener("click", async () => {
  if (!auth.currentUser) {
    alert("Inicia sesión primero.");
    return;
  }
  const monto = Number(document.getElementById("topup-amount-input")?.value || 0);
  const refTxt = (document.getElementById("topup-ref-input")?.value || "").trim();
  if (Number.isNaN(monto) || monto <= 0) {
    alert("Ingresa un monto de recarga válido.");
    return;
  }
  await updateDoc(doc(db, "usuarios", auth.currentUser.uid), {
    solicitudRecarga: {
      monto,
      referencia: refTxt || "Sin referencia",
      estado: "pendiente",
      solicitadaEnISO: new Date().toISOString()
    }
  });
  alert(`Solicitud de recarga por ${formatearCOP(monto)} enviada al Super Admin.`);
});

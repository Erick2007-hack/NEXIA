// conductor.js - Solicitudes en tiempo real, contraofertas protegidas y descuento del 10% al finalizar viaje
import { auth, db, NEXIA_CONFIG } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  getDoc,
  updateDoc,
  collection,
  query,
  where,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let conductorPerfil = null;
let unsubscribeAvailable = null;
let unsubscribeActive = null;

const driverNameLabel = document.getElementById("driver-name-label");
const driverWalletDisplay = document.getElementById("driver-wallet-display");
const driverKycStatus = document.getElementById("driver-kyc-status");
const activeRideSection = document.getElementById("active-ride-section");
const activeRideContainer = document.getElementById("active-ride-container");
const availableRidesList = document.getElementById("available-rides-list");
const ridesCount = document.getElementById("rides-count");

function formatearCOP(valor) {
  return "$" + Math.round(valor || 0).toLocaleString("es-CO");
}

function refrescarHeaderConductor() {
  if (!conductorPerfil) {
    driverNameLabel.textContent = "Inicia sesión en Nexia";
    driverWalletDisplay.textContent = "Saldo: $0";
    driverKycStatus.textContent = "Sin sesión";
    return;
  }

  driverNameLabel.textContent = `${conductorPerfil.nombre} · ${conductorPerfil.placa || "Sin placa"}`;
  driverWalletDisplay.textContent = `Saldo: ${formatearCOP(conductorPerfil.saldoConductor)}`;

  if (conductorPerfil.kycEstado === "approved") {
    driverKycStatus.textContent = "Verificado ✓ (Listo para operar)";
    driverKycStatus.style.color = "#1B5E20";
  } else if (conductorPerfil.kycEstado === "pending") {
    driverKycStatus.textContent = "En revisión KYC (máx. 8h)";
    driverKycStatus.style.color = "#B26A00";
  } else {
    driverKycStatus.textContent = "No verificado";
    driverKycStatus.style.color = "#E53935";
  }
}

onAuthStateChanged(auth, async (user) => {
  if (unsubscribeAvailable) unsubscribeAvailable();
  if (unsubscribeActive) unsubscribeActive();

  if (!user) {
    conductorPerfil = null;
    refrescarHeaderConductor();
    availableRidesList.innerHTML = `<div class="empty-state">Inicia sesión en <a href="index.html">Nexia</a> para ver solicitudes.</div>`;
    return;
  }

  const snap = await getDoc(doc(db, "usuarios", user.uid));
  conductorPerfil = snap.exists() ? snap.data() : null;
  refrescarHeaderConductor();

  escucharViajeActivo(user.uid);
  escucharSolicitudesDisponibles();
});

function escucharViajeActivo(uid) {
  const qActive = query(
    collection(db, "viajes"),
    where("conductorUid", "==", uid),
    where("estado", "==", "aceptado")
  );

  unsubscribeActive = onSnapshot(qActive, (snapshot) => {
    if (snapshot.empty) {
      activeRideSection.classList.add("hidden");
      activeRideContainer.innerHTML = "";
      return;
    }

    activeRideSection.classList.remove("hidden");
    const docSnap = snapshot.docs[0];
    const ride = { id: docSnap.id, ...docSnap.data() };
    const precioAcordado = ride.precioAcordado || ride.ofertaPasajero;
    const comision = Math.round(precioAcordado * NEXIA_CONFIG.comisionPlataforma);
    const neto = precioAcordado - comision;

    activeRideContainer.innerHTML = `
      <div class="ride-card active-ride">
        <div class="ride-top">
          <span class="service-pill">${ride.tipoServicio} · ACEPTADO</span>
          <span class="ride-price">${formatearCOP(precioAcordado)}</span>
        </div>
        <div class="ride-route">
          <strong>Pasajero:</strong> ${ride.pasajeroNombre} (${ride.pasajeroTelefono || "Sin tel"})<br/>
          <strong>Recogida:</strong> ${ride.origenTexto}<br/>
          <strong>Destino:</strong> ${ride.destinoTexto} (${ride.distanciaKm} km)
        </div>
        <div class="commission-breakdown">
          <span>Comisión Nexia (10%): ${formatearCOP(comision)}</span>
          <strong>Tu neto: ${formatearCOP(neto)}</strong>
        </div>
        <button class="btn-finish" id="btn-complete-ride" data-id="${ride.id}">
          Finalizar viaje y descontar 10%
        </button>
      </div>
    `;

    document.getElementById("btn-complete-ride")?.addEventListener("click", () => {
      finalizarViajeYDescontarComision(ride.id, precioAcordado);
    });
  });
}

function escucharSolicitudesDisponibles() {
  const qAvailable = query(
    collection(db, "viajes"),
    where("estado", "==", "buscando_conductor")
  );

  unsubscribeAvailable = onSnapshot(qAvailable, (snapshot) => {
    const rides = [];
    snapshot.forEach((d) => rides.push({ id: d.id, ...d.data() }));

    ridesCount.textContent = `${rides.length} ${rides.length === 1 ? "activa" : "activas"}`;

    if (rides.length === 0) {
      availableRidesList.innerHTML = `<div class="empty-state">No hay viajes disponibles por ahora. Esperando solicitudes...</div>`;
      return;
    }

    availableRidesList.innerHTML = rides
      .map((r) => {
        const oferta = r.ofertaPasajero || r.tarifaRecomendada;
        const comision = Math.round(oferta * NEXIA_CONFIG.comisionPlataforma);
        const neto = oferta - comision;
        return `
          <div class="ride-card">
            <div class="ride-top">
              <span class="service-pill">${r.tipoServicio}</span>
              <span class="ride-price">${formatearCOP(oferta)}</span>
            </div>
            <div class="ride-route">
              <strong>Origen:</strong> ${r.origenTexto}<br/>
              <strong>Destino:</strong> ${r.destinoTexto} (${r.distanciaKm} km)<br/>
              <small style="color:var(--text-muted);">Mínimo protegido: ${formatearCOP(r.tarifaMinima)}</small>
            </div>
            <div class="commission-breakdown">
              <span>Comisión 10%: ${formatearCOP(comision)}</span>
              <strong>Ganancia neta: ${formatearCOP(neto)}</strong>
            </div>
            <div class="ride-actions">
              <button class="btn-accept" data-action="accept" data-id="${r.id}" data-price="${oferta}">
                Aceptar ${formatearCOP(oferta)}
              </button>
              <button class="btn-counter" data-action="counter" data-id="${r.id}" data-min="${r.tarifaMinima}" data-current="${oferta}">
                Contraofertar
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    availableRidesList.querySelectorAll("button[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!conductorPerfil || conductorPerfil.kycEstado !== "approved") {
          alert("Tu cuenta de conductor debe estar verificada por KYC para operar.");
          return;
        }

        const rideId = btn.dataset.id;
        const action = btn.dataset.action;

        if (action === "accept") {
          const precio = Number(btn.dataset.price);
          const comisionNecesaria = Math.round(precio * NEXIA_CONFIG.comisionPlataforma);
          if ((conductorPerfil.saldoConductor || 0) < comisionNecesaria) {
            alert(`Saldo insuficiente para cubrir la comisión de ${formatearCOP(comisionNecesaria)}. Solicita recarga al administrador.`);
            return;
          }

          await updateDoc(doc(db, "viajes", rideId), {
            estado: "aceptado",
            conductorUid: conductorPerfil.uid,
            conductorNombre: conductorPerfil.nombre,
            conductorPlaca: conductorPerfil.placa || "",
            precioAcordado: precio,
            aceptadoEn: serverTimestamp()
          });
        } else if (action === "counter") {
          const minimo = Number(btn.dataset.min);
          const actual = Number(btn.dataset.current);
          const entrada = prompt(`Ingresa tu contraoferta (mínimo permitido: ${formatearCOP(minimo)}):`, String(actual + 1000));
          if (!entrada) return;

          const nuevaOferta = Number(entrada);
          if (Number.isNaN(nuevaOferta) || nuevaOferta < minimo) {
            alert(`No puedes ofertar por debajo del mínimo de ${formatearCOP(minimo)} ($1.400/km).`);
            return;
          }

          await updateDoc(doc(db, "viajes", rideId), {
            ofertaPasajero: nuevaOferta,
            contraofertaConductor: nuevaOferta,
            contraofertaPorUid: conductorPerfil.uid,
            comisionEstimada: Math.round(nuevaOferta * NEXIA_CONFIG.comisionPlataforma),
            gananciaNetaConductor: nuevaOferta - Math.round(nuevaOferta * NEXIA_CONFIG.comisionPlataforma)
          });
        }
      });
    });
  });
}

async function finalizarViajeYDescontarComision(rideId, precioFinal) {
  const comision = Math.round(precioFinal * NEXIA_CONFIG.comisionPlataforma);
  const gananciaNeta = precioFinal - comision;

  try {
    await runTransaction(db, async (transaction) => {
      const driverRef = doc(db, "usuarios", conductorPerfil.uid);
      const rideRef = doc(db, "viajes", rideId);
      const driverSnap = await transaction.get(driverRef);

      if (!driverSnap.exists()) throw new Error("Perfil de conductor no encontrado.");

      const saldoActual = driverSnap.data().saldoConductor || 0;
      const nuevoSaldo = Math.max(0, saldoActual - comision);

      transaction.update(driverRef, {
        saldoConductor: nuevoSaldo
      });

      transaction.update(rideRef, {
        estado: "finalizado",
        precioFinal,
        comisionCobrada: comision,
        gananciaNetaConductor: gananciaNeta,
        finalizadoEn: serverTimestamp()
      });

      conductorPerfil.saldoConductor = nuevoSaldo;
    });

    refrescarHeaderConductor();
    alert(`Viaje finalizado. Comisión descontada (10%): ${formatearCOP(comision)} · Ganancia neta: ${formatearCOP(gananciaNeta)}`);
  } catch (err) {
    console.error("Error al finalizar viaje:", err);
    alert("No se pudo cerrar el viaje: " + err.message);
  }
}

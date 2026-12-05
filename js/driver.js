import { db } from "./firebase-config.js";
import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  showToast,
  formatCOP,
  formatDate,
  escapeHtml,
  compressImageToBase64,
  isAccountExpired
} from "./utils.js";
import { getAppConfig, loadAppConfig } from "./pricing.js";

let driverProfile = null;
let initialized = false;
let hasActiveRide = false;
let unsubProfile = null;
let unsubRadar = null;
let unsubActive = null;
let unsubRecharges = null;

export function initDriverUI(profile) {
  driverProfile = profile;
  if (!initialized) {
    bindDriverEvents();
    initialized = true;
  }
  listenMyWallet();
  listenDriverActiveRide();
  listenAvailableRides();
  listenMyRecharges();
}

export function cleanupDriverUI() {
  if (unsubProfile) { unsubProfile(); unsubProfile = null; }
  if (unsubRadar) { unsubRadar(); unsubRadar = null; }
  if (unsubActive) { unsubActive(); unsubActive = null; }
  if (unsubRecharges) { unsubRecharges(); unsubRecharges = null; }
  hasActiveRide = false;
}

function bindDriverEvents() {
  document.getElementById("btnOpenBrebModal").addEventListener("click", async () => {
    const cfg = await loadAppConfig();
    document.getElementById("txtBrebKey").textContent = cfg.brebKey;
    document.getElementById("txtBrebHolder").textContent = `Titular: ${cfg.brebHolder}`;
    document.getElementById("modalBreb").classList.remove("hidden");
  });

  document.getElementById("btnCloseBrebModal").addEventListener("click", () => {
    document.getElementById("modalBreb").classList.add("hidden");
  });

  document.getElementById("brebRechargeForm").addEventListener("submit", submitBrebRecharge);
}

function listenMyWallet() {
  if (unsubProfile) unsubProfile();
  unsubProfile = onSnapshot(doc(db, "users", driverProfile.uid), (snap) => {
    if (!snap.exists()) return;
    driverProfile = snap.data();

    const balance = Number(driverProfile.balance) || 0;
    const frozen = Number(driverProfile.frozenBalance) || 0;
    const available = Math.max(0, balance - frozen);

    document.getElementById("dAvailableBalance").textContent = formatCOP(available);
    document.getElementById("dFrozenBalance").textContent = formatCOP(frozen);
    document.getElementById("dVehicleBadge").textContent =
      `${(driverProfile.vehicleType || "").toUpperCase()} · ${driverProfile.vehiclePlate || ""}`;
    document.getElementById("dExpiryDate").textContent = formatDate(driverProfile.accountExpiresAt);

    if (isAccountExpired(driverProfile) || driverProfile.status !== "approved") {
      cleanupDriverUI();
      window.location.reload();
    }
  });
}

function getAvailableBalance() {
  return Math.max(0, (Number(driverProfile.balance) || 0) - (Number(driverProfile.frozenBalance) || 0));
}

function listenAvailableRides() {
  if (unsubRadar) unsubRadar();
  const q = query(
    collection(db, "rides"),
    where("status", "==", "searching"),
    where("vehicleType", "==", driverProfile.vehicleType || "carro"),
    orderBy("createdAt", "desc"),
    limit(20)
  );

  unsubRadar = onSnapshot(q, (snap) => {
    const list = document.getElementById("dRidesList");
    list.innerHTML = "";
    if (snap.empty) {
      list.innerHTML = '<p class="muted">No hay viajes disponibles para tu vehículo en este momento.</p>';
      return;
    }

    const cfg = getAppConfig();
    const pct = Math.round(cfg.commissionRate * 100);

    snap.docs.forEach((d) => {
      const ride = d.data();
      const rideId = d.id;
      const stopTxt = ride.stops?.length ? `<small class="muted">Parada: ${escapeHtml(ride.stops[0].address)}</small>` : "";
      const minOffer = Number(ride.minAllowedPrice) || 5000;

      const card = document.createElement("div");
      card.className = "card stack";
      card.innerHTML = `
        <div class="row-between">
          <strong>${escapeHtml(ride.passengerName)}</strong>
          <strong class="highlight">${formatCOP(ride.passengerOffer)}</strong>
        </div>
        <small><strong>Origen:</strong> ${escapeHtml(ride.origin.address)}</small>
        ${stopTxt}
        <small><strong>Destino:</strong> ${escapeHtml(ride.destination.address)}</small>
        <small class="muted">Distancia: ${ride.distanceKm} km · ${ride.durationMin} min</small>
        <div class="input-group">
          <input type="number" class="offer-input" value="${ride.passengerOffer}" min="${minOffer}" step="100" />
          <button class="btn btn-primary btn-sm">Ofertar</button>
        </div>
        <small class="muted">Mínimo viaje: ${formatCOP(minOffer)} · Comisión (${pct}%): se valida saldo al ofertar y se congela al iniciar.</small>
      `;

      card.querySelector("button").addEventListener("click", () => {
        const val = Math.round(Number(card.querySelector(".offer-input").value));
        sendDriverOffer(rideId, val, minOffer);
      });
      list.appendChild(card);
    });
  });
}

async function sendDriverOffer(rideId, amount, minAllowed) {
  if (hasActiveRide) {
    return showToast("Ya tienes un viaje en curso. Finalízalo antes de ofertar otro.", true);
  }
  if (!amount || amount < minAllowed) {
    return showToast(`No puedes ofertar menos de ${formatCOP(minAllowed)}`, true);
  }

  const cfg = getAppConfig();
  const reqCommission = Math.round(amount * cfg.commissionRate);
  if (getAvailableBalance() < reqCommission) {
    return showToast(`Saldo insuficiente. Necesitas ${formatCOP(reqCommission)} disponibles para cubrir el 10%.`, true);
  }

  try {
    await setDoc(doc(db, "rides", rideId, "offers", driverProfile.uid), {
      driverId: driverProfile.uid,
      driverName: driverProfile.displayName,
      driverPhone: driverProfile.phone,
      vehicleType: driverProfile.vehicleType,
      vehiclePlate: driverProfile.vehiclePlate,
      vehicleModel: driverProfile.vehicleModel,
      vehicleColor: driverProfile.vehicleColor,
      amount,
      status: "pending",
      createdAt: serverTimestamp()
    });
    showToast("Oferta enviada al pasajero");
  } catch (err) {
    showToast("Error enviando oferta: " + err.message, true);
  }
}

function listenDriverActiveRide() {
  if (unsubActive) unsubActive();
  const q = query(
    collection(db, "rides"),
    where("driverId", "==", driverProfile.uid),
    where("status", "in", ["accepted", "arrived", "in_progress"]),
    limit(1)
  );

  unsubActive = onSnapshot(q, (snap) => {
    const box = document.getElementById("driverActiveRideBox");
    const radar = document.getElementById("driverRadarBox");

    if (snap.empty) {
      hasActiveRide = false;
      box.classList.add("hidden");
      radar.classList.remove("hidden");
      return;
    }

    hasActiveRide = true;
    radar.classList.add("hidden");
    box.classList.remove("hidden");

    const rideDoc = snap.docs[0];
    const ride = rideDoc.data();
    const rideId = rideDoc.id;

    const statusTxt = { accepted: "Aceptado", arrived: "En el punto", in_progress: "En curso" };
    document.getElementById("dRideStatusBadge").textContent = statusTxt[ride.status] || ride.status;

    const cfg = getAppConfig();
    const commission = Math.round(Number(ride.finalPrice) * cfg.commissionRate);

    document.getElementById("dRideDetails").innerHTML = `
      <div><strong>Pasajero:</strong> ${escapeHtml(ride.passengerName)} · <strong>Tel:</strong> ${escapeHtml(ride.passengerPhone)}</div>
      <div><strong>Origen:</strong> ${escapeHtml(ride.origin.address)}</div>
      ${ride.stops?.length ? `<div><strong>Parada:</strong> ${escapeHtml(ride.stops[0].address)}</div>` : ""}
      <div><strong>Destino:</strong> ${escapeHtml(ride.destination.address)}</div>
      <div><strong>Cobrar al pasajero:</strong> <span class="highlight">${formatCOP(ride.finalPrice)}</span></div>
      <small class="muted">Comisión plataforma (${Math.round(cfg.commissionRate * 100)}%): ${formatCOP(commission)} ${ride.commissionFrozen ? "(Saldo congelado)" : ""}</small>
    `;

    const btns = document.getElementById("dRideButtons");
    const prevPin = document.getElementById("dPinInput")?.value || "";
    btns.innerHTML = "";

    if (ride.status === "accepted") {
      const b1 = document.createElement("button");
      b1.className = "btn btn-outline btn-block";
      b1.textContent = "Marcar que llegué al punto";
      b1.onclick = () => updateDoc(doc(db, "rides", rideId), { status: "arrived" });
      btns.appendChild(b1);
    }

    if (ride.status === "accepted" || ride.status === "arrived") {
      const pinLabel = document.createElement("label");
      pinLabel.textContent = "Pide el código de 4 dígitos al pasajero para iniciar:";

      const pinInput = document.createElement("input");
      pinInput.type = "tel";
      pinInput.id = "dPinInput";
      pinInput.inputMode = "numeric";
      pinInput.maxLength = 4;
      pinInput.placeholder = "Código de 4 dígitos (ej: 4829)";
      pinInput.value = prevPin;
      pinInput.style.textAlign = "center";
      pinInput.style.letterSpacing = "6px";
      pinInput.style.fontSize = "1.2rem";
      pinInput.style.fontWeight = "700";

      const bStart = document.createElement("button");
      bStart.className = "btn btn-primary btn-block";
      bStart.textContent = `Iniciar viaje (congela ${formatCOP(commission)})`;
      bStart.onclick = () => startTripAndFreezeBalance(rideId, commission, pinInput.value.trim());

      const bCancel = document.createElement("button");
      bCancel.className = "btn btn-danger btn-block";
      bCancel.textContent = "Cancelar viaje";
      bCancel.onclick = async () => {
        await updateDoc(doc(db, "rides", rideId), { status: "cancelled" });
        showToast("Viaje cancelado");
      };

      btns.appendChild(pinLabel);
      btns.appendChild(pinInput);
      btns.appendChild(bStart);
      btns.appendChild(bCancel);
    }

    if (ride.status === "in_progress") {
      const bFinish = document.createElement("button");
      bFinish.className = "btn btn-primary btn-block";
      bFinish.textContent = "Finalizar viaje y descontar comisión";
      bFinish.onclick = () => completeTripAndCharge(rideId);
      btns.appendChild(bFinish);
    }
  });
}

async function startTripAndFreezeBalance(rideId, commission, enteredPin) {
  if (!/^\d{4}$/.test(enteredPin)) {
    return showToast("Ingresa el código de 4 dígitos que tiene el pasajero", true);
  }

  try {
    await runTransaction(db, async (tx) => {
      const userRef = doc(db, "users", driverProfile.uid);
      const rideRef = doc(db, "rides", rideId);
      const userSnap = await tx.get(userRef);
      const rideSnap = await tx.get(rideRef);

      if (!userSnap.exists() || !rideSnap.exists()) throw new Error("Datos no encontrados");
      const u = userSnap.data();
      const r = rideSnap.data();

      if (r.startPin && r.startPin !== enteredPin) {
        throw new Error("Código incorrecto. Verifica los 4 dígitos con el pasajero.");
      }
      if (r.commissionFrozen) return;

      const available = (Number(u.balance) || 0) - (Number(u.frozenBalance) || 0);
      if (available < commission) {
        throw new Error(`Saldo insuficiente para congelar ${formatCOP(commission)}. Recarga vía Bre-B.`);
      }

      tx.update(userRef, {
        frozenBalance: (Number(u.frozenBalance) || 0) + commission,
        updatedAt: serverTimestamp()
      });
      tx.update(rideRef, {
        status: "in_progress",
        pinVerified: true,
        commissionAmount: commission,
        commissionFrozen: true,
        startedAt: serverTimestamp()
      });
    });
    showToast("Código verificado. Viaje iniciado y comisión congelada");
  } catch (err) {
    showToast(err.message, true);
  }
}

async function completeTripAndCharge(rideId) {
  try {
    await runTransaction(db, async (tx) => {
      const userRef = doc(db, "users", driverProfile.uid);
      const rideRef = doc(db, "rides", rideId);
      const userSnap = await tx.get(userRef);
      const rideSnap = await tx.get(rideRef);

      if (!userSnap.exists() || !rideSnap.exists()) throw new Error("Datos no encontrados");
      const u = userSnap.data();
      const r = rideSnap.data();
      const fee = Number(r.commissionAmount) || 0;

      if (!r.commissionCharged) {
        tx.update(userRef, {
          balance: Math.max(0, (Number(u.balance) || 0) - fee),
          frozenBalance: Math.max(0, (Number(u.frozenBalance) || 0) - fee),
          updatedAt: serverTimestamp()
        });
      }

      tx.update(rideRef, {
        status: "completed",
        commissionFrozen: false,
        commissionCharged: true,
        completedAt: serverTimestamp()
      });
    });
    showToast("Viaje finalizado. ¡Buen trabajo!");
  } catch (err) {
    showToast("Error finalizando viaje: " + err.message, true);
  }
}

async function submitBrebRecharge(e) {
  e.preventDefault();
  const amount = Math.round(Number(document.getElementById("brebAmount").value));
  const ref = document.getElementById("brebRef").value.trim();
  const file = document.getElementById("brebReceipt").files?.[0];

  if (!amount || amount < 5000 || !ref || !file) {
    return showToast("Completa todos los campos y adjunta el pantallazo", true);
  }

  const submitBtn = e.target.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Comprimiendo y enviando...";

  try {
    const receiptBase64 = await compressImageToBase64(file, 850, 0.6);
    await addDoc(collection(db, "recharges"), {
      driverId: driverProfile.uid,
      driverName: driverProfile.displayName,
      driverPhone: driverProfile.phone,
      amount,
      brebReference: ref,
      receiptBase64,
      status: "pending",
      adminNote: "",
      createdAt: serverTimestamp()
    });
    document.getElementById("brebRechargeForm").reset();
    document.getElementById("modalBreb").classList.add("hidden");
    showToast("Comprobante Bre-B enviado. El admin aprobará tu saldo pronto.");
  } catch (err) {
    showToast("Error enviando recarga: " + err.message, true);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Enviar comprobante";
  }
}

function listenMyRecharges() {
  if (unsubRecharges) unsubRecharges();
  const q = query(
    collection(db, "recharges"),
    where("driverId", "==", driverProfile.uid),
    orderBy("createdAt", "desc"),
    limit(10)
  );
  unsubRecharges = onSnapshot(q, (snap) => {
    const list = document.getElementById("dRechargesList");
    list.innerHTML = "";
    if (snap.empty) {
      list.innerHTML = '<p class="muted">Sin recargas registradas.</p>';
      return;
    }
    snap.docs.forEach((d) => {
      const r = d.data();
      const row = document.createElement("div");
      row.className = "summary-box row-between";
      row.innerHTML = `
        <div>
          <strong>${formatCOP(r.amount)}</strong> · Ref: ${escapeHtml(r.brebReference)}
          <div><small class="muted">${formatDate(r.createdAt)}</small></div>
        </div>
        <span class="badge">${escapeHtml(r.status)}</span>
      `;
      list.appendChild(row);
    });
  });
}

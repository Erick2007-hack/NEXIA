import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  runTransaction,
  collection,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  increment
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  createFreeMap,
  getRouteOSRM,
  compressImageFile,
  formatCOP,
  formatDateTime,
  getTimestampMillis,
  formatRating,
  calcDistanceKm,
  cleanPhoneForWA,
  isExpiredDate,
  showToast,
  setButtonLoading,
  escapeHTML,
  RIDE_STATUS_LABELS,
  DEFAULT_CONFIG
} from "./utils.js";

let currentUser = null;
let driverData = null;
let appConfig = DEFAULT_CONFIG;
let proofBase64 = "";
let gpsTimer = null;
let driverCoords = null;
let hasCenteredMapOnce = false;
let latestSearchingRides = [];

let activeRideId = null;
let activeRide = null;
let unsubActiveRide = null;
let unsubChat = null;

const map = createFreeMap("drv-map");
let drvMarker = null;
let rideOriginMarker = null;
let rideDestMarker = null;
let rideRouteLine = null;
let drawnRideRouteId = null;

document.getElementById("btn-logout").addEventListener("click", async () => {
  stopGpsTracking();
  if (currentUser) {
    await updateDoc(doc(db, "users", currentUser.uid), { isOnline: false }).catch(() => {});
  }
  await signOut(auth);
  window.location.href = "index.html";
});

// Pestañas del historial financiero
document.querySelectorAll(".fin-tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".fin-tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.fintab;
    ["transactions", "recharges", "rides"].forEach((sec) => {
      document.getElementById("sec-fin-" + sec).classList.toggle("hidden", sec !== target);
    });
  });
});

document.getElementById("btn-center-drv-map").addEventListener("click", () => {
  if (driverCoords) {
    map.setView([driverCoords.lat, driverCoords.lng], 15);
  } else {
    showToast("Aún no se ha obtenido tu señal GPS.", "info");
  }
});

document.getElementById("chk-show-all-rides").addEventListener("change", renderRadarList);

document.getElementById("btn-save-payments").addEventListener("click", async () => {
  if (!currentUser) return;
  const val = document.getElementById("drv-payment-edit").value.trim() || "Efectivo";
  const btn = document.getElementById("btn-save-payments");
  setButtonLoading(btn, true, "...");
  try {
    await updateDoc(doc(db, "users", currentUser.uid), { paymentMethods: val });
    showToast("Métodos de cobro actualizados.", "success");
  } catch (err) {
    showToast("Error guardando métodos: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

document.getElementById("recharge-proof").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) {
    proofBase64 = "";
    document.getElementById("recharge-preview").classList.add("hidden");
    return;
  }
  try {
    proofBase64 = await compressImageFile(file, 850, 0.68, 350000);
    const img = document.getElementById("recharge-preview");
    img.src = proofBase64;
    img.classList.remove("hidden");
  } catch (err) {
    proofBase64 = "";
    e.target.value = "";
    showToast(err.message, "error");
  }
});

document.getElementById("form-recharge").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!proofBase64) return showToast("Sube la foto del comprobante.", "warning");
  const amount = Number(document.getElementById("recharge-amount").value);
  if (!amount || amount < 1000) return showToast("Monto mínimo $ 1.000 COP.", "warning");

  const btn = document.getElementById("btn-send-recharge");
  setButtonLoading(btn, true, "Enviando...");
  try {
    await addDoc(collection(db, "recharges"), {
      driverId: currentUser.uid,
      driverName: driverData.name || "",
      driverPhone: driverData.phone || "",
      amount,
      proofImage: proofBase64,
      status: "pending",
      reviewNote: "",
      createdAt: serverTimestamp()
    });
    proofBase64 = "";
    document.getElementById("recharge-preview").classList.add("hidden");
    e.target.reset();
    showToast("Comprobante enviado. Será acreditado tras revisión manual.", "success");
  } catch (err) {
    showToast("Error enviando recarga: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

function checkEligibility() {
  const issues = [];
  if (!driverData) return { ok: false, issues: ["Cargando perfil..."] };
  if (driverData.blocked) issues.push("Tu cuenta está bloqueada.");
  if (driverData.kycStatus === "rejected") {
    issues.push(
      "Tu solicitud KYC fue rechazada." +
        (driverData.kycRejectionReason ? ` Motivo: ${driverData.kycRejectionReason}` : "")
    );
  } else if (driverData.kycStatus !== "approved") {
    issues.push("Tu cuenta está pendiente de aprobación manual (plazo máx. 24h).");
  }
  const exp = driverData.expirations || {};
  if (isExpiredDate(exp.licenseExp)) issues.push("Licencia de conducción vencida o sin fecha registrada.");
  if (isExpiredDate(exp.soatExp)) issues.push("SOAT vencido o sin fecha registrada.");
  if (isExpiredDate(exp.techExp)) issues.push("Revisión técnico-mecánica vencida o sin fecha registrada.");
  if (Number(driverData.walletBalance || 0) < 1) {
    issues.push("Saldo insuficiente (mínimo $ 1 COP). Realiza una recarga para ofertar.");
  }
  return { ok: issues.length === 0, issues };
}

function renderDriverHeader() {
  document.getElementById("drv-name-label").textContent = driverData.name || currentUser.email;
  document.getElementById("drv-rating-badge").textContent = formatRating(
    driverData.ratingSum,
    driverData.ratingCount
  );
  document.getElementById("drv-balance").textContent = formatCOP(driverData.walletBalance || 0);

  const payInp = document.getElementById("drv-payment-edit");
  if (document.activeElement !== payInp) {
    payInp.value = driverData.paymentMethods || "Efectivo";
  }

  const exp = driverData.expirations || {};
  document.getElementById("drv-expirations-box").innerHTML = `
    <strong>Vigencias registradas:</strong>
    Licencia: ${escapeHTML(exp.licenseExp || "Pendiente")} ·
    SOAT: ${escapeHTML(exp.soatExp || "Pendiente")} ·
    Tecno: ${escapeHTML(exp.techExp || "Pendiente")}
  `;

  const badge = document.getElementById("drv-kyc-badge");
  if (driverData.kycStatus === "approved") {
    badge.textContent = "Aprobado";
    badge.className = "badge badge-success";
  } else if (driverData.kycStatus === "rejected") {
    badge.textContent = "Rechazado";
    badge.className = "badge badge-danger";
  } else {
    badge.textContent = "Pendiente";
    badge.className = "badge badge-warning";
  }

  const elig = checkEligibility();
  const banner = document.getElementById("drv-alert-banner");
  if (!elig.ok) {
    banner.classList.remove("hidden");
    banner.classList.toggle("danger", driverData.kycStatus === "rejected" || !!driverData.blocked);
    banner.innerHTML = `<strong>Atención:</strong><ul style="margin-left:18px;margin-top:4px;font-size:0.84rem;">${elig.issues
      .map((i) => `<li>${escapeHTML(i)}</li>`)
      .join("")}</ul>`;
    if (driverData.isOnline) {
      updateDoc(doc(db, "users", currentUser.uid), { isOnline: false }).catch(() => {});
    }
  } else {
    banner.classList.add("hidden");
  }

  const btnOnline = document.getElementById("btn-toggle-online");
  btnOnline.textContent = driverData.isOnline ? "En Línea (Conectado)" : "Desconectado";
  btnOnline.className = driverData.isOnline ? "btn btn-success btn-sm" : "btn btn-secondary btn-sm";
}

function updateCommissionText() {
  const pct = Number(appConfig.commissionPct ?? 8);
  const radius = Number(appConfig.maxSearchRadiusKm ?? 15);
  document.getElementById("drv-commission-title").textContent = `Billetera Prepago (Comisión ${pct}%)`;
  document.getElementById("drv-commission-hint").textContent =
    `Requiere saldo mínimo de $ 1 COP para ofertar. Al finalizar cada viaje se descuenta automáticamente el ${pct}%.`;
  document.getElementById("radar-radius-label").textContent = `Radio: ${radius} km`;
  document.getElementById("recharge-instructions").textContent =
    appConfig.rechargeMethodsText || DEFAULT_CONFIG.rechargeMethodsText;
}

document.getElementById("btn-toggle-online").addEventListener("click", async () => {
  if (!driverData) return;
  const nextState = !driverData.isOnline;
  if (nextState) {
    const elig = checkEligibility();
    if (!elig.ok) {
      return showToast(elig.issues[0], "warning");
    }
  }
  await updateDoc(doc(db, "users", currentUser.uid), { isOnline: nextState });
  if (nextState) {
    startGpsTracking();
  } else if (!activeRideId) {
    stopGpsTracking();
  }
});

function startGpsTracking() {
  if (gpsTimer) return;
  if (!navigator.geolocation) return;

  const pushPos = () => {
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        driverCoords = { lat, lng };

        if (!drvMarker) {
          drvMarker = L.circleMarker([lat, lng], {
            radius: 9,
            color: "#2563EB",
            fillOpacity: 0.9
          })
            .addTo(map)
            .bindPopup("Mi ubicación");
        } else {
          drvMarker.setLatLng([lat, lng]);
        }

        if (!hasCenteredMapOnce) {
          map.setView([lat, lng], 15);
          hasCenteredMapOnce = true;
        }

        if (driverData?.isOnline) {
          await updateDoc(doc(db, "users", currentUser.uid), {
            location: { lat, lng, updatedAt: Date.now() }
          }).catch(() => {});
        }

        if (activeRideId && activeRide && ["accepted", "arrived", "in_progress"].includes(activeRide.status)) {
          await updateDoc(doc(db, "rides", activeRideId), {
            driverLocation: { lat, lng, updatedAt: Date.now() }
          }).catch(() => {});
        }

        renderRadarList();
      },
      () => {},
      { enableHighAccuracy: true }
    );
  };

  pushPos();
  gpsTimer = setInterval(pushPos, 5000);
}

function stopGpsTracking() {
  if (gpsTimer) clearInterval(gpsTimer);
  gpsTimer = null;
}

function clearRideMapLayers() {
  if (rideOriginMarker) { map.removeLayer(rideOriginMarker); rideOriginMarker = null; }
  if (rideDestMarker) { map.removeLayer(rideDestMarker); rideDestMarker = null; }
  if (rideRouteLine) { map.removeLayer(rideRouteLine); rideRouteLine = null; }
  drawnRideRouteId = null;
}

async function drawAssignedRideMap(ride, rideId) {
  if (!ride?.origin || !ride?.dest || drawnRideRouteId === rideId) return;
  drawnRideRouteId = rideId;
  if (rideOriginMarker) map.removeLayer(rideOriginMarker);
  if (rideDestMarker) map.removeLayer(rideDestMarker);
  if (rideRouteLine) map.removeLayer(rideRouteLine);

  rideOriginMarker = L.marker([ride.origin.lat, ride.origin.lng]).addTo(map).bindPopup("Origen Pasajero");
  rideDestMarker = L.marker([ride.dest.lat, ride.dest.lng]).addTo(map).bindPopup("Destino Pasajero");

  const info = await getRouteOSRM(ride.origin, ride.dest);
  if (activeRideId === rideId) {
    rideRouteLine = L.polyline(info.coords, { color: "#0F766E", weight: 5 }).addTo(map);
    map.fitBounds(rideRouteLine.getBounds(), { padding: [30, 30] });
  }
}

function renderRadarList() {
  const list = document.getElementById("radar-list");
  if (!list || !driverData) return;

  list.innerHTML = "";
  const elig = checkEligibility();
  const showAll = document.getElementById("chk-show-all-rides").checked;
  const maxRadius = Number(appConfig.maxSearchRadiusKm ?? 15);
  const myCat = driverData.vehicle?.category || "moto";

  const filtered = [];
  latestSearchingRides.forEach((r) => {
    if (r.category !== myCat) return;
    let distToPickup = null;
    if (driverCoords && r.origin?.lat && r.origin?.lng) {
      distToPickup = calcDistanceKm(driverCoords.lat, driverCoords.lng, r.origin.lat, r.origin.lng);
      if (!showAll && maxRadius > 0 && distToPickup > maxRadius) {
        return;
      }
    }
    filtered.push({ ...r, distToPickup });
  });

  filtered.sort((a, b) => {
    if (a.distToPickup !== null && b.distToPickup !== null) {
      return a.distToPickup - b.distToPickup;
    }
    return getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt);
  });

  if (!filtered.length) {
    list.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay solicitudes activas para tu categoría en este radio.</p>`;
    return;
  }

  filtered.forEach((r) => {
    const paxRating = formatRating(r.passengerRatingSum, r.passengerRatingCount);
    const distBadge =
      r.distToPickup !== null
        ? `<span class="badge badge-neutral">A ${r.distToPickup} km de ti</span>`
        : "";
    const card = document.createElement("div");
    card.style.cssText =
      "border:1px solid var(--border);border-radius:12px;padding:11px;margin-bottom:10px;background:#FAFBFD;";
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
        <div style="font-weight:700;font-size:0.9rem;">
          ${escapeHTML(r.passengerName || "Pasajero")}
          <span class="rating-pill">${escapeHTML(paxRating)}</span>
        </div>
        <div style="font-weight:800;color:var(--primary);">${formatCOP(r.offeredPrice)}</div>
      </div>
      <div style="font-size:0.8rem;color:var(--text-muted);margin:5px 0;">
        ${escapeHTML(r.origin?.label || "")} ➔ ${escapeHTML(r.dest?.label || "")} (${r.distanceKm} km) ${distBadge}
      </div>
      ${r.notes ? `<div style="font-size:0.78rem;margin-bottom:6px;color:var(--text-main);">Nota: ${escapeHTML(r.notes)}</div>` : ""}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center;">
        <button class="btn btn-success btn-sm btn-accept-direct" type="button">Aceptar ${formatCOP(r.offeredPrice)}</button>
        <input type="number" class="counter-input" value="${Number(r.offeredPrice) + 1000}" step="500" style="width:120px;padding:6px 8px;" />
        <button class="btn btn-primary btn-sm btn-counter" type="button">Contraofertar</button>
      </div>
    `;

    const btnDirect = card.querySelector(".btn-accept-direct");
    const btnCounter = card.querySelector(".btn-counter");
    const inpCounter = card.querySelector(".counter-input");

    if (!elig.ok || !driverData.isOnline) {
      btnDirect.disabled = true;
      btnCounter.disabled = true;
    }

    btnDirect.addEventListener("click", () => sendOffer(r.id, Number(r.offeredPrice), btnDirect));
    btnCounter.addEventListener("click", () => {
      const val = Number(inpCounter.value);
      if (!val || val < Number(r.minAllowedFare || 0)) {
        return showToast(`No puedes ofertar por debajo del mínimo (${formatCOP(r.minAllowedFare || 0)}).`, "warning");
      }
      sendOffer(r.id, val, btnCounter);
    });

    list.appendChild(card);
  });
}

function listenRadar() {
  const q = query(collection(db, "rides"), where("status", "==", "searching"));
  onSnapshot(q, (snap) => {
    const arr = [];
    snap.forEach((d) => arr.push({ id: d.id, ...d.data() }));
    latestSearchingRides = arr;
    renderRadarList();
  });
}

async function sendOffer(rideId, price, btn) {
  const elig = checkEligibility();
  if (!elig.ok) return showToast(elig.issues[0], "warning");
  if (!driverData.isOnline) return showToast("Conéctate (En Línea) para enviar ofertas.", "warning");
  if (activeRideId) return showToast("Ya tienes un viaje asignado.", "warning");

  setButtonLoading(btn, true, "Enviando...");
  try {
    // ID fijo = currentUser.uid para evitar ofertas duplicadas del mismo conductor
    await setDoc(doc(db, "rides", rideId, "offers", currentUser.uid), {
      driverId: currentUser.uid,
      driverName: driverData.name || "Conductor",
      driverPhone: driverData.phone || "",
      driverRatingSum: Number(driverData.ratingSum || 0),
      driverRatingCount: Number(driverData.ratingCount || 0),
      vehiclePlate: driverData.vehicle?.plate || "",
      vehicleModel: driverData.vehicle?.model || "",
      vehicleColor: driverData.vehicle?.color || "",
      paymentMethods: driverData.paymentMethods || "Efectivo",
      price: Number(price),
      etaMin: 5,
      createdAt: serverTimestamp()
    });
    showToast("¡Oferta enviada al pasajero!", "success");
  } catch (err) {
    showToast("Error enviando oferta: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
}

function listenAssignedAndHistoryRides(uid) {
  const q = query(collection(db, "rides"), where("driverId", "==", uid));
  onSnapshot(q, (snap) => {
    let found = null;
    const history = [];
    let completedCount = 0;

    snap.forEach((d) => {
      const r = d.data();
      history.push({ id: d.id, ...r });
      if (r.status === "completed") completedCount++;
      if (
        ["accepted", "arrived", "in_progress"].includes(r.status) ||
        (r.status === "completed" && !r.driverRated)
      ) {
        found = { id: d.id, data: r };
      }
    });

    history.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
    document.getElementById("drv-stat-trips").textContent = String(completedCount);
    renderDriverRidesHistory(history);

    if (found) {
      if (activeRideId !== found.id) {
        attachActiveRide(found.id);
      }
    } else {
      if (unsubActiveRide) { unsubActiveRide(); unsubActiveRide = null; }
      if (unsubChat) { unsubChat(); unsubChat = null; }
      activeRideId = null;
      activeRide = null;
      clearRideMapLayers();
      document.getElementById("drv-pin-input").value = "";
      document.getElementById("drv-cancel-reason").value = "";
      document.getElementById("drv-active-ride-card").classList.add("hidden");
      document.getElementById("drv-radar-card").classList.remove("hidden");
    }
  });
}

function attachActiveRide(rideId) {
  if (unsubActiveRide) unsubActiveRide();
  if (unsubChat) unsubChat();
  activeRideId = rideId;
  document.getElementById("drv-active-ride-card").classList.remove("hidden");
  document.getElementById("drv-radar-card").classList.add("hidden");
  startGpsTracking();

  unsubActiveRide = onSnapshot(doc(db, "rides", rideId), (snap) => {
    if (!snap.exists()) return;
    activeRide = snap.data();
    drawAssignedRideMap(activeRide, rideId);
    renderDriverRide(activeRide);
  });

  unsubChat = onSnapshot(
    query(collection(db, "rides", rideId, "messages"), orderBy("createdAt", "asc")),
    (snap) => {
      const box = document.getElementById("drv-chat-messages");
      box.innerHTML = "";
      snap.forEach((mDoc) => {
        const m = mDoc.data();
        const div = document.createElement("div");
        div.className = "chat-msg " + (m.senderId === currentUser.uid ? "mine" : "theirs");
        div.textContent = m.text;
        box.appendChild(div);
      });
      box.scrollTop = box.scrollHeight;
    }
  );
}

function renderDriverRide(ride) {
  const statusEl = document.getElementById("drv-ride-status");
  statusEl.textContent = RIDE_STATUS_LABELS[ride.status] || ride.status;

  document.getElementById("drv-ride-details").innerHTML = `
    <strong>Pasajero:</strong> ${escapeHTML(ride.passengerName || "Pasajero")}
    <span class="rating-pill">${escapeHTML(formatRating(ride.passengerRatingSum, ride.passengerRatingCount))}</span><br/>
    <strong>Ruta:</strong> ${escapeHTML(ride.origin?.label || "")} ➔ ${escapeHTML(ride.dest?.label || "")} (${ride.distanceKm} km)<br/>
    <strong>Valor acordado:</strong> <span style="color:var(--primary);font-weight:800;">${formatCOP(ride.agreedPrice)}</span>
  `;

  const waPhone = cleanPhoneForWA(ride.passengerPhone);
  const telPhone = String(ride.passengerPhone || "").replace(/\D/g, "");
  const waBtn = document.getElementById("drv-btn-wa");
  const callBtn = document.getElementById("drv-btn-call");
  waBtn.classList.toggle("hidden", !waPhone);
  callBtn.classList.toggle("hidden", !telPhone);
  if (waPhone) {
    waBtn.href = `https://wa.me/${waPhone}?text=${encodeURIComponent("Hola, soy tu conductor en NEXIA.")}`;
  }
  if (telPhone) {
    callBtn.href = `tel:${telPhone}`;
  }

  const isCompleted = ride.status === "completed";
  document.getElementById("pax-contact-box").classList.toggle("hidden", isCompleted);
  document.getElementById("drv-chat-wrap").classList.toggle("hidden", isCompleted);
  document.getElementById("drv-cancel-box").classList.toggle("hidden", isCompleted);

  document.getElementById("drv-step-arrived").classList.toggle("hidden", ride.status !== "accepted");
  document.getElementById("drv-step-start-pin").classList.toggle("hidden", ride.status !== "arrived");
  document.getElementById("drv-step-complete").classList.toggle("hidden", ride.status !== "in_progress");
  document.getElementById("drv-rating-card").classList.toggle("hidden", !(isCompleted && !ride.driverRated));
}

document.getElementById("btn-mark-arrived").addEventListener("click", async () => {
  if (!activeRideId) return;
  const btn = document.getElementById("btn-mark-arrived");
  setButtonLoading(btn, true, "Notificando...");
  try {
    await updateDoc(doc(db, "rides", activeRideId), { status: "arrived" });
    showToast("Pasajero notificado de tu llegada.", "success");
  } catch (err) {
    showToast("Error: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

document.getElementById("btn-verify-pin").addEventListener("click", async () => {
  if (!activeRideId || !activeRide) return;
  const entered = document.getElementById("drv-pin-input").value.trim();
  if (entered !== String(activeRide.pinCode)) {
    return showToast("Código PIN incorrecto. Pídele los 4 dígitos al pasajero.", "error");
  }
  const btn = document.getElementById("btn-verify-pin");
  setButtonLoading(btn, true, "Iniciando...");
  try {
    await updateDoc(doc(db, "rides", activeRideId), {
      status: "in_progress",
      startedAt: serverTimestamp()
    });
    document.getElementById("drv-pin-input").value = "";
    showToast("PIN validado. ¡Viaje en curso!", "success");
  } catch (err) {
    showToast("Error al iniciar: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

document.getElementById("btn-complete-ride").addEventListener("click", async () => {
  if (!activeRideId || !activeRide) return;
  const pct = Number(appConfig.commissionPct ?? 8);
  const btn = document.getElementById("btn-complete-ride");
  setButtonLoading(btn, true, "Finalizando...");

  try {
    let deducted = 0;
    await runTransaction(db, async (tx) => {
      const rideRef = doc(db, "rides", activeRideId);
      const drvRef = doc(db, "users", currentUser.uid);
      const txRef = doc(collection(db, "users", currentUser.uid, "walletTransactions"));

      const rideSnap = await tx.get(rideRef);
      const drvSnap = await tx.get(drvRef);
      if (!rideSnap.exists() || !drvSnap.exists()) throw new Error("Datos no encontrados.");

      const r = rideSnap.data();
      const d = drvSnap.data();
      if (r.driverId !== currentUser.uid) throw new Error("No autorizado.");
      if (r.status !== "in_progress") throw new Error("El viaje no está en curso.");

      const agreed = Number(r.agreedPrice || 0);
      deducted = Math.round((agreed * pct) / 100);
      const newBalance = Number(d.walletBalance || 0) - deducted;

      tx.update(rideRef, {
        status: "completed",
        commissionPct: pct,
        commissionDeducted: deducted,
        completedAt: serverTimestamp()
      });

      tx.update(drvRef, {
        walletBalance: newBalance
      });

      tx.set(txRef, {
        type: "commission",
        amount: -deducted,
        balanceAfter: newBalance,
        description: `Comisión (${pct}%) viaje de ${formatCOP(agreed)}`,
        rideId: activeRideId,
        rechargeId: null,
        createdBy: currentUser.uid,
        createdAt: serverTimestamp()
      });
    });

    showToast(`Viaje completado. Comisión deducida: ${formatCOP(deducted)}`, "success");
  } catch (err) {
    showToast("Error al finalizar viaje: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

document.getElementById("btn-drv-cancel-ride").addEventListener("click", async () => {
  if (!activeRideId || !activeRide) return;
  const reason = document.getElementById("drv-cancel-reason").value.trim();
  if (!reason) {
    return showToast("Debes indicar el motivo para cancelar el viaje.", "warning");
  }
  const btn = document.getElementById("btn-drv-cancel-ride");
  setButtonLoading(btn, true, "Cancelando...");
  try {
    await updateDoc(doc(db, "rides", activeRideId), {
      status: "cancelled_pending_review",
      cancelReason: reason,
      cancelledBy: "driver",
      cancelledAt: serverTimestamp()
    });
    await addDoc(collection(db, "cancellations"), {
      rideId: activeRideId,
      userId: currentUser.uid,
      userName: driverData.name || "Conductor",
      role: "driver",
      reason,
      agreedPrice: Number(activeRide.agreedPrice || 0),
      passengerId: activeRide.passengerId || null,
      driverId: currentUser.uid,
      refundAmount: 0,
      status: "pending",
      adminNote: "",
      createdAt: serverTimestamp()
    });
    showToast("Cancelación enviada a revisión de soporte.", "warning");
  } catch (err) {
    showToast("Error al cancelar: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

document.getElementById("btn-drv-submit-rating").addEventListener("click", async () => {
  if (!activeRideId || !activeRide) return;
  const stars = Number(document.getElementById("drv-rating-stars").value);
  const btn = document.getElementById("btn-drv-submit-rating");
  setButtonLoading(btn, true, "Enviando...");
  try {
    if (activeRide.passengerId) {
      await updateDoc(doc(db, "users", activeRide.passengerId), {
        ratingSum: increment(stars),
        ratingCount: increment(1)
      });
    }
    await updateDoc(doc(db, "rides", activeRideId), {
      driverRated: true
    });
    showToast("¡Calificación enviada!", "success");
  } catch (err) {
    showToast("Error al calificar: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

async function sendDrvMsg(text) {
  if (!activeRideId || !text.trim()) return;
  await addDoc(collection(db, "rides", activeRideId, "messages"), {
    senderId: currentUser.uid,
    senderRole: "driver",
    text: text.trim(),
    createdAt: serverTimestamp()
  });
}

document.getElementById("drv-form-chat").addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = document.getElementById("drv-chat-input");
  const txt = inp.value.trim();
  if (!txt) return;
  inp.value = "";
  await sendDrvMsg(txt);
});

document.querySelectorAll(".drv-quick-msg").forEach((btn) => {
  btn.addEventListener("click", () => sendDrvMsg(btn.dataset.msg));
});

// Historial financiero y recargas del conductor
function listenFinancialHistory(uid) {
  const qTx = query(collection(db, "users", uid, "walletTransactions"), orderBy("createdAt", "desc"));
  onSnapshot(qTx, (snap) => {
    const box = document.getElementById("drv-tx-list");
    let totalRecharged = 0;
    let totalComm = 0;
    box.innerHTML = "";

    if (snap.empty) {
      box.innerHTML = `<p style="font-size:0.82rem;color:var(--text-muted);">Aún no tienes movimientos financieros.</p>`;
    } else {
      const rows = [];
      snap.forEach((d) => {
        const tx = d.data();
        const amt = Number(tx.amount || 0);
        if (tx.type === "recharge" && amt > 0) totalRecharged += amt;
        if (tx.type === "commission" && amt < 0) totalComm += Math.abs(amt);
        rows.push(tx);
      });

      const table = document.createElement("div");
      table.className = "table-wrap";
      table.innerHTML = `
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Detalle</th>
              <th>Monto</th>
              <th>Saldo</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .slice(0, 30)
              .map((tx) => {
                const amt = Number(tx.amount || 0);
                const cls = amt >= 0 ? "tx-amount-pos" : "tx-amount-neg";
                const prefix = amt >= 0 ? "+" : "";
                return `
                  <tr>
                    <td>${escapeHTML(formatDateTime(tx.createdAt))}</td>
                    <td>${escapeHTML(tx.description || tx.type)}</td>
                    <td class="${cls}">${prefix}${formatCOP(amt)}</td>
                    <td>${tx.balanceAfter !== undefined ? formatCOP(tx.balanceAfter) : "—"}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      `;
      box.appendChild(table);
    }

    document.getElementById("drv-stat-recharged").textContent = formatCOP(totalRecharged);
    document.getElementById("drv-stat-commissions").textContent = formatCOP(totalComm);
  });

  const qRec = query(collection(db, "recharges"), where("driverId", "==", uid));
  onSnapshot(qRec, (snap) => {
    const box = document.getElementById("drv-recharges-list");
    const recs = [];
    snap.forEach((d) => recs.push({ id: d.id, ...d.data() }));
    recs.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));

    box.innerHTML = "";
    if (!recs.length) {
      box.innerHTML = `<p style="font-size:0.82rem;color:var(--text-muted);">No has enviado comprobantes de recarga.</p>`;
      return;
    }

    recs.slice(0, 20).forEach((r) => {
      const badgeCls =
        r.status === "approved" ? "badge-success" : r.status === "rejected" ? "badge-danger" : "badge-warning";
      const label =
        r.status === "approved" ? "Aprobada" : r.status === "rejected" ? "Rechazada" : "Pendiente";
      const div = document.createElement("div");
      div.style.cssText = "padding:8px 0;border-bottom:1px solid #F1F5F9;font-size:0.82rem;";
      div.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${formatCOP(r.amount)}</strong>
          <span class="badge ${badgeCls}">${label}</span>
        </div>
        <div style="color:var(--text-muted);font-size:0.75rem;">${escapeHTML(formatDateTime(r.createdAt))}</div>
        ${r.reviewNote ? `<div style="color:var(--danger);font-size:0.76rem;">Nota: ${escapeHTML(r.reviewNote)}</div>` : ""}
      `;
      box.appendChild(div);
    });
  });
}

function renderDriverRidesHistory(items) {
  const box = document.getElementById("drv-rides-history");
  box.innerHTML = "";
  if (!items.length) {
    box.innerHTML = `<p style="font-size:0.82rem;color:var(--text-muted);">Aún no tienes viajes registrados.</p>`;
    return;
  }
  items.slice(0, 20).forEach((r) => {
    const label = RIDE_STATUS_LABELS[r.status] || r.status;
    const badgeCls =
      r.status === "completed" ? "badge-success" : r.status.startsWith("cancelled") ? "badge-danger" : "badge-info";
    const div = document.createElement("div");
    div.style.cssText = "padding:8px 0;border-bottom:1px solid #F1F5F9;font-size:0.82rem;";
    div.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>${formatCOP(r.agreedPrice || r.offeredPrice)} ${r.commissionDeducted ? `(Comisión: ${formatCOP(r.commissionDeducted)})` : ""}</strong>
        <span class="badge ${badgeCls}">${escapeHTML(label)}</span>
      </div>
      <div style="color:var(--text-muted);">${escapeHTML(r.origin?.label || "")} ➔ ${escapeHTML(r.dest?.label || "")}</div>
      <div style="color:var(--text-muted);font-size:0.74rem;">${escapeHTML(formatDateTime(r.createdAt))} · Pasajero: ${escapeHTML(r.passengerName || "")}</div>
    `;
    box.appendChild(div);
  });
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "index.html";
    return;
  }
  currentUser = user;

  const uSnap = await getDoc(doc(db, "users", user.uid));
  if (!uSnap.exists()) {
    await signOut(auth);
    window.location.href = "index.html";
    return;
  }
  const initialData = uSnap.data();
  if (initialData.blocked) {
    await signOut(auth);
    window.location.href = "index.html";
    return;
  }
  if (initialData.role === "superadmin" || initialData.role === "support") {
    window.location.href = "admin.html";
    return;
  }
  if (initialData.role !== "driver") {
    window.location.href = "passenger.html";
    return;
  }

  onSnapshot(doc(db, "config", "global"), (cfgSnap) => {
    if (cfgSnap.exists()) {
      appConfig = { ...DEFAULT_CONFIG, ...cfgSnap.data() };
    }
    updateCommissionText();
    renderRadarList();
  });

  onSnapshot(doc(db, "users", user.uid), async (snap) => {
    if (!snap.exists()) return;
    driverData = snap.data();
    if (driverData.blocked) {
      stopGpsTracking();
      await signOut(auth);
      window.location.href = "index.html";
      return;
    }
    renderDriverHeader();
    renderRadarList();
    if (driverData.isOnline && !gpsTimer) {
      startGpsTracking();
    }
  });

  listenRadar();
  listenAssignedAndHistoryRides(user.uid);
  listenFinancialHistory(user.uid);
});

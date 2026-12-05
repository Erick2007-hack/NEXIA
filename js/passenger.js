import { db } from "./firebase-config.js";
import {
  collection,
  doc,
  addDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { showToast, formatCOP, escapeHtml } from "./utils.js";
import { calculateTripQuote } from "./pricing.js";
import {
  initMap,
  searchAddress,
  enableMapPickMode,
  setPoint,
  clearStopPoint,
  resetMapSelection,
  getMapState
} from "./maps.js";

let userProfile = null;
let selectedVehicle = "carro";
let currentRouteMetrics = null;
let currentQuote = null;
let activeRideId = null;
let unsubRide = null;
let unsubOffers = null;
let initialized = false;

export function initPassengerUI(profile) {
  userProfile = profile;
  initMap(handleRouteUpdated);

  if (!initialized) {
    bindPassengerEvents();
    initialized = true;
  }
  listenMyActiveRide();
}

export function cleanupPassengerUI() {
  if (unsubRide) {
    unsubRide();
    unsubRide = null;
  }
  if (unsubOffers) {
    unsubOffers();
    unsubOffers = null;
  }
  activeRideId = null;
}

function bindPassengerEvents() {
  document.querySelectorAll(".pill[data-vtype]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".pill[data-vtype]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedVehicle = btn.dataset.vtype;
      refreshQuoteUI();
    });
  });

  bindAutocomplete("inputOrigin", "resultsOrigin", "origin");
  bindAutocomplete("inputStop", "resultsStop", "stop");
  bindAutocomplete("inputDest", "resultsDest", "dest");

  document.getElementById("btnPickOriginMap").addEventListener("click", () => enableMapPickMode("origin"));
  document.getElementById("btnPickStopMap").addEventListener("click", () => enableMapPickMode("stop"));
  document.getElementById("btnPickDestMap").addEventListener("click", () => enableMapPickMode("dest"));

  document.getElementById("btnAddStop").addEventListener("click", () => {
    document.getElementById("stopWrapper").classList.remove("hidden");
    document.getElementById("btnAddStop").classList.add("hidden");
  });

  document.getElementById("btnRemoveStop").addEventListener("click", () => {
    document.getElementById("stopWrapper").classList.add("hidden");
    document.getElementById("btnAddStop").classList.remove("hidden");
    document.getElementById("inputStop").value = "";
    clearStopPoint();
  });

  document.getElementById("inputPassengerOffer").addEventListener("input", validateOfferInput);
  document.getElementById("btnCreateRide").addEventListener("click", createRideRequest);
  document.getElementById("btnPassengerCancelRide").addEventListener("click", cancelCurrentRide);
}

function bindAutocomplete(inputId, listId, pointType) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  let timer = null;

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const val = input.value.trim();
    if (val.length < 3) {
      list.classList.add("hidden");
      return;
    }
    timer = setTimeout(async () => {
      const results = await searchAddress(val);
      list.innerHTML = "";
      if (!results.length) {
        list.classList.add("hidden");
        return;
      }
      results.forEach((item) => {
        const div = document.createElement("div");
        div.className = "autocomplete-item";
        div.textContent = item.address;
        div.addEventListener("click", () => {
          input.value = item.address;
          list.classList.add("hidden");
          setPoint(pointType, item);
        });
        list.appendChild(div);
      });
      list.classList.remove("hidden");
    }, 450);
  });
}

function handleRouteUpdated(metrics) {
  currentRouteMetrics = metrics;
  refreshQuoteUI();
}

function refreshQuoteUI() {
  const summaryBox = document.getElementById("routeSummary");
  const offerInput = document.getElementById("inputPassengerOffer");
  const constraintMsg = document.getElementById("offerConstraintMsg");

  if (!currentRouteMetrics) {
    currentQuote = null;
    summaryBox.classList.add("hidden");
    document.getElementById("btnCreateRide").disabled = true;
    constraintMsg.textContent = "";
    return;
  }

  currentQuote = calculateTripQuote(
    selectedVehicle,
    currentRouteMetrics.distanceKm,
    currentRouteMetrics.stopsCount
  );

  document.getElementById("txtDistance").textContent = `${currentRouteMetrics.distanceKm} km`;
  document.getElementById("txtDuration").textContent = `${currentRouteMetrics.durationMin} min`;
  document.getElementById("txtSuggestedPrice").textContent = formatCOP(currentQuote.suggestedPrice);
  summaryBox.classList.remove("hidden");

  offerInput.value = currentQuote.suggestedPrice;
  offerInput.min = currentQuote.minAllowedPrice;
  constraintMsg.textContent = `Oferta mínima permitida: ${formatCOP(currentQuote.minAllowedPrice)}`;
  validateOfferInput();
}

function validateOfferInput() {
  const btn = document.getElementById("btnCreateRide");
  const constraintMsg = document.getElementById("offerConstraintMsg");
  const val = Number(document.getElementById("inputPassengerOffer").value);

  if (!currentQuote) {
    btn.disabled = true;
    return;
  }

  if (!val || val < currentQuote.minAllowedPrice) {
    btn.disabled = true;
    constraintMsg.style.color = "#ef4444";
    constraintMsg.textContent = `Bloqueado: la oferta mínima para este viaje es ${formatCOP(currentQuote.minAllowedPrice)}`;
  } else {
    btn.disabled = false;
    constraintMsg.style.color = "#94a3b8";
    constraintMsg.textContent = `Oferta mínima permitida: ${formatCOP(currentQuote.minAllowedPrice)}`;
  }
}

async function createRideRequest() {
  if (!userProfile || !currentQuote || !currentRouteMetrics) return;
  const offer = Math.round(Number(document.getElementById("inputPassengerOffer").value));
  if (offer < currentQuote.minAllowedPrice) {
    return showToast(`La oferta no puede ser menor a ${formatCOP(currentQuote.minAllowedPrice)}`, true);
  }

  const pts = getMapState();
  if (!pts.origin || !pts.dest) return showToast("Falta origen o destino", true);

  const btn = document.getElementById("btnCreateRide");
  btn.disabled = true;

  try {
    await addDoc(collection(db, "rides"), {
      passengerId: userProfile.uid,
      passengerName: userProfile.displayName,
      passengerPhone: userProfile.phone,
      vehicleType: selectedVehicle,
      origin: pts.origin,
      destination: pts.dest,
      stops: pts.stop ? [pts.stop] : [],
      distanceKm: currentRouteMetrics.distanceKm,
      durationMin: currentRouteMetrics.durationMin,
      suggestedPrice: currentQuote.suggestedPrice,
      minAllowedPrice: currentQuote.minAllowedPrice,
      passengerOffer: offer,
      finalPrice: offer,
      commissionAmount: 0,
      commissionFrozen: false,
      commissionCharged: false,
      driverId: null,
      status: "searching",
      createdAt: serverTimestamp()
    });
    showToast("Solicitud publicada. Esperando conductores...");
  } catch (err) {
    showToast("Error creando viaje: " + err.message, true);
    btn.disabled = false;
  }
}

function resetPassengerForm() {
  document.getElementById("inputOrigin").value = "";
  document.getElementById("inputStop").value = "";
  document.getElementById("inputDest").value = "";
  document.getElementById("inputPassengerOffer").value = "";
  document.getElementById("stopWrapper").classList.add("hidden");
  document.getElementById("btnAddStop").classList.remove("hidden");
  resetMapSelection();
}

function listenMyActiveRide() {
  if (unsubRide) unsubRide();
  const q = query(
    collection(db, "rides"),
    where("passengerId", "==", userProfile.uid),
    orderBy("createdAt", "desc"),
    limit(1)
  );

  unsubRide = onSnapshot(q, (snap) => {
    const reqBox = document.getElementById("passengerRequestBox");
    const activeBox = document.getElementById("passengerActiveRideBox");

    if (snap.empty) {
      activeRideId = null;
      reqBox.classList.remove("hidden");
      activeBox.classList.add("hidden");
      return;
    }

    const docSnap = snap.docs[0];
    const ride = docSnap.data();

    if (["completed", "cancelled"].includes(ride.status)) {
      if (activeRideId) {
        resetPassengerForm();
        if (ride.status === "completed") showToast("¡Viaje finalizado! Gracias por viajar con Nexia.");
      }
      activeRideId = null;
      if (unsubOffers) {
        unsubOffers();
        unsubOffers = null;
      }
      reqBox.classList.remove("hidden");
      activeBox.classList.add("hidden");
      return;
    }

    activeRideId = docSnap.id;
    reqBox.classList.add("hidden");
    activeBox.classList.remove("hidden");

    const statusLabels = {
      searching: "Buscando conductor",
      accepted: "Conductor en camino",
      arrived: "Conductor en el punto",
      in_progress: "Viaje en curso"
    };
    document.getElementById("pRideStatusBadge").textContent = statusLabels[ride.status] || ride.status;
    document.getElementById("pRideRouteInfo").textContent =
      `${ride.origin.address} → ${ride.destination.address} (${ride.distanceKm} km · ${ride.vehicleType.toUpperCase()})`;
    document.getElementById("pRideCurrentOffer").textContent = formatCOP(ride.passengerOffer);

    const driverBox = document.getElementById("pDriverAssignedBox");
    const offersContainer = document.getElementById("pOffersContainer");
    const cancelBtn = document.getElementById("btnPassengerCancelRide");
    const pinBox = document.getElementById("pPinBox");

    if (ride.status === "searching") {
      driverBox.classList.add("hidden");
      offersContainer.classList.remove("hidden");
      cancelBtn.classList.remove("hidden");
      listenOffers(activeRideId);
    } else {
      if (unsubOffers) {
        unsubOffers();
        unsubOffers = null;
      }
      offersContainer.classList.add("hidden");
      driverBox.classList.remove("hidden");
      document.getElementById("pDriverName").textContent = ride.driverName || "Conductor";
      document.getElementById("pDriverVehicle").textContent = ride.driverVehicle || "";
      document.getElementById("pDriverPhone").textContent = ride.driverPhone || "";
      document.getElementById("pFinalPrice").textContent = formatCOP(ride.finalPrice);
      document.getElementById("pRidePin").textContent = ride.startPin || "----";
      pinBox.classList.toggle("hidden", ride.status === "in_progress");
      cancelBtn.classList.toggle("hidden", ride.status === "in_progress");
    }
  });
}

function listenOffers(rideId) {
  if (unsubOffers) unsubOffers();
  unsubOffers = onSnapshot(collection(db, "rides", rideId, "offers"), (snap) => {
    const list = document.getElementById("pOffersList");
    list.innerHTML = "";
    const pendingOffers = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((o) => o.status === "pending")
      .sort((a, b) => a.amount - b.amount);

    if (!pendingOffers.length) {
      list.innerHTML = '<p class="muted">Esperando ofertas de conductores cercanos...</p>';
      return;
    }

    pendingOffers.forEach((offer) => {
      const card = document.createElement("div");
      card.className = "offer-card";
      card.innerHTML = `
        <div class="row-between">
          <strong>${escapeHtml(offer.driverName)}</strong>
          <strong class="highlight">${formatCOP(offer.amount)}</strong>
        </div>
        <small class="muted">${escapeHtml(offer.vehicleModel)} · ${escapeHtml(offer.vehicleColor)} · Placa ${escapeHtml(offer.vehiclePlate)}</small>
        <button class="btn btn-primary btn-sm">Aceptar oferta</button>
      `;
      card.querySelector("button").addEventListener("click", () => acceptDriverOffer(rideId, offer));
      list.appendChild(card);
    });
  });
}

async function acceptDriverOffer(rideId, offer) {
  const startPin = String(Math.floor(1000 + Math.random() * 9000));
  try {
    await runTransaction(db, async (tx) => {
      const rideRef = doc(db, "rides", rideId);
      const offerRef = doc(db, "rides", rideId, "offers", offer.driverId);
      const rideSnap = await tx.get(rideRef);

      if (!rideSnap.exists()) throw new Error("El viaje ya no existe");
      if (rideSnap.data().status !== "searching") {
        throw new Error("Este viaje ya tiene un conductor asignado");
      }

      tx.update(offerRef, { status: "accepted" });
      tx.update(rideRef, {
        status: "accepted",
        driverId: offer.driverId,
        driverName: offer.driverName,
        driverPhone: offer.driverPhone,
        driverVehicle: `${offer.vehicleModel} (${offer.vehicleColor}) - ${offer.vehiclePlate}`,
        finalPrice: Number(offer.amount),
        startPin,
        pinVerified: false,
        acceptedAt: serverTimestamp()
      });
    });
    showToast(`¡Oferta aceptada! Tu código para abordar es ${startPin}`);
  } catch (err) {
    showToast("No se pudo aceptar: " + err.message, true);
  }
}

async function cancelCurrentRide() {
  if (!activeRideId) return;
  try {
    await updateDoc(doc(db, "rides", activeRideId), { status: "cancelled" });
    showToast("Viaje cancelado");
  } catch (err) {
    showToast("Error al cancelar: " + err.message, true);
  }
}

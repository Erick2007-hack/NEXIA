import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  addDoc,
  updateDoc,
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
  searchAddress,
  reverseGeocode,
  getRouteOSRM,
  formatCOP,
  formatDateTime,
  getTimestampMillis,
  formatRating,
  cleanPhoneForWA,
  generatePin4,
  showToast,
  setButtonLoading,
  escapeHTML,
  RIDE_STATUS_LABELS,
  DEFAULT_CONFIG
} from "./utils.js";

let currentUser = null;
let userData = null;
let appConfig = DEFAULT_CONFIG;
let selectedCategory = "moto";
let originPoint = null;
let destPoint = null;
let routeInfo = null;
let minAllowedFare = 5000;
let pickMode = null;

let activeRideId = null;
let activeRideData = null;
let unsubActiveRide = null;
let unsubOffers = null;
let unsubChat = null;
let unsubConfig = null;
let unsubHistory = null;
let unsubUserDoc = null;

const map = createFreeMap("map");
let originMarker = null;
let destMarker = null;
let driverMarker = null;
let routePolyline = null;

document.getElementById("btn-logout").addEventListener("click", async () => {
  cleanupSubscriptions();
  await signOut(auth);
  window.location.href = "index.html";
});

function cleanupSubscriptions() {
  if (unsubActiveRide) { unsubActiveRide(); unsubActiveRide = null; }
  if (unsubOffers) { unsubOffers(); unsubOffers = null; }
  if (unsubChat) { unsubChat(); unsubChat = null; }
  if (unsubConfig) { unsubConfig(); unsubConfig = null; }
  if (unsubHistory) { unsubHistory(); unsubHistory = null; }
  if (unsubUserDoc) { unsubUserDoc(); unsubUserDoc = null; }
}

function clearMapLayers() {
  if (originMarker) { map.removeLayer(originMarker); originMarker = null; }
  if (destMarker) { map.removeLayer(destMarker); destMarker = null; }
  if (driverMarker) { map.removeLayer(driverMarker); driverMarker = null; }
  if (routePolyline) { map.removeLayer(routePolyline); routePolyline = null; }
}

function resetRideUI() {
  if (unsubActiveRide) { unsubActiveRide(); unsubActiveRide = null; }
  if (unsubOffers) { unsubOffers(); unsubOffers = null; }
  if (unsubChat) { unsubChat(); unsubChat = null; }

  activeRideId = null;
  activeRideData = null;
  originPoint = null;
  destPoint = null;
  routeInfo = null;
  clearMapLayers();

  document.getElementById("origin-input").value = "";
  document.getElementById("dest-input").value = "";
  document.getElementById("offer-price").value = "";
  document.getElementById("ride-notes").value = "";
  document.getElementById("cancel-reason").value = "";
  document.getElementById("min-fare-hint").textContent = "";
  document.getElementById("route-metrics").classList.add("hidden");

  document.getElementById("active-ride-card").classList.add("hidden");
  document.getElementById("btn-new-ride-after-end").classList.add("hidden");
  document.getElementById("request-ride-card").classList.remove("hidden");
}

document.getElementById("btn-new-ride-after-end").addEventListener("click", resetRideUI);

map.on("click", async (e) => {
  if (!pickMode) return;
  const { lat, lng } = e.latlng;
  const address = await reverseGeocode(lat, lng);
  if (pickMode === "origin") {
    setOrigin({ lat, lng, label: address });
  } else if (pickMode === "dest") {
    setDest({ lat, lng, label: address });
  }
  pickMode = null;
  showToast("Punto fijado en el mapa.", "success");
});

document.getElementById("btn-pick-origin").addEventListener("click", () => {
  pickMode = "origin";
  showToast("Toca en el mapa para fijar el ORIGEN.", "info");
});

document.getElementById("btn-pick-dest").addEventListener("click", () => {
  pickMode = "dest";
  showToast("Toca en el mapa para fijar el DESTINO.", "info");
});

document.getElementById("btn-my-location").addEventListener("click", () => {
  if (!navigator.geolocation) return showToast("Geolocalización no disponible.", "warning");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      map.setView([lat, lng], 15);
      const label = await reverseGeocode(lat, lng);
      setOrigin({ lat, lng, label });
    },
    () => showToast("No se pudo obtener tu ubicación actual.", "warning"),
    { enableHighAccuracy: true }
  );
});

function setOrigin(pt) {
  originPoint = pt;
  document.getElementById("origin-input").value = pt.label;
  if (originMarker) map.removeLayer(originMarker);
  originMarker = L.marker([pt.lat, pt.lng]).addTo(map).bindPopup("Origen").openPopup();
  recalculateRouteAndFare();
}

function setDest(pt) {
  destPoint = pt;
  document.getElementById("dest-input").value = pt.label;
  if (destMarker) map.removeLayer(destMarker);
  destMarker = L.marker([pt.lat, pt.lng]).addTo(map).bindPopup("Destino");
  recalculateRouteAndFare();
}

function setupAutocomplete(inputId, listId, onSelect) {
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
      results.forEach((r) => {
        const div = document.createElement("div");
        div.className = "autocomplete-item";
        div.textContent = r.label;
        div.addEventListener("click", () => {
          list.classList.add("hidden");
          onSelect(r);
        });
        list.appendChild(div);
      });
      list.classList.remove("hidden");
    }, 450);
  });

  document.addEventListener("click", (ev) => {
    if (ev.target !== input && !list.contains(ev.target)) {
      list.classList.add("hidden");
    }
  });
}

setupAutocomplete("origin-input", "origin-suggestions", setOrigin);
setupAutocomplete("dest-input", "dest-suggestions", setDest);

document.querySelectorAll(".cat-pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    document.querySelectorAll(".cat-pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    selectedCategory = pill.dataset.cat;
    recalculateRouteAndFare();
  });
});

async function recalculateRouteAndFare() {
  if (!originPoint || !destPoint) return;
  routeInfo = await getRouteOSRM(originPoint, destPoint);

  if (routePolyline) map.removeLayer(routePolyline);
  routePolyline = L.polyline(routeInfo.coords, { color: "#0F766E", weight: 5 }).addTo(map);
  map.fitBounds(routePolyline.getBounds(), { padding: [30, 30] });

  document.getElementById("route-metrics").classList.remove("hidden");
  document.getElementById("metric-km").textContent = `${routeInfo.distanceKm} km`;
  document.getElementById("metric-min").textContent = `${routeInfo.durationMin} min`;

  const catCfg =
    (appConfig.categories && appConfig.categories[selectedCategory]) ||
    DEFAULT_CONFIG.categories[selectedCategory] ||
    DEFAULT_CONFIG.categories.moto;

  const baseFloor = Number(catCfg.minBaseFare || 5000);
  const minKmFare = Math.round(routeInfo.distanceKm * Number(catCfg.minPerKm || 1400));
  const sugKmFare = Math.round(routeInfo.distanceKm * Number(catCfg.suggestedPerKm || 1600));

  minAllowedFare = Math.ceil(Math.max(baseFloor, minKmFare) / 100) * 100;
  const roundedSuggested = Math.ceil(Math.max(baseFloor, sugKmFare) / 100) * 100;

  document.getElementById("offer-price").value = roundedSuggested;
  document.getElementById("min-fare-hint").textContent =
    `Tarifa mínima permitida para esta ruta: ${formatCOP(minAllowedFare)}`;
}

document.getElementById("btn-create-ride").addEventListener("click", async () => {
  if (!currentUser || !userData) return;
  if (activeRideId) {
    return showToast("Ya tienes un viaje activo en curso.", "warning");
  }
  if (!originPoint || !destPoint || !routeInfo) {
    return showToast("Selecciona origen y destino en el mapa o buscador.", "warning");
  }

  const offeredPrice = Number(document.getElementById("offer-price").value);
  if (!offeredPrice || offeredPrice < minAllowedFare) {
    return showToast(
      `El valor mínimo permitido para esta ruta es ${formatCOP(minAllowedFare)}.`,
      "warning"
    );
  }

  const btn = document.getElementById("btn-create-ride");
  setButtonLoading(btn, true, "Publicando viaje...");

  try {
    const pinCode = generatePin4();
    const docRef = await addDoc(collection(db, "rides"), {
      passengerId: currentUser.uid,
      passengerName: userData.name || "Pasajero",
      passengerPhone: userData.phone || "",
      passengerPhoto: userData.photo || "",
      passengerRatingSum: Number(userData.ratingSum || 0),
      passengerRatingCount: Number(userData.ratingCount || 0),
      category: selectedCategory,
      origin: originPoint,
      dest: destPoint,
      distanceKm: routeInfo.distanceKm,
      durationMin: routeInfo.durationMin,
      minAllowedFare,
      offeredPrice,
      agreedPrice: offeredPrice,
      pinCode,
      notes: document.getElementById("ride-notes").value.trim(),
      status: "searching",
      driverId: null,
      driverInfo: null,
      driverLocation: null,
      passengerRated: false,
      driverRated: false,
      commissionDeducted: 0,
      cancelReason: "",
      cancelledBy: null,
      createdAt: serverTimestamp()
    });
    showToast("¡Viaje publicado! Esperando ofertas de conductores...", "success");
    watchActiveRide(docRef.id);
  } catch (err) {
    showToast("Error al publicar viaje: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

async function drawRideOnMap(ride) {
  if (!ride?.origin || !ride?.dest) return;
  if (!originMarker) {
    originMarker = L.marker([ride.origin.lat, ride.origin.lng]).addTo(map).bindPopup("Origen");
  }
  if (!destMarker) {
    destMarker = L.marker([ride.dest.lat, ride.dest.lng]).addTo(map).bindPopup("Destino");
  }
  if (!routePolyline) {
    const info = await getRouteOSRM(ride.origin, ride.dest);
    if (!routePolyline && activeRideId) {
      routePolyline = L.polyline(info.coords, { color: "#0F766E", weight: 5 }).addTo(map);
      map.fitBounds(routePolyline.getBounds(), { padding: [30, 30] });
    }
  }
}

function watchActiveRide(rideId) {
  if (unsubActiveRide) unsubActiveRide();
  if (unsubOffers) unsubOffers();
  if (unsubChat) unsubChat();

  activeRideId = rideId;
  document.getElementById("active-ride-card").classList.remove("hidden");
  document.getElementById("request-ride-card").classList.add("hidden");
  document.getElementById("btn-new-ride-after-end").classList.add("hidden");

  unsubActiveRide = onSnapshot(doc(db, "rides", rideId), (snap) => {
    if (!snap.exists()) return;
    const ride = snap.data();
    activeRideData = ride;
    drawRideOnMap(ride);
    renderRideState(ride, rideId);
  });

  unsubOffers = onSnapshot(collection(db, "rides", rideId, "offers"), (snap) => {
    const offersDiv = document.getElementById("offers-list");
    offersDiv.innerHTML = "";
    if (snap.empty) {
      offersDiv.innerHTML = `<p style="font-size:0.82rem;color:var(--text-muted);">Aún no hay ofertas. Los conductores cercanos están viendo tu solicitud...</p>`;
      return;
    }
    const offers = [];
    snap.forEach((oDoc) => offers.push({ id: oDoc.id, ...oDoc.data() }));
    offers.sort((a, b) => Number(a.price) - Number(b.price));

    offers.forEach((offer) => {
      const row = document.createElement("div");
      row.style.cssText =
        "border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;background:#FAFBFD;flex-wrap:wrap;";
      const drvRating = formatRating(offer.driverRatingSum, offer.driverRatingCount);
      row.innerHTML = `
        <div>
          <div style="font-weight:700;font-size:0.88rem;">
            ${escapeHTML(offer.driverName)} · <span class="rating-pill">${escapeHTML(drvRating)}</span>
          </div>
          <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
            Placa: <strong>${escapeHTML(offer.vehiclePlate)}</strong> · ${escapeHTML(offer.vehicleModel)} (${escapeHTML(offer.vehicleColor || "")})
          </div>
          <div style="font-size:0.76rem;color:var(--text-muted);">
            Llega en ~${Number(offer.etaMin || 5)} min · Pagos: ${escapeHTML(offer.paymentMethods || "Efectivo")}
          </div>
          <div style="font-weight:800;color:var(--primary);margin-top:4px;font-size:0.95rem;">
            ${formatCOP(offer.price)}
          </div>
        </div>
      `;
      if (activeRideData && activeRideData.status === "searching") {
        const btnAccept = document.createElement("button");
        btnAccept.className = "btn btn-success btn-sm";
        btnAccept.type = "button";
        btnAccept.textContent = "Aceptar";
        btnAccept.addEventListener("click", () => acceptOffer(offer, btnAccept));
        row.appendChild(btnAccept);
      }
      offersDiv.appendChild(row);
    });
  });

  unsubChat = onSnapshot(
    query(collection(db, "rides", rideId, "messages"), orderBy("createdAt", "asc")),
    (snap) => {
      const box = document.getElementById("chat-messages");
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

async function acceptOffer(offer, btn) {
  if (!activeRideId) return;
  setButtonLoading(btn, true, "Aceptando...");
  try {
    await runTransaction(db, async (tx) => {
      const rideRef = doc(db, "rides", activeRideId);
      const rideSnap = await tx.get(rideRef);
      if (!rideSnap.exists()) throw new Error("El viaje ya no existe.");
      const ride = rideSnap.data();
      if (ride.passengerId !== currentUser.uid) throw new Error("No autorizado.");
      if (ride.status !== "searching") {
        throw new Error("Este viaje ya no está disponible para aceptar ofertas.");
      }

      tx.update(rideRef, {
        status: "accepted",
        agreedPrice: Number(offer.price),
        driverId: offer.driverId,
        driverInfo: {
          name: offer.driverName,
          phone: offer.driverPhone || "",
          plate: offer.vehiclePlate || "",
          model: offer.vehicleModel || "",
          color: offer.vehicleColor || "",
          paymentMethods: offer.paymentMethods || "Efectivo",
          ratingText: formatRating(offer.driverRatingSum, offer.driverRatingCount)
        },
        acceptedAt: serverTimestamp()
      });
    });
    showToast(`¡Aceptaste la oferta de ${offer.driverName}!`, "success");
  } catch (err) {
    showToast("No se pudo aceptar la oferta: " + err.message, "error");
    setButtonLoading(btn, false);
  }
}

document.getElementById("btn-update-offer").addEventListener("click", async () => {
  if (!activeRideId || !activeRideData || activeRideData.status !== "searching") return;
  const newPrice = Number(document.getElementById("adjust-offer-input").value);
  const floor = Number(activeRideData.minAllowedFare || 0);
  if (!newPrice || newPrice < floor) {
    return showToast(`La oferta no puede ser menor a ${formatCOP(floor)}.`, "warning");
  }
  const btn = document.getElementById("btn-update-offer");
  setButtonLoading(btn, true, "Guardando...");
  try {
    await updateDoc(doc(db, "rides", activeRideId), {
      offeredPrice: newPrice,
      agreedPrice: newPrice
    });
    showToast("Oferta actualizada para los conductores.", "success");
  } catch (err) {
    showToast("Error al actualizar oferta: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

function renderRideState(ride, rideId) {
  const badge = document.getElementById("ride-status-badge");
  badge.textContent = RIDE_STATUS_LABELS[ride.status] || ride.status;
  badge.className =
    "badge " +
    (ride.status === "completed"
      ? "badge-success"
      : ride.status.startsWith("cancelled")
      ? "badge-danger"
      : "badge-info");

  document.getElementById("ride-route-summary").textContent =
    `${ride.origin?.label || ""} ➔ ${ride.dest?.label || ""} (${ride.distanceKm} km)`;
  document.getElementById("ride-price-summary").textContent =
    `Valor acordado: ${formatCOP(ride.agreedPrice || ride.offeredPrice)}`;

  // Ajuste de oferta solo en búsqueda
  const adjBox = document.getElementById("adjust-offer-box");
  const offersSec = document.getElementById("offers-section");
  if (ride.status === "searching") {
    adjBox.classList.remove("hidden");
    offersSec.classList.remove("hidden");
    document.getElementById("adjust-offer-input").value = ride.offeredPrice || "";
    document.getElementById("adjust-min-hint").textContent =
      `Mínimo permitido: ${formatCOP(ride.minAllowedFare || 0)}`;
  } else {
    adjBox.classList.add("hidden");
    offersSec.classList.add("hidden");
  }

  // PIN visible cuando está aceptado o conductor llegó
  const pinBox = document.getElementById("pin-container");
  if (ride.status === "accepted" || ride.status === "arrived") {
    pinBox.classList.remove("hidden");
    document.getElementById("ride-pin-code").textContent = ride.pinCode || "----";
  } else {
    pinBox.classList.add("hidden");
  }

  // Información del conductor
  const drvBox = document.getElementById("driver-info-box");
  const contactBox = document.getElementById("contact-actions");
  const chatSec = document.getElementById("chat-section");
  if (ride.driverInfo) {
    drvBox.classList.remove("hidden");
    drvBox.innerHTML = `
      <strong>Conductor:</strong> ${escapeHTML(ride.driverInfo.name)}
      <span class="rating-pill">${escapeHTML(ride.driverInfo.ratingText || "Nuevo")}</span><br/>
      <strong>Vehículo:</strong> ${escapeHTML(ride.driverInfo.model)} ${escapeHTML(ride.driverInfo.color || "")} · Placa <strong>${escapeHTML(ride.driverInfo.plate)}</strong><br/>
      <strong>Medios de pago:</strong> ${escapeHTML(ride.driverInfo.paymentMethods)}
    `;
    if (["accepted", "arrived", "in_progress"].includes(ride.status)) {
      contactBox.classList.remove("hidden");
      chatSec.classList.remove("hidden");
      const waPhone = cleanPhoneForWA(ride.driverInfo.phone);
      const telPhone = String(ride.driverInfo.phone || "").replace(/\D/g, "");
      const waBtn = document.getElementById("btn-whatsapp");
      const callBtn = document.getElementById("btn-call");
      waBtn.classList.toggle("hidden", !waPhone);
      callBtn.classList.toggle("hidden", !telPhone);
      if (waPhone) {
        waBtn.href = `https://wa.me/${waPhone}?text=${encodeURIComponent("Hola, soy tu pasajero en NEXIA.")}`;
      }
      if (telPhone) {
        callBtn.href = `tel:${telPhone}`;
      }
    } else {
      contactBox.classList.add("hidden");
      chatSec.classList.add("hidden");
    }
  } else {
    drvBox.classList.add("hidden");
    contactBox.classList.add("hidden");
    chatSec.classList.add("hidden");
  }

  // GPS del conductor en vivo
  if (ride.driverLocation && ride.driverLocation.lat && ride.driverLocation.lng) {
    const pos = [ride.driverLocation.lat, ride.driverLocation.lng];
    if (!driverMarker) {
      driverMarker = L.circleMarker(pos, { radius: 9, color: "#2563EB", fillOpacity: 0.9 })
        .addTo(map)
        .bindPopup("Conductor");
    } else {
      driverMarker.setLatLng(pos);
    }
  }

  // Cancelación disponible solo antes de completar/cancelar
  const cancelSec = document.getElementById("cancel-section");
  cancelSec.classList.toggle(
    "hidden",
    ["completed", "cancelled", "cancelled_pending_review"].includes(ride.status)
  );

  // Calificación al completar
  const ratingSec = document.getElementById("rating-section");
  if (ride.status === "completed" && !ride.passengerRated) {
    ratingSec.classList.remove("hidden");
  } else {
    ratingSec.classList.add("hidden");
  }

  // Botón para pedir otro viaje cuando ya concluyó
  const btnAnother = document.getElementById("btn-new-ride-after-end");
  if (
    ride.status === "cancelled" ||
    ride.status === "cancelled_pending_review" ||
    (ride.status === "completed" && ride.passengerRated)
  ) {
    btnAnother.classList.remove("hidden");
    setTimeout(() => {
      if (activeRideId === rideId) {
        resetRideUI();
      }
    }, 2200);
  }
}

document.getElementById("btn-submit-rating").addEventListener("click", async () => {
  if (!activeRideId || !activeRideData) return;
  const stars = Number(document.getElementById("rating-stars").value);
  const btn = document.getElementById("btn-submit-rating");
  setButtonLoading(btn, true, "Enviando...");
  try {
    if (activeRideData.driverId) {
      await updateDoc(doc(db, "users", activeRideData.driverId), {
        ratingSum: increment(stars),
        ratingCount: increment(1)
      });
    }
    await updateDoc(doc(db, "rides", activeRideId), {
      passengerRated: true
    });
    showToast("¡Gracias por calificar tu viaje!", "success");
  } catch (err) {
    showToast("Error al calificar: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

document.getElementById("btn-cancel-ride").addEventListener("click", async () => {
  if (!activeRideId || !activeRideData) return;
  const reason = document.getElementById("cancel-reason").value.trim();
  if (activeRideData.status !== "searching" && !reason) {
    return showToast("Por favor escribe el motivo de la cancelación.", "warning");
  }

  const btn = document.getElementById("btn-cancel-ride");
  setButtonLoading(btn, true, "Cancelando...");
  try {
    if (activeRideData.status === "searching") {
      await updateDoc(doc(db, "rides", activeRideId), {
        status: "cancelled",
        cancelReason: reason || "Cancelado antes de aceptar conductor",
        cancelledBy: "passenger",
        cancelledAt: serverTimestamp()
      });
      showToast("Viaje cancelado.", "info");
    } else {
      await updateDoc(doc(db, "rides", activeRideId), {
        status: "cancelled_pending_review",
        cancelReason: reason,
        cancelledBy: "passenger",
        cancelledAt: serverTimestamp()
      });
      await addDoc(collection(db, "cancellations"), {
        rideId: activeRideId,
        userId: currentUser.uid,
        userName: userData.name || "Pasajero",
        role: "passenger",
        reason,
        agreedPrice: Number(activeRideData.agreedPrice || 0),
        passengerId: currentUser.uid,
        driverId: activeRideData.driverId || null,
        refundAmount: 0,
        status: "pending",
        adminNote: "",
        createdAt: serverTimestamp()
      });
      showToast("Cancelación enviada a revisión de soporte.", "warning");
    }
  } catch (err) {
    showToast("Error al cancelar: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

async function sendChatMessage(text) {
  if (!activeRideId || !text.trim()) return;
  await addDoc(collection(db, "rides", activeRideId, "messages"), {
    senderId: currentUser.uid,
    senderRole: "passenger",
    text: text.trim(),
    createdAt: serverTimestamp()
  });
}

document.getElementById("form-chat").addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = document.getElementById("chat-input");
  const txt = inp.value.trim();
  if (!txt) return;
  inp.value = "";
  await sendChatMessage(txt);
});

document.querySelectorAll(".quick-msg").forEach((btn) => {
  btn.addEventListener("click", () => sendChatMessage(btn.dataset.msg));
});

function listenPaxHistory(uid) {
  const q = query(collection(db, "rides"), where("passengerId", "==", uid));
  unsubHistory = onSnapshot(q, (snap) => {
    const hist = document.getElementById("pax-history");
    const items = [];
    let foundActive = null;

    snap.forEach((d) => {
      const r = d.data();
      items.push({ id: d.id, ...r });
      if (
        ["searching", "accepted", "arrived", "in_progress"].includes(r.status) ||
        (r.status === "completed" && !r.passengerRated)
      ) {
        foundActive = { id: d.id, data: r };
      }
    });

    items.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));

    hist.innerHTML = "";
    if (!items.length) {
      hist.innerHTML = `<p style="font-size:0.82rem;color:var(--text-muted);">Aún no tienes viajes registrados.</p>`;
    } else {
      items.slice(0, 15).forEach((r) => {
        const item = document.createElement("div");
        item.style.cssText = "padding:9px 0;border-bottom:1px solid #F1F5F9;font-size:0.82rem;";
        const label = RIDE_STATUS_LABELS[r.status] || r.status;
        const badgeCls =
          r.status === "completed"
            ? "badge-success"
            : r.status.startsWith("cancelled")
            ? "badge-danger"
            : "badge-info";
        item.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <strong>${escapeHTML(String(r.category || "").toUpperCase())} · ${formatCOP(r.agreedPrice || r.offeredPrice)}</strong>
            <span class="badge ${badgeCls}">${escapeHTML(label)}</span>
          </div>
          <div style="color:var(--text-muted);margin-top:2px;">
            ${escapeHTML(r.origin?.label || "")} ➔ ${escapeHTML(r.dest?.label || "")}
          </div>
          <div style="color:var(--text-muted);font-size:0.74rem;margin-top:2px;">
            ${formatDateTime(r.createdAt)}${r.driverInfo?.name ? " · Conductor: " + escapeHTML(r.driverInfo.name) : ""}
          </div>
        `;
        hist.appendChild(item);
      });
    }

    if (foundActive && !activeRideId) {
      watchActiveRide(foundActive.id);
    }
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
  userData = uSnap.data();
  if (userData.blocked) {
    await signOut(auth);
    window.location.href = "index.html";
    return;
  }
  if (userData.role === "superadmin" || userData.role === "support") {
    window.location.href = "admin.html";
    return;
  }
  if (userData.role === "driver") {
    window.location.href = "driver.html";
    return;
  }

  // Centrar mapa suavemente en ubicación inicial si está disponible
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!originPoint && !activeRideId) {
          map.setView([pos.coords.latitude, pos.coords.longitude], 14);
        }
      },
      () => {}
    );
  }

  unsubConfig = onSnapshot(doc(db, "config", "global"), (cfgSnap) => {
    if (cfgSnap.exists()) {
      appConfig = { ...DEFAULT_CONFIG, ...cfgSnap.data() };
      recalculateRouteAndFare();
    }
  });

  unsubUserDoc = onSnapshot(doc(db, "users", user.uid), async (snap) => {
    if (!snap.exists()) return;
    userData = snap.data();
    if (userData.blocked) {
      await signOut(auth);
      window.location.href = "index.html";
      return;
    }
    document.getElementById("pax-user-label").textContent = userData.name || user.email;
    document.getElementById("pax-rating-badge").textContent = formatRating(
      userData.ratingSum,
      userData.ratingCount
    );
    const avatar = document.getElementById("pax-avatar");
    if (userData.photo) {
      avatar.src = userData.photo;
      avatar.classList.remove("hidden");
    } else {
      avatar.classList.add("hidden");
    }
  });

  listenPaxHistory(user.uid);
});

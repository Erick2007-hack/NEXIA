import { auth, db } from "./firebase-config.js";
import {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  Timestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { showToast, formatCOP, formatDate, escapeHtml, toDateObj } from "./utils.js";
import { DEFAULT_CONFIG } from "./pricing.js";

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

let isHandlingAuth = false;
let allUsers = [];
let allRecharges = [];
let inspectingUserId = null;

let unsubUsers = null;
let unsubRecharges = null;
let unsubRides = null;

function setAdminLoggedInUI(loggedIn) {
  document.getElementById("adminLoginView").classList.toggle("hidden", loggedIn);
  document.getElementById("adminDashboardView").classList.toggle("hidden", !loggedIn);
  document.getElementById("btnAdminLogout").classList.toggle("hidden", !loggedIn);
}

function cleanupListeners() {
  if (unsubUsers) { unsubUsers(); unsubUsers = null; }
  if (unsubRecharges) { unsubRecharges(); unsubRecharges = null; }
  if (unsubRides) { unsubRides(); unsubRides = null; }
}

async function ensureAndVerifyAdmin(user, allowAutoRegister = false) {
  const adminRef = doc(db, "admins", user.uid);
  let snap = await getDoc(adminRef);

  if (!snap.exists() && allowAutoRegister) {
    // Intenta registrar al admin si su correo está permitido en firestore.rules
    await setDoc(adminRef, {
      uid: user.uid,
      email: user.email || "",
      name: user.displayName || "Administrador",
      createdAt: serverTimestamp()
    });
    snap = await getDoc(adminRef);
  }

  if (!snap.exists()) {
    throw new Error("Tu cuenta no está autorizada en la colección 'admins'.");
  }

  setAdminLoggedInUI(true);
  initDashboard();
}

// --- LOGIN ADMIN ---
document.getElementById("btnAdminGoogle").addEventListener("click", async () => {
  if (isHandlingAuth) return;
  isHandlingAuth = true;
  const btn = document.getElementById("btnAdminGoogle");
  btn.disabled = true;

  try {
    const cred = await signInWithPopup(auth, googleProvider);
    await ensureAndVerifyAdmin(cred.user, true);
    showToast("Bienvenido al Panel Admin");
  } catch (err) {
    console.error(err);
    await signOut(auth).catch(() => {});
    setAdminLoggedInUI(false);
    showToast("Acceso denegado: " + err.message, true);
  } finally {
    isHandlingAuth = false;
    btn.disabled = false;
  }
});

document.getElementById("adminEmailForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isHandlingAuth) return;
  isHandlingAuth = true;

  const email = document.getElementById("adminEmail").value.trim();
  const pass = document.getElementById("adminPass").value;

  try {
    const cred = await signInWithEmailAndPassword(auth, email, pass);
    await ensureAndVerifyAdmin(cred.user, true);
    showToast("Bienvenido al Panel Admin");
  } catch (err) {
    console.error(err);
    await signOut(auth).catch(() => {});
    setAdminLoggedInUI(false);
    showToast("Error: " + err.message, true);
  } finally {
    isHandlingAuth = false;
  }
});

document.getElementById("btnAdminLogout").addEventListener("click", async () => {
  cleanupListeners();
  await signOut(auth);
});

onAuthStateChanged(auth, async (user) => {
  if (isHandlingAuth) return;
  if (!user) {
    cleanupListeners();
    setAdminLoggedInUI(false);
    return;
  }
  try {
    await ensureAndVerifyAdmin(user, false);
  } catch (err) {
    cleanupListeners();
    await signOut(auth).catch(() => {});
    setAdminLoggedInUI(false);
    showToast(err.message, true);
  }
});

// --- TABS ---
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.remove("hidden");
  });
});

// --- DASHBOARD ---
function initDashboard() {
  cleanupListeners();
  listenUsers();
  listenRecharges();
  listenRides();
  loadSettingsForm();
}

function listenUsers() {
  const q = query(collection(db, "users"), orderBy("createdAt", "desc"), limit(200));
  unsubUsers = onSnapshot(
    q,
    (snap) => {
      allUsers = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderUsersList();
    },
    (err) => showToast("Error cargando usuarios: " + err.message, true)
  );
}

document.getElementById("filterStatus").addEventListener("change", renderUsersList);
document.getElementById("filterRole").addEventListener("change", renderUsersList);

function renderUsersList() {
  const statusFilter = document.getElementById("filterStatus").value;
  const roleFilter = document.getElementById("filterRole").value;
  const list = document.getElementById("adminUsersList");
  list.innerHTML = "";

  const filtered = allUsers.filter((u) => {
    const okStatus = statusFilter === "all" || u.status === statusFilter;
    const okRole = roleFilter === "all" || u.role === roleFilter;
    return okStatus && okRole;
  });

  if (!filtered.length) {
    list.innerHTML = '<p class="muted">No hay usuarios en este filtro.</p>';
    return;
  }

  filtered.forEach((u) => {
    const card = document.createElement("div");
    card.className = "card row-between";
    card.innerHTML = `
      <div>
        <strong>${escapeHtml(u.displayName || "Sin nombre")}</strong>
        <span class="badge">${escapeHtml(u.role || "passenger")}</span>
        <span class="badge">${escapeHtml(u.status || "pending")}</span>
        <div class="muted">${escapeHtml(u.email)} · ${escapeHtml(u.phone)}</div>
        ${u.role === "driver" ? `<small class="muted">${escapeHtml(u.vehicleType)} · ${escapeHtml(u.vehiclePlate)} · Saldo: ${formatCOP(u.balance)}</small>` : ""}
      </div>
      <button class="btn btn-primary btn-sm">Revisar</button>
    `;
    card.querySelector("button").addEventListener("click", () => openInspectModal(u));
    list.appendChild(card);
  });
}

function openImageInTab(src) {
  if (!src || !src.startsWith("data:image/")) return;
  const w = window.open("");
  if (w) {
    w.document.write(`<title>Documento</title><body style="margin:0;background:#000;display:flex;justify-content:center;align-items:center;min-height:100vh;"><img src="${src}" style="max-width:100%;max-height:100vh;"/></body>`);
  }
}

function openInspectModal(u) {
  inspectingUserId = u.id;
  document.getElementById("inspectName").textContent = `${u.displayName || "Usuario"} (${u.role})`;

  document.getElementById("inspectDetails").innerHTML = `
    <div><strong>Correo:</strong> ${escapeHtml(u.email)}</div>
    <div><strong>Teléfono:</strong> ${escapeHtml(u.phone)}</div>
    <div><strong>Estado actual:</strong> ${escapeHtml(u.status)}</div>
    ${u.role === "driver" ? `<div><strong>Vehículo:</strong> ${escapeHtml(u.vehicleType)} · ${escapeHtml(u.vehicleModel)} (${escapeHtml(u.vehicleColor)}) · Placa <strong>${escapeHtml(u.vehiclePlate)}</strong></div>` : ""}
    <div><strong>Vigencia actual:</strong> ${formatDate(u.accountExpiresAt)}</div>
  `;

  const docsGrid = document.getElementById("inspectDocsGrid");
  docsGrid.innerHTML = "";
  const docLabels = {
    ccFront: "Cédula (Frente)",
    ccBack: "Cédula (Reverso)",
    selfie: "Selfie",
    tpFront: "Tarjeta Propiedad (Frente)",
    tpBack: "Tarjeta Propiedad (Reverso)",
    extra: "Documento Adicional / Renovación"
  };

  const docs = u.docs || {};
  Object.entries(docLabels).forEach(([key, label]) => {
    if (!docs[key]) return;
    const item = document.createElement("div");
    item.className = "inspect-doc-item stack";
    item.innerHTML = `<small>${label}</small>`;
    const img = document.createElement("img");
    img.src = docs[key];
    img.alt = label;
    img.addEventListener("click", () => openImageInTab(docs[key]));
    item.appendChild(img);
    docsGrid.appendChild(item);
  });

  const expObj = toDateObj(u.accountExpiresAt);
  if (expObj && !Number.isNaN(expObj.getTime())) {
    const y = expObj.getFullYear();
    const m = String(expObj.getMonth() + 1).padStart(2, "0");
    const d = String(expObj.getDate()).padStart(2, "0");
    document.getElementById("inspectExpiryDate").value = `${y}-${m}-${d}`;
  } else {
    document.getElementById("inspectExpiryDate").value = "";
  }

  document.getElementById("inspectBalance").value = Number(u.balance) || 0;
  document.getElementById("inspectNote").value = u.adminNote || "";
  document.getElementById("modalInspectUser").classList.remove("hidden");
}

document.getElementById("btnCloseInspect").addEventListener("click", () => {
  document.getElementById("modalInspectUser").classList.add("hidden");
  inspectingUserId = null;
});

function getExpiryTimestampFromInput() {
  const val = document.getElementById("inspectExpiryDate").value;
  if (!val) return null;
  return Timestamp.fromDate(new Date(`${val}T12:00:00`));
}

document.getElementById("btnApproveUser").addEventListener("click", async () => {
  if (!inspectingUserId) return;
  try {
    await updateDoc(doc(db, "users", inspectingUserId), {
      status: "approved",
      accountExpiresAt: getExpiryTimestampFromInput(),
      balance: Number(document.getElementById("inspectBalance").value) || 0,
      adminNote: document.getElementById("inspectNote").value.trim(),
      updatedAt: serverTimestamp()
    });
    document.getElementById("modalInspectUser").classList.add("hidden");
    showToast("Usuario aprobado correctamente");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
});

document.getElementById("btnExtraVerifyUser").addEventListener("click", async () => {
  if (!inspectingUserId) return;
  const note = document.getElementById("inspectNote").value.trim() || "Sube nuevamente el documento solicitado con mejor iluminación.";
  try {
    await updateDoc(doc(db, "users", inspectingUserId), {
      status: "needs_extra",
      adminNote: note,
      updatedAt: serverTimestamp()
    });
    document.getElementById("modalInspectUser").classList.add("hidden");
    showToast("Solicitud de verificación adicional enviada");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
});

document.getElementById("btnSaveBalanceOnly").addEventListener("click", async () => {
  if (!inspectingUserId) return;
  try {
    await updateDoc(doc(db, "users", inspectingUserId), {
      balance: Number(document.getElementById("inspectBalance").value) || 0,
      updatedAt: serverTimestamp()
    });
    document.getElementById("modalInspectUser").classList.add("hidden");
    showToast("Saldo actualizado");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
});

document.getElementById("btnBlockUser").addEventListener("click", async () => {
  if (!inspectingUserId) return;
  const note = document.getElementById("inspectNote").value.trim() || "Cuenta bloqueada por incumplimiento.";
  try {
    await updateDoc(doc(db, "users", inspectingUserId), {
      status: "blocked",
      adminNote: note,
      updatedAt: serverTimestamp()
    });
    document.getElementById("modalInspectUser").classList.add("hidden");
    showToast("Usuario bloqueado");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
});

// --- RECARGAS BRE-B ---
function listenRecharges() {
  const q = query(collection(db, "recharges"), orderBy("createdAt", "desc"), limit(100));
  unsubRecharges = onSnapshot(
    q,
    (snap) => {
      allRecharges = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderRechargesList();
    },
    (err) => showToast("Error cargando recargas: " + err.message, true)
  );
}

document.getElementById("filterRechargeStatus").addEventListener("change", renderRechargesList);

function renderRechargesList() {
  const statusFilter = document.getElementById("filterRechargeStatus").value;
  const list = document.getElementById("adminRechargesList");
  list.innerHTML = "";

  const filtered = allRecharges.filter((r) => r.status === statusFilter);
  if (!filtered.length) {
    list.innerHTML = '<p class="muted">No hay recargas en este estado.</p>';
    return;
  }

  filtered.forEach((r) => {
    const card = document.createElement("div");
    card.className = "card stack";
    card.innerHTML = `
      <div class="row-between">
        <div>
          <strong>${escapeHtml(r.driverName)}</strong> (${escapeHtml(r.driverPhone)})
          <div><strong class="highlight">${formatCOP(r.amount)}</strong> · Ref: ${escapeHtml(r.brebReference)}</div>
          <small class="muted">${formatDate(r.createdAt)}</small>
        </div>
        <span class="badge">${escapeHtml(r.status)}</span>
      </div>
    `;

    if (r.receiptBase64?.startsWith("data:image/")) {
      const img = document.createElement("img");
      img.src = r.receiptBase64;
      img.style.cssText = "max-height:180px;object-fit:contain;background:#000;border-radius:8px;cursor:pointer;";
      img.addEventListener("click", () => openImageInTab(r.receiptBase64));
      card.appendChild(img);
    }

    if (r.status === "pending") {
      const row = document.createElement("div");
      row.className = "row-2";
      const btnOk = document.createElement("button");
      btnOk.className = "btn btn-primary";
      btnOk.textContent = "Aprobar y sumar saldo";
      btnOk.onclick = () => approveRecharge(r.id);

      const btnNo = document.createElement("button");
      btnNo.className = "btn btn-danger";
      btnNo.textContent = "Rechazar";
      btnNo.onclick = () => rejectRecharge(r.id);

      row.appendChild(btnOk);
      row.appendChild(btnNo);
      card.appendChild(row);
    }

    list.appendChild(card);
  });
}

async function approveRecharge(rechargeId) {
  try {
    await runTransaction(db, async (tx) => {
      const recRef = doc(db, "recharges", rechargeId);
      const recSnap = await tx.get(recRef);
      if (!recSnap.exists()) throw new Error("Recarga no existe");
      const r = recSnap.data();
      if (r.status !== "pending") throw new Error("Esta recarga ya fue procesada");

      const userRef = doc(db, "users", r.driverId);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) throw new Error("Conductor no encontrado");

      const currentBal = Number(userSnap.data().balance) || 0;
      tx.update(userRef, {
        balance: currentBal + Number(r.amount),
        updatedAt: serverTimestamp()
      });
      tx.update(recRef, {
        status: "approved",
        processedAt: serverTimestamp()
      });
    });
    showToast("Recarga aprobada y saldo sumado al conductor");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
}

async function rejectRecharge(rechargeId) {
  try {
    await updateDoc(doc(db, "recharges", rechargeId), {
      status: "rejected",
      processedAt: serverTimestamp()
    });
    showToast("Recarga rechazada");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
}

// --- VIAJES ---
function listenRides() {
  const q = query(collection(db, "rides"), orderBy("createdAt", "desc"), limit(40));
  unsubRides = onSnapshot(
    q,
    (snap) => {
      const list = document.getElementById("adminRidesList");
      list.innerHTML = "";
      if (snap.empty) {
        list.innerHTML = '<p class="muted">Sin viajes registrados.</p>';
        return;
      }
      snap.docs.forEach((d) => {
        const r = d.data();
        const card = document.createElement("div");
        card.className = "card stack";
        card.innerHTML = `
          <div class="row-between">
            <strong>${escapeHtml(r.passengerName)} → ${escapeHtml(r.driverName || "Sin asignar")}</strong>
            <span class="badge">${escapeHtml(r.status)}</span>
          </div>
          <small>${escapeHtml(r.origin?.address)} → ${escapeHtml(r.destination?.address)}</small>
          <small class="muted">${(r.vehicleType || "").toUpperCase()} · ${r.distanceKm} km · ${formatCOP(r.finalPrice || r.passengerOffer)} · ${formatDate(r.createdAt)}</small>
        `;
        list.appendChild(card);
      });
    },
    (err) => showToast("Error cargando viajes: " + err.message, true)
  );
}

// --- CONFIGURACIÓN TARIFAS Y BRE-B ---
async function loadSettingsForm() {
  let cfg = structuredClone(DEFAULT_CONFIG);
  try {
    const snap = await getDoc(doc(db, "settings", "config"));
    if (snap.exists()) {
      const d = snap.data();
      cfg = {
        ...cfg,
        ...d,
        pricing: {
          moto: { ...cfg.pricing.moto, ...(d.pricing?.moto || {}) },
          carro: { ...cfg.pricing.carro, ...(d.pricing?.carro || {}) }
        }
      };
    }
  } catch {}

  document.getElementById("cfgBrebKey").value = cfg.brebKey;
  document.getElementById("cfgBrebHolder").value = cfg.brebHolder;
  document.getElementById("cfgCommission").value = cfg.commissionRate;

  document.getElementById("cfgMotoMinFare").value = cfg.pricing.moto.minFare;
  document.getElementById("cfgMotoBaseKm").value = cfg.pricing.moto.basePerKm;
  document.getElementById("cfgMotoMinKm").value = cfg.pricing.moto.minPerKm;
  document.getElementById("cfgMotoLongKm").value = cfg.pricing.moto.longTripPerKm;

  document.getElementById("cfgCarroMinFare").value = cfg.pricing.carro.minFare;
  document.getElementById("cfgCarroBaseKm").value = cfg.pricing.carro.basePerKm;
  document.getElementById("cfgCarroMinKm").value = cfg.pricing.carro.minPerKm;
  document.getElementById("cfgCarroLongKm").value = cfg.pricing.carro.longTripPerKm;
}

document.getElementById("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await setDoc(
      doc(db, "settings", "config"),
      {
        brebKey: document.getElementById("cfgBrebKey").value.trim(),
        brebHolder: document.getElementById("cfgBrebHolder").value.trim(),
        commissionRate: Number(document.getElementById("cfgCommission").value),
        pricing: {
          moto: {
            minFare: Number(document.getElementById("cfgMotoMinFare").value),
            basePerKm: Number(document.getElementById("cfgMotoBaseKm").value),
            minPerKm: Number(document.getElementById("cfgMotoMinKm").value),
            longTripPerKm: Number(document.getElementById("cfgMotoLongKm").value)
          },
          carro: {
            minFare: Number(document.getElementById("cfgCarroMinFare").value),
            basePerKm: Number(document.getElementById("cfgCarroBaseKm").value),
            minPerKm: Number(document.getElementById("cfgCarroMinKm").value),
            longTripPerKm: Number(document.getElementById("cfgCarroLongKm").value)
          }
        },
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    showToast("Configuración guardada correctamente");
  } catch (err) {
    showToast("Error guardando configuración: " + err.message, true);
  }
});

import { auth, db, googleProvider } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  Timestamp,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { showToast, formatCOP, formatDate, escapeHtml, toDateObj } from "./utils.js";
import { DEFAULT_CONFIG } from "./pricing.js";

let inspectingUid = null;
let unsubUsers = null;
let unsubRecharges = null;
let unsubRides = null;

// Login Admin
document.getElementById("btnAdminGoogle").addEventListener("click", () => {
  signInWithPopup(auth, googleProvider).catch((e) => showToast(e.message, true));
});

document.getElementById("adminEmailForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = document.getElementById("adminEmail").value.trim();
  const pass = document.getElementById("adminPass").value;
  signInWithEmailAndPassword(auth, email, pass).catch((e) => showToast(e.message, true));
});

document.getElementById("btnAdminLogout").addEventListener("click", async () => {
  cleanupAdminListeners();
  await signOut(auth);
});

// Pestañas del Panel
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.remove("hidden");
  });
});

function cleanupAdminListeners() {
  if (unsubUsers) { unsubUsers(); unsubUsers = null; }
  if (unsubRecharges) { unsubRecharges(); unsubRecharges = null; }
  if (unsubRides) { unsubRides(); unsubRides = null; }
}

onAuthStateChanged(auth, async (user) => {
  const loginView = document.getElementById("adminLoginView");
  const dashView = document.getElementById("adminDashboardView");
  const logoutBtn = document.getElementById("btnAdminLogout");

  if (!user) {
    cleanupAdminListeners();
    loginView.classList.remove("hidden");
    dashView.classList.add("hidden");
    logoutBtn.classList.add("hidden");
    return;
  }

  try {
    const adminSnap = await getDoc(doc(db, "admins", user.uid));
    if (!adminSnap.exists()) {
      console.warn("UID sin acceso admin:", user.uid);
      showToast(`Sin permisos. Crea admins/${user.uid} en Firestore`, true);
      await signOut(auth);
      return;
    }

    loginView.classList.add("hidden");
    dashView.classList.remove("hidden");
    logoutBtn.classList.remove("hidden");
    initAdminDashboard();
  } catch (err) {
    showToast("Error verificando administrador: " + err.message, true);
  }
});

function initAdminDashboard() {
  listenUsers();
  listenRecharges();
  listenRides();
  loadSettingsForm();
}

// Visor ampliado seguro (funciona en navegador y WebView sin bloqueos de popups)
function openImagePreview(src) {
  const overlay = document.createElement("div");
  overlay.className = "modal";
  overlay.style.zIndex = "1200";
  overlay.innerHTML = `
    <div class="modal-content modal-lg stack" style="text-align:center;">
      <div class="row-between">
        <strong>Vista ampliada</strong>
        <button type="button" class="btn btn-sm btn-outline">Cerrar</button>
      </div>
      <img src="${src}" style="max-width:100%; max-height:75vh; object-fit:contain; border-radius:8px; background:#000;" />
    </div>
  `;
  const close = () => overlay.remove();
  overlay.querySelector("button").addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.body.appendChild(overlay);
}

// 1. USUARIOS, DOCUMENTOS Y VIGENCIA
document.getElementById("filterStatus").addEventListener("change", listenUsers);
document.getElementById("filterRole").addEventListener("change", listenUsers);

function listenUsers() {
  if (unsubUsers) unsubUsers();
  const q = query(collection(db, "users"), orderBy("createdAt", "desc"), limit(150));
  unsubUsers = onSnapshot(q, (snap) => {
    const fStatus = document.getElementById("filterStatus").value;
    const fRole = document.getElementById("filterRole").value;
    const container = document.getElementById("adminUsersList");
    container.innerHTML = "";

    const items = snap.docs
      .map((d) => d.data())
      .filter((u) => (fStatus === "all" || u.status === fStatus) && (fRole === "all" || u.role === fRole));

    if (!items.length) {
      container.innerHTML = '<p class="muted">No hay usuarios en este filtro.</p>';
      return;
    }

    items.forEach((u) => {
      const card = document.createElement("div");
      card.className = "card row-between";
      card.innerHTML = `
        <div>
          <strong>${escapeHtml(u.displayName)}</strong>
          <span class="badge">${u.role === "driver" ? "Conductor" : "Pasajero"}</span>
          <span class="badge">${escapeHtml(u.status)}</span>
          <div><small class="muted">${escapeHtml(u.phone)} · ${escapeHtml(u.email)}</small></div>
          <div><small class="muted">Saldo: ${formatCOP(u.balance)} · Vigencia: ${formatDate(u.accountExpiresAt)}</small></div>
        </div>
        <button class="btn btn-primary btn-sm">Revisar</button>
      `;
      card.querySelector("button").addEventListener("click", () => openInspectModal(u));
      container.appendChild(card);
    });
  });
}

async function openInspectModal(u) {
  inspectingUid = u.uid;
  document.getElementById("inspectName").textContent = `${u.displayName} (${u.role === "driver" ? "Conductor" : "Pasajero"})`;
  document.getElementById("inspectDetails").innerHTML = `
    <div><strong>Teléfono:</strong> ${escapeHtml(u.phone)} · <strong>Correo:</strong> ${escapeHtml(u.email)}</div>
    ${u.role === "driver" ? `<div><strong>Vehículo:</strong> ${escapeHtml(u.vehicleType)} · ${escapeHtml(u.vehicleModel)} (${escapeHtml(u.vehicleColor)}) · Placa: <strong>${escapeHtml(u.vehiclePlate)}</strong></div>` : ""}
    <div><strong>Estado actual:</strong> ${escapeHtml(u.status)} · <strong>Congelado:</strong> ${formatCOP(u.frozenBalance)}</div>
  `;

  // Prellenar fecha de vencimiento
  const expDate = toDateObj(u.accountExpiresAt);
  const dateInput = document.getElementById("inspectExpiryDate");
  if (expDate && !Number.isNaN(expDate.getTime())) {
    const yyyy = expDate.getFullYear();
    const mm = String(expDate.getMonth() + 1).padStart(2, "0");
    const dd = String(expDate.getDate()).padStart(2, "0");
    dateInput.value = `${yyyy}-${mm}-${dd}`;
  } else {
    dateInput.value = "";
  }

  document.getElementById("inspectBalance").value = Number(u.balance) || 0;
  document.getElementById("inspectNote").value = u.adminNote || "";

  const docsGrid = document.getElementById("inspectDocsGrid");
  docsGrid.innerHTML = '<p class="muted">Cargando documentos...</p>';
  document.getElementById("modalInspectUser").classList.remove("hidden");

  try {
    const docsSnap = await getDocs(collection(db, "users", u.uid, "documents"));
    docsGrid.innerHTML = "";
    if (docsSnap.empty) {
      docsGrid.innerHTML = '<p class="muted">Sin documentos cargados.</p>';
      return;
    }

    const labels = {
      cc_front: "Cédula (Frente)",
      cc_back: "Cédula (Reverso)",
      selfie: "Selfie",
      tp_front: "Tarjeta Propiedad (Frente)",
      tp_back: "Tarjeta Propiedad (Reverso)",
      extra_doc: "Documento Adicional / Renovación"
    };

    docsSnap.docs.forEach((d) => {
      const docData = d.data();
      const box = document.createElement("div");
      box.className = "inspect-doc-item stack";
      box.innerHTML = `
        <small><strong>${escapeHtml(labels[d.id] || d.id)}</strong></small>
        <img src="${docData.imageBase64}" alt="${escapeHtml(d.id)}" />
      `;
      box.querySelector("img").addEventListener("click", () => openImagePreview(docData.imageBase64));
      docsGrid.appendChild(box);
    });
  } catch (err) {
    docsGrid.innerHTML = `<p class="muted">Error cargando documentos: ${escapeHtml(err.message)}</p>`;
  }
}

document.getElementById("btnCloseInspect").addEventListener("click", () => {
  document.getElementById("modalInspectUser").classList.add("hidden");
  inspectingUid = null;
});

document.getElementById("btnApproveUser").addEventListener("click", async () => {
  if (!inspectingUid) return;
  const expiryVal = document.getElementById("inspectExpiryDate").value;
  if (!expiryVal) {
    return showToast("Debes asignar la fecha de caducidad / vigencia de la cuenta", true);
  }
  const balanceVal = Math.max(0, Math.round(Number(document.getElementById("inspectBalance").value) || 0));
  const note = document.getElementById("inspectNote").value.trim();
  const expTimestamp = Timestamp.fromDate(new Date(`${expiryVal}T23:59:59`));

  try {
    await updateDoc(doc(db, "users", inspectingUid), {
      status: "approved",
      accountExpiresAt: expTimestamp,
      balance: balanceVal,
      adminNote: note,
      updatedAt: serverTimestamp()
    });
    showToast("Usuario aprobado y vigencia actualizada");
    document.getElementById("modalInspectUser").classList.add("hidden");
  } catch (err) {
    showToast("Error aprobando: " + err.message, true);
  }
});

document.getElementById("btnExtraVerifyUser").addEventListener("click", async () => {
  if (!inspectingUid) return;
  const note = document.getElementById("inspectNote").value.trim();
  if (!note) {
    return showToast("Escribe en la nota qué documento adicional debe subir", true);
  }
  try {
    await updateDoc(doc(db, "users", inspectingUid), {
      status: "needs_extra",
      adminNote: note,
      updatedAt: serverTimestamp()
    });
    showToast("Verificación adicional solicitada al usuario");
    document.getElementById("modalInspectUser").classList.add("hidden");
  } catch (err) {
    showToast("Error: " + err.message, true);
  }
});

document.getElementById("btnSaveBalanceOnly").addEventListener("click", async () => {
  if (!inspectingUid) return;
  const balanceVal = Math.max(0, Math.round(Number(document.getElementById("inspectBalance").value) || 0));
  try {
    await updateDoc(doc(db, "users", inspectingUid), {
      balance: balanceVal,
      updatedAt: serverTimestamp()
    });
    showToast("Saldo actualizado");
    document.getElementById("modalInspectUser").classList.add("hidden");
  } catch (err) {
    showToast("Error guardando saldo: " + err.message, true);
  }
});

document.getElementById("btnBlockUser").addEventListener("click", async () => {
  if (!inspectingUid) return;
  const note = document.getElementById("inspectNote").value.trim() || "Cuenta suspendida por administración";
  try {
    await updateDoc(doc(db, "users", inspectingUid), {
      status: "blocked",
      adminNote: note,
      updatedAt: serverTimestamp()
    });
    showToast("Usuario bloqueado");
    document.getElementById("modalInspectUser").classList.add("hidden");
  } catch (err) {
    showToast("Error bloqueando: " + err.message, true);
  }
});

// 2. RECARGAS BRE-B
document.getElementById("filterRechargeStatus").addEventListener("change", listenRecharges);

function listenRecharges() {
  if (unsubRecharges) unsubRecharges();
  const q = query(collection(db, "recharges"), orderBy("createdAt", "desc"), limit(100));
  unsubRecharges = onSnapshot(q, (snap) => {
    const fStatus = document.getElementById("filterRechargeStatus").value;
    const list = document.getElementById("adminRechargesList");
    list.innerHTML = "";

    const items = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => r.status === fStatus);

    if (!items.length) {
      list.innerHTML = '<p class="muted">No hay recargas en este estado.</p>';
      return;
    }

    items.forEach((r) => {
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
        <img src="${r.receiptBase64}" style="max-height:180px; object-fit:contain; border-radius:8px; background:#000; cursor:pointer;" />
        ${r.status === "pending" ? `
          <div class="row-2">
            <button class="btn btn-primary btn-approve">Aprobar y cargar saldo</button>
            <button class="btn btn-danger btn-reject">Rechazar</button>
          </div>
        ` : ""}
      `;

      card.querySelector("img").addEventListener("click", () => openImagePreview(r.receiptBase64));

      if (r.status === "pending") {
        card.querySelector(".btn-approve").addEventListener("click", () => approveBrebRecharge(r));
        card.querySelector(".btn-reject").addEventListener("click", () => rejectBrebRecharge(r.id));
      }
      list.appendChild(card);
    });
  });
}

async function approveBrebRecharge(recharge) {
  try {
    await runTransaction(db, async (tx) => {
      const recRef = doc(db, "recharges", recharge.id);
      const userRef = doc(db, "users", recharge.driverId);
      const recSnap = await tx.get(recRef);
      const userSnap = await tx.get(userRef);

      if (!recSnap.exists() || !userSnap.exists()) throw new Error("Registro no encontrado");
      if (recSnap.data().status !== "pending") throw new Error("Esta recarga ya fue procesada");

      const currentBalance = Number(userSnap.data().balance) || 0;
      tx.update(userRef, {
        balance: currentBalance + Number(recharge.amount),
        updatedAt: serverTimestamp()
      });
      tx.update(recRef, {
        status: "approved",
        reviewedAt: serverTimestamp()
      });
    });
    showToast(`Recarga aprobada (+${formatCOP(recharge.amount)})`);
  } catch (err) {
    showToast("Error aprobando recarga: " + err.message, true);
  }
}

async function rejectBrebRecharge(rechargeId) {
  const reason = prompt("Motivo del rechazo (opcional):", "Comprobante no coincide con Bre-B");
  if (reason === null) return;
  try {
    await updateDoc(doc(db, "recharges", rechargeId), {
      status: "rejected",
      adminNote: reason,
      reviewedAt: serverTimestamp()
    });
    showToast("Recarga rechazada");
  } catch (err) {
    showToast("Error rechazando: " + err.message, true);
  }
}

// 3. MONITOR DE VIAJES
function listenRides() {
  if (unsubRides) unsubRides();
  const q = query(collection(db, "rides"), orderBy("createdAt", "desc"), limit(50));
  unsubRides = onSnapshot(q, (snap) => {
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
        <small class="muted">${escapeHtml(r.origin?.address)} → ${escapeHtml(r.destination?.address)}</small>
        <div class="row-between">
          <small>${(r.vehicleType || "").toUpperCase()} · ${r.distanceKm} km</small>
          <strong>${formatCOP(r.finalPrice)} (Comisión: ${formatCOP(r.commissionAmount)})</strong>
        </div>
      `;
      list.appendChild(card);
    });
  });
}

// 4. CONFIGURACIÓN DE TARIFAS Y LLAVE BRE-B
async function loadSettingsForm() {
  let cfg = structuredClone(DEFAULT_CONFIG);
  try {
    const snap = await getDoc(doc(db, "settings", "config"));
    if (snap.exists()) {
      const data = snap.data();
      cfg = {
        ...cfg,
        ...data,
        pricing: {
          moto: { ...cfg.pricing.moto, ...(data.pricing?.moto || {}) },
          carro: { ...cfg.pricing.carro, ...(data.pricing?.carro || {}) }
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
  const payload = {
    brebKey: document.getElementById("cfgBrebKey").value.trim(),
    brebHolder: document.getElementById("cfgBrebHolder").value.trim(),
    commissionRate: Number(document.getElementById("cfgCommission").value) || 0.10,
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
  };

  try {
    await setDoc(doc(db, "settings", "config"), payload);
    showToast("Configuración guardada correctamente");
  } catch (err) {
    showToast("Error guardando configuración: " + err.message, true);
  }
});

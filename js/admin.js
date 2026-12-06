import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  runTransaction,
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  formatCOP,
  formatDateTime,
  getTimestampMillis,
  formatRating,
  isExpiredDate,
  showToast,
  setButtonLoading,
  escapeHTML,
  DOC_LABELS,
  RIDE_STATUS_LABELS,
  DEFAULT_CONFIG
} from "./utils.js";

let adminUser = null;
let adminProfile = null;
let authReady = false;
let panelUnlocked = false;
let listenersStarted = false;
let failedCodeAttempts = 0;

let allDrivers = [];
let driverFilter = "pending_approval";
const driverDocsCache = new Map();

let allRecharges = [];
let rechargeFilter = "pending";

let allCancellations = [];
let cancellationFilter = "pending";

let allRides = [];
let rideFilter = "all";

let allPassengers = [];

function getRequiredAccessCode() {
  return String.fromCharCode(49, 49, 50, 49, 56, 53, 53, 48, 54, 54, 78, 69, 88, 73, 65);
}

function showPopupCodeStep(errMsg = "") {
  panelUnlocked = false;
  document.getElementById("admin-protected-app").classList.add("hidden");
  document.getElementById("admin-protected-app").style.display = "none";
  document.getElementById("access-code-modal").classList.remove("hidden");
  document.title = "NEXIA — Acceso Restringido";

  const errEl = document.getElementById("popup-code-error");
  if (errMsg) {
    errEl.textContent = errMsg;
    errEl.classList.remove("hidden");
  } else {
    errEl.classList.add("hidden");
  }
}

async function openProtectedPanel() {
  if (panelUnlocked) return;
  panelUnlocked = true;

  document.getElementById("access-code-modal").classList.add("hidden");
  const appWrap = document.getElementById("admin-protected-app");
  appWrap.classList.remove("hidden");
  appWrap.style.display = "block";
  document.title = "NEXIA — Panel Operativo";

  if (adminProfile) {
    document.getElementById("admin-auth-warning").classList.add("hidden");
    document.getElementById("admin-user-label").textContent = adminProfile.name || adminUser?.email || "";
    document.getElementById("admin-role-badge").textContent =
      adminProfile.role === "superadmin" ? "CONTROL" : "SOPORTE";

    if (adminProfile.role !== "superadmin") {
      document.querySelectorAll(".superadmin-only").forEach((el) => el.classList.add("hidden"));
    } else {
      document.querySelectorAll(".superadmin-only").forEach((el) => el.classList.remove("hidden"));
      await loadRatesForm();
      if (!listenersStarted) listenSupportAgents();
    }
  } else {
    document.getElementById("admin-auth-warning").classList.remove("hidden");
    document.getElementById("admin-user-label").textContent = "Sin sesión";
    document.getElementById("admin-role-badge").textContent = "PRUEBA";
  }

  if (!listenersStarted) {
    listenersStarted = true;
    listenDriversKYC();
    listenRecharges();
    listenCancellations();
    listenAdminRides();
    listenPassengers();
  }
}

async function evaluateAndOpen() {
  if (sessionStorage.getItem("nexia_adm_code_ok") !== "1") {
    showPopupCodeStep();
    return;
  }

  const user = auth.currentUser;
  if (user) {
    try {
      const uSnap = await getDoc(doc(db, "users", user.uid));
      if (uSnap.exists()) {
        const profile = uSnap.data();
        if (profile.blocked) {
          await signOut(auth);
          window.location.replace("index.html");
          return;
        }
        if (profile.role === "driver") {
          window.location.replace("driver.html");
          return;
        }
        if (profile.role === "passenger") {
          window.location.replace("passenger.html");
          return;
        }
        if (["superadmin", "support"].includes(profile.role)) {
          adminUser = user;
          adminProfile = profile;
        }
      }
    } catch (err) {
      showToast("Error leyendo perfil: " + err.message, "error");
    }
  } else {
    adminUser = null;
    adminProfile = null;
  }

  await openProtectedPanel();
}

document.getElementById("form-popup-code").addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = document.getElementById("popup-code-input");
  const entered = inp.value.trim();

  if (entered !== getRequiredAccessCode()) {
    failedCodeAttempts++;
    inp.value = "";
    if (failedCodeAttempts >= 5) {
      sessionStorage.removeItem("nexia_adm_code_ok");
      window.location.replace("index.html");
      return;
    }
    showPopupCodeStep(`Código incorrecto (intento ${failedCodeAttempts} de 5).`);
    return;
  }

  failedCodeAttempts = 0;
  inp.value = "";
  sessionStorage.setItem("nexia_adm_code_ok", "1");

  const btn = document.getElementById("btn-popup-verify");
  setButtonLoading(btn, true, "Cargando...");
  await evaluateAndOpen();
  setButtonLoading(btn, false);
});

document.getElementById("btn-lock-panel").addEventListener("click", () => {
  sessionStorage.removeItem("nexia_adm_code_ok");
  showPopupCodeStep();
});

document.getElementById("btn-logout").addEventListener("click", async () => {
  sessionStorage.removeItem("nexia_adm_code_ok");
  await signOut(auth);
  window.location.replace("index.html");
});

onAuthStateChanged(auth, async () => {
  authReady = true;
  if (sessionStorage.getItem("nexia_adm_code_ok") === "1") {
    panelUnlocked = false;
    await evaluateAndOpen();
  } else {
    showPopupCodeStep();
  }
});

// ================= VISOR MODAL =================
let viewerZoom = 1;
let viewerDeg = 0;

function openImageViewer(title, src) {
  if (!src) return;
  viewerZoom = 1;
  viewerDeg = 0;
  document.getElementById("viewer-title").textContent = title || "Documento";
  const img = document.getElementById("viewer-img");
  img.src = src;
  applyViewerTransform();
  document.getElementById("img-viewer-modal").classList.remove("hidden");
}

function closeImageViewer() {
  document.getElementById("img-viewer-modal").classList.add("hidden");
  document.getElementById("viewer-img").src = "";
}

function applyViewerTransform() {
  document.getElementById("viewer-img").style.transform = `scale(${viewerZoom}) rotate(${viewerDeg}deg)`;
}

document.getElementById("btn-viewer-close").addEventListener("click", closeImageViewer);
document.getElementById("btn-viewer-zoom-in").addEventListener("click", () => {
  viewerZoom = Math.min(3, viewerZoom + 0.25);
  applyViewerTransform();
});
document.getElementById("btn-viewer-zoom-out").addEventListener("click", () => {
  viewerZoom = Math.max(0.5, viewerZoom - 0.25);
  applyViewerTransform();
});
document.getElementById("btn-viewer-rotate").addEventListener("click", () => {
  viewerDeg = (viewerDeg + 90) % 360;
  applyViewerTransform();
});
document.getElementById("btn-viewer-reset").addEventListener("click", () => {
  viewerZoom = 1;
  viewerDeg = 0;
  applyViewerTransform();
});
document.getElementById("img-viewer-modal").addEventListener("click", (e) => {
  if (e.target.id === "img-viewer-modal") closeImageViewer();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeImageViewer();
});

// Pestañas principales
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    ["drivers", "recharges", "cancellations", "rides", "passengers", "rates", "support"].forEach((sec) => {
      document.getElementById("sec-" + sec).classList.toggle("hidden", sec !== target);
    });
  });
});

// ================= CONDUCTORES =================
document.querySelectorAll(".drv-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".drv-filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    driverFilter = btn.dataset.filter;
    renderDriversList();
  });
});

document.getElementById("drv-search-input").addEventListener("input", renderDriversList);

async function loadDriverKycDocs(driverId, legacyDocs = {}) {
  if (driverDocsCache.has(driverId)) return driverDocsCache.get(driverId);
  const docsObj = { ...legacyDocs };
  try {
    const snap = await getDocs(collection(db, "users", driverId, "kycDocs"));
    snap.forEach((d) => {
      const data = d.data();
      if (data?.image) docsObj[d.id] = data.image;
    });
  } catch (_) {}
  driverDocsCache.set(driverId, docsObj);
  return docsObj;
}

function renderDriverDocsIntoContainer(container, driverName, docsObj) {
  const keys = ["cedFront", "cedBack", "propFront", "propBack", "platePhoto", "selfie"];
  container.innerHTML = "";
  keys.forEach((k) => {
    const label = DOC_LABELS[k] || k;
    const item = document.createElement("div");
    item.className = "doc-thumb-card";
    if (docsObj[k]) {
      item.innerHTML = `
        <div style="font-size:0.72rem;font-weight:700;margin-bottom:4px;">${escapeHTML(label)}</div>
        <img src="${docsObj[k]}" class="doc-preview" alt="${escapeHTML(label)}" />
        <div style="font-size:0.7rem;color:var(--primary);margin-top:3px;">Clic para ampliar</div>
      `;
      item.querySelector("img").addEventListener("click", () => openImageViewer(`${driverName} — ${label}`, docsObj[k]));
    } else {
      item.innerHTML = `<div style="font-size:0.72rem;font-weight:700;">${escapeHTML(label)}</div><div style="font-size:0.75rem;color:var(--danger);padding:20px 4px;">Sin archivo</div>`;
    }
    container.appendChild(item);
  });
}

function renderDriversList() {
  const container = document.getElementById("drivers-kyc-list");
  const term = document.getElementById("drv-search-input").value.trim().toLowerCase();
  container.innerHTML = "";

  const filtered = allDrivers.filter((drv) => {
    if (driverFilter === "blocked") { if (!drv.blocked) return false; }
    else if (driverFilter !== "all") { if (drv.kycStatus !== driverFilter) return false; }
    if (term) {
      const hay = [drv.name, drv.phone, drv.email, drv.vehicle?.plate, drv.vehicle?.model].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay conductores en esta vista.</p>`;
    return;
  }

  filtered.forEach((drv) => {
    const exp = drv.expirations || {};
    const statusBadge = drv.kycStatus === "approved" ? "badge-success" : drv.kycStatus === "rejected" ? "badge-danger" : "badge-warning";
    const card = document.createElement("div");
    card.style.cssText = "border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:12px;background:#FAFBFD;";
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
        <div>
          <strong style="font-size:0.96rem;">${escapeHTML(drv.name || "Conductor")}</strong>
          <span class="rating-pill">${escapeHTML(formatRating(drv.ratingSum, drv.ratingCount))}</span>
          ${drv.blocked ? `<span class="badge badge-danger">BLOQUEADO</span>` : ""}
          <div style="font-size:0.8rem;color:var(--text-muted);margin-top:3px;">Tel: ${escapeHTML(drv.phone || "—")} · ${escapeHTML(drv.email || "")}</div>
          <div style="font-size:0.8rem;margin-top:2px;">Vehículo: <strong>${escapeHTML(drv.vehicle?.category || "")}</strong> · Placa: <strong>${escapeHTML(drv.vehicle?.plate || "")}</strong> · ${escapeHTML(drv.vehicle?.model || "")} (${escapeHTML(drv.vehicle?.color || "")})</div>
          <div style="font-size:0.8rem;margin-top:3px;">Saldo: <strong style="color:var(--primary);">${formatCOP(drv.walletBalance || 0)}</strong> · KYC: <span class="badge ${statusBadge}">${escapeHTML(drv.kycStatus)}</span></div>
          ${drv.kycRejectionReason ? `<div style="font-size:0.78rem;color:var(--danger);margin-top:3px;">Motivo rechazo: ${escapeHTML(drv.kycRejectionReason)}</div>` : ""}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-success btn-sm btn-approve" type="button">Aprobar y Guardar Fechas</button>
          <button class="btn btn-danger btn-sm btn-reject" type="button">Rechazar</button>
          <button class="btn btn-secondary btn-sm btn-toggle-block" type="button">${drv.blocked ? "Desbloquear" : "Bloquear"}</button>
        </div>
      </div>
      <div class="grid-3" style="margin-bottom:10px;">
        <div class="form-group" style="margin-bottom:0;"><label>Vencimiento Licencia *</label><input type="date" class="exp-license" value="${escapeHTML(exp.licenseExp || "")}" /></div>
        <div class="form-group" style="margin-bottom:0;"><label>Vencimiento SOAT *</label><input type="date" class="exp-soat" value="${escapeHTML(exp.soatExp || "")}" /></div>
        <div class="form-group" style="margin-bottom:0;"><label>Vencimiento Tecnomecánica *</label><input type="date" class="exp-tech" value="${escapeHTML(exp.techExp || "")}" /></div>
      </div>
      <div class="form-group" style="margin-bottom:10px;">
        <label>Observación / Motivo de rechazo</label>
        <input type="text" class="reject-reason-inp" placeholder="Ej. Foto borrosa o SOAT vencido" value="${escapeHTML(drv.kycRejectionReason || "")}" />
      </div>
      ${
        adminProfile?.role === "superadmin"
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px;padding:8px;background:#fff;border:1px solid var(--border);border-radius:9px;">
              <span style="font-size:0.78rem;font-weight:700;">Ajuste saldo:</span>
              <input type="number" class="adj-amount-inp" placeholder="5000 o -5000" style="width:140px;padding:6px 8px;" />
              <input type="text" class="adj-note-inp" placeholder="Motivo" style="flex:1;min-width:150px;padding:6px 8px;" />
              <button class="btn btn-primary btn-sm btn-adj-wallet" type="button">Aplicar</button>
            </div>`
          : ""
      }
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong style="font-size:0.82rem;">Documentos KYC (clic para ampliar)</strong>
        <button class="btn btn-secondary btn-sm btn-load-docs" type="button">Ver Documentos</button>
      </div>
      <div class="docs-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;"></div>
    `;

    const docsGrid = card.querySelector(".docs-grid");
    const btnLoadDocs = card.querySelector(".btn-load-docs");
    const showDocs = async () => {
      btnLoadDocs.disabled = true;
      btnLoadDocs.textContent = "Cargando...";
      const docsObj = await loadDriverKycDocs(drv.id, drv.docs || {});
      renderDriverDocsIntoContainer(docsGrid, drv.name || "Conductor", docsObj);
      btnLoadDocs.classList.add("hidden");
    };
    btnLoadDocs.addEventListener("click", showDocs);
    if (drv.kycStatus === "pending_approval") showDocs();

    card.querySelector(".btn-approve").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const licenseExp = card.querySelector(".exp-license").value;
      const soatExp = card.querySelector(".exp-soat").value;
      const techExp = card.querySelector(".exp-tech").value;
      if (!licenseExp || !soatExp || !techExp) return showToast("Ingresa las 3 fechas antes de aprobar.", "warning");
      if (isExpiredDate(licenseExp) || isExpiredDate(soatExp) || isExpiredDate(techExp)) return showToast("Hay fechas vencidas.", "warning");
      setButtonLoading(btn, true, "Aprobando...");
      try {
        await updateDoc(doc(db, "users", drv.id), { kycStatus: "approved", kycRejectionReason: "", expirations: { licenseExp, soatExp, techExp } });
        showToast(`Conductor ${drv.name} aprobado.`, "success");
      } catch (err) {
        showToast("Error: " + err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    card.querySelector(".btn-reject").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const reason = card.querySelector(".reject-reason-inp").value.trim();
      if (!reason) return showToast("Escribe el motivo del rechazo.", "warning");
      setButtonLoading(btn, true, "Rechazando...");
      try {
        await updateDoc(doc(db, "users", drv.id), { kycStatus: "rejected", kycRejectionReason: reason, isOnline: false });
        showToast(`Conductor ${drv.name} rechazado.`, "warning");
      } catch (err) {
        showToast("Error: " + err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    card.querySelector(".btn-toggle-block").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const nextBlocked = !drv.blocked;
      setButtonLoading(btn, true, "...");
      try {
        await updateDoc(doc(db, "users", drv.id), { blocked: nextBlocked, isOnline: nextBlocked ? false : drv.isOnline });
        showToast(nextBlocked ? "Conductor bloqueado." : "Conductor desbloqueado.", "info");
      } catch (err) {
        showToast("Error: " + err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });

    const btnAdj = card.querySelector(".btn-adj-wallet");
    if (btnAdj) {
      btnAdj.addEventListener("click", async () => {
        const amt = Number(card.querySelector(".adj-amount-inp").value);
        const note = card.querySelector(".adj-note-inp").value.trim() || "Ajuste manual administrativo";
        if (!amt || isNaN(amt)) return showToast("Monto inválido.", "warning");
        setButtonLoading(btnAdj, true, "...");
        try {
          await runTransaction(db, async (tx) => {
            const drvRef = doc(db, "users", drv.id);
            const txRef = doc(collection(db, "users", drv.id, "walletTransactions"));
            const dSnap = await tx.get(drvRef);
            if (!dSnap.exists()) throw new Error("Conductor no encontrado.");
            const newBal = Number(dSnap.data().walletBalance || 0) + amt;
            tx.update(drvRef, { walletBalance: newBal });
            tx.set(txRef, { type: "adjustment", amount: amt, balanceAfter: newBal, description: note, rideId: null, rechargeId: null, createdBy: adminUser.uid, createdAt: serverTimestamp() });
          });
          showToast(`Ajuste de ${formatCOP(amt)} aplicado.`, "success");
        } catch (err) {
          showToast("Error: " + err.message, "error");
        } finally {
          setButtonLoading(btnAdj, false);
        }
      });
    }

    container.appendChild(card);
  });
}

function listenDriversKYC() {
  onSnapshot(
    query(collection(db, "users"), where("role", "==", "driver")),
    (snap) => {
      const arr = [];
      snap.forEach((d) => arr.push({ id: d.id, ...d.data() }));
      arr.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
      allDrivers = arr;
      renderDriversList();
    },
    (err) => showToast("Conductores: " + err.message, "error")
  );
}

// ================= RECARGAS =================
document.querySelectorAll(".rec-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".rec-filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    rechargeFilter = btn.dataset.filter;
    renderRechargesList();
  });
});

function renderRechargesList() {
  const container = document.getElementById("recharges-list");
  container.innerHTML = "";
  const filtered = allRecharges.filter((r) => (rechargeFilter === "pending" ? r.status === "pending" : r.status !== "pending"));
  if (!filtered.length) {
    container.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay recargas en esta vista.</p>`;
    return;
  }

  filtered.forEach((r) => {
    const badgeCls = r.status === "approved" ? "badge-success" : r.status === "rejected" ? "badge-danger" : "badge-warning";
    const statusTxt = r.status === "approved" ? "Aprobada" : r.status === "rejected" ? "Rechazada" : "Pendiente";
    const box = document.createElement("div");
    box.style.cssText = "border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:10px;background:#FAFBFD;";
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
        <div>
          <strong>${escapeHTML(r.driverName || r.driverId)}</strong> ${r.driverPhone ? `(${escapeHTML(r.driverPhone)})` : ""} ·
          Monto: <strong style="color:var(--primary)">${formatCOP(r.amount)}</strong> <span class="badge ${badgeCls}">${statusTxt}</span>
          <div style="font-size:0.76rem;color:var(--text-muted);margin-top:2px;">Enviada: ${escapeHTML(formatDateTime(r.createdAt))}</div>
          ${r.reviewNote ? `<div style="font-size:0.78rem;color:var(--danger);margin-top:3px;">Nota: ${escapeHTML(r.reviewNote)}</div>` : ""}
        </div>
        ${
          r.status === "pending"
            ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <input type="text" class="rec-note-inp" placeholder="Nota opcional" style="width:170px;padding:6px 8px;" />
                <button class="btn btn-success btn-sm btn-rec-ok" type="button">Aprobar</button>
                <button class="btn btn-danger btn-sm btn-rec-no" type="button">Rechazar</button>
              </div>`
            : ""
        }
      </div>
      ${r.proofImage ? `<div style="margin-top:8px;"><img src="${r.proofImage}" class="doc-preview" style="max-width:240px;" alt="Comprobante" /></div>` : ""}
    `;
    const img = box.querySelector("img");
    if (img) img.addEventListener("click", () => openImageViewer(`Comprobante — ${r.driverName || ""}`, r.proofImage));

    if (r.status === "pending") {
      box.querySelector(".btn-rec-ok").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        setButtonLoading(btn, true, "...");
        try {
          await runTransaction(db, async (tx) => {
            const recRef = doc(db, "recharges", r.id);
            const drvRef = doc(db, "users", r.driverId);
            const txRef = doc(collection(db, "users", r.driverId, "walletTransactions"));
            const recSnap = await tx.get(recRef);
            const drvSnap = await tx.get(drvRef);
            if (!recSnap.exists() || !drvSnap.exists()) throw new Error("Registro no encontrado.");
            if (recSnap.data().status !== "pending") throw new Error("Ya procesada.");
            const amt = Number(recSnap.data().amount || 0);
            const newBal = Number(drvSnap.data().walletBalance || 0) + amt;
            tx.update(recRef, { status: "approved", reviewedBy: adminUser?.uid || "admin", reviewedAt: serverTimestamp() });
            tx.update(drvRef, { walletBalance: newBal });
            tx.set(txRef, { type: "recharge", amount: amt, balanceAfter: newBal, description: "Recarga manual aprobada", rideId: null, rechargeId: r.id, createdBy: adminUser?.uid || "admin", createdAt: serverTimestamp() });
          });
          showToast(`Recarga de ${formatCOP(r.amount)} acreditada.`, "success");
        } catch (err) {
          showToast("Error: " + err.message, "error");
          setButtonLoading(btn, false);
        }
      });

      box.querySelector(".btn-rec-no").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        const note = box.querySelector(".rec-note-inp").value.trim() || "Comprobante no válido";
        setButtonLoading(btn, true, "...");
        try {
          await runTransaction(db, async (tx) => {
            const recRef = doc(db, "recharges", r.id);
            const recSnap = await tx.get(recRef);
            if (!recSnap.exists() || recSnap.data().status !== "pending") throw new Error("Ya procesada.");
            tx.update(recRef, { status: "rejected", reviewNote: note, reviewedBy: adminUser?.uid || "admin", reviewedAt: serverTimestamp() });
          });
          showToast("Recarga rechazada.", "warning");
        } catch (err) {
          showToast("Error: " + err.message, "error");
          setButtonLoading(btn, false);
        }
      });
    }
    container.appendChild(box);
  });
}

function listenRecharges() {
  onSnapshot(
    collection(db, "recharges"),
    (snap) => {
      const arr = [];
      snap.forEach((d) => arr.push({ id: d.id, ...d.data() }));
      arr.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
      allRecharges = arr;
      renderRechargesList();
    },
    (err) => showToast("Recargas: " + err.message, "error")
  );
}

// ================= CANCELACIONES =================
document.querySelectorAll(".can-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".can-filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    cancellationFilter = btn.dataset.filter;
    renderCancellationsList();
  });
});

function renderCancellationsList() {
  const container = document.getElementById("cancellations-list");
  container.innerHTML = "";
  const filtered = allCancellations.filter((c) => (cancellationFilter === "pending" ? c.status === "pending" : c.status !== "pending"));
  if (!filtered.length) {
    container.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay cancelaciones en esta vista.</p>`;
    return;
  }

  filtered.forEach((c) => {
    const badgeCls = c.status === "refund_approved" ? "badge-success" : c.status === "refund_rejected" ? "badge-danger" : "badge-warning";
    const statusTxt = c.status === "refund_approved" ? "Aprobado" : c.status === "refund_rejected" ? "Rechazado" : "Pendiente";
    const div = document.createElement("div");
    div.style.cssText = "border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:10px;background:#FAFBFD;";
    div.innerHTML = `
      <div>
        <strong>Viaje:</strong> ${escapeHTML(c.rideId)} · <strong>Reportó:</strong> ${escapeHTML(c.userName || c.role)} (${escapeHTML(c.role)}) ·
        <span class="badge ${badgeCls}">${statusTxt}</span>
        <div style="font-size:0.82rem;margin-top:3px;">Valor: <strong>${formatCOP(c.agreedPrice || 0)}</strong> · Motivo: ${escapeHTML(c.reason || "")}</div>
        <div style="font-size:0.75rem;color:var(--text-muted);margin-top:2px;">${escapeHTML(formatDateTime(c.createdAt))}${c.refundAmount ? ` · Compensación: ${formatCOP(c.refundAmount)}` : ""}${c.adminNote ? ` · Nota: ${escapeHTML(c.adminNote)}` : ""}</div>
      </div>
      ${
        c.status === "pending"
          ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px;">
              <input type="number" class="can-refund-inp" value="0" min="0" step="500" style="width:140px;padding:6px 8px;" />
              <input type="text" class="can-note-inp" placeholder="Nota administrativa" style="flex:1;min-width:160px;padding:6px 8px;" />
              <button class="btn btn-success btn-sm btn-refund" type="button">Aprobar</button>
              <button class="btn btn-danger btn-sm btn-deny-refund" type="button">Rechazar</button>
            </div>`
          : ""
      }
    `;

    if (c.status === "pending") {
      div.querySelector(".btn-refund").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        const refundAmt = Math.max(0, Number(div.querySelector(".can-refund-inp").value || 0));
        const adminNote = div.querySelector(".can-note-inp").value.trim();
        setButtonLoading(btn, true, "...");
        try {
          await runTransaction(db, async (tx) => {
            const canRef = doc(db, "cancellations", c.id);
            const rideRef = doc(db, "rides", c.rideId);
            const canSnap = await tx.get(canRef);
            if (!canSnap.exists() || canSnap.data().status !== "pending") throw new Error("Ya resuelta.");
            let drvRef = null;
            let drvSnap = null;
            if (refundAmt > 0 && c.driverId) {
              drvRef = doc(db, "users", c.driverId);
              drvSnap = await tx.get(drvRef);
            }
            tx.update(canRef, { status: "refund_approved", refundAmount: refundAmt, adminNote, reviewedBy: adminUser?.uid || "admin", reviewedAt: serverTimestamp() });
            tx.update(rideRef, { status: "cancelled" });
            if (refundAmt > 0 && drvRef && drvSnap?.exists()) {
              const newBal = Number(drvSnap.data().walletBalance || 0) + refundAmt;
              tx.update(drvRef, { walletBalance: newBal });
              tx.set(doc(collection(db, "users", c.driverId, "walletTransactions")), {
                type: "refund", amount: refundAmt, balanceAfter: newBal, description: `Compensación viaje ${c.rideId.slice(0, 6)}`, rideId: c.rideId, rechargeId: null, createdBy: adminUser?.uid || "admin", createdAt: serverTimestamp()
              });
            }
          });
          showToast("Cancelación aprobada.", "success");
        } catch (err) {
          showToast("Error: " + err.message, "error");
          setButtonLoading(btn, false);
        }
      });

      div.querySelector(".btn-deny-refund").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        const adminNote = div.querySelector(".can-note-inp").value.trim() || "Sin compensación";
        setButtonLoading(btn, true, "...");
        try {
          await runTransaction(db, async (tx) => {
            const canRef = doc(db, "cancellations", c.id);
            const rideRef = doc(db, "rides", c.rideId);
            const canSnap = await tx.get(canRef);
            if (!canSnap.exists() || canSnap.data().status !== "pending") throw new Error("Ya resuelta.");
            tx.update(canRef, { status: "refund_rejected", adminNote, reviewedBy: adminUser?.uid || "admin", reviewedAt: serverTimestamp() });
            tx.update(rideRef, { status: "cancelled" });
          });
          showToast("Reembolso rechazado.", "warning");
        } catch (err) {
          showToast("Error: " + err.message, "error");
          setButtonLoading(btn, false);
        }
      });
    }
    container.appendChild(div);
  });
}

function listenCancellations() {
  onSnapshot(
    collection(db, "cancellations"),
    (snap) => {
      const arr = [];
      snap.forEach((d) => arr.push({ id: d.id, ...d.data() }));
      arr.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
      allCancellations = arr;
      renderCancellationsList();
    },
    (err) => showToast("Cancelaciones: " + err.message, "error")
  );
}

// ================= VIAJES Y FINANZAS =================
document.querySelectorAll(".ride-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".ride-filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    rideFilter = btn.dataset.filter;
    renderAdminRides();
  });
});

function renderAdminRides() {
  let completedCount = 0;
  let totalVolume = 0;
  let totalComm = 0;
  allRides.forEach((r) => {
    if (r.status === "completed") {
      completedCount++;
      totalVolume += Number(r.agreedPrice || 0);
      totalComm += Number(r.commissionDeducted || 0);
    }
  });
  document.getElementById("adm-stat-total-rides").textContent = String(allRides.length);
  document.getElementById("adm-stat-completed").textContent = String(completedCount);
  document.getElementById("adm-stat-volume").textContent = formatCOP(totalVolume);
  document.getElementById("adm-stat-commissions").textContent = formatCOP(totalComm);

  const filtered = allRides.filter((r) => {
    if (rideFilter === "completed") return r.status === "completed";
    if (rideFilter === "cancelled") return String(r.status || "").startsWith("cancelled");
    if (rideFilter === "active") return ["searching", "accepted", "arrived", "in_progress"].includes(r.status);
    return true;
  });

  const container = document.getElementById("admin-rides-list");
  if (!filtered.length) {
    container.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay viajes en este filtro.</p>`;
    return;
  }

  container.innerHTML = `
    <table>
      <thead><tr><th>Fecha</th><th>Cat.</th><th>Pasajero</th><th>Conductor</th><th>Ruta</th><th>Valor</th><th>Comisión</th><th>Estado</th></tr></thead>
      <tbody>
        ${filtered.slice(0, 50).map((r) => {
          const st = RIDE_STATUS_LABELS[r.status] || r.status;
          const badge = r.status === "completed" ? "badge-success" : String(r.status || "").startsWith("cancelled") ? "badge-danger" : "badge-info";
          return `<tr>
            <td>${escapeHTML(formatDateTime(r.createdAt))}</td>
            <td>${escapeHTML(String(r.category || "").toUpperCase())}</td>
            <td>${escapeHTML(r.passengerName || "—")}</td>
            <td>${escapeHTML(r.driverInfo?.name || "Sin asignar")}</td>
            <td style="max-width:240px;">${escapeHTML(r.origin?.label || "")} ➔ ${escapeHTML(r.dest?.label || "")}</td>
            <td><strong>${formatCOP(r.agreedPrice || r.offeredPrice)}</strong></td>
            <td>${r.commissionDeducted ? formatCOP(r.commissionDeducted) : "—"}</td>
            <td><span class="badge ${badge}">${escapeHTML(st)}</span></td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;
}

function listenAdminRides() {
  onSnapshot(
    collection(db, "rides"),
    (snap) => {
      const arr = [];
      snap.forEach((d) => arr.push({ id: d.id, ...d.data() }));
      arr.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
      allRides = arr;
      renderAdminRides();
    },
    (err) => showToast("Viajes: " + err.message, "error")
  );
}

// ================= PASAJEROS =================
document.getElementById("pax-search-input").addEventListener("input", renderPassengersList);

function renderPassengersList() {
  const container = document.getElementById("passengers-list");
  const term = document.getElementById("pax-search-input").value.trim().toLowerCase();
  const filtered = allPassengers.filter((p) => !term || [p.name, p.phone, p.email].filter(Boolean).join(" ").toLowerCase().includes(term));

  if (!filtered.length) {
    container.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay pasajeros registrados.</p>`;
    return;
  }

  container.innerHTML = `<table><thead><tr><th>Nombre</th><th>Teléfono</th><th>Correo</th><th>Calificación</th><th>Estado</th><th>Acción</th></tr></thead><tbody></tbody></table>`;
  const tbody = container.querySelector("tbody");
  filtered.forEach((p) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHTML(p.name || "—")}</strong></td>
      <td>${escapeHTML(p.phone || "—")}</td>
      <td>${escapeHTML(p.email || "—")}</td>
      <td><span class="rating-pill">${escapeHTML(formatRating(p.ratingSum, p.ratingCount))}</span></td>
      <td><span class="badge ${p.blocked ? "badge-danger" : "badge-success"}">${p.blocked ? "Bloqueado" : "Activo"}</span></td>
      <td><button class="btn btn-secondary btn-sm btn-pax-block" type="button">${p.blocked ? "Desbloquear" : "Bloquear"}</button></td>
    `;
    tr.querySelector(".btn-pax-block").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      setButtonLoading(btn, true, "...");
      try {
        await updateDoc(doc(db, "users", p.id), { blocked: !p.blocked });
        showToast(!p.blocked ? "Pasajero bloqueado." : "Pasajero desbloqueado.", "info");
      } catch (err) {
        showToast("Error: " + err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });
    tbody.appendChild(tr);
  });
}

function listenPassengers() {
  onSnapshot(
    query(collection(db, "users"), where("role", "==", "passenger")),
    (snap) => {
      const arr = [];
      snap.forEach((d) => arr.push({ id: d.id, ...d.data() }));
      arr.sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
      allPassengers = arr;
      renderPassengersList();
    },
    (err) => showToast("Pasajeros: " + err.message, "error")
  );
}

// ================= TARIFAS Y SOPORTE =================
async function loadRatesForm() {
  try {
    const ref = doc(db, "config", "global");
    const snap = await getDoc(ref);
    let cfg = snap.exists() ? { ...DEFAULT_CONFIG, ...snap.data() } : DEFAULT_CONFIG;
    if (!snap.exists()) await setDoc(ref, DEFAULT_CONFIG);

    const pct = cfg.commissionPct ?? 8;
    document.getElementById("tab-rates-btn").textContent = `Tarifas y Comisión (${pct}%)`;
    document.getElementById("cfg-commission").value = pct;
    document.getElementById("cfg-radius").value = cfg.maxSearchRadiusKm ?? 15;
    document.getElementById("cfg-recharge-text").value = cfg.rechargeMethodsText || "";
    const cats = cfg.categories || DEFAULT_CONFIG.categories;
    ["moto", "carro", "flete"].forEach((k) => {
      const c = cats[k] || DEFAULT_CONFIG.categories[k];
      document.getElementById(`${k}-min-km`).value = c.minPerKm;
      document.getElementById(`${k}-sug-km`).value = c.suggestedPerKm;
      document.getElementById(`${k}-min-base`).value = c.minBaseFare;
    });
  } catch (err) {
    showToast("Tarifas: " + err.message, "error");
  }
}

document.getElementById("form-rates").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (adminProfile?.role !== "superadmin") return showToast("Requiere sesión Super Admin.", "error");
  const btn = document.getElementById("btn-save-rates");
  setButtonLoading(btn, true, "Guardando...");
  const pct = Number(document.getElementById("cfg-commission").value);
  const payload = {
    commissionPct: pct,
    maxSearchRadiusKm: Number(document.getElementById("cfg-radius").value),
    rechargeMethodsText: document.getElementById("cfg-recharge-text").value.trim(),
    categories: {
      moto: { label: "Moto", minPerKm: Number(document.getElementById("moto-min-km").value), suggestedPerKm: Number(document.getElementById("moto-sug-km").value), minBaseFare: Number(document.getElementById("moto-min-base").value) },
      carro: { label: "Carro", minPerKm: Number(document.getElementById("carro-min-km").value), suggestedPerKm: Number(document.getElementById("carro-sug-km").value), minBaseFare: Number(document.getElementById("carro-min-base").value) },
      flete: { label: "Flete / Carga", minPerKm: Number(document.getElementById("flete-min-km").value), suggestedPerKm: Number(document.getElementById("flete-sug-km").value), minBaseFare: Number(document.getElementById("flete-min-base").value) }
    }
  };
  try {
    await setDoc(doc(db, "config", "global"), payload, { merge: true });
    document.getElementById("tab-rates-btn").textContent = `Tarifas y Comisión (${pct}%)`;
    showToast("Configuración guardada.", "success");
  } catch (err) {
    showToast("Error: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

function listenSupportAgents() {
  onSnapshot(
    query(collection(db, "users"), where("role", "==", "support")),
    (snap) => {
      const box = document.getElementById("support-agents-list");
      box.innerHTML = "";
      if (snap.empty) {
        box.innerHTML = `<p style="font-size:0.84rem;color:var(--text-muted);">No hay agentes de soporte asignados.</p>`;
        return;
      }
      snap.forEach((uDoc) => {
        const u = uDoc.data();
        const row = document.createElement("div");
        row.style.cssText = "border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;";
        row.innerHTML = `
          <div><strong>${escapeHTML(u.name || "Agente")}</strong> · ${escapeHTML(u.email || "")} ${u.blocked ? `<span class="badge badge-danger">Bloqueado</span>` : `<span class="badge badge-success">Activo</span>`}</div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-secondary btn-sm btn-sup-block" type="button">${u.blocked ? "Desbloquear" : "Bloquear"}</button>
            <button class="btn btn-danger btn-sm btn-sup-revoke" type="button">Revocar Soporte</button>
          </div>
        `;
        row.querySelector(".btn-sup-block").addEventListener("click", async () => {
          await updateDoc(doc(db, "users", uDoc.id), { blocked: !u.blocked });
          showToast(!u.blocked ? "Agente bloqueado." : "Agente desbloqueado.", "info");
        });
        row.querySelector(".btn-sup-revoke").addEventListener("click", async () => {
          await updateDoc(doc(db, "users", uDoc.id), { role: "passenger" });
          showToast("Rol revocado.", "warning");
        });
        box.appendChild(row);
      });
    },
    (err) => showToast("Soporte: " + err.message, "error")
  );
}

document.getElementById("form-create-support").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (adminProfile?.role !== "superadmin") return showToast("Requiere sesión Super Admin.", "error");
  const supName = document.getElementById("sup-name").value.trim();
  const email = document.getElementById("sup-email").value.trim();
  const btn = document.getElementById("btn-create-support");
  setButtonLoading(btn, true, "Asignando...");
  try {
    const snap = await getDocs(query(collection(db, "users"), where("email", "==", email)));
    if (snap.empty) {
      showToast("No existe usuario con ese correo.", "warning");
      return;
    }
    const updates = [];
    snap.forEach((uDoc) => {
      const payload = { role: "support" };
      if (supName) payload.name = supName;
      updates.push(updateDoc(doc(db, "users", uDoc.id), payload));
    });
    await Promise.all(updates);
    e.target.reset();
    showToast("Usuario promovido a Agente de Soporte.", "success");
  } catch (err) {
    showToast("Error: " + err.message, "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

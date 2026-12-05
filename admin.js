// admin.js - Super Admin: verificación anti-offline, visor 4 fotos, conductores, recargas, bancos e incidencias
import { auth, db, NEXIA_CONFIG, formatearCOP, estaVencidaFecha, normalizarCedula, normalizarPlaca, escaparHTML } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, doc, getDoc, getDocFromServer, setDoc, updateDoc, onSnapshot, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let allUsers = [], allRides = [], currentView = "kyc", searchTerm = "", autorizadoAdmin = false;
let unsubscribeAdminSelf = null, unsubscribeUsers = null, unsubscribeRides = null, unsubscribeBanks = null;

const metricPending = document.getElementById("metric-pending");
const metricUsers = document.getElementById("metric-users");
const metricRides = document.getElementById("metric-rides");
const metricCommission = document.getElementById("metric-commission");
const adminCommissionTotal = document.getElementById("admin-commission-total");
const searchInput = document.getElementById("search-user");
const adminList = document.getElementById("admin-list");
const adminContainer = document.querySelector(".admin-container");
const photoModal = document.getElementById("photo-viewer-modal");
const photoModalTitle = document.getElementById("photo-viewer-title");
const photoModalImg = document.getElementById("photo-viewer-img");

function esAdminAutorizado(profile) {
  if (!profile) return false;
  return String(profile.rol || "").trim().toLowerCase() === "admin" && (profile.superAdminAutorizado === true || profile.superAdminAutorizado === "true");
}

function parseFirestoreRestFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!v || typeof v !== "object") continue;
    if ("stringValue" in v) out[k] = v.stringValue;
    else if ("booleanValue" in v) out[k] = v.booleanValue;
    else if ("integerValue" in v) out[k] = Number(v.integerValue);
    else if ("doubleValue" in v) out[k] = Number(v.doubleValue);
    else if ("nullValue" in v) out[k] = null;
  }
  return out;
}

async function consultarAdminPorRest(user) {
  const token = await user.getIdToken();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4000);
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${NEXIA_CONFIG.projectId}/databases/(default)/documents/usuarios/${encodeURIComponent(user.uid)}`;
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.fields) return { existe: true, perfil: { uid: user.uid, ...parseFirestoreRestFields(data.fields) } };
    return { existe: false, errorMensaje: data?.error?.message || `HTTP ${resp.status}` };
  } finally { clearTimeout(t); }
}

function abrirVisorFoto(titulo, dataUrl) {
  if (!photoModal || !photoModalImg || !dataUrl) return;
  if (photoModalTitle) photoModalTitle.textContent = titulo || "Documento KYC";
  photoModalImg.src = dataUrl; photoModal.classList.remove("hidden");
}
document.getElementById("btn-close-photo-modal")?.addEventListener("click", () => { photoModal?.classList.add("hidden"); photoModalImg?.removeAttribute("src"); });
photoModal?.addEventListener("click", (e) => { if (e.target === photoModal) { photoModal.classList.add("hidden"); photoModalImg?.removeAttribute("src"); } });
document.getElementById("btn-admin-logout")?.addEventListener("click", async () => { await signOut(auth); window.location.href = "index.html"; });

function configurarPestanasAdmin() {
  const tabsRow = document.querySelector(".admin-tabs");
  if (!tabsRow) return;
  tabsRow.querySelectorAll(".admin-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (!autorizadoAdmin) return;
      tabsRow.querySelectorAll(".admin-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active"); currentView = tab.dataset.view;
      searchInput?.classList.toggle("hidden", currentView === "config");
      renderLista();
    });
  });
}

function crearTarjetaAltaConductor() {
  if (!adminContainer || document.getElementById("admin-create-driver-box")) return;
  const box = document.createElement("div");
  box.id = "admin-create-driver-box"; box.className = "user-expediente-card"; box.style.marginBottom = "12px";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:14px;">Preautorizar / Actualizar Conductor</strong><span class="role-badge">SOLO ADMIN</span></div>
    <p class="fare-hint">Si el conductor ya creó su cuenta de pasajero con esa cédula, se actualizará al instante. Si aún no se registra, quedará preautorizado al crear su cuenta.</p>
    <div class="grid-2">
      <input type="text" id="new-drv-name" class="admin-input" placeholder="Nombre del conductor" />
      <input type="text" id="new-drv-doc" class="admin-input" placeholder="Cédula" />
      <input type="text" id="new-drv-phone" class="admin-input" placeholder="Teléfono" />
      <input type="text" id="new-drv-veh" class="admin-input" placeholder="Vehículo (Ej. Moto / Carro)" />
      <input type="text" id="new-drv-plate" class="admin-input" placeholder="Placa (Ej. ABC123)" style="text-transform:uppercase;" />
      <input type="date" id="new-drv-expiry" class="admin-input" />
    </div>
    <button type="button" id="btn-create-driver-profile" class="btn-approve">Guardar conductor autorizado</button>`;
  adminContainer.insertBefore(box, adminList);

  document.getElementById("btn-create-driver-profile")?.addEventListener("click", async () => {
    if (!autorizadoAdmin) return alert("Acceso denegado.");
    const nombre = document.getElementById("new-drv-name").value.trim(), cedulaRaw = document.getElementById("new-drv-doc").value.trim();
    const cedulaNorm = normalizarCedula(cedulaRaw), telefono = document.getElementById("new-drv-phone").value.trim();
    const vehiculo = document.getElementById("new-drv-veh").value.trim(), placa = normalizarPlaca(document.getElementById("new-drv-plate").value);
    const fechaVencimientoPapeles = document.getElementById("new-drv-expiry").value.trim();
    if (!nombre || !cedulaNorm || !placa) return alert("Completa al menos nombre, cédula válida y placa.");

    try {
      const existente = allUsers.find((u) => normalizarCedula(u.cedulaNormalizada || u.cedula) === cedulaNorm);
      if (existente) {
        await updateDoc(doc(db, "usuarios", existente.uid), {
          rol: "conductor", nombre: existente.nombre || nombre, telefono: telefono || existente.telefono || "", vehiculo: vehiculo || existente.vehiculo || "",
          placa, placaNormalizada: placa, fechaVencimientoPapeles, kycEstado: "approved", solicitudConductorPendiente: false, preautorizadoPorAdmin: false,
          saldoConductor: Number(existente.saldoConductor || 0), actualizadoPorAdminEn: serverTimestamp()
        });
        alert(`Cuenta de ${existente.nombre || nombre} (${placa}) actualizada a Conductor.`);
      } else {
        const uidGen = "pre_drv_" + cedulaNorm;
        await setDoc(doc(db, "usuarios", uidGen), {
          uid: uidGen, preautorizadoPorAdmin: true, rol: "conductor", nombre, cedula: cedulaRaw, cedulaNormalizada: cedulaNorm, telefono, vehiculo,
          placa, placaNormalizada: placa, fechaVencimientoPapeles, kycEstado: "approved", saldoConductor: 0, creadoPorAdminEn: serverTimestamp()
        });
        alert(`Conductor ${nombre} (${placa}) preautorizado.`);
      }
      ["new-drv-name", "new-drv-doc", "new-drv-phone", "new-drv-veh", "new-drv-plate", "new-drv-expiry"].forEach((id) => { document.getElementById(id).value = ""; });
    } catch (err) { alert("Error guardando conductor: " + err.message); }
  });
}

function pintarListaBancos(lista) {
  const prev = document.getElementById("admin-banks-preview");
  if (!prev) return;
  if (!Array.isArray(lista) || lista.length === 0) { prev.innerHTML = "Aún no has agregado bancos de recarga."; return; }
  prev.innerHTML = lista.map((x, idx) => `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0;border-bottom:1px dashed var(--border);">
      <span>• <strong>${escaparHTML(x.banco)}</strong>: ${escaparHTML(x.cuenta)} (${escaparHTML(x.titular || "-")})</span>
      <button type="button" class="btn-reject" data-del-bank="${idx}" style="padding:3px 8px;font-size:11px;">Quitar</button>
    </div>`).join("");

  prev.querySelectorAll("button[data-del-bank]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const i = Number(btn.dataset.delBank), cfgRef = doc(db, "configuracion", "nexia"), curr = await getDoc(cfgRef);
        const actual = curr.exists() && Array.isArray(curr.data().bancosRecarga) ? [...curr.data().bancosRecarga] : [];
        actual.splice(i, 1);
        await setDoc(cfgRef, { bancosRecarga: actual, actualizadoEn: serverTimestamp() }, { merge: true });
      } catch (err) { alert("Error quitando banco: " + err.message); }
    });
  });
}

function inyectarGestorBancosAdmin() {
  if (!adminContainer || document.getElementById("admin-banks-box")) return;
  const box = document.createElement("div");
  box.id = "admin-banks-box"; box.className = "user-expediente-card"; box.style.marginBottom = "12px";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:14px;">Bancos de Recarga (Panel Admin)</strong><span class="role-badge">RECARGAS</span></div>
    <div class="grid-3">
      <input type="text" id="admin-bank-name" class="admin-input" placeholder="Banco / Nequi / Daviplata" />
      <input type="text" id="admin-bank-acct" class="admin-input" placeholder="Número de cuenta o llave" />
      <input type="text" id="admin-bank-owner" class="admin-input" placeholder="Titular" />
    </div>
    <button type="button" id="btn-save-bank-admin" class="btn-topup">Guardar banco de recarga</button>
    <div id="admin-banks-preview" class="expediente-meta">Cargando bancos...</div>`;
  adminContainer.insertBefore(box, adminList);

  if (unsubscribeBanks) { unsubscribeBanks(); unsubscribeBanks = null; }
  unsubscribeBanks = onSnapshot(doc(db, "configuracion", "nexia"), (snap) => {
    pintarListaBancos(snap.exists() && Array.isArray(snap.data().bancosRecarga) ? snap.data().bancosRecarga : []);
  }, (err) => { const p = document.getElementById("admin-banks-preview"); if (p) p.textContent = "Error bancos: " + (err.code || err.message); });

  document.getElementById("btn-save-bank-admin")?.addEventListener("click", async () => {
    if (!autorizadoAdmin) return;
    const banco = (document.getElementById("admin-bank-name")?.value || "").trim();
    const cuenta = (document.getElementById("admin-bank-acct")?.value || "").trim();
    const titular = (document.getElementById("admin-bank-owner")?.value || "").trim();
    if (!banco || !cuenta) return alert("Ingresa al menos el nombre del banco y la cuenta.");
    try {
      const cfgRef = doc(db, "configuracion", "nexia");
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(cfgRef);
        const actual = snap.exists() && Array.isArray(snap.data().bancosRecarga) ? [...snap.data().bancosRecarga] : [];
        actual.push({ banco, cuenta, titular });
        tx.set(cfgRef, { bancosRecarga: actual, actualizadoEn: serverTimestamp() }, { merge: true });
      });
      ["admin-bank-name", "admin-bank-acct", "admin-bank-owner"].forEach((id) => { document.getElementById(id).value = ""; });
      alert("Banco de recarga guardado.");
    } catch (err) { alert("Error guardando banco: " + err.message); }
  });
}

function mostrarHerramientasAdmin() { crearTarjetaAltaConductor(); inyectarGestorBancosAdmin(); }
function ocultarHerramientasAdmin() {
  if (unsubscribeBanks) { unsubscribeBanks(); unsubscribeBanks = null; }
  document.getElementById("admin-create-driver-box")?.remove();
  document.getElementById("admin-banks-box")?.remove();
}
function detenerEscuchasAdmin() {
  if (unsubscribeUsers) { unsubscribeUsers(); unsubscribeUsers = null; }
  if (unsubscribeRides) { unsubscribeRides(); unsubscribeRides = null; }
  allUsers = []; allRides = [];
}

function iniciarEscuchasAdmin() {
  if (unsubscribeUsers && unsubscribeRides) return;
  detenerEscuchasAdmin();
  unsubscribeUsers = onSnapshot(collection(db, "usuarios"), (snapshot) => {
    allUsers = []; snapshot.forEach((d) => allUsers.push({ uid: d.id, ...d.data() }));
    if (autorizadoAdmin) { actualizarMetricas(); renderLista(); }
  }, (err) => {
    if (adminList) adminList.innerHTML = `<div class="empty-state" style="color:#C62828;">Sin permiso para leer usuarios (${escaparHTML(err.code || err.message)}).</div>`;
  });
  unsubscribeRides = onSnapshot(collection(db, "viajes"), (snapshot) => {
    allRides = []; snapshot.forEach((d) => allRides.push({ id: d.id, ...d.data() }));
    if (autorizadoAdmin) { actualizarMetricas(); if (currentView === "incidencias") renderIncidencias(); }
  }, () => {});
}

function bloquearPanelSinAutorizacion(mensaje) {
  autorizadoAdmin = false; detenerEscuchasAdmin(); ocultarHerramientasAdmin();
  if (adminList) adminList.innerHTML = `<div class="user-expediente-card" style="text-align:center;"><strong style="color:#C62828;font-size:15px;">Acceso restringido</strong><p style="font-size:12px;color:var(--text-muted);">${escaparHTML(mensaje)}</p><a href="index.html" class="btn-approve" style="text-decoration:none;display:inline-block;">Ir a iniciar sesión como Super Admin</a></div>`;
}

function actualizarMetricas() {
  if (!autorizadoAdmin) return;
  const pendientes = allUsers.filter((u) => u.kycEstado === "pending" || u.solicitudConductorPendiente).length;
  const recPend = allUsers.filter((u) => u.solicitudRecarga?.estado === "pendiente").length;
  if (metricPending) metricPending.textContent = String(pendientes);
  if (metricUsers) metricUsers.textContent = String(allUsers.length);
  const tabRec = document.querySelector('.admin-tab[data-view="recargas"]');
  if (tabRec) tabRec.textContent = recPend > 0 ? `Recargas (${recPend})` : "Recargas";
  const fin = allRides.filter((r) => r.estado === "finalizado");
  if (metricRides) metricRides.textContent = String(fin.length);
  const totalCom = fin.reduce((acc, r) => acc + Number(r.comisionCobrada || 0), 0);
  if (metricCommission) metricCommission.textContent = formatearCOP(totalCom);
  if (adminCommissionTotal) adminCommissionTotal.textContent = `Comisión: ${formatearCOP(totalCom)}`;
}

async function renderConfiguracionTarifas() {
  if (!autorizadoAdmin || !adminList) return;
  let rec = NEXIA_CONFIG.tarifaRecomendadaKm || 1800, min = NEXIA_CONFIG.tarifaMinimaKm || 1500;
  let com = Math.round((NEXIA_CONFIG.comisionPlataforma || 0.1) * 100), inc15 = NEXIA_CONFIG.incrementoKmMayor15 || 200, bono = NEXIA_CONFIG.bonoInvitarPasajero || 200;
  try {
    const s = await getDoc(doc(db, "configuracion", "nexia"));
    if (s.exists()) {
      const d = s.data();
      if (d.tarifaRecomendadaKm) rec = Number(d.tarifaRecomendadaKm);
      if (d.tarifaMinimaKm) min = Number(d.tarifaMinimaKm);
      if (d.comisionPorcentaje != null) com = Number(d.comisionPorcentaje);
      if (d.incrementoKmMayor15 != null) inc15 = Number(d.incrementoKmMayor15);
      if (d.bonoInvitarPasajero != null) bono = Number(d.bonoInvitarPasajero);
    }
  } catch (e) {}

  adminList.innerHTML = `
    <div class="user-expediente-card">
      <h3 style="font-size:16px;margin-bottom:6px;">Parámetros globales de Nexia</h3>
      <div class="expediente-meta" style="display:flex;flex-direction:column;gap:10px;">
        <label class="field-group"><span>Tarifa sugerida por km (COP)</span><input id="cfg-rec" type="number" value="${rec}" min="500" step="100" /></label>
        <label class="field-group"><span>Tarifa mínima por km (COP)</span><input id="cfg-min" type="number" value="${min}" min="500" step="100" /></label>
        <label class="field-group"><span>Comisión de la plataforma (%)</span><input id="cfg-com" type="number" value="${com}" min="0" max="50" step="1" /></label>
        <label class="field-group"><span>Incremento extra por km (>15 km)</span><input id="cfg-inc15" type="number" value="${inc15}" min="0" step="50" /></label>
        <label class="field-group"><span>Micro-bono por invitar pasajero (COP)</span><input id="cfg-bono" type="number" value="${bono}" min="0" step="50" /></label>
      </div>
      <button id="btn-save-cfg" class="btn-approve" style="width:100%;padding:12px;font-size:14px;">Guardar configuración</button>
    </div>`;

  document.getElementById("btn-save-cfg")?.addEventListener("click", async () => {
    const recVal = Number(document.getElementById("cfg-rec").value), minVal = Number(document.getElementById("cfg-min").value);
    const comVal = Number(document.getElementById("cfg-com").value), incVal = Number(document.getElementById("cfg-inc15").value), bonoVal = Number(document.getElementById("cfg-bono").value);
    if ([recVal, minVal, comVal, incVal, bonoVal].some(Number.isNaN) || minVal > recVal) return alert("Revisa los valores (la mínima no puede ser mayor a la sugerida).");
    try {
      await setDoc(doc(db, "configuracion", "nexia"), { tarifaRecomendadaKm: recVal, tarifaMinimaKm: minVal, comisionPorcentaje: comVal, incrementoKmMayor15: incVal, bonoInvitarPasajero: bonoVal, actualizadoEn: serverTimestamp() }, { merge: true });
      alert("Configuración guardada en Firestore.");
    } catch (err) { alert("Error guardando configuración: " + err.message); }
  });
}

function renderIncidencias() {
  if (!autorizadoAdmin || !adminList) return;
  const q = searchTerm.trim().toLowerCase();
  const reportados = allRides.filter((r) => r.incidencia && (!q || [r.id, r.pasajeroNombre, r.conductorNombre, r.conductorPlaca, r.incidencia.motivo].filter(Boolean).join(" ").toLowerCase().includes(q)));
  if (reportados.length === 0) { adminList.innerHTML = `<div class="empty-state">No hay incidencias reportadas.</div>`; return; }

  adminList.innerHTML = reportados.map((r) => {
    const rel = allUsers.find((u) => u.uid === r.conductorUid || u.uid === r.pasajeroUid), atendida = r.incidencia.estado === "atendida";
    return `
      <div class="user-expediente-card">
        <div class="user-top"><div><strong style="font-size:15px;">Viaje #${escaparHTML(r.id.slice(0, 6))} · ${escaparHTML(r.tipoServicio || "ciudad")}</strong><div style="margin-top:4px;"><span class="kyc-tag ${atendida ? "approved" : "unverified"}">${atendida ? "ATENDIDA ✓" : "INCIDENCIA ABIERTA"}</span></div></div><strong style="font-size:14px;">${formatearCOP(r.precioFinal || r.ofertaPasajero)}</strong></div>
        <div class="expediente-meta">
          <strong>Motivo:</strong> ${escaparHTML(r.incidencia.motivo || "-")}<br/><strong>Detalle:</strong> ${escaparHTML(r.incidencia.detalle || "Sin detalle")}<br/>
          <strong>Pasajero:</strong> ${escaparHTML(r.pasajeroNombre || "-")} (${escaparHTML(r.pasajeroTelefono || "-")})<br/><strong>Conductor:</strong> ${escaparHTML(r.conductorNombre || "No asignado")} · Placa: ${escaparHTML(r.conductorPlaca || "-")}
          ${rel ? `<br/><strong>Cédula ref.:</strong> ${escaparHTML(rel.cedula || "-")} · Tel: ${escaparHTML(rel.telefono || "-")}` : ""}
        </div>
        <div class="admin-actions">
          ${r.conductorUid ? `<button class="btn-reject" data-suspend-uid="${r.conductorUid}">Suspender conductor</button>` : ""}
          ${!atendida ? `<button class="btn-topup" data-resolve-ride="${r.id}">Marcar atendida</button>` : ""}
        </div>
      </div>`;
  }).join("");

  adminList.querySelectorAll("button[data-suspend-uid]").forEach((b) => b.addEventListener("click", async () => {
    try { await updateDoc(doc(db, "usuarios", b.dataset.suspendUid), { kycEstado: "suspended", suspendidoEn: serverTimestamp() }); alert("Cuenta suspendida."); } catch (err) { alert("Error: " + err.message); }
  }));
  adminList.querySelectorAll("button[data-resolve-ride]").forEach((b) => b.addEventListener("click", async () => {
    try { await updateDoc(doc(db, "viajes", b.dataset.resolveRide), { "incidencia.estado": "atendida", "incidencia.atendidaEn": serverTimestamp() }); alert("Incidencia atendida."); } catch (err) { alert("Error: " + err.message); }
  }));
}

async function aprobarRecargaSolicitada(uid) {
  try {
    let monto = 0;
    await runTransaction(db, async (tx) => {
      const ref = doc(db, "usuarios", uid), snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("Conductor no encontrado.");
      const data = snap.data(), sol = data.solicitudRecarga;
      if (!sol || sol.estado !== "pendiente") throw new Error("La solicitud ya fue procesada.");
      monto = Number(sol.monto || 0);
      if (monto <= 0) throw new Error("Monto inválido.");
      tx.update(ref, { saldoConductor: Number(data.saldoConductor || 0) + monto, "solicitudRecarga.estado": "aprobada", "solicitudRecarga.aprobadaEnISO": new Date().toISOString(), ultimaRecargaEn: serverTimestamp() });
    });
    alert(`Recarga aprobada: +${formatearCOP(monto)}.`);
  } catch (err) { alert("No se pudo aprobar la recarga: " + err.message); }
}

async function rechazarRecargaSolicitada(uid) {
  try { await updateDoc(doc(db, "usuarios", uid), { "solicitudRecarga.estado": "rechazada", "solicitudRecarga.rechazadaEnISO": new Date().toISOString() }); alert("Recarga rechazada."); }
  catch (err) { alert("Error rechazando recarga: " + err.message); }
}

function renderRecargas() {
  if (!autorizadoAdmin || !adminList) return;
  const q = searchTerm.trim().toLowerCase();
  const sols = allUsers.filter((u) => u.solicitudRecarga && (!q || [u.nombre, u.cedula, u.placa, u.telefono, u.solicitudRecarga.referencia].filter(Boolean).join(" ").toLowerCase().includes(q)));
  sols.sort((a, b) => (a.solicitudRecarga?.estado === "pendiente" ? 0 : 1) - (b.solicitudRecarga?.estado === "pendiente" ? 0 : 1));
  if (sols.length === 0) { adminList.innerHTML = `<div class="empty-state">No hay solicitudes de recarga.</div>`; return; }

  adminList.innerHTML = sols.map((u) => {
    const sol = u.solicitudRecarga, pend = sol.estado === "pendiente", tag = sol.estado === "aprobada" ? "approved" : pend ? "pending" : "unverified";
    return `
      <div class="user-expediente-card">
        <div class="user-top"><div><strong style="font-size:15px;">${escaparHTML(u.nombre || "Conductor")}</strong><div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;"><span class="role-badge">${escaparHTML(u.placa || "Sin placa")}</span><span class="kyc-tag ${tag}">Recarga ${escaparHTML(sol.estado)}</span></div></div><strong style="font-size:16px;">+${formatearCOP(sol.monto)}</strong></div>
        <div class="expediente-meta"><strong>Referencia:</strong> ${escaparHTML(sol.referencia || "-")}<br/><strong>Saldo actual:</strong> ${formatearCOP(u.saldoConductor || 0)}<br/><strong>Fecha:</strong> ${sol.solicitadaEnISO ? new Date(sol.solicitadaEnISO).toLocaleString("es-CO") : "-"}</div>
        ${pend ? `<div class="admin-actions"><button class="btn-approve" data-approve-topup="${u.uid}">Aprobar y sumar ${formatearCOP(sol.monto)}</button><button class="btn-reject" data-reject-topup="${u.uid}">Rechazar</button></div>` : ""}
      </div>`;
  }).join("");

  adminList.querySelectorAll("button[data-approve-topup]").forEach((b) => b.addEventListener("click", () => aprobarRecargaSolicitada(b.dataset.approveTopup)));
  adminList.querySelectorAll("button[data-reject-topup]").forEach((b) => b.addEventListener("click", () => rechazarRecargaSolicitada(b.dataset.rejectTopup)));
}

function renderLista() {
  if (!autorizadoAdmin || !adminList) return;
  if (currentView === "config") return renderConfiguracionTarifas();
  if (currentView === "incidencias") return renderIncidencias();
  if (currentView === "recargas") return renderRecargas();

  const q = searchTerm.trim().toLowerCase();
  const filtrados = allUsers.filter((u) => {
    if (currentView === "kyc" && u.kycEstado !== "pending" && !u.solicitudConductorPendiente) return false;
    if (!q) return true;
    return [u.nombre, u.cedula, u.telefono, u.email, u.placa, u.vehiculo, u.direccion, u.rol, u.fechaVencimientoPapeles].filter(Boolean).join(" ").toLowerCase().includes(q);
  });

  if (filtrados.length === 0) { adminList.innerHTML = `<div class="empty-state">${currentView === "kyc" ? "No hay solicitudes KYC pendientes." : "No hay cuentas con ese filtro."}</div>`; return; }

  adminList.innerHTML = filtrados.map((u) => {
    const esSA = esAdminAutorizado(u), venc = !esSA && u.rol === "conductor" && estaVencidaFecha(u.fechaVencimientoPapeles);
    const badgeClass = esSA ? "approved" : venc ? "unverified" : u.kycEstado === "approved" ? "approved" : u.kycEstado === "pending" ? "pending" : "unverified";
    const badgeLabel = esSA ? "Super Admin ✓" : venc ? "Papeles vencidos" : u.kycEstado === "approved" ? "Aprobado ✓" : u.kycEstado === "pending" ? "Pendiente (8h)" : u.kycEstado === "suspended" ? "Suspendido" : "Rechazado";
    const limite = u.fechaLimiteRevisionISO ? new Date(u.fechaLimiteRevisionISO).toLocaleString("es-CO") : "Sin límite";
    const venceVal = u.fechaVencimientoPapeles || "", esPost = Boolean(u.solicitudConductorPendiente), recPend = u.solicitudRecarga?.estado === "pendiente";

    return `
      <div class="user-expediente-card">
        <div class="user-top">
          <div><strong style="font-size:15px;">${escaparHTML(u.nombre || "Sin nombre")}</strong><div style="margin-top:4px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;"><span class="role-badge">${escaparHTML(u.preautorizadoPorAdmin ? "PREAUTORIZADO" : u.rol || "usuario")}</span><span class="kyc-tag ${badgeClass}">${badgeLabel}</span>${esPost ? `<span class="kyc-tag pending">Postulación Conductor (4 fotos)</span>` : ""}</div></div>
          ${u.rol === "conductor" ? `<strong style="font-size:14px;">Saldo: ${formatearCOP(u.saldoConductor)}</strong>` : ""}
        </div>
        <div class="expediente-meta">
          <strong>Cédula:</strong> ${escaparHTML(u.cedula || "-")} · <strong>Tel:</strong> ${escaparHTML(u.telefono || "-")}<br/>
          <strong>Correo:</strong> ${escaparHTML(u.email || "-")} · <strong>Bonos ref.:</strong> ${formatearCOP(u.saldoBonoReferido || 0)}<br/>
          <strong>Dirección:</strong> ${escaparHTML(u.direccion || "-")}<br/><strong>Vehículo:</strong> ${escaparHTML(u.vehiculo || "-")} · <strong>Placa:</strong> ${escaparHTML(u.placa || "-")}<br/>
          <strong>Caducidad papeles:</strong> ${escaparHTML(venceVal || "Sin fecha")}<br/>
          ${esSA ? `<small style="color:#1B5E20;font-weight:700;">Acceso total autorizado</small>` : `<small style="color:var(--text-muted);">Límite 8h: ${escaparHTML(limite)}</small>`}
        </div>
        ${recPend ? `<div class="topup-request-box"><div><strong>Recarga pendiente:</strong> +${formatearCOP(u.solicitudRecarga.monto)} · Ref: ${escaparHTML(u.solicitudRecarga.referencia || "-")}</div><div class="admin-actions"><button type="button" class="btn-approve" data-approve-topup="${u.uid}">Aprobar recarga</button><button type="button" class="btn-reject" data-reject-topup="${u.uid}">Rechazar recarga</button></div></div>` : ""}
        <div class="vehicle-edit-bar">
          <label style="font-size:11px;font-weight:700;display:flex;flex-direction:column;gap:4px;">Placa<input type="text" class="admin-input plate-input" data-plate-for="${u.uid}" value="${escaparHTML(u.placa || "")}" placeholder="ABC123" style="padding:7px 9px;text-transform:uppercase;font-weight:700;" /></label>
          <label style="font-size:11px;font-weight:700;display:flex;flex-direction:column;gap:4px;">Caducidad papeles<input type="date" class="admin-input expiry-input" data-expiry-for="${u.uid}" value="${escaparHTML(venceVal)}" style="padding:7px 9px;" /></label>
          <button type="button" class="btn-topup" data-save-veh="${u.uid}" style="height:35px;">Guardar</button>
        </div>
        <div class="kyc-photos">
          ${u.kycDocumentoUrl ? `<button type="button" class="kyc-photo-link" data-open-photo="${u.uid}" data-photo-field="kycDocumentoUrl" data-photo-title="Documento (Frente)">Ver Doc. Frente</button>` : `<span class="kyc-photo-link empty">Sin Doc. Frente</span>`}
          ${u.kycDocumentoReversoUrl ? `<button type="button" class="kyc-photo-link" data-open-photo="${u.uid}" data-photo-field="kycDocumentoReversoUrl" data-photo-title="Documento (Reverso)">Ver Doc. Reverso</button>` : ""}
          ${u.kycSelfieUrl ? `<button type="button" class="kyc-photo-link" data-open-photo="${u.uid}" data-photo-field="kycSelfieUrl" data-photo-title="Selfie">Ver Selfie</button>` : `<span class="kyc-photo-link empty">Sin Selfie</span>`}
          ${u.kycVehiculoFotoUrl ? `<button type="button" class="kyc-photo-link" data-open-photo="${u.uid}" data-photo-field="kycVehiculoFotoUrl" data-photo-title="Vehículo / Placa">Ver Vehículo</button>` : ""}
        </div>
        <div class="admin-actions">
          <button class="btn-approve" data-uid="${u.uid}" data-act="approve">${esPost ? "Aprobar como Conductor ✓" : "Aprobar KYC"}</button>
          <button class="btn-reject" data-uid="${u.uid}" data-act="reject">Rechazar</button>
          <button class="btn-topup" data-uid="${u.uid}" data-act="make_driver">Hacer conductor</button>
          ${u.rol === "conductor" ? `<button class="btn-topup" data-uid="${u.uid}" data-act="topup">+ Recargar manual</button>` : ""}
        </div>
      </div>`;
  }).join("");

  adminList.querySelectorAll("button[data-open-photo]").forEach((b) => b.addEventListener("click", () => {
    const src = allUsers.find((u) => u.uid === b.dataset.openPhoto)?.[b.dataset.photoField];
    if (!src) return alert("Sin imagen.");
    abrirVisorFoto(b.dataset.photoTitle, src);
  }));
  adminList.querySelectorAll("button[data-approve-topup]").forEach((b) => b.addEventListener("click", () => aprobarRecargaSolicitada(b.dataset.approveTopup)));
  adminList.querySelectorAll("button[data-reject-topup]").forEach((b) => b.addEventListener("click", () => rechazarRecargaSolicitada(b.dataset.rejectTopup)));

  adminList.querySelectorAll("button[data-save-veh]").forEach((btn) => btn.addEventListener("click", async () => {
    const uid = btn.dataset.saveVeh, placa = normalizarPlaca(adminList.querySelector(`input[data-plate-for="${uid}"]`)?.value || "");
    const fecha = (adminList.querySelector(`input[data-expiry-for="${uid}"]`)?.value || "").trim();
    try { await updateDoc(doc(db, "usuarios", uid), { placa, placaNormalizada: placa, fechaVencimientoPapeles: fecha, papelesActualizadosEn: serverTimestamp() }); alert(`Guardado: ${placa || "-"} (${fecha || "sin fecha"}).`); }
    catch (err) { alert("Error guardando vehículo: " + err.message); }
  }));

  adminList.querySelectorAll("button[data-act]").forEach((btn) => btn.addEventListener("click", async () => {
    const uid = btn.dataset.uid, act = btn.dataset.act, u = allUsers.find((x) => x.uid === uid);
    if (!u) return;
    const placaInput = normalizarPlaca(adminList.querySelector(`input[data-plate-for="${uid}"]`)?.value || u.placa || "");
    const fechaInput = (adminList.querySelector(`input[data-expiry-for="${uid}"]`)?.value || u.fechaVencimientoPapeles || "").trim();
    try {
      if (act === "approve") {
        const promueve = Boolean(u.solicitudConductorPendiente);
        const payload = { kycEstado: "approved", kycAprobadoEn: serverTimestamp() };
        if (promueve) Object.assign(payload, { rol: "conductor", solicitudConductorPendiente: false, saldoConductor: Number(u.saldoConductor || 0), placa: placaInput, placaNormalizada: placaInput, fechaVencimientoPapeles: fechaInput });
        await updateDoc(doc(db, "usuarios", uid), payload);
        alert(promueve ? "Conductor aprobado con sus 4 fotos." : "Usuario aprobado.");
      } else if (act === "reject") {
        await updateDoc(doc(db, "usuarios", uid), { kycEstado: "rejected", solicitudConductorPendiente: false, kycRechazadoEn: serverTimestamp() });
        alert("Solicitud rechazada.");
      } else if (act === "make_driver") {
        await updateDoc(doc(db, "usuarios", uid), { rol: "conductor", kycEstado: "approved", solicitudConductorPendiente: false, placa: placaInput, placaNormalizada: placaInput, fechaVencimientoPapeles: fechaInput, saldoConductor: Number(u.saldoConductor || 0), promovidoAConductorEn: serverTimestamp() });
        alert("Actualizado a conductor autorizado.");
      } else if (act === "topup") {
        const mStr = prompt("Monto a recargar (COP):", "10000");
        if (!mStr) return;
        const monto = Number(mStr);
        if (Number.isNaN(monto) || monto <= 0) return alert("Monto inválido.");
        await runTransaction(db, async (tx) => {
          const ref = doc(db, "usuarios", uid), s = await tx.get(ref);
          if (!s.exists()) throw new Error("Usuario no encontrado.");
          tx.update(ref, { saldoConductor: Number(s.data().saldoConductor || 0) + monto, ultimaRecargaEn: serverTimestamp() });
        });
        alert(`Saldo actualizado: +${formatearCOP(monto)}.`);
      }
    } catch (err) { alert("Error: " + err.message); }
  }));
}

searchInput?.addEventListener("input", (e) => { searchTerm = e.target.value; renderLista(); });
configurarPestanasAdmin();
bloquearPanelSinAutorizacion("Verificando permisos de Super Admin...");

onAuthStateChanged(auth, (user) => {
  if (unsubscribeAdminSelf) { unsubscribeAdminSelf(); unsubscribeAdminSelf = null; }
  if (!user) return bloquearPanelSinAutorizacion("Debes iniciar sesión como Super Admin en la app principal.");

  let resuelto = false, errTxt = "";
  const activarSiAdmin = (perfil) => {
    if (esAdminAutorizado(perfil)) {
      if (!autorizadoAdmin) { autorizadoAdmin = true; mostrarHerramientasAdmin(); iniciarEscuchasAdmin(); }
      actualizarMetricas(); renderLista();
    } else bloquearPanelSinAutorizacion("Tu cuenta no tiene autorización de Super Admin.");
  };

  const timer = setTimeout(async () => {
    if (resuelto) return;
    try {
      const rest = await consultarAdminPorRest(user);
      if (resuelto) return;
      if (rest.existe) { resuelto = true; return activarSiAdmin(rest.perfil); }
      errTxt = rest.errorMensaje;
    } catch (e) { errTxt = errTxt || e.message; }
    bloquearPanelSinAutorizacion(`No se pudo verificar Super Admin (${errTxt || "sin respuesta"}).`);
  }, 4500);

  getDocFromServer(doc(db, "usuarios", user.uid)).then((snap) => {
    if (resuelto) return;
    resuelto = true; clearTimeout(timer);
    activarSiAdmin(snap.exists() ? snap.data() : null);
  }).catch((err) => { errTxt = `${err.code || "error"}: ${err.message}`; });

  unsubscribeAdminSelf = onSnapshot(doc(db, "usuarios", user.uid), (snap) => {
    if (!snap.exists() && snap.metadata?.fromCache) return;
    resuelto = true; clearTimeout(timer);
    activarSiAdmin(snap.exists() ? snap.data() : null);
  }, (err) => { errTxt = `${err.code || "error"}: ${err.message}`; });
});

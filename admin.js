// admin.js - Cerebro Super Admin con llave de seguridad, alta de conductores, placa, caducidad de papeles y control total
import { auth, db, NEXIA_CONFIG } from "./firebase-config.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let allUsers = [];
let allRides = [];
let currentView = "kyc"; // kyc | expedientes | incidencias | config
let searchTerm = "";
let autorizadoAdmin = false;

const metricPending = document.getElementById("metric-pending");
const metricUsers = document.getElementById("metric-users");
const metricRides = document.getElementById("metric-rides");
const metricCommission = document.getElementById("metric-commission");
const adminCommissionTotal = document.getElementById("admin-commission-total");
const searchInput = document.getElementById("search-user");
const adminList = document.getElementById("admin-list");
const adminContainer = document.querySelector(".admin-container");

function formatearCOP(valor) {
  return "$" + Math.round(valor || 0).toLocaleString("es-CO");
}

function estaVencidaFecha(fechaStr) {
  if (!fechaStr) return false;
  const vence = new Date(fechaStr + "T23:59:59");
  if (Number.isNaN(vence.getTime())) return false;
  return Date.now() > vence.getTime();
}

function esAdminAutorizado(profile) {
  return Boolean(profile && profile.rol === "admin" && profile.superAdminAutorizado === true);
}

function crearTarjetaAltaConductor() {
  if (!adminContainer || document.getElementById("admin-create-driver-box")) return;
  const box = document.createElement("div");
  box.id = "admin-create-driver-box";
  box.className = "user-expediente-card";
  box.style.marginBottom = "12px";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <strong style="font-size:14px;">Autorizar / Registrar Conductor</strong>
      <span class="role-badge">SOLO ADMIN</span>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <input type="text" id="new-drv-name" placeholder="Nombre del conductor" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
      <input type="text" id="new-drv-doc" placeholder="Cédula" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
      <input type="text" id="new-drv-phone" placeholder="Teléfono" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
      <input type="text" id="new-drv-veh" placeholder="Vehículo (Ej. Moto / Carro)" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
      <input type="text" id="new-drv-plate" placeholder="Placa (Ej. ABC123)" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;text-transform:uppercase;" />
      <input type="date" id="new-drv-expiry" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
    </div>
    <button type="button" id="btn-create-driver-profile" class="btn-approve">Guardar conductor autorizado</button>
  `;
  adminContainer.insertBefore(box, adminList);

  document.getElementById("btn-create-driver-profile")?.addEventListener("click", async () => {
    if (!autorizadoAdmin) {
      alert("Acceso denegado.");
      return;
    }
    const nombre = document.getElementById("new-drv-name").value.trim();
    const cedula = document.getElementById("new-drv-doc").value.trim();
    const telefono = document.getElementById("new-drv-phone").value.trim();
    const vehiculo = document.getElementById("new-drv-veh").value.trim();
    const placa = document.getElementById("new-drv-plate").value.trim().toUpperCase();
    const fechaVencimientoPapeles = document.getElementById("new-drv-expiry").value.trim();

    if (!nombre || !cedula || !placa) {
      alert("Completa al menos nombre, cédula y placa.");
      return;
    }

    const uidGenerado = "drv_" + Date.now();
    await setDoc(doc(db, "usuarios", uidGenerado), {
      uid: uidGenerado,
      rol: "conductor",
      nombre,
      cedula,
      cedulaNormalizada: cedula.replace(/\D+/g, ""),
      telefono,
      vehiculo,
      placa,
      placaNormalizada: placa.replace(/[^A-Z0-9]/g, ""),
      fechaVencimientoPapeles,
      kycEstado: "approved",
      saldoConductor: 0,
      creadoPorAdminEn: serverTimestamp()
    });

    alert(`Conductor ${nombre} (${placa}) autorizado en el sistema.`);
  });
}

function bloquearPanelSinAutorizacion(mensaje) {
  autorizadoAdmin = false;
  if (adminList) {
    adminList.innerHTML = `
      <div class="user-expediente-card" style="text-align:center;">
        <strong style="color:#C62828;font-size:15px;">Acceso restringido</strong>
        <p style="font-size:12px;color:var(--text-muted);">${mensaje}</p>
        <button type="button" id="btn-unlock-admin-key" class="btn-approve">Validar clave maestra de Super Admin</button>
      </div>
    `;
    document.getElementById("btn-unlock-admin-key")?.addEventListener("click", () => {
      const clave = prompt("Ingresa la clave maestra de Super Admin:");
      if (clave === NEXIA_CONFIG.claveMaestraAdmin) {
        autorizadoAdmin = true;
        crearTarjetaAltaConductor();
        actualizarMetricas();
        renderLista();
      } else {
        alert("Clave incorrecta. No se permite el acceso.");
      }
    });
  }
}

function inyectarPestanasExtra() {
  const tabsRow = document.querySelector(".admin-tabs");
  if (!tabsRow || tabsRow.querySelector('[data-view="incidencias"]')) return;

  const btnInc = document.createElement("button");
  btnInc.className = "admin-tab";
  btnInc.dataset.view = "incidencias";
  btnInc.textContent = "Incidencias";

  const btnCfg = document.createElement("button");
  btnCfg.className = "admin-tab";
  btnCfg.dataset.view = "config";
  btnCfg.textContent = "Tarifas / 10%";

  tabsRow.appendChild(btnInc);
  tabsRow.appendChild(btnCfg);

  tabsRow.querySelectorAll(".admin-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (!autorizadoAdmin) return;
      tabsRow.querySelectorAll(".admin-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      currentView = tab.dataset.view;
      searchInput?.classList.toggle("hidden", currentView === "config");
      renderLista();
    });
  });

  const header = document.querySelector(".admin-header");
  if (header && !document.getElementById("btn-admin-logout")) {
    const btnOut = document.createElement("button");
    btnOut.id = "btn-admin-logout";
    btnOut.textContent = "Salir";
    btnOut.style.cssText =
      "background:rgba(255,255,255,0.15);color:#fff;border:none;padding:6px 10px;border-radius:8px;font-size:12px;font-weight:700;cursor:pointer;margin-left:6px;";
    btnOut.addEventListener("click", async () => {
      await signOut(auth);
      window.location.href = "index.html";
    });
    header.appendChild(btnOut);
  }
}

function actualizarMetricas() {
  if (!autorizadoAdmin) return;
  const pendientes = allUsers.filter((u) => u.kycEstado === "pending").length;
  if (metricPending) metricPending.textContent = String(pendientes);
  if (metricUsers) metricUsers.textContent = String(allUsers.length);

  const finalizados = allRides.filter((r) => r.estado === "finalizado");
  if (metricRides) metricRides.textContent = String(finalizados.length);

  const totalComision = finalizados.reduce(
    (acc, r) => acc + Number(r.comisionCobrada || 0),
    0
  );
  if (metricCommission) metricCommission.textContent = formatearCOP(totalComision);
  if (adminCommissionTotal) adminCommissionTotal.textContent = `Comisión: ${formatearCOP(totalComision)}`;
}

async function renderConfiguracionTarifas() {
  if (!autorizadoAdmin || !adminList) return;
  let recActual = NEXIA_CONFIG.tarifaRecomendadaKm || 1800;
  let minActual = NEXIA_CONFIG.tarifaMinimaKm || 1500;
  let comActual = Math.round((NEXIA_CONFIG.comisionPlataforma || 0.1) * 100);

  try {
    const cfgSnap = await getDoc(doc(db, "configuracion", "nexia"));
    if (cfgSnap.exists()) {
      const d = cfgSnap.data();
      if (d.tarifaRecomendadaKm) recActual = Number(d.tarifaRecomendadaKm);
      if (d.tarifaMinimaKm) minActual = Number(d.tarifaMinimaKm);
      if (d.comisionPorcentaje != null) comActual = Number(d.comisionPorcentaje);
    }
  } catch (err) {
    console.warn("Usando valores base:", err);
  }

  adminList.innerHTML = `
    <div class="user-expediente-card">
      <h3 style="font-size:16px;margin-bottom:10px;">Parámetros globales de Nexia</h3>
      <div class="expediente-meta" style="display:flex;flex-direction:column;gap:10px;">
        <label>
          <strong>Tarifa sugerida por km (COP):</strong>
          <input id="cfg-rec" type="number" value="${recActual}" min="500" step="100" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:4px;" />
        </label>
        <label>
          <strong>Tarifa mínima por km (COP):</strong>
          <input id="cfg-min" type="number" value="${minActual}" min="500" step="100" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:4px;" />
        </label>
        <label>
          <strong>Comisión (%):</strong>
          <input id="cfg-com" type="number" value="${comActual}" min="0" max="50" step="1" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:4px;" />
        </label>
      </div>
      <button id="btn-save-cfg" class="btn-approve" style="width:100%;padding:12px;font-size:14px;">
        Guardar configuración
      </button>
    </div>
  `;

  document.getElementById("btn-save-cfg")?.addEventListener("click", async () => {
    const recVal = Number(document.getElementById("cfg-rec").value);
    const minVal = Number(document.getElementById("cfg-min").value);
    const comVal = Number(document.getElementById("cfg-com").value);

    if (Number.isNaN(recVal) || Number.isNaN(minVal) || Number.isNaN(comVal) || minVal > recVal) {
      alert("Revisa los valores ingresados.");
      return;
    }

    await setDoc(
      doc(db, "configuracion", "nexia"),
      {
        tarifaRecomendadaKm: recVal,
        tarifaMinimaKm: minVal,
        comisionPorcentaje: comVal,
        incrementoKmMayor15: Number(NEXIA_CONFIG.incrementoKmMayor15 || 200),
        bonoInvitarPasajero: Number(NEXIA_CONFIG.bonoInvitarPasajero || 200),
        actualizadoEn: serverTimestamp()
      },
      { merge: true }
    );

    alert("Configuración guardada en Firestore.");
  });
}

function renderIncidencias() {
  if (!autorizadoAdmin || !adminList) return;
  const reportados = allRides.filter((r) => r.incidencia);
  if (reportados.length === 0) {
    adminList.innerHTML = `<div class="empty-state">No hay incidencias reportadas.</div>`;
    return;
  }

  adminList.innerHTML = reportados
    .map((r) => {
      const usuarioRelacionado = allUsers.find(
        (u) => u.uid === r.conductorUid || u.uid === r.pasajeroUid
      );
      return `
        <div class="user-expediente-card">
          <div class="user-top">
            <div>
              <strong style="font-size:15px;">Viaje #${r.id.slice(0, 6)} · ${r.tipoServicio || "ciudad"}</strong>
              <div style="margin-top:4px;">
                <span class="kyc-tag unverified" style="background:#FFEBEE;color:#C62828;">INCIDENCIA</span>
              </div>
            </div>
            <strong style="font-size:14px;">${formatearCOP(r.precioFinal || r.ofertaPasajero)}</strong>
          </div>
          <div class="expediente-meta">
            <strong>Motivo:</strong> ${r.incidencia.motivo || "-"}<br/>
            <strong>Detalle:</strong> ${r.incidencia.detalle || "Sin detalle"}<br/>
            <strong>Pasajero:</strong> ${r.pasajeroNombre || "-"} (${r.pasajeroTelefono || "-"})<br/>
            <strong>Conductor:</strong> ${r.conductorNombre || "No asignado"} · Placa: ${r.conductorPlaca || "-"}<br/>
            ${
              usuarioRelacionado
                ? `<strong>Cédula:</strong> ${usuarioRelacionado.cedula || "-"} · Tel: ${usuarioRelacionado.telefono || "-"}`
                : ""
            }
          </div>
          <div class="admin-actions">
            ${
              r.conductorUid
                ? `<button class="btn-reject" data-suspend-uid="${r.conductorUid}">Suspender cuenta</button>`
                : ""
            }
            <button class="btn-topup" data-resolve-ride="${r.id}">Marcar atendida</button>
          </div>
        </div>
      `;
    })
    .join("");

  adminList.querySelectorAll("button[data-suspend-uid]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await updateDoc(doc(db, "usuarios", btn.dataset.suspendUid), {
        kycEstado: "suspended",
        suspendidoEn: serverTimestamp()
      });
      alert("Cuenta suspendida.");
    });
  });

  adminList.querySelectorAll("button[data-resolve-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await updateDoc(doc(db, "viajes", btn.dataset.resolveRide), {
        "incidencia.estado": "atendida",
        "incidencia.atendidaEn": serverTimestamp()
      });
      alert("Incidencia atendida.");
    });
  });
}

function renderLista() {
  if (!autorizadoAdmin || !adminList) return;

  if (currentView === "config") {
    renderConfiguracionTarifas();
    return;
  }

  if (currentView === "incidencias") {
    renderIncidencias();
    return;
  }

  const queryText = searchTerm.trim().toLowerCase();

  const filtrados = allUsers.filter((u) => {
    if (currentView === "kyc" && u.kycEstado !== "pending") {
      return false;
    }
    if (!queryText) return true;

    const campos = [
      u.nombre,
      u.cedula,
      u.telefono,
      u.email,
      u.placa,
      u.vehiculo,
      u.direccion,
      u.rol,
      u.fechaVencimientoPapeles
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return campos.includes(queryText);
  });

  if (filtrados.length === 0) {
    adminList.innerHTML = `<div class="empty-state">${
      currentView === "kyc"
        ? "No hay solicitudes KYC pendientes."
        : "No hay cuentas registradas con ese filtro."
    }</div>`;
    return;
  }

  adminList.innerHTML = filtrados
    .map((u) => {
      const esSuperAdmin = esAdminAutorizado(u);
      const papelesVencidos = !esSuperAdmin && estaVencidaFecha(u.fechaVencimientoPapeles);

      const badgeClass = esSuperAdmin
        ? "approved"
        : papelesVencidos
        ? "unverified"
        : u.kycEstado === "approved"
        ? "approved"
        : u.kycEstado === "pending"
        ? "pending"
        : "unverified";

      const badgeLabel = esSuperAdmin
        ? "Super Admin ✓"
        : papelesVencidos
        ? "Papeles vencidos"
        : u.kycEstado === "approved"
        ? "Aprobado ✓"
        : u.kycEstado === "pending"
        ? "Pendiente (8h)"
        : u.kycEstado === "suspended"
        ? "Suspendido"
        : "Rechazado";

      const limiteTexto = u.fechaLimiteRevisionISO
        ? new Date(u.fechaLimiteRevisionISO).toLocaleString("es-CO")
        : "Sin límite";

      const venceValor = u.fechaVencimientoPapeles || "";

      return `
        <div class="user-expediente-card">
          <div class="user-top">
            <div>
              <strong style="font-size:15px;">${u.nombre || "Sin nombre"}</strong>
              <div style="margin-top:4px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <span class="role-badge">${u.rol || "usuario"}</span>
                <span class="kyc-tag ${badgeClass}">${badgeLabel}</span>
              </div>
            </div>
            ${
              u.rol === "conductor"
                ? `<strong style="font-size:14px;">Saldo: ${formatearCOP(u.saldoConductor)}</strong>`
                : ""
            }
          </div>

          <div class="expediente-meta">
            <strong>Cédula:</strong> ${u.cedula || "-"} · <strong>Tel:</strong> ${u.telefono || "-"}<br/>
            <strong>Correo:</strong> ${u.email || "-"}<br/>
            <strong>Dirección:</strong> ${u.direccion || "-"}<br/>
            <strong>Vehículo:</strong> ${u.vehiculo || "-"} · <strong>Placa actual:</strong> ${u.placa || "-"}<br/>
            <strong>Caducidad papeles:</strong> ${venceValor || "Sin fecha asignada"}<br/>
            ${
              esSuperAdmin
                ? `<small style="color:#1B5E20;font-weight:700;">Acceso total autorizado</small>`
                : `<small style="color:var(--text-muted);">Límite 8h: ${limiteTexto}</small>`
            }
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:end;background:var(--bg-light);padding:10px;border-radius:12px;">
            <label style="font-size:11px;font-weight:700;display:flex;flex-direction:column;gap:4px;">
              Placa
              <input type="text" class="plate-input" data-plate-for="${u.uid}" value="${u.placa || ""}" placeholder="ABC123" style="padding:7px 9px;border:1px solid var(--border);border-radius:8px;text-transform:uppercase;font-weight:700;" />
            </label>
            <label style="font-size:11px;font-weight:700;display:flex;flex-direction:column;gap:4px;">
              Caducidad papeles
              <input type="date" class="expiry-input" data-expiry-for="${u.uid}" value="${venceValor}" style="padding:7px 9px;border:1px solid var(--border);border-radius:8px;" />
            </label>
            <button type="button" class="btn-topup" data-save-veh="${u.uid}" style="height:33px;">Guardar</button>
          </div>

          <div class="kyc-photos">
            ${
              u.kycDocumentoUrl
                ? `<a href="${u.kycDocumentoUrl}" target="_blank" class="kyc-photo-link">Documento (${u.kycDocumentoNombre || "archivo"})</a>`
                : `<span class="kyc-photo-link">Sin documento</span>`
            }
            ${
              u.kycSelfieUrl
                ? `<a href="${u.kycSelfieUrl}" target="_blank" class="kyc-photo-link">Selfie (${u.kycSelfieNombre || "archivo"})</a>`
                : `<span class="kyc-photo-link">Sin selfie</span>`
            }
          </div>

          <div class="admin-actions">
            <button class="btn-approve" data-uid="${u.uid}" data-act="approve">Aprobar KYC</button>
            <button class="btn-reject" data-uid="${u.uid}" data-act="reject">Rechazar</button>
            <button class="btn-topup" data-uid="${u.uid}" data-act="make_driver">Hacer conductor</button>
            ${
              u.rol === "conductor"
                ? `<button class="btn-topup" data-uid="${u.uid}" data-act="topup">+ Recargar saldo</button>`
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");

  adminList.querySelectorAll("button[data-save-veh]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.saveVeh;
      const plateEl = adminList.querySelector(`input[data-plate-for="${uid}"]`);
      const expiryEl = adminList.querySelector(`input[data-expiry-for="${uid}"]`);

      const nuevaPlaca = (plateEl?.value || "").trim().toUpperCase();
      const nuevaFecha = (expiryEl?.value || "").trim();

      await updateDoc(doc(db, "usuarios", uid), {
        placa: nuevaPlaca,
        placaNormalizada: nuevaPlaca.replace(/[^A-Z0-9]/g, ""),
        fechaVencimientoPapeles: nuevaFecha,
        papelesActualizadosEn: serverTimestamp()
      });

      alert(`Placa (${nuevaPlaca || "-"}) y fecha de caducidad (${nuevaFecha || "sin fecha"}) guardadas.`);
    });
  });

  adminList.querySelectorAll("button[data-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.uid;
      const act = btn.dataset.act;

      if (act === "approve") {
        await updateDoc(doc(db, "usuarios", uid), {
          kycEstado: "approved",
          kycAprobadoEn: serverTimestamp()
        });
        alert("Usuario aprobado.");
      } else if (act === "reject") {
        await updateDoc(doc(db, "usuarios", uid), {
          kycEstado: "rejected",
          kycRechazadoEn: serverTimestamp()
        });
        alert("Usuario rechazado.");
      } else if (act === "make_driver") {
        await updateDoc(doc(db, "usuarios", uid), {
          rol: "conductor",
          kycEstado: "approved",
          saldoConductor: 0,
          promovidoAConductorEn: serverTimestamp()
        });
        alert("Cuenta actualizada a conductor autorizado.");
      } else if (act === "topup") {
        const montoStr = prompt("Monto a recargar (COP):", "10000");
        if (!montoStr) return;
        const monto = Number(montoStr);
        if (Number.isNaN(monto) || monto <= 0) {
          alert("Ingresa un monto válido.");
          return;
        }

        await runTransaction(db, async (transaction) => {
          const userRef = doc(db, "usuarios", uid);
          const snap = await transaction.get(userRef);
          if (!snap.exists()) throw new Error("Usuario no encontrado.");
          const actual = Number(snap.data().saldoConductor || 0);
          transaction.update(userRef, {
            saldoConductor: actual + monto,
            ultimaRecargaEn: serverTimestamp()
          });
        });

        alert(`Saldo actualizado: +${formatearCOP(monto)}.`);
      }
    });
  });
}

searchInput?.addEventListener("input", (e) => {
  searchTerm = e.target.value;
  renderLista();
});

inyectarPestanasExtra();
bloquearPanelSinAutorizacion("Inicia sesión con tu cuenta de Super Admin o valida la clave maestra para ingresar.");

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    bloquearPanelSinAutorizacion("Debes iniciar sesión como Super Admin para acceder al panel.");
    return;
  }

  try {
    const snap = await getDoc(doc(db, "usuarios", user.uid));
    const perfil = snap.exists() ? snap.data() : null;
    if (esAdminAutorizado(perfil)) {
      autorizadoAdmin = true;
      crearTarjetaAltaConductor();
      actualizarMetricas();
      renderLista();
    } else {
      bloquearPanelSinAutorizacion("Tu cuenta no tiene autorización de Super Admin.");
    }
  } catch (err) {
    bloquearPanelSinAutorizacion("No se pudo verificar el permiso de Super Admin.");
  }
});

onSnapshot(
  collection(db, "usuarios"),
  (snapshot) => {
    allUsers = [];
    snapshot.forEach((d) => allUsers.push({ uid: d.id, ...d.data() }));
    if (autorizadoAdmin) {
      actualizarMetricas();
      renderLista();
    }
  },
  (err) => {
    console.warn("Escucha de usuarios en espera:", err);
  }
);

onSnapshot(
  collection(db, "viajes"),
  (snapshot) => {
    allRides = [];
    snapshot.forEach((d) => allRides.push({ id: d.id, ...d.data() }));
    if (autorizadoAdmin) {
      actualizarMetricas();
      if (currentView === "incidencias") renderIncidencias();
    }
  },
  (err) => {
    console.warn("Escucha de viajes en espera:", err);
  }
);


// Panel Admin: Bancos de recarga y aprobación de recargas solicitadas
function inyectarGestorBancosAdmin() {
  if (!adminContainer || document.getElementById("admin-banks-box")) return;
  const box = document.createElement("div");
  box.id = "admin-banks-box";
  box.className = "user-expediente-card";
  box.style.marginBottom = "12px";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <strong style="font-size:14px;">Bancos de Recarga (Panel Admin)</strong>
      <span class="role-badge">RECARGAS</span>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
      <input type="text" id="admin-bank-name" placeholder="Banco / Nequi / Daviplata" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
      <input type="text" id="admin-bank-acct" placeholder="Número de cuenta o llave" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
      <input type="text" id="admin-bank-owner" placeholder="Titular" style="padding:8px;border:1px solid var(--border);border-radius:8px;font-size:12px;" />
    </div>
    <button type="button" id="btn-save-bank-admin" class="btn-topup">Guardar banco de recarga</button>
    <div id="admin-banks-preview" class="expediente-meta"></div>
  `;
  adminContainer.insertBefore(box, adminList);

  async function refrescarBancosAdmin() {
    const prev = document.getElementById("admin-banks-preview");
    if (!prev) return;
    const snap = await getDoc(doc(db, "configuracion", "nexia"));
    const lista = snap.exists() && Array.isArray(snap.data().bancosRecarga) ? snap.data().bancosRecarga : [];
    prev.innerHTML = lista.length
      ? lista.map((x) => `• <strong>${x.banco}</strong>: ${x.cuenta} (${x.titular || "-"})`).join("<br/>")
      : "Aún no has agregado bancos de recarga.";
  }

  refrescarBancosAdmin();

  document.getElementById("btn-save-bank-admin")?.addEventListener("click", async () => {
    if (!autorizadoAdmin) return;
    const banco = (document.getElementById("admin-bank-name")?.value || "").trim();
    const cuenta = (document.getElementById("admin-bank-acct")?.value || "").trim();
    const titular = (document.getElementById("admin-bank-owner")?.value || "").trim();
    if (!banco || !cuenta) {
      alert("Ingresa al menos el nombre del banco y la cuenta.");
      return;
    }
    const cfgRef = doc(db, "configuracion", "nexia");
    const snap = await getDoc(cfgRef);
    const actual = snap.exists() && Array.isArray(snap.data().bancosRecarga) ? snap.data().bancosRecarga : [];
    actual.push({ banco, cuenta, titular });
    await setDoc(cfgRef, { bancosRecarga: actual, actualizadoEn: serverTimestamp() }, { merge: true });
    document.getElementById("admin-bank-name").value = "";
    document.getElementById("admin-bank-acct").value = "";
    document.getElementById("admin-bank-owner").value = "";
    await refrescarBancosAdmin();
    alert("Banco de recarga guardado.");
  });
}

const origCrearTarjeta = crearTarjetaAltaConductor;
crearTarjetaAltaConductor = function () {
  origCrearTarjeta();
  inyectarGestorBancosAdmin();
};

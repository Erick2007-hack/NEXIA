// admin.js - Super Panel Admin sin requisito de KYC con lectura total y auto-creación de perfil si falta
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

const SUPER_ADMIN_UID = "lmzl8ge95jQmAl8pDpMJPOoqKdf2";

let allUsers = [];
let allRides = [];
let currentView = "kyc"; // kyc | expedientes | incidencias | config
let searchTerm = "";
let adminAuthorized = false;
let unsubUsers = null;
let unsubRides = null;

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

function mostrarBloqueoAdmin(mensaje, mostrarBotonLogin = true) {
  adminAuthorized = false;
  if (unsubUsers) { unsubUsers(); unsubUsers = null; }
  if (unsubRides) { unsubRides(); unsubRides = null; }
  if (adminContainer) {
    adminContainer.innerHTML = `
      <div class="empty-state" style="margin-top:24px;">
        <h3 style="margin-bottom:8px;color:var(--dark);">Super Admin Nexia</h3>
        <p style="margin-bottom:14px;">${mensaje}</p>
        ${
          mostrarBotonLogin
            ? `<a href="index.html" class="btn-primary" style="display:inline-block;max-width:260px;text-decoration:none;">
                 Ir a iniciar sesión
               </a>`
            : ""
        }
      </div>
    `;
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
  if (!adminAuthorized) return;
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
  let recActual = NEXIA_CONFIG.tarifaRecomendadaKm || 1600;
  let minActual = NEXIA_CONFIG.tarifaMinimaKm || 1400;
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
      <h3 style="font-size:16px;margin-bottom:10px;">Parámetros de Nexia</h3>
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
        actualizadoEn: serverTimestamp()
      },
      { merge: true }
    );

    alert("Configuración guardada en Firestore.");
  });
}

function renderIncidencias() {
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
                ? `<button class="btn-reject" data-suspend-uid="${r.conductorUid}">Suspender conductor</button>`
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
  if (!adminAuthorized) return;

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
      u.rol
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
      const esSuperAdmin = u.rol === "admin" || u.uid === SUPER_ADMIN_UID;
      const badgeClass = esSuperAdmin
        ? "approved"
        : u.kycEstado === "approved"
        ? "approved"
        : u.kycEstado === "pending"
        ? "pending"
        : "unverified";

      const badgeLabel = esSuperAdmin
        ? "Super Admin ✓"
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

      return `
        <div class="user-expediente-card">
          <div class="user-top">
            <div>
              <strong style="font-size:15px;">${u.nombre || "Sin nombre"}</strong>
              <div style="margin-top:4px;display:flex;gap:6px;align-items:center;">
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
            ${
              u.rol === "conductor"
                ? `<strong>Vehículo:</strong> ${u.vehiculo || "-"} · <strong>Placa:</strong> ${u.placa || "-"}<br/>`
                : ""
            }
            ${
              esSuperAdmin
                ? `<small style="color:#1B5E20;font-weight:700;">Acceso total sin requisito de KYC</small>`
                : `<small style="color:var(--text-muted);">Límite 8h: ${limiteTexto}</small>`
            }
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

async function asegurarPerfilSuperAdmin(user) {
  const adminRef = doc(db, "usuarios", user.uid);
  const snap = await getDoc(adminRef);

  if (!snap.exists()) {
    await setDoc(
      adminRef,
      {
        uid: user.uid,
        rol: "admin",
        nombre: user.displayName || "Super Admin Nexia",
        email: (user.email || "").toLowerCase(),
        kycEstado: "approved",
        creadoEn: serverTimestamp()
      },
      { merge: true }
    );
    return { uid: user.uid, rol: "admin", kycEstado: "approved" };
  }

  const data = snap.data();
  if (user.uid === SUPER_ADMIN_UID && (data.rol !== "admin" || data.kycEstado !== "approved")) {
    await setDoc(
      adminRef,
      {
        uid: user.uid,
        rol: "admin",
        kycEstado: "approved",
        actualizadoEn: serverTimestamp()
      },
      { merge: true }
    );
    return { ...data, uid: user.uid, rol: "admin", kycEstado: "approved" };
  }

  return { ...data, uid: user.uid };
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    mostrarBloqueoAdmin("Inicia sesión con tu cuenta para entrar al panel de Super Admin.", true);
    return;
  }

  try {
    const perfilAdmin = await asegurarPerfilSuperAdmin(user);
    const esAdmin = perfilAdmin.rol === "admin" || user.uid === SUPER_ADMIN_UID;

    if (!esAdmin) {
      mostrarBloqueoAdmin("Esta cuenta no tiene rol de Super Admin.", true);
      return;
    }

    adminAuthorized = true;
    inyectarPestanasExtra();

    unsubUsers = onSnapshot(
      collection(db, "usuarios"),
      (snapshot) => {
        allUsers = [];
        snapshot.forEach((d) => allUsers.push({ uid: d.id, ...d.data() }));
        actualizarMetricas();
        renderLista();
      },
      (err) => {
        console.error("Error leyendo usuarios:", err);
        if (adminList) {
          adminList.innerHTML = `<div class="empty-state">Error leyendo usuarios: ${err.message}</div>`;
        }
      }
    );

    unsubRides = onSnapshot(
      collection(db, "viajes"),
      (snapshot) => {
        allRides = [];
        snapshot.forEach((d) => allRides.push({ id: d.id, ...d.data() }));
        actualizarMetricas();
        if (currentView === "incidencias") renderIncidencias();
      },
      (err) => {
        console.error("Error leyendo viajes:", err);
      }
    );
  } catch (err) {
    console.error("Error en Super Admin:", err);
    mostrarBloqueoAdmin("No se pudo abrir el panel de Super Admin: " + err.message, false);
  }
});

// admin.js - Super Panel Admin protegido por rol 'admin', KYC (8h), expedientes, recargas, incidencias y tarifas en vivo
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

function mostrarBloqueoAdmin(mensaje) {
  adminAuthorized = false;
  if (unsubUsers) { unsubUsers(); unsubUsers = null; }
  if (unsubRides) { unsubRides(); unsubRides = null; }
  if (adminContainer) {
    adminContainer.innerHTML = `
      <div class="empty-state" style="margin-top:24px;">
        <h3 style="margin-bottom:8px; color:var(--dark);">Acceso restringido al Super Admin</h3>
        <p style="margin-bottom:14px;">${mensaje}</p>
        <a href="index.html" class="btn-primary" style="display:inline-block; max-width:260px; text-decoration:none;">
          Ir a Nexia / Iniciar sesión
        </a>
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

  // Botón de cerrar sesión en cabecera admin
  const header = document.querySelector(".admin-header");
  if (header && !document.getElementById("btn-admin-logout")) {
    const btnOut = document.createElement("button");
    btnOut.id = "btn-admin-logout";
    btnOut.textContent = "Salir";
    btnOut.style.cssText = "background:rgba(255,255,255,0.15);color:#fff;border:none;padding:6px 10px;border-radius:8px;font-size:12px;font-weight:700;cursor:pointer;margin-left:6px;";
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
  metricPending.textContent = String(pendientes);
  metricUsers.textContent = String(allUsers.length);

  const finalizados = allRides.filter((r) => r.estado === "finalizado");
  metricRides.textContent = String(finalizados.length);

  const totalComision = finalizados.reduce(
    (acc, r) => acc + Number(r.comisionCobrada || 0),
    0
  );
  metricCommission.textContent = formatearCOP(totalComision);
  adminCommissionTotal.textContent = `Comisión: ${formatearCOP(totalComision)}`;
}

async function renderConfiguracionTarifas() {
  let recActual = NEXIA_CONFIG.tarifaRecomendadaKm;
  let minActual = NEXIA_CONFIG.tarifaMinimaKm;
  let comActual = Math.round(NEXIA_CONFIG.comisionPlataforma * 100);

  try {
    const cfgSnap = await getDoc(doc(db, "configuracion", "nexia"));
    if (cfgSnap.exists()) {
      const d = cfgSnap.data();
      if (d.tarifaRecomendadaKm) recActual = Number(d.tarifaRecomendadaKm);
      if (d.tarifaMinimaKm) minActual = Number(d.tarifaMinimaKm);
      if (d.comisionPorcentaje != null) comActual = Number(d.comisionPorcentaje);
    }
  } catch (err) {
    console.warn("Usando valores por defecto de configuración:", err);
  }

  adminList.innerHTML = `
    <div class="user-expediente-card">
      <h3 style="font-size:16px; margin-bottom:10px;">Parámetros globales de Nexia</h3>
      <div class="expediente-meta" style="display:flex; flex-direction:column; gap:10px;">
        <label>
          <strong>Tarifa recomendada por km (COP):</strong>
          <input id="cfg-rec" type="number" value="${recActual}" min="500" step="100" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:4px;" />
        </label>
        <label>
          <strong>Tarifa mínima protegida por km (COP):</strong>
          <input id="cfg-min" type="number" value="${minActual}" min="500" step="100" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:4px;" />
        </label>
        <label>
          <strong>Comisión de la plataforma (%):</strong>
          <input id="cfg-com" type="number" value="${comActual}" min="0" max="50" step="1" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:4px;" />
        </label>
      </div>
      <button id="btn-save-cfg" class="btn-approve" style="width:100%;padding:12px;font-size:14px;">
        Guardar configuración en Firebase
      </button>
    </div>
  `;

  document.getElementById("btn-save-cfg")?.addEventListener("click", async () => {
    const recVal = Number(document.getElementById("cfg-rec").value);
    const minVal = Number(document.getElementById("cfg-min").value);
    const comVal = Number(document.getElementById("cfg-com").value);

    if (Number.isNaN(recVal) || Number.isNaN(minVal) || Number.isNaN(comVal) || minVal > recVal) {
      alert("Revisa los valores: la tarifa mínima no puede superar a la recomendada.");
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

    alert("Configuración de Nexia guardada en Firestore.");
  });
}

function renderIncidencias() {
  const reportados = allRides.filter((r) => r.incidencia);
  if (reportados.length === 0) {
    adminList.innerHTML = `<div class="empty-state">No hay incidencias reportadas por pasajeros o conductores.</div>`;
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
            <strong>Motivo reportado:</strong> ${r.incidencia.motivo || "-"}<br/>
            <strong>Detalle:</strong> ${r.incidencia.detalle || "Sin detalle adicional"}<br/>
            <strong>Pasajero:</strong> ${r.pasajeroNombre || "-"} (${r.pasajeroTelefono || "-"})<br/>
            <strong>Conductor:</strong> ${r.conductorNombre || "No asignado"} · Placa: ${r.conductorPlaca || "-"}<br/>
            ${
              usuarioRelacionado
                ? `<strong>Cédula relacionada:</strong> ${usuarioRelacionado.cedula || "-"} · Tel: ${usuarioRelacionado.telefono || "-"}`
                : ""
            }
          </div>
          <div class="admin-actions">
            ${
              r.conductorUid
                ? `<button class="btn-reject" data-suspend-uid="${r.conductorUid}">Suspender cuenta conductor</button>`
                : ""
            }
            <button class="btn-topup" data-resolve-ride="${r.id}">Marcar incidencia atendida</button>
          </div>
        </div>
      `;
    })
    .join("");

  adminList.querySelectorAll("button[data-suspend-uid]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetUid = btn.dataset.suspendUid;
      await updateDoc(doc(db, "usuarios", targetUid), {
        kycEstado: "suspended",
        suspendidoEn: serverTimestamp()
      });
      alert("Cuenta suspendida por incidencia.");
    });
  });

  adminList.querySelectorAll("button[data-resolve-ride]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const rideId = btn.dataset.resolveRide;
      await updateDoc(doc(db, "viajes", rideId), {
        "incidencia.estado": "atendida",
        "incidencia.atendidaEn": serverTimestamp()
      });
      alert("Incidencia marcada como atendida.");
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

  let filtrados = allUsers.filter((u) => {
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
      u.direccion
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return campos.includes(queryText);
  });

  if (filtrados.length === 0) {
    adminList.innerHTML = `<div class="empty-state">${
      currentView === "kyc"
        ? "No hay solicitudes KYC pendientes en este momento."
        : "No se encontraron expedientes con ese filtro."
    }</div>`;
    return;
  }

  adminList.innerHTML = filtrados
    .map((u) => {
      const badgeClass =
        u.kycEstado === "approved"
          ? "approved"
          : u.kycEstado === "pending"
          ? "pending"
          : "unverified";

      const badgeLabel =
        u.kycEstado === "approved"
          ? "Aprobado ✓"
          : u.kycEstado === "pending"
          ? "Pendiente (8h)"
          : u.kycEstado === "suspended"
          ? "Suspendido"
          : "Rechazado";

      const limiteTexto = u.fechaLimiteRevisionISO
        ? new Date(u.fechaLimiteRevisionISO).toLocaleString("es-CO")
        : "No registrado";

      return `
        <div class="user-expediente-card">
          <div class="user-top">
            <div>
              <strong style="font-size:15px;">${u.nombre || "Sin nombre"}</strong>
              <div style="margin-top:4px; display:flex; gap:6px; align-items:center;">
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
            <small style="color:var(--text-muted);">Límite revisión 8h: ${limiteTexto}</small>
          </div>

          <div class="kyc-photos">
            ${
              u.kycDocumentoUrl
                ? `<a href="${u.kycDocumentoUrl}" target="_blank" class="kyc-photo-link">Ver Documento (${u.kycDocumentoNombre || "archivo"})</a>`
                : `<span class="kyc-photo-link">Sin documento</span>`
            }
            ${
              u.kycSelfieUrl
                ? `<a href="${u.kycSelfieUrl}" target="_blank" class="kyc-photo-link">Ver Selfie (${u.kycSelfieNombre || "archivo"})</a>`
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
        alert("Usuario aprobado para operar en Nexia.");
      } else if (act === "reject") {
        await updateDoc(doc(db, "usuarios", uid), {
          kycEstado: "rejected",
          kycRechazadoEn: serverTimestamp()
        });
        alert("Usuario marcado como rechazado.");
      } else if (act === "topup") {
        const montoStr = prompt("¿Cuánto saldo (COP) deseas acreditar a este conductor?", "10000");
        if (!montoStr) return;
        const monto = Number(montoStr);
        if (Number.isNaN(monto) || monto <= 0) {
          alert("Ingresa un monto válido mayor a 0.");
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

        alert(`Se acreditaron ${formatearCOP(monto)} al saldo del conductor.`);
      }
    });
  });
}

searchInput?.addEventListener("input", (e) => {
  searchTerm = e.target.value;
  renderLista();
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    mostrarBloqueoAdmin("Debes iniciar sesión con tu cuenta de administrador para entrar a este panel.");
    return;
  }

  try {
    const snap = await getDoc(doc(db, "usuarios", user.uid));
    if (!snap.exists() || snap.data().rol !== "admin") {
      mostrarBloqueoAdmin("Tu cuenta no tiene permisos de administrador (rol 'admin') en Nexia.");
      return;
    }

    adminAuthorized = true;
    inyectarPestanasExtra();

    unsubUsers = onSnapshot(collection(db, "usuarios"), (snapshot) => {
      allUsers = [];
      snapshot.forEach((d) => allUsers.push({ id: d.id, ...d.data() }));
      actualizarMetricas();
      renderLista();
    });

    unsubRides = onSnapshot(collection(db, "viajes"), (snapshot) => {
      allRides = [];
      snapshot.forEach((d) => allRides.push({ id: d.id, ...d.data() }));
      actualizarMetricas();
      if (currentView === "incidencias") renderIncidencias();
    });
  } catch (err) {
    console.error("Error verificando rol admin:", err);
    mostrarBloqueoAdmin("No se pudieron validar tus permisos de administrador.");
  }
});

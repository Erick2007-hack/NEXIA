// admin.js - Aprobación manual KYC (8 horas), consulta de expedientes, recarga de saldo y control del 10%
import { db } from "./firebase-config.js";
import {
  collection,
  doc,
  updateDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

let allUsers = [];
let allRides = [];
let currentView = "kyc"; // kyc | expedientes
let searchTerm = "";

const metricPending = document.getElementById("metric-pending");
const metricUsers = document.getElementById("metric-users");
const metricRides = document.getElementById("metric-rides");
const metricCommission = document.getElementById("metric-commission");
const adminCommissionTotal = document.getElementById("admin-commission-total");
const searchInput = document.getElementById("search-user");
const adminList = document.getElementById("admin-list");

function formatearCOP(valor) {
  return "$" + Math.round(valor || 0).toLocaleString("es-CO");
}

function actualizarMetricas() {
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

function renderLista() {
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
                ? `<a href="${u.kycDocumentoUrl}" target="_blank" class="kyc-photo-link">Ver Documento</a>`
                : `<span class="kyc-photo-link">Sin documento</span>`
            }
            ${
              u.kycSelfieUrl
                ? `<a href="${u.kycSelfieUrl}" target="_blank" class="kyc-photo-link">Ver Selfie</a>`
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

document.querySelectorAll(".admin-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".admin-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    currentView = tab.dataset.view;
    renderLista();
  });
});

searchInput?.addEventListener("input", (e) => {
  searchTerm = e.target.value;
  renderLista();
});

onSnapshot(collection(db, "usuarios"), (snapshot) => {
  allUsers = [];
  snapshot.forEach((d) => allUsers.push({ id: d.id, ...d.data() }));
  actualizarMetricas();
  renderLista();
});

onSnapshot(collection(db, "viajes"), (snapshot) => {
  allRides = [];
  snapshot.forEach((d) => allRides.push({ id: d.id, ...d.data() }));
  actualizarMetricas();
});

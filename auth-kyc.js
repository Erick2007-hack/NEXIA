// auth-kyc.js - Carga directa de perfil (SDK + respaldo REST), Super Admin único y KYC antifraude
import {
  auth,
  db,
  NEXIA_CONFIG,
  formatearCOP,
  estaVencidaFecha,
  normalizarCedula
} from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  setDoc,
  getDocFromServer,
  getDocs,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SUPER_ADMIN_LOCK_KEY = "nexia_super_admin_registrado_v3";
const REF_STORAGE_KEY = "nexia_ref_uid";
const FIRESTORE_PROJECT_ID = "nexia-fb351";

export let currentUserProfile = null;
let unsubscribeProfile = null;
let registrandoUsuarioEnCurso = false;
let authResuelto = false;

const authBootLoader = document.getElementById("auth-boot-loader");
const landingScreen = document.getElementById("landing-auth-screen");
const appShell = document.getElementById("app-shell");
const btnBackToLogin = document.getElementById("btn-back-to-login");

const superAdminSetupBox = document.getElementById("super-admin-setup-box");
const formSetupSuperAdmin = document.getElementById("form-setup-super-admin");

const btnMenu = document.getElementById("btn-menu");
const btnUserStatus = document.getElementById("btn-user-status");
const sideDrawer = document.getElementById("side-drawer");
const drawerOverlay = document.getElementById("drawer-overlay");
const btnLogout = document.getElementById("btn-logout");

const authTabs = document.querySelectorAll(".auth-tab");
const formRegister = document.getElementById("form-register");
const formLogin = document.getElementById("form-login");
const kycPendingView = document.getElementById("kyc-pending-view");
const pendingTimestamp = document.getElementById("pending-timestamp");
const passengerRefBanner = document.getElementById("passenger-ref-banner");

function mostrarAvisoDiagnostico(texto) {
  let box = document.getElementById("mobile-diag-banner");
  if (!box) {
    box = document.createElement("div");
    box.id = "mobile-diag-banner";
    box.className = "status-banner danger";
    box.style.cssText = "margin:10px 12px;z-index:2500;position:relative;";
    const card = landingScreen?.querySelector(".landing-auth-card");
    if (card && !landingScreen.classList.contains("hidden")) {
      card.insertBefore(box, card.firstChild);
    } else {
      document.body.insertBefore(box, document.body.firstChild);
    }
  }
  box.textContent = texto;
  box.classList.remove("hidden");
}

window.addEventListener("error", (e) => {
  authBootLoader?.classList.add("hidden");
  if (landingScreen?.classList.contains("hidden") && appShell?.classList.contains("hidden")) {
    landingScreen.classList.remove("hidden");
  }
  mostrarAvisoDiagnostico("Error en app: " + (e.message || "Error de script"));
});

const bootWatchdog = setTimeout(() => {
  if (!authResuelto) {
    mostrarPantallaAcceso("login");
    mostrarAvisoDiagnostico("No se pudo validar sesión rápida. Revisa tu internet o inicia sesión.");
  }
}, 4500);

(function capturarReferidoDeURL() {
  try {
    const refParam = new URLSearchParams(window.location.search).get("ref");
    if (refParam && refParam.trim()) {
      sessionStorage.setItem(REF_STORAGE_KEY, refParam.trim());
    }
    const refGuardado = sessionStorage.getItem(REF_STORAGE_KEY);
    if (refGuardado && passengerRefBanner) {
      passengerRefBanner.classList.remove("hidden");
    }
  } catch (e) {}
})();

export function esSuperAdminPerfil(profile) {
  if (!profile) return false;
  const rol = String(profile.rol || "").trim().toLowerCase();
  const autorizado = profile.superAdminAutorizado === true || profile.superAdminAutorizado === "true";
  return rol === "admin" && autorizado;
}

export function fechaPapelesVencida(profile) {
  return Boolean(profile && estaVencidaFecha(profile.fechaVencimientoPapeles));
}

export function cuentaOperativaActiva(profile) {
  if (!profile) return false;
  if (esSuperAdminPerfil(profile)) return true;
  if (profile.kycEstado === "suspended" || profile.kycEstado === "rejected") return false;
  if (profile.kycEstado !== "approved") return false;
  if (profile.rol === "conductor" && fechaPapelesVencida(profile)) return false;
  return true;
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

async function consultarPerfilPorRest(user) {
  const token = await user.getIdToken();
  const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/usuarios/${encodeURIComponent(user.uid)}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.ok && data.fields) {
    return { existe: true, perfil: { uid: user.uid, ...parseFirestoreRestFields(data.fields) } };
  }
  return {
    existe: false,
    status: resp.status,
    errorMensaje: data?.error?.message || `HTTP ${resp.status}`
  };
}

function marcarSuperAdminBloqueado() {
  try {
    localStorage.setItem(SUPER_ADMIN_LOCK_KEY, "true");
  } catch (e) {}
  superAdminSetupBox?.classList.add("hidden");
}

async function verificarDisponibilidadSuperAdmin() {
  if (auth.currentUser) {
    superAdminSetupBox?.classList.add("hidden");
    return;
  }

  let bloqueadoLocal = false;
  try {
    bloqueadoLocal = localStorage.getItem(SUPER_ADMIN_LOCK_KEY) === "true";
  } catch (e) {}

  if (bloqueadoLocal) {
    superAdminSetupBox?.classList.add("hidden");
    return;
  }

  try {
    const qAdmin = query(collection(db, "usuarios"), where("rol", "==", "admin"), limit(1));
    const snap = await getDocs(qAdmin);
    if (!snap.empty) {
      marcarSuperAdminBloqueado();
      return;
    }
    superAdminSetupBox?.classList.remove("hidden");
  } catch (err) {
    superAdminSetupBox?.classList.add("hidden");
    mostrarAvisoDiagnostico("Aviso Firestore (" + (err.code || "red") + "): " + err.message);
  }
}

function mostrarPantallaAcceso(tab = "login") {
  authBootLoader?.classList.add("hidden");
  landingScreen?.classList.remove("hidden");
  appShell?.classList.add("hidden");
  kycPendingView?.classList.add("hidden");

  authTabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  if (tab === "register") {
    formRegister?.classList.remove("hidden");
    formLogin?.classList.add("hidden");
  } else {
    formLogin?.classList.remove("hidden");
    formRegister?.classList.add("hidden");
  }

  verificarDisponibilidadSuperAdmin();
}

function mostrarAppLogueada() {
  authBootLoader?.classList.add("hidden");
  superAdminSetupBox?.classList.add("hidden");
  landingScreen?.classList.add("hidden");
  appShell?.classList.remove("hidden");
  document.getElementById("mobile-diag-banner")?.classList.add("hidden");
  setTimeout(() => {
    window.dispatchEvent(new Event("resize"));
  }, 80);
}

export function openAuthModal(mode = "login") {
  closeDrawer();
  mostrarPantallaAcceso(mode);
}

function openDrawer() {
  sideDrawer?.classList.add("open");
  drawerOverlay?.classList.remove("hidden");
}

function closeDrawer() {
  sideDrawer?.classList.remove("open");
  drawerOverlay?.classList.add("hidden");
}

btnMenu?.addEventListener("click", openDrawer);
btnUserStatus?.addEventListener("click", openDrawer);
drawerOverlay?.addEventListener("click", closeDrawer);

btnBackToLogin?.addEventListener("click", () => {
  if (auth.currentUser && currentUserProfile) {
    aplicarEstadoUI(currentUserProfile);
  } else {
    mostrarPantallaAcceso("login");
  }
});

authTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    authTabs.forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.tab;
    kycPendingView?.classList.add("hidden");
    if (target === "register") {
      formRegister?.classList.remove("hidden");
      formLogin?.classList.add("hidden");
    } else {
      formLogin?.classList.remove("hidden");
      formRegister?.classList.add("hidden");
    }
  });
});

function leerArchivoComoBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("No se pudo leer el archivo " + file.name));
    reader.readAsDataURL(file);
  });
}

async function calcularHashArchivo(file) {
  const buf = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest("SHA-256", buf);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function aplicarVisibilidadMenu(profile) {
  const esAdmin = esSuperAdminPerfil(profile);
  const esConductor = profile?.rol === "conductor";
  const linkAdmin = document.getElementById("nav-admin-link") || document.querySelector('.drawer-nav a[href="admin.html"]');
  const linkConductor = document.getElementById("nav-conductor-link") || document.querySelector('.drawer-nav a[href="conductor.html"]');

  if (linkAdmin) {
    linkAdmin.classList.toggle("hidden", !esAdmin);
  }

  if (linkConductor) {
    linkConductor.classList.toggle("hidden", !profile);
    if (esConductor || esAdmin) {
      linkConductor.textContent = "Solicitudes disponibles";
    } else if (profile?.solicitudConductorPendiente) {
      linkConductor.textContent = "Postulación conductor (En revisión)";
    } else {
      linkConductor.textContent = "Quiero ser conductor (Paso 2)";
    }
  }
}

function actualizarBannerEstadoCuenta(profile) {
  const banner = document.getElementById("account-status-banner");
  if (!banner) return;

  if (!profile) {
    banner.classList.add("hidden");
    banner.textContent = "";
    return;
  }

  if (profile._detalleErrorFirestore) {
    banner.className = "status-banner danger";
    banner.textContent = profile._detalleErrorFirestore;
    return;
  }

  if (esSuperAdminPerfil(profile)) {
    if (profile.superAdminAutorizado === "true") {
      banner.className = "status-banner warning";
      banner.textContent = "Aviso: en Firestore cambia superAdminAutorizado de string \"true\" a boolean true para que las reglas te dejen guardar.";
      return;
    }
    banner.classList.add("hidden");
    banner.textContent = "";
    return;
  }

  if (profile.rol === "conductor" && fechaPapelesVencida(profile)) {
    banner.className = "status-banner danger";
    banner.textContent = `Tus papeles vencieron el ${profile.fechaVencimientoPapeles}. Contacta al administrador para renovar.`;
    return;
  }

  if (profile.kycEstado === "suspended") {
    banner.className = "status-banner danger";
    banner.textContent = "Tu cuenta se encuentra suspendida por administración.";
    return;
  }

  if (profile.kycEstado === "rejected") {
    banner.className = "status-banner danger";
    banner.textContent = "Tu verificación KYC fue rechazada. Comunícate con el administrador.";
    return;
  }

  if (profile.kycEstado !== "approved") {
    banner.className = "status-banner warning";
    banner.textContent = profile.solicitudConductorPendiente
      ? "Tu postulación de conductor (4 fotos) está en revisión. Espera la aprobación del Admin."
      : "Tu cuenta está en revisión KYC (máximo 8 horas). Apenas sea aprobada podrás subir solicitudes.";
    return;
  }

  banner.classList.add("hidden");
}

function aplicarEstadoUI(profile) {
  const headerLabel = document.getElementById("header-user-label");
  const drawerName = document.getElementById("drawer-name");
  const drawerAvatar = document.getElementById("drawer-avatar");
  const drawerBadge = document.getElementById("drawer-kyc-badge");
  const drawerBonus = document.getElementById("drawer-bonus-pill");

  if (!profile) {
    aplicarVisibilidadMenu(null);
    actualizarBannerEstadoCuenta(null);
    mostrarPantallaAcceso("login");
    return;
  }

  mostrarAppLogueada();
  aplicarVisibilidadMenu(profile);
  actualizarBannerEstadoCuenta(profile);

  const nombreSeguro = profile.nombre || profile.email || "Usuario";
  const primerNombre = nombreSeguro.trim().split(" ")[0];

  if (headerLabel) headerLabel.textContent = primerNombre;
  if (drawerName) drawerName.textContent = nombreSeguro.trim();
  if (drawerAvatar) drawerAvatar.textContent = primerNombre.charAt(0).toUpperCase();
  if (drawerBonus) {
    drawerBonus.textContent = `Bonos referidos: ${formatearCOP(profile.saldoBonoReferido || 0)}`;
  }

  if (drawerBadge) {
    if (profile._detalleErrorFirestore) {
      drawerBadge.textContent = "Revisar Firestore";
      drawerBadge.className = "kyc-tag unverified";
    } else if (esSuperAdminPerfil(profile)) {
      drawerBadge.textContent = "Super Admin ✓";
      drawerBadge.className = "kyc-tag approved";
    } else if (profile.rol === "conductor" && fechaPapelesVencida(profile)) {
      drawerBadge.textContent = "Papeles vencidos";
      drawerBadge.className = "kyc-tag unverified";
    } else if (profile.kycEstado === "approved") {
      drawerBadge.textContent = profile.rol === "conductor" ? "Conductor ✓" : "Verificado ✓";
      drawerBadge.className = "kyc-tag approved";
    } else if (profile.kycEstado === "rejected") {
      drawerBadge.textContent = "KYC Rechazado";
      drawerBadge.className = "kyc-tag unverified";
    } else if (profile.kycEstado === "suspended") {
      drawerBadge.textContent = "Suspendido";
      drawerBadge.className = "kyc-tag unverified";
    } else {
      drawerBadge.textContent = "En revisión (8h)";
      drawerBadge.className = "kyc-tag pending";
      if (profile.fechaLimiteRevisionISO && pendingTimestamp) {
        const limite = new Date(profile.fechaLimiteRevisionISO);
        pendingTimestamp.textContent = `Tiempo máximo estimado de aprobación: ${limite.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit"
        })}`;
      }
    }
  }

  window.dispatchEvent(new CustomEvent("nexia:profile-updated", { detail: profile }));
}

formSetupSuperAdmin?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = formSetupSuperAdmin.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Verificando llave...";
  registrandoUsuarioEnCurso = true;

  try {
    const claveIngresada = document.getElementById("sa-secret").value.trim();
    if (claveIngresada !== NEXIA_CONFIG.claveMaestraAdmin) {
      throw new Error("Clave de seguridad incorrecta. Acceso denegado.");
    }

    let bloqueadoLocal = false;
    try {
      bloqueadoLocal = localStorage.getItem(SUPER_ADMIN_LOCK_KEY) === "true";
    } catch (err) {}

    if (bloqueadoLocal) {
      throw new Error("El registro único de Super Admin ya fue utilizado.");
    }

    const qAdmin = query(collection(db, "usuarios"), where("rol", "==", "admin"), limit(1));
    const adminSnap = await getDocs(qAdmin);
    if (!adminSnap.empty) {
      marcarSuperAdminBloqueado();
      throw new Error("Ya existe un Super Admin registrado en el sistema.");
    }

    const nombre = document.getElementById("sa-name").value.trim();
    const email = document.getElementById("sa-email").value.trim().toLowerCase();
    const password = document.getElementById("sa-password").value;

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;

    const adminData = {
      uid,
      rol: "admin",
      superAdminAutorizado: true,
      nombre,
      email,
      kycEstado: "approved",
      creadoComoSuperAdminUnico: true,
      creadoEn: serverTimestamp()
    };

    try {
      await setDoc(doc(db, "usuarios", uid), adminData);
    } catch (writeErr) {
      await cred.user.delete().catch(() => {});
      throw writeErr;
    }

    marcarSuperAdminBloqueado();
    currentUserProfile = adminData;
    aplicarEstadoUI(adminData);
    alert("Super Admin creado y autorizado por única vez.");
  } catch (err) {
    alert("No se pudo activar el Super Admin: " + err.message);
  } finally {
    registrandoUsuarioEnCurso = false;
    submitBtn.disabled = false;
    submitBtn.textContent = "Activar Super Admin por única vez";
  }
});

formRegister?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = formRegister.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Validando y comprimiendo fotos...";
  registrandoUsuarioEnCurso = true;

  try {
    const nombre = document.getElementById("reg-name").value.trim();
    const cedulaRaw = document.getElementById("reg-doc-number").value.trim();
    const cedula = normalizarCedula(cedulaRaw);
    const telefono = document.getElementById("reg-phone").value.trim();
    const direccion = document.getElementById("reg-address").value.trim();
    const email = document.getElementById("reg-email").value.trim().toLowerCase();
    const password = document.getElementById("reg-password").value;

    const docFile = document.getElementById("kyc-doc-photo").files[0];
    const selfieFile = document.getElementById("kyc-selfie-photo").files[0];

    if (cedula.length < 5) {
      throw new Error("Ingresa un número de documento válido.");
    }
    if (!docFile || !selfieFile) {
      throw new Error("Debes adjuntar la foto del documento y la selfie.");
    }

    const docHash = await calcularHashArchivo(docFile);
    const selfieHash = await calcularHashArchivo(selfieFile);

    if (docHash === selfieHash) {
      throw new Error("La foto del documento y la selfie no pueden ser la misma imagen.");
    }

    let perfilPreautorizado = null;
    let idDocPreautorizado = null;

    const qCedula = query(collection(db, "usuarios"), where("cedulaNormalizada", "==", cedula), limit(1));
    const snapCedula = await getDocs(qCedula);
    if (!snapCedula.empty) {
      const existingDoc = snapCedula.docs[0];
      const existingData = existingDoc.data();
      if (existingData.preautorizadoPorAdmin === true) {
        perfilPreautorizado = existingData;
        idDocPreautorizado = existingDoc.id;
      } else {
        throw new Error("Este número de documento ya está registrado en otra cuenta.");
      }
    }

    const qDocHash = query(collection(db, "usuarios"), where("kycDocHash", "==", docHash), limit(1));
    const snapDocHash = await getDocs(qDocHash);
    if (!snapDocHash.empty) {
      throw new Error("La foto de este documento ya fue registrada en otra cuenta.");
    }

    const qSelfieHash = query(collection(db, "usuarios"), where("kycSelfieHash", "==", selfieHash), limit(1));
    const snapSelfieHash = await getDocs(qSelfieHash);
    if (!snapSelfieHash.empty) {
      throw new Error("Esta selfie ya fue registrada en otra cuenta.");
    }

    const [kycDocumentoUrl, kycSelfieUrl] = await Promise.all([
      comprimirArchivoImagen(docFile, 640, 0.6, 110000),
      comprimirArchivoImagen(selfieFile, 600, 0.6, 110000)
    ]);

    let referidoPorUid = "";
    try {
      referidoPorUid = (
        new URLSearchParams(window.location.search).get("ref") ||
        sessionStorage.getItem(REF_STORAGE_KEY) ||
        ""
      ).trim();
    } catch (err) {}

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;

    const ahora = new Date();
    const limite8h = new Date(ahora.getTime() + (NEXIA_CONFIG.horasVerificacionKYC || 8) * 60 * 60 * 1000);

    const userData = {
      uid,
      rol: perfilPreautorizado ? perfilPreautorizado.rol || "conductor" : "pasajero",
      nombre,
      cedula: cedulaRaw,
      cedulaNormalizada: cedula,
      telefono,
      direccion,
      email,
      kycEstado: perfilPreautorizado ? "approved" : "pending",
      kycDocumentoNombre: docFile.name,
      kycSelfieNombre: selfieFile.name,
      kycDocumentoUrl,
      kycSelfieUrl,
      kycDocHash: docHash,
      kycSelfieHash: selfieHash,
      vehiculo: perfilPreautorizado?.vehiculo || "",
      placa: perfilPreautorizado?.placa || "",
      placaNormalizada: perfilPreautorizado?.placaNormalizada || "",
      fechaVencimientoPapeles: perfilPreautorizado?.fechaVencimientoPapeles || "",
      saldoConductor: Number(perfilPreautorizado?.saldoConductor || 0),
      referidoPorUid: referidoPorUid && referidoPorUid !== uid ? referidoPorUid : null,
      bonoReferidoAcreditado: false,
      saldoBonoReferido:

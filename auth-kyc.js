// auth-kyc.js - Auth, carga directa de perfil (SDK + REST con timeout), Super Admin único y KYC antifraude
import { auth, db, NEXIA_CONFIG, formatearCOP, estaVencidaFecha, normalizarCedula, comprimirArchivoImagen } from "./firebase-config.js";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { doc, setDoc, getDocFromServer, getDocs, deleteDoc, collection, query, where, limit, onSnapshot, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SUPER_ADMIN_LOCK_KEY = "nexia_super_admin_registrado_v3";
const REF_STORAGE_KEY = "nexia_ref_uid";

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
    if (card && !landingScreen.classList.contains("hidden")) card.insertBefore(box, card.firstChild);
    else document.body.insertBefore(box, document.body.firstChild);
  }
  box.textContent = texto;
  box.classList.remove("hidden");
}

const bootWatchdog = setTimeout(() => {
  if (!authResuelto) {
    mostrarPantallaAcceso("login");
    mostrarAvisoDiagnostico("No se pudo validar sesión rápida. Revisa tu internet o inicia sesión.");
  }
}, 4500);

try {
  const refParam = new URLSearchParams(window.location.search).get("ref");
  if (refParam && refParam.trim()) sessionStorage.setItem(REF_STORAGE_KEY, refParam.trim());
  if (sessionStorage.getItem(REF_STORAGE_KEY) && passengerRefBanner) passengerRefBanner.classList.remove("hidden");
} catch (e) {}

export function esSuperAdminPerfil(profile) {
  if (!profile) return false;
  const rol = String(profile.rol || "").trim().toLowerCase();
  return rol === "admin" && (profile.superAdminAutorizado === true || profile.superAdminAutorizado === "true");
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
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4000);
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${NEXIA_CONFIG.projectId}/databases/(default)/documents/usuarios/${encodeURIComponent(user.uid)}`;
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.fields) return { existe: true, perfil: { uid: user.uid, ...parseFirestoreRestFields(data.fields) } };
    return { existe: false, status: resp.status, errorMensaje: data?.error?.message || `HTTP ${resp.status}` };
  } finally {
    clearTimeout(t);
  }
}

function marcarSuperAdminBloqueado() {
  try { localStorage.setItem(SUPER_ADMIN_LOCK_KEY, "true"); } catch (e) {}
  superAdminSetupBox?.classList.add("hidden");
}

async function verificarDisponibilidadSuperAdmin() {
  if (auth.currentUser) return superAdminSetupBox?.classList.add("hidden");
  let bloqueado = false;
  try { bloqueado = localStorage.getItem(SUPER_ADMIN_LOCK_KEY) === "true"; } catch (e) {}
  if (bloqueado) return superAdminSetupBox?.classList.add("hidden");

  try {
    const snap = await getDocs(query(collection(db, "usuarios"), where("rol", "==", "admin"), limit(1)));
    if (!snap.empty) return marcarSuperAdminBloqueado();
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
  formRegister?.classList.toggle("hidden", tab !== "register");
  formLogin?.classList.toggle("hidden", tab === "register");
  verificarDisponibilidadSuperAdmin();
}

function mostrarAppLogueada() {
  authBootLoader?.classList.add("hidden");
  superAdminSetupBox?.classList.add("hidden");
  landingScreen?.classList.add("hidden");
  appShell?.classList.remove("hidden");
  document.getElementById("mobile-diag-banner")?.classList.add("hidden");
  setTimeout(() => window.dispatchEvent(new Event("resize")), 80);
}

export function openAuthModal(mode = "login") { closeDrawer(); mostrarPantallaAcceso(mode); }
function openDrawer() { sideDrawer?.classList.add("open"); drawerOverlay?.classList.remove("hidden"); }
function closeDrawer() { sideDrawer?.classList.remove("open"); drawerOverlay?.classList.add("hidden"); }

btnMenu?.addEventListener("click", openDrawer);
btnUserStatus?.addEventListener("click", openDrawer);
drawerOverlay?.addEventListener("click", closeDrawer);
btnBackToLogin?.addEventListener("click", () => {
  if (auth.currentUser && currentUserProfile) aplicarEstadoUI(currentUserProfile);
  else mostrarPantallaAcceso("login");
});

authTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    authTabs.forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const isReg = tab.dataset.tab === "register";
    kycPendingView?.classList.add("hidden");
    formRegister?.classList.toggle("hidden", !isReg);
    formLogin?.classList.toggle("hidden", isReg);
  });
});

async function calcularHashArchivo(file) {
  const hashBuffer = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hashBuffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function aplicarVisibilidadMenu(profile) {
  const esAdmin = esSuperAdminPerfil(profile);
  const esConductor = profile?.rol === "conductor";
  const linkAdmin = document.getElementById("nav-admin-link");
  const linkConductor = document.getElementById("nav-conductor-link");
  if (linkAdmin) linkAdmin.classList.toggle("hidden", !esAdmin);
  if (linkConductor) {
    linkConductor.classList.toggle("hidden", !profile);
    linkConductor.textContent = (esConductor || esAdmin)
      ? "Solicitudes disponibles"
      : (profile?.solicitudConductorPendiente ? "Postulación conductor (En revisión)" : "Quiero ser conductor (Paso 2)");
  }
}

function actualizarBannerEstadoCuenta(profile) {
  const banner = document.getElementById("account-status-banner");
  if (!banner) return;
  if (!profile) { banner.classList.add("hidden"); return; }
  if (profile._detalleErrorFirestore) { banner.className = "status-banner danger"; banner.textContent = profile._detalleErrorFirestore; return; }
  if (esSuperAdminPerfil(profile)) {
    if (profile.superAdminAutorizado === "true") {
      banner.className = "status-banner warning";
      banner.textContent = "En Firestore cambia superAdminAutorizado de string \"true\" a boolean true para que las reglas funcionen.";
      return;
    }
    banner.classList.add("hidden");
    return;
  }
  if (profile.rol === "conductor" && fechaPapelesVencida(profile)) {
    banner.className = "status-banner danger";
    banner.textContent = `Tus papeles vencieron el ${profile.fechaVencimientoPapeles}. Contacta al administrador.`;
  } else if (profile.kycEstado === "suspended") {
    banner.className = "status-banner danger";
    banner.textContent = "Tu cuenta se encuentra suspendida por administración.";
  } else if (profile.kycEstado === "rejected") {
    banner.className = "status-banner danger";
    banner.textContent = "Tu verificación KYC fue rechazada. Comunícate con el administrador.";
  } else if (profile.kycEstado !== "approved") {
    banner.className = "status-banner warning";
    banner.textContent = profile.solicitudConductorPendiente
      ? "Tu postulación de conductor (4 fotos) está en revisión."
      : "Tu cuenta está en revisión KYC (máximo 8 horas).";
  } else {
    banner.classList.add("hidden");
  }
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

  const nombre = (profile.nombre || profile.email || "Usuario").trim();
  const primero = nombre.split(" ")[0];
  if (headerLabel) headerLabel.textContent = primero;
  if (drawerName) drawerName.textContent = nombre;
  if (drawerAvatar) drawerAvatar.textContent = primero.charAt(0).toUpperCase();
  if (drawerBonus) drawerBonus.textContent = `Bonos referidos: ${formatearCOP(profile.saldoBonoReferido || 0)}`;

  if (drawerBadge) {
    if (profile._detalleErrorFirestore) { drawerBadge.textContent = "Revisar Firestore"; drawerBadge.className = "kyc-tag unverified"; }
    else if (esSuperAdminPerfil(profile)) { drawerBadge.textContent = "Super Admin ✓"; drawerBadge.className = "kyc-tag approved"; }
    else if (profile.rol === "conductor" && fechaPapelesVencida(profile)) { drawerBadge.textContent = "Papeles vencidos"; drawerBadge.className = "kyc-tag unverified"; }
    else if (profile.kycEstado === "approved") { drawerBadge.textContent = profile.rol === "conductor" ? "Conductor ✓" : "Verificado ✓"; drawerBadge.className = "kyc-tag approved"; }
    else if (profile.kycEstado === "rejected") { drawerBadge.textContent = "KYC Rechazado"; drawerBadge.className = "kyc-tag unverified"; }
    else if (profile.kycEstado === "suspended") { drawerBadge.textContent = "Suspendido"; drawerBadge.className = "kyc-tag unverified"; }
    else { drawerBadge.textContent = "En revisión (8h)"; drawerBadge.className = "kyc-tag pending"; }
  }
  window.dispatchEvent(new CustomEvent("nexia:profile-updated", { detail: profile }));
}

formSetupSuperAdmin?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = formSetupSuperAdmin.querySelector('button[type="submit"]');
  btn.disabled = true; btn.textContent = "Verificando llave..."; registrandoUsuarioEnCurso = true;
  try {
    if (document.getElementById("sa-secret").value.trim() !== NEXIA_CONFIG.claveMaestraAdmin) throw new Error("Clave maestra incorrecta.");
    const qAdmin = await getDocs(query(collection(db, "usuarios"), where("rol", "==", "admin"), limit(1)));
    if (!qAdmin.empty) { marcarSuperAdminBloqueado(); throw new Error("Ya existe un Super Admin registrado."); }

    const nombre = document.getElementById("sa-name").value.trim();
    const email = document.getElementById("sa-email").value.trim().toLowerCase();
    const password = document.getElementById("sa-password").value;
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const adminData = { uid: cred.user.uid, rol: "admin", superAdminAutorizado: true, nombre, email, kycEstado: "approved", creadoComoSuperAdminUnico: true, creadoEn: serverTimestamp() };
    try { await setDoc(doc(db, "usuarios", cred.user.uid), adminData); } catch (wErr) { await cred.user.delete().catch(() => {}); throw wErr; }
    marcarSuperAdminBloqueado();
    currentUserProfile = adminData;
    aplicarEstadoUI(adminData);
    alert("Super Admin creado y autorizado.");
  } catch (err) {
    alert("No se pudo activar el Super Admin: " + err.message);
  } finally {
    registrandoUsuarioEnCurso = false; btn.disabled = false; btn.textContent = "Activar Super Admin por única vez";
  }
});

formRegister?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = formRegister.querySelector('button[type="submit"]');
  btn.disabled = true; btn.textContent = "Validando fotos..."; registrandoUsuarioEnCurso = true;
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

    if (cedula.length < 5) throw new Error("Ingresa un número de documento válido.");
    if (!docFile || !selfieFile) throw new Error("Adjunta la foto del documento y la selfie.");

    const [docHash, selfieHash] = await Promise.all([calcularHashArchivo(docFile), calcularHashArchivo(selfieFile)]);
    if (docHash === selfieHash) throw new Error("El documento y la selfie no pueden ser iguales.");

    let preData = null, preId = null;
    const snapCed = await getDocs(query(collection(db, "usuarios"), where("cedulaNormalizada", "==", cedula), limit(1)));
    if (!snapCed.empty) {
      const d = snapCed.docs[0];
      if (d.data().preautorizadoPorAdmin === true) { preData = d.data(); preId = d.id; }
      else throw new Error("Este documento ya está registrado en otra cuenta.");
    }
    const snapDH = await getDocs(query(collection(db, "usuarios"), where("kycDocHash", "==", docHash), limit(1)));
    if (!snapDH.empty) throw new Error("La foto de este documento ya fue registrada.");
    const snapSH = await getDocs(query(collection(db, "usuarios"), where("kycSelfieHash", "==", selfieHash), limit(1)));
    if (!snapSH.empty) throw new Error("Esta selfie ya fue registrada.");

    const [kycDocumentoUrl, kycSelfieUrl] = await Promise.all([
      comprimirArchivoImagen(docFile, 640, 0.6, 110000),
      comprimirArchivoImagen(selfieFile, 600, 0.6, 110000)
    ]);

    let refUid = "";
    try { refUid = (new URLSearchParams(window.location.search).get("ref") || sessionStorage.getItem(REF_STORAGE_KEY) || "").trim(); } catch (err) {}

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;
    const ahora = new Date();
    const limite8h = new Date(ahora.getTime() + (NEXIA_CONFIG.horasVerificacionKYC || 8) * 3600000);
    const userData = {
      uid, rol: preData ? (preData.rol || "conductor") : "pasajero", nombre, cedula: cedulaRaw, cedulaNormalizada: cedula,
      telefono, direccion, email, kycEstado: preData ? "approved" : "pending",
      kycDocumentoNombre: docFile.name, kycSelfieNombre: selfieFile.name, kycDocumentoUrl, kycSelfieUrl, kycDocHash: docHash, kycSelfieHash: selfieHash,
      vehiculo: preData?.vehiculo || "", placa: preData?.placa || "", placaNormalizada: preData?.placaNormalizada || "",
      fechaVencimientoPapeles: preData?.fechaVencimientoPapeles || "", saldoConductor: Number(preData?.saldoConductor || 0),
      referidoPorUid: refUid && refUid !== uid ? refUid : null, bonoReferidoAcreditado: false, saldoBonoReferido: 0,
      fechaRegistroISO: ahora.toISOString(), fechaLimiteRevisionISO: limite8h.toISOString(), creadoEn: serverTimestamp()
    };

    try {
      await setDoc(doc(db, "usuarios", uid), userData);
      if (preId && preId !== uid) await deleteDoc(doc(db, "usuarios", preId)).catch(() => {});
    } catch (wErr) {
      await cred.user.delete().catch(() => {});
      throw new Error("Error guardando perfil en Firestore: " + wErr.message);
    }

    try { sessionStorage.removeItem(REF_STORAGE_KEY); } catch (err) {}
    currentUserProfile = userData;
    if (preData) { alert("Cuenta vinculada con tu perfil preautorizado."); aplicarEstadoUI(userData); }
    else {
      formRegister.classList.add("hidden"); formLogin.classList.add("hidden"); kycPendingView?.classList.remove("hidden");
      if (pendingTimestamp) pendingTimestamp.textContent = `Tiempo máximo estimado: ${limite8h.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    }
  } catch (err) {
    alert("No se pudo crear la cuenta: " + err.message);
  } finally {
    registrandoUsuarioEnCurso = false; btn.disabled = false; btn.textContent = "Crear cuenta de pasajero";
  }
});

formLogin?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = formLogin.querySelector('button[type="submit"]');
  btn.disabled = true; btn.textContent = "Entrando...";
  try {
    await signInWithEmailAndPassword(auth, document.getElementById("login-email").value.trim().toLowerCase(), document.getElementById("login-password").value);
  } catch (err) {
    alert("Error al iniciar sesión: " + err.message);
  } finally {
    btn.disabled = false; btn.textContent = "Entrar a Nexia";
  }
});

btnLogout?.addEventListener("click", async () => { await signOut(auth); closeDrawer(); });

onAuthStateChanged(auth, (user) => {
  authResuelto = true; clearTimeout(bootWatchdog);
  if (unsubscribeProfile) { unsubscribeProfile(); unsubscribeProfile = null; }
  if (!user) { currentUserProfile = null; aplicarEstadoUI(null); return; }

  superAdminSetupBox?.classList.add("hidden");
  let resuelto = false, errTxt = "";

  const timer = setTimeout(async () => {
    if (resuelto) return;
    try {
      const rest = await consultarPerfilPorRest(user);
      if (resuelto) return;
      if (rest.existe) {
        resuelto = true;
        if (esSuperAdminPerfil(rest.perfil)) marcarSuperAdminBloqueado();
        currentUserProfile = rest.perfil;
        aplicarEstadoUI(currentUserProfile);
        return;
      }
      errTxt = `No se encontró usuarios/${user.uid} (${rest.errorMensaje})`;
    } catch (rErr) { errTxt = errTxt || rErr.message; }

    currentUserProfile = {
      uid: user.uid, email: user.email || "", nombre: user.email || "Usuario", rol: "pasajero", kycEstado: "pending",
      _detalleErrorFirestore: `Error Firestore (${errTxt || "sin respuesta"}). UID actual: ${user.uid}`
    };
    aplicarEstadoUI(currentUserProfile);
  }, 4500);

  getDocFromServer(doc(db, "usuarios", user.uid))
    .then((snap) => {
      if (registrandoUsuarioEnCurso || resuelto) return;
      resuelto = true; clearTimeout(timer);
      if (snap.exists()) {
        const data = { uid: user.uid, ...snap.data() };
        if (esSuperAdminPerfil(data)) marcarSuperAdminBloqueado();
        currentUserProfile = data;
      } else {
        currentUserProfile = {
          uid: user.uid, email: user.email || "", nombre: user.email || "Usuario", rol: "pasajero", kycEstado: "pending",
          _detalleErrorFirestore: `Entró bien, pero NO existe usuarios/${user.uid} en Firestore.`
        };
      }
      aplicarEstadoUI(currentUserProfile);
    })
    .catch((err) => { errTxt = `${err.code || "error"}: ${err.message}`; });

  unsubscribeProfile = onSnapshot(doc(db, "usuarios", user.uid), (snap) => {
    if (registrandoUsuarioEnCurso || (!snap.exists() && snap.metadata?.fromCache)) return;
    resuelto = true; clearTimeout(timer);
    if (snap.exists()) {
      const data = { uid: user.uid, ...snap.data() };
      if (esSuperAdminPerfil(data)) marcarSuperAdminBloqueado();
      currentUserProfile = data;
      aplicarEstadoUI(currentUserProfile);
    }
  }, (err) => { errTxt = `${err.code || "error"}: ${err.message}`; });
});

function vincularVistaPrevia(inId, lblId, imgId, defTxt) {
  const inp = document.getElementById(inId), lbl = document.getElementById(lblId), img = document.getElementById(imgId);
  if (!inp || !lbl || !img) return;
  inp.addEventListener("change", () => {
    const f = inp.files?.[0];
    if (!f) { lbl.textContent = defTxt; img.classList.add("hidden"); img.removeAttribute("src"); return; }
    lbl.textContent = f.name; img.src = URL.createObjectURL(f); img.classList.remove("hidden");
  });
}
vincularVistaPrevia("kyc-doc-photo", "label-doc-file", "preview-doc-photo", "Toca para adjuntar foto");
vincularVistaPrevia("kyc-selfie-photo", "label-selfie-file", "preview-selfie-photo", "Toca para tomar o subir foto");

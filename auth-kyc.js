// auth-kyc.js - Cuenta obligatoria, Super Admin sin KYC, vista previa de fotos y registro de 8h sin Storage
import { auth, db, NEXIA_CONFIG } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SUPER_ADMIN_UID = "lmzl8ge95jQmAl8pDpMJPOoqKdf2";

export let currentUserProfile = null;
let unsubscribeProfile = null;

const btnMenu = document.getElementById("btn-menu");
const sideDrawer = document.getElementById("side-drawer");
const drawerOverlay = document.getElementById("drawer-overlay");
const btnUserStatus = document.getElementById("btn-user-status");
const btnOpenKyc = document.getElementById("btn-open-kyc");
const kycModal = document.getElementById("kyc-modal");
const btnCloseModal = document.getElementById("btn-close-modal");
const btnLogout = document.getElementById("btn-logout");

const authTabs = document.querySelectorAll(".auth-tab");
const formRegister = document.getElementById("form-register");
const formLogin = document.getElementById("form-login");
const kycPendingView = document.getElementById("kyc-pending-view");
const pendingTimestamp = document.getElementById("pending-timestamp");

const roleRadios = document.querySelectorAll('input[name="role"]');
const driverExtraFields = document.getElementById("driver-extra-fields");

function esSuperAdminPerfil(profile) {
  return Boolean(profile && (profile.rol === "admin" || profile.uid === SUPER_ADMIN_UID));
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
drawerOverlay?.addEventListener("click", closeDrawer);

export function openAuthModal(mode = "login") {
  closeDrawer();
  kycModal?.classList.remove("hidden");
  kycPendingView?.classList.add("hidden");

  if (mode === "register") {
    authTabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === "register"));
    formRegister?.classList.remove("hidden");
    formLogin?.classList.add("hidden");
  } else {
    authTabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === "login"));
    formLogin?.classList.remove("hidden");
    formRegister?.classList.add("hidden");
  }
}

function closeAuthModal() {
  kycModal?.classList.add("hidden");
}

btnUserStatus?.addEventListener("click", () => {
  openAuthModal("login");
});
btnOpenKyc?.addEventListener("click", () => {
  openAuthModal("register");
});
btnCloseModal?.addEventListener("click", closeAuthModal);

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

roleRadios.forEach((radio) => {
  radio.addEventListener("change", (e) => {
    const isDriver = e.target.value === "conductor";
    driverExtraFields?.classList.toggle("hidden", !isDriver);
    const plateEl = document.getElementById("reg-plate");
    const vehEl = document.getElementById("reg-vehicle");
    if (plateEl) plateEl.required = isDriver;
    if (vehEl) vehEl.required = isDriver;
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

function aplicarEstadoUI(profile) {
  const headerLabel = document.getElementById("header-user-label");
  const drawerName = document.getElementById("drawer-name");
  const drawerAvatar = document.getElementById("drawer-avatar");
  const drawerBadge = document.getElementById("drawer-kyc-badge");

  if (!profile) {
    if (headerLabel) headerLabel.textContent = "Iniciar sesión";
    if (drawerName) drawerName.textContent = "Cuenta requerida";
    if (drawerAvatar) drawerAvatar.textContent = "N";
    if (drawerBadge) {
      drawerBadge.textContent = "Sin sesión";
      drawerBadge.className = "kyc-tag unverified";
    }
    btnLogout?.classList.add("hidden");
    return;
  }

  btnLogout?.classList.remove("hidden");
  const nombreSeguro = profile.nombre || profile.email || "Usuario";
  const primerNombre = nombreSeguro.trim().split(" ")[0];

  if (headerLabel) headerLabel.textContent = primerNombre;
  if (drawerName) drawerName.textContent = nombreSeguro.trim();
  if (drawerAvatar) drawerAvatar.textContent = primerNombre.charAt(0).toUpperCase();

  if (drawerBadge) {
    if (esSuperAdminPerfil(profile)) {
      drawerBadge.textContent = "Super Admin ✓";
      drawerBadge.className = "kyc-tag approved";
      kycPendingView?.classList.add("hidden");
    } else if (profile.kycEstado === "approved") {
      drawerBadge.textContent = "Verificado ✓";
      drawerBadge.className = "kyc-tag approved";
      kycPendingView?.classList.add("hidden");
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
        pendingTimestamp.textContent = `Tiempo máximo estimado de aprobación: ${limite.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
      }
    }
  }
}

formRegister?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = formRegister.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Enviando expediente KYC...";

  try {
    const role = document.querySelector('input[name="role"]:checked')?.value || "pasajero";
    const nombre = document.getElementById("reg-name").value.trim();
    const cedula = document.getElementById("reg-doc-number").value.trim();
    const telefono = document.getElementById("reg-phone").value.trim();
    const direccion = document.getElementById("reg-address").value.trim();
    const email = document.getElementById("reg-email").value.trim().toLowerCase();
    const password = document.getElementById("reg-password").value;

    const placa = role === "conductor" ? document.getElementById("reg-plate").value.trim().toUpperCase() : "";
    const vehiculo = role === "conductor" ? document.getElementById("reg-vehicle").value.trim() : "";

    const docFile = document.getElementById("kyc-doc-photo").files[0];
    const selfieFile = document.getElementById("kyc-selfie-photo").files[0];

    if (!docFile || !selfieFile) {
      throw new Error("Debes adjuntar la foto del documento y la selfie.");
    }

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;

    const kycDocumentoUrl = await leerArchivoComoBase64(docFile);
    const kycSelfieUrl = await leerArchivoComoBase64(selfieFile);

    const ahora = new Date();
    const limite8h = new Date(ahora.getTime() + (NEXIA_CONFIG.horasVerificacionKYC || 8) * 60 * 60 * 1000);

    const userData = {
      uid,
      rol: role,
      nombre,
      cedula,
      telefono,
      direccion,
      email,
      placa,
      vehiculo,
      kycEstado: "pending",
      kycDocumentoNombre: docFile.name,
      kycSelfieNombre: selfieFile.name,
      kycDocumentoUrl,
      kycSelfieUrl,
      saldoConductor: 0,
      fechaRegistroISO: ahora.toISOString(),
      fechaLimiteRevisionISO: limite8h.toISOString(),
      creadoEn: serverTimestamp()
    };

    await setDoc(doc(db, "usuarios", uid), userData);
    currentUserProfile = userData;
    aplicarEstadoUI(userData);

    formRegister.classList.add("hidden");
    formLogin.classList.add("hidden");
    kycPendingView?.classList.remove("hidden");

    alert("Cuenta creada. Tu expediente KYC quedó en revisión manual (máximo 8 horas).");
  } catch (err) {
    console.error("Error en registro KYC:", err);
    alert("No se pudo completar el registro: " + err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Enviar datos para verificación";
  }
});

formLogin?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = formLogin.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Verificando...";

  try {
    const email = document.getElementById("login-email").value.trim().toLowerCase();
    const password = document.getElementById("login-password").value;
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const snap = await getDoc(doc(db, "usuarios", cred.user.uid));

    if (cred.user.uid === SUPER_ADMIN_UID && (!snap.exists() || snap.data().rol !== "admin")) {
      const adminDoc = {
        uid: cred.user.uid,
        rol: "admin",
        nombre: snap.exists() ? (snap.data().nombre || "Super Admin Nexia") : "Super Admin Nexia",
        email: cred.user.email || email,
        kycEstado: "approved",
        creadoEn: serverTimestamp()
      };
      await setDoc(doc(db, "usuarios", cred.user.uid), adminDoc, { merge: true });
      currentUserProfile = adminDoc;
      aplicarEstadoUI(currentUserProfile);
      closeAuthModal();
      return;
    }

    if (!snap.exists()) {
      throw new Error("Tu cuenta ingresó en Auth pero no tiene perfil en Firestore.");
    }

    currentUserProfile = { uid: cred.user.uid, ...snap.data() };
    aplicarEstadoUI(currentUserProfile);
    closeAuthModal();
  } catch (err) {
    console.error("Error al iniciar sesión:", err);
    alert("Error al iniciar sesión: " + err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Entrar a Nexia";
  }
});

btnLogout?.addEventListener("click", async () => {
  await signOut(auth);
  closeDrawer();
});

onAuthStateChanged(auth, (user) => {
  if (unsubscribeProfile) {
    unsubscribeProfile();
    unsubscribeProfile = null;
  }

  if (!user) {
    currentUserProfile = null;
    aplicarEstadoUI(null);
    openAuthModal("login");
    return;
  }

  unsubscribeProfile = onSnapshot(
    doc(db, "usuarios", user.uid),
    (snap) => {
      if (snap.exists()) {
        const data = { uid: user.uid, ...snap.data() };
        if (user.uid === SUPER_ADMIN_UID && (data.rol !== "admin" || data.kycEstado !== "approved")) {
          data.rol = "admin";
          data.kycEstado = "approved";
        }
        currentUserProfile = data;
        aplicarEstadoUI(currentUserProfile);
      } else if (user.uid === SUPER_ADMIN_UID) {
        currentUserProfile = {
          uid: user.uid,
          email: user.email || "",
          nombre: "Super Admin Nexia",
          rol: "admin",
          kycEstado: "approved"
        };
        aplicarEstadoUI(currentUserProfile);
      } else {
        currentUserProfile = {
          uid: user.uid,
          email: user.email || "",
          nombre: user.email || "Usuario",
          rol: "pasajero",
          kycEstado: "pending"
        };
        aplicarEstadoUI(currentUserProfile);
      }
    },
    (err) => {
      console.error("Error escuchando perfil:", err);
    }
  );
});

function vincularVistaPreviaArchivo(inputId, labelId, imgId, textoPorDefecto) {
  const input = document.getElementById(inputId);
  const label = document.getElementById(labelId);
  const img = document.getElementById(imgId);
  if (!input || !label || !img) return;

  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) {
      label.textContent = textoPorDefecto;
      img.classList.add("hidden");
      img.removeAttribute("src");
      return;
    }
    label.textContent = file.name;
    const url = URL.createObjectURL(file);
    img.src = url;
    img.classList.remove("hidden");
  });
}

vincularVistaPreviaArchivo(
  "kyc-doc-photo",
  "label-doc-file",
  "preview-doc-photo",
  "Toca para adjuntar frente legible"
);
vincularVistaPreviaArchivo(
  "kyc-selfie-photo",
  "label-selfie-file",
  "preview-selfie-photo",
  "Toca para tomar o subir foto"
);

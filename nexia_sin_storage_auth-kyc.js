// auth-kyc.js - Registro, Login y KYC sin Storage (guarda en Firestore con el mismo nombre de archivo/campo)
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
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Estado global del usuario actual disponible para otros módulos
export let currentUserProfile = null;

// Elementos del DOM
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

// Abrir / cerrar menú lateral
function openDrawer() {
  sideDrawer.classList.add("open");
  drawerOverlay.classList.remove("hidden");
}

function closeDrawer() {
  sideDrawer.classList.remove("open");
  drawerOverlay.classList.add("hidden");
}

btnMenu?.addEventListener("click", openDrawer);
drawerOverlay?.addEventListener("click", closeDrawer);

// Abrir / cerrar modal de Registro / KYC
export function openAuthModal() {
  closeDrawer();
  kycModal.classList.remove("hidden");
}

function closeAuthModal() {
  kycModal.classList.add("hidden");
}

btnUserStatus?.addEventListener("click", openAuthModal);
btnOpenKyc?.addEventListener("click", openAuthModal);
btnCloseModal?.addEventListener("click", closeAuthModal);

// Cambiar pestañas Registro / Login
authTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    authTabs.forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");

    const target = tab.dataset.tab;
    kycPendingView.classList.add("hidden");
    if (target === "register") {
      formRegister.classList.remove("hidden");
      formLogin.classList.add("hidden");
    } else {
      formLogin.classList.remove("hidden");
      formRegister.classList.add("hidden");
    }
  });
});

// Mostrar campos de vehículo si elige "Soy Conductor"
roleRadios.forEach((radio) => {
  radio.addEventListener("change", (e) => {
    const isDriver = e.target.value === "conductor";
    driverExtraFields.classList.toggle("hidden", !isDriver);
    document.getElementById("reg-plate").required = isDriver;
    document.getElementById("reg-vehicle").required = isDriver;
  });
});

// Convierte el archivo seleccionado a base64 sin alterar su lectura
function leerArchivoComoBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("No se pudo leer el archivo " + file.name));
    reader.readAsDataURL(file);
  });
}

// Registro completo guardando en Firestore sin usar Storage
formRegister?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = formRegister.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Enviando expediente KYC...";

  try {
    const role = document.querySelector('input[name="role"]:checked').value;
    const nombre = document.getElementById("reg-name").value.trim();
    const cedula = document.getElementById("reg-doc-number").value.trim();
    const telefono = document.getElementById("reg-phone").value.trim();
    const direccion = document.getElementById("reg-address").value.trim();
    const email = document.getElementById("reg-email").value.trim();
    const password = document.getElementById("reg-password").value;

    const placa = role === "conductor" ? document.getElementById("reg-plate").value.trim().toUpperCase() : "";
    const vehiculo = role === "conductor" ? document.getElementById("reg-vehicle").value.trim() : "";

    const docFile = document.getElementById("kyc-doc-photo").files[0];
    const selfieFile = document.getElementById("kyc-selfie-photo").files[0];

    if (!docFile || !selfieFile) {
      throw new Error("Debes adjuntar ambas fotos de verificación.");
    }

    // 1. Crear usuario en Firebase Auth
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;

    // 2. Convertir archivos seleccionados manteniendo el nombre original del archivo
    const kycDocumentoUrl = await leerArchivoComoBase64(docFile);
    const kycSelfieUrl = await leerArchivoComoBase64(selfieFile);

    // 3. Calcular hora límite estimada (8 horas) y guardar expediente en Firestore
    const ahora = new Date();
    const limite8h = new Date(ahora.getTime() + NEXIA_CONFIG.horasVerificacionKYC * 60 * 60 * 1000);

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
      kycEstado: "pending", // pending | approved | rejected
      kycDocumentoNombre: docFile.name,
      kycSelfieNombre: selfieFile.name,
      kycDocumentoUrl,
      kycSelfieUrl,
      saldoConductor: 0, // Saldo prepago para descontar el 10% de comisión
      fechaRegistroISO: ahora.toISOString(),
      fechaLimiteRevisionISO: limite8h.toISOString(),
      creadoEn: serverTimestamp()
    };

    await setDoc(doc(db, "usuarios", uid), userData);

    alert("Registro enviado. Tu cuenta está en revisión manual (plazo máximo 8 horas).");
  } catch (err) {
    console.error("Error en registro KYC:", err);
    alert("No se pudo completar el registro: " + err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Enviar datos para verificación";
  }
});

// Inicio de sesión
formLogin?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = formLogin.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent = "Verificando...";

  try {
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    await signInWithEmailAndPassword(auth, email, password);
    closeAuthModal();
  } catch (err) {
    alert("Error al iniciar sesión: " + err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Entrar a Nexia";
  }
});

// Cerrar sesión
btnLogout?.addEventListener("click", async () => {
  await signOut(auth);
  closeDrawer();
});

// Escuchar cambios de sesión y estado KYC
onAuthStateChanged(auth, async (user) => {
  const headerLabel = document.getElementById("header-user-label");
  const drawerName = document.getElementById("drawer-name");
  const drawerAvatar = document.getElementById("drawer-avatar");
  const drawerBadge = document.getElementById("drawer-kyc-badge");

  if (!user) {
    currentUserProfile = null;
    headerLabel.textContent = "Ingresar";
    drawerName.textContent = "Invitado";
    drawerAvatar.textContent = "N";
    drawerBadge.textContent = "Sin verificar";
    drawerBadge.className = "kyc-tag unverified";
    btnLogout.classList.add("hidden");
    return;
  }

  btnLogout.classList.remove("hidden");

  try {
    const snap = await getDoc(doc(db, "usuarios", user.uid));
    if (snap.exists()) {
      currentUserProfile = snap.data();
      const primerNombre = currentUserProfile.nombre.split(" ")[0];
      headerLabel.textContent = primerNombre;
      drawerName.textContent = currentUserProfile.nombre;
      drawerAvatar.textContent = primerNombre.charAt(0).toUpperCase();

      if (currentUserProfile.kycEstado === "approved") {
        drawerBadge.textContent = "Verificado ✓";
        drawerBadge.className = "kyc-tag approved";
        kycPendingView.classList.add("hidden");
      } else if (currentUserProfile.kycEstado === "rejected") {
        drawerBadge.textContent = "KYC Rechazado";
        drawerBadge.className = "kyc-tag unverified";
      } else {
        drawerBadge.textContent = "En revisión (8h)";
        drawerBadge.className = "kyc-tag pending";
        formRegister.classList.add("hidden");
        formLogin.classList.add("hidden");
        kycPendingView.classList.remove("hidden");
        if (currentUserProfile.fechaLimiteRevisionISO) {
          const limite = new Date(currentUserProfile.fechaLimiteRevisionISO);
          pendingTimestamp.textContent = `Tiempo máximo estimado de aprobación: ${limite.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
        }
      }
    }
  } catch (err) {
    console.error("Error leyendo perfil KYC:", err);
  }
});

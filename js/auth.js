import { auth, db, googleProvider } from "./firebase-config.js";
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  showToast,
  compressImageToBase64,
  isAccountExpired,
  daysUntilExpiration,
  formatDate
} from "./utils.js";
import { loadAppConfig } from "./pricing.js";
import { initPassengerUI, cleanupPassengerUI } from "./passenger.js";
import { initDriverUI, cleanupDriverUI } from "./driver.js";

let currentUser = null;
let currentUserData = null;

// Buffer temporal en memoria de imágenes ya comprimidas
const docBuffer = {
  cc_front: null,
  cc_back: null,
  selfie: null,
  tp_front: null,
  tp_back: null,
  extra_doc: null
};

export function getCurrentUserData() {
  return currentUserData;
}

function showView(viewId) {
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  document.getElementById(viewId)?.classList.remove("hidden");
}

// Login con Google
document.getElementById("btnGoogleLogin").addEventListener("click", async () => {
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (err) {
    showToast("Error con Google: " + err.message, true);
  }
});

// Login con Correo
document.getElementById("emailAuthForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("authEmail").value.trim();
  const pass = document.getElementById("authPassword").value;
  try {
    await signInWithEmailAndPassword(auth, email, pass);
  } catch (err) {
    showToast("Credenciales inválidas: " + err.message, true);
  }
});

// Crear cuenta con Correo
document.getElementById("btnEmailRegister").addEventListener("click", async () => {
  const email = document.getElementById("authEmail").value.trim();
  const pass = document.getElementById("authPassword").value;
  if (!email || pass.length < 6) {
    return showToast("Ingresa correo y contraseña de mínimo 6 caracteres", true);
  }
  try {
    await createUserWithEmailAndPassword(auth, email, pass);
    showToast("Cuenta creada, completa tu perfil");
  } catch (err) {
    showToast("No se pudo crear cuenta: " + err.message, true);
  }
});

// Cerrar sesión limpiando escuchas en tiempo real
document.getElementById("btnLogout").addEventListener("click", async () => {
  cleanupPassengerUI();
  cleanupDriverUI();
  await signOut(auth);
});

// Mostrar u ocultar campos de Conductor según el rol elegido
document.querySelectorAll('input[name="regRole"]').forEach((radio) => {
  radio.addEventListener("change", (e) => {
    const isDriver = e.target.value === "driver";
    document.getElementById("driverExtraFields").classList.toggle("hidden", !isDriver);
    document.getElementById("driverDocsGroup").classList.toggle("hidden", !isDriver);
    document.getElementById("regPlate").required = isDriver;
    document.getElementById("regModel").required = isDriver;
    document.getElementById("regColor").required = isDriver;
    document.getElementById("docTpFront").required = isDriver;
    document.getElementById("docTpBack").required = isDriver;
  });
});

// Comprimir cada documento apenas el usuario lo selecciona
function bindFileCompression(inputId, docKey, statusId) {
  document.getElementById(inputId).addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const statusEl = document.getElementById(statusId);
    if (!file) {
      docBuffer[docKey] = null;
      statusEl.textContent = "Sin cargar";
      return;
    }
    try {
      statusEl.textContent = "Comprimiendo...";
      const b64 = await compressImageToBase64(file);
      docBuffer[docKey] = b64;
      const kb = Math.round((b64.length * 0.75) / 1024);
      statusEl.textContent = `Listo (${kb} KB comprimidos)`;
    } catch (err) {
      docBuffer[docKey] = null;
      statusEl.textContent = "Error al comprimir";
      showToast(err.message, true);
    }
  });
}

bindFileCompression("docCcFront", "cc_front", "statusCcFront");
bindFileCompression("docCcBack", "cc_back", "statusCcBack");
bindFileCompression("docSelfie", "selfie", "statusSelfie");
bindFileCompression("docTpFront", "tp_front", "statusTpFront");
bindFileCompression("docTpBack", "tp_back", "statusTpBack");
bindFileCompression("docExtra", "extra_doc", "statusExtraDoc");

// Enviar registro completo a verificación manual
document.getElementById("registerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) return;

  const role = document.querySelector('input[name="regRole"]:checked').value;
  if (!docBuffer.cc_front || !docBuffer.cc_back || !docBuffer.selfie) {
    return showToast("Falta cargar o comprimir Cédula (ambos lados) y Selfie", true);
  }
  if (role === "driver" && (!docBuffer.tp_front || !docBuffer.tp_back)) {
    return showToast("Conductor requiere ambos lados de la Tarjeta de Propiedad", true);
  }

  const btn = document.getElementById("btnSubmitRegistration");
  btn.disabled = true;
  btn.textContent = "Guardando documentos...";

  try {
    const uid = currentUser.uid;
    const profilePayload = {
      uid,
      email: currentUser.email || "",
      displayName: document.getElementById("regName").value.trim(),
      phone: document.getElementById("regPhone").value.trim(),
      role,
      status: "pending",
      adminNote: "",
      extraDocPrompt: "",
      balance: 0,
      frozenBalance: 0,
      accountExpiresAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    if (role === "driver") {
      profilePayload.vehicleType = document.getElementById("regVehicleType").value;
      profilePayload.vehiclePlate = document.getElementById("regPlate").value.trim().toUpperCase();
      profilePayload.vehicleModel = document.getElementById("regModel").value.trim();
      profilePayload.vehicleColor = document.getElementById("regColor").value.trim();
    }

    await setDoc(doc(db, "users", uid), profilePayload);

    const docsToSave = ["cc_front", "cc_back", "selfie"];
    if (role === "driver") docsToSave.push("tp_front", "tp_back");

    for (const key of docsToSave) {
      await setDoc(doc(db, "users", uid, "documents", key), {
        docType: key,
        imageBase64: docBuffer[key],
        updatedAt: serverTimestamp()
      });
    }

    showToast("Registro enviado. Espera la aprobación manual.");
    await evaluateUserState();
  } catch (err) {
    showToast("Error guardando registro: " + err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Enviar a verificación manual";
  }
});

// Enviar documento adicional o renovación por caducidad
document.getElementById("extraDocForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser || !docBuffer.extra_doc) {
    return showToast("Selecciona la imagen primero", true);
  }
  try {
    const uid = currentUser.uid;
    await setDoc(doc(db, "users", uid, "documents", "extra_doc"), {
      docType: "extra_doc",
      imageBase64: docBuffer.extra_doc,
      updatedAt: serverTimestamp()
    });
    await updateDoc(doc(db, "users", uid), {
      status: "pending",
      updatedAt: serverTimestamp()
    });

    docBuffer.extra_doc = null;
    document.getElementById("extraDocForm").reset();
    document.getElementById("statusExtraDoc").textContent = "Sin cargar";

    showToast("Documento enviado para revisión");
    await evaluateUserState();
  } catch (err) {
    showToast("Error enviando documento: " + err.message, true);
  }
});

document.getElementById("btnRefreshStatus").addEventListener("click", evaluateUserState);

async function evaluateUserState() {
  if (!currentUser) return;
  await loadAppConfig();

  const snap = await getDoc(doc(db, "users", currentUser.uid));
  if (!snap.exists()) {
    document.getElementById("userRoleBadge").textContent = "Nuevo";
    if (currentUser.displayName) {
      document.getElementById("regName").value = currentUser.displayName;
    }
    showView("viewRegister");
    return;
  }

  currentUserData = snap.data();
  const expired = isAccountExpired(currentUserData);
  document.getElementById("userRoleBadge").textContent =
    currentUserData.role === "driver" ? "Conductor" : "Pasajero";

  const statusTitle = document.getElementById("statusTitle");
  const statusMessage = document.getElementById("statusMessage");
  const adminNoteBox = document.getElementById("statusAdminNote");
  const extraForm = document.getElementById("extraDocForm");
  adminNoteBox.classList.add("hidden");
  extraForm.classList.add("hidden");

  if (currentUserData.status === "blocked") {
    cleanupPassengerUI();
    cleanupDriverUI();
    statusTitle.textContent = "Cuenta bloqueada";
    statusMessage.textContent = "Tu acceso fue suspendido por administración.";
    if (currentUserData.adminNote) {
      adminNoteBox.textContent = "Motivo: " + currentUserData.adminNote;
      adminNoteBox.classList.remove("hidden");
    }
    return showView("viewStatus");
  }

  if (currentUserData.status === "pending") {
    cleanupPassengerUI();
    cleanupDriverUI();
    statusTitle.textContent = "Verificación en proceso";
    statusMessage.textContent = "Estamos validando tus documentos manualmente. Pronto podrás operar.";
    return showView("viewStatus");
  }

  if (currentUserData.status === "needs_extra") {
    cleanupPassengerUI();
    cleanupDriverUI();
    statusTitle.textContent = "Verificación adicional requerida";
    statusMessage.textContent = "El administrador solicitó un documento o foto adicional para aprobar tu cuenta.";
    if (currentUserData.adminNote) {
      adminNoteBox.textContent = "Indicación: " + currentUserData.adminNote;
      adminNoteBox.classList.remove("hidden");
    }
    extraForm.classList.remove("hidden");
    return showView("viewStatus");
  }

  if (currentUserData.status === "approved" && expired) {
    cleanupPassengerUI();
    cleanupDriverUI();
    statusTitle.textContent = "Vigencia caducada";
    statusMessage.textContent = `Tus documentos vencieron el ${formatDate(currentUserData.accountExpiresAt)}. Sube el documento renovado para reactivar tu cuenta.`;
    extraForm.classList.remove("hidden");
    return showView("viewStatus");
  }

  // Cuenta aprobada y vigente
  const daysLeft = daysUntilExpiration(currentUserData);
  const warnText = daysLeft !== null && daysLeft <= 7
    ? `Atención: tu vigencia vence en ${daysLeft} día(s) (${formatDate(currentUserData.accountExpiresAt)}).`
    : "";

  if (currentUserData.role === "driver") {
    const banner = document.getElementById("driverExpiryBanner");
    banner.textContent = warnText;
    banner.classList.toggle("hidden", !warnText);
    showView("viewDriver");
    initDriverUI(currentUserData);
  } else {
    const banner = document.getElementById("passengerExpiryBanner");
    banner.textContent = warnText;
    banner.classList.toggle("hidden", !warnText);
    showView("viewPassenger");
    initPassengerUI(currentUserData);
  }
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  const topbarActions = document.getElementById("topbarActions");
  if (!user) {
    currentUserData = null;
    cleanupPassengerUI();
    cleanupDriverUI();
    topbarActions.classList.add("hidden");
    showView("viewLogin");
    return;
  }
  topbarActions.classList.remove("hidden");
  await evaluateUserState();
});
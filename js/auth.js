import { auth, db, firebaseConfig } from "./firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signOut,
  deleteUser
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  setDoc,
  getDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  compressImageFile,
  showToast,
  setButtonLoading,
  DOC_LABELS
} from "./utils.js";

const tabLogin = document.getElementById("tab-login");
const tabPax = document.getElementById("tab-passenger");
const tabDrv = document.getElementById("tab-driver");

const formLogin = document.getElementById("form-login");
const formPax = document.getElementById("form-passenger");
const formDrv = document.getElementById("form-driver");
const resetBox = document.getElementById("reset-box");

let isSubmittingAuth = false;

function friendlyAuthError(err) {
  const code = err?.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return "Correo o contraseña incorrectos.";
  }
  if (code === "auth/email-already-in-use") {
    return "Este correo electrónico ya está registrado.";
  }
  if (code === "auth/weak-password") {
    return "La contraseña debe tener al menos 6 caracteres.";
  }
  if (code === "auth/invalid-email") {
    return "El formato del correo electrónico no es válido.";
  }
  if (code === "auth/too-many-requests") {
    return "Demasiados intentos. Espera un momento e intenta de nuevo.";
  }
  return err?.message || "Ocurrió un error inesperado.";
}

function switchTab(active) {
  [tabLogin, tabPax, tabDrv].forEach((b) => b.classList.remove("active"));
  [formLogin, formPax, formDrv].forEach((f) => f.classList.add("hidden"));
  resetBox.classList.add("hidden");

  if (active === "login") {
    tabLogin.classList.add("active");
    formLogin.classList.remove("hidden");
  } else if (active === "pax") {
    tabPax.classList.add("active");
    formPax.classList.remove("hidden");
  } else {
    tabDrv.classList.add("active");
    formDrv.classList.remove("hidden");
  }
}

tabLogin.addEventListener("click", () => switchTab("login"));
tabPax.addEventListener("click", () => switchTab("pax"));
tabDrv.addEventListener("click", () => switchTab("drv"));

document.getElementById("btn-show-reset").addEventListener("click", () => {
  const currentEmail = document.getElementById("login-email").value.trim();
  if (currentEmail) document.getElementById("reset-email").value = currentEmail;
  resetBox.classList.remove("hidden");
});

document.getElementById("btn-cancel-reset").addEventListener("click", () => {
  resetBox.classList.add("hidden");
});

document.getElementById("btn-send-reset").addEventListener("click", async () => {
  const btn = document.getElementById("btn-send-reset");
  const email = document.getElementById("reset-email").value.trim();
  if (!email) return showToast("Ingresa tu correo electrónico.", "warning");
  setButtonLoading(btn, true, "Enviando...");
  try {
    await sendPasswordResetEmail(auth, email);
    showToast("Correo de recuperación enviado. Revisa tu bandeja o spam.", "success");
    resetBox.classList.add("hidden");
  } catch (err) {
    showToast("No se pudo enviar el correo: " + friendlyAuthError(err), "error");
  } finally {
    setButtonLoading(btn, false);
  }
});

const compressedDocs = {};

function bindImagePreview(inputId, previewId, key, maxW = 900, q = 0.7) {
  const input = document.getElementById(inputId);
  const img = document.getElementById(previewId);
  if (!input) return;

  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) {
      delete compressedDocs[key];
      if (img) img.classList.add("hidden");
      return;
    }
    try {
      const b64 = await compressImageFile(file, maxW, q, 350000);
      compressedDocs[key] = b64;
      if (img) {
        img.src = b64;
        img.classList.remove("hidden");
      }
      showToast("Imagen optimizada lista.", "success");
    } catch (err) {
      delete compressedDocs[key];
      input.value = "";
      if (img) img.classList.add("hidden");
      showToast(err.message, "error");
    }
  });
}

bindImagePreview("pax-photo", "pax-photo-preview", "paxPhoto", 480, 0.7);
bindImagePreview("doc-ced-front", "prev-ced-front", "cedFront");
bindImagePreview("doc-ced-back", "prev-ced-back", "cedBack");
bindImagePreview("doc-prop-front", "prev-prop-front", "propFront");
bindImagePreview("doc-prop-back", "prev-prop-back", "propBack");
bindImagePreview("doc-plate-photo", "prev-plate-photo", "platePhoto");
bindImagePreview("doc-selfie", "prev-selfie", "selfie", 700, 0.7);

async function fetchUserProfileWithFallback(user) {
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) return { exists: false, data: null };
    return { exists: true, data: snap.data() };
  } catch (sdkErr) {
    const msg = String(sdkErr?.message || "").toLowerCase();
    if (!msg.includes("offline") && sdkErr?.code !== "unavailable") {
      throw sdkErr;
    }

    const token = await user.getIdToken();
    const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${encodeURIComponent(user.uid)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });

    if (res.status === 404) {
      const txt = await res.text();
      if (txt.toLowerCase().includes("database")) {
        throw new Error(`La base de datos (default) no existe en ${firebaseConfig.projectId}.`);
      }
      return { exists: false, data: null };
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const serverMsg = errJson?.error?.message || `HTTP ${res.status}`;
      throw new Error("Firestore REST: " + serverMsg);
    }

    const docJson = await res.json();
    const f = docJson.fields || {};
    return {
      exists: true,
      data: {
        uid: f.uid?.stringValue || user.uid,
        name: f.name?.stringValue || "",
        phone: f.phone?.stringValue || "",
        email: f.email?.stringValue || user.email || "",
        role: f.role?.stringValue || "passenger",
        blocked: Boolean(f.blocked?.booleanValue)
      }
    };
  }
}

async function redirectByRole(user) {
  const { exists, data } = await fetchUserProfileWithFallback(user);
  if (!exists || !data) {
    await signOut(auth);
    showToast("No se encontró el perfil de usuario en Firestore (colección users).", "error");
    return;
  }
  if (data.blocked) {
    await signOut(auth);
    showToast("Tu cuenta se encuentra bloqueada. Contacta a soporte.", "error");
    return;
  }

  if (data.role === "superadmin" || data.role === "support") {
    window.location.href = "admin.html";
  } else if (data.role === "driver") {
    window.location.href = "driver.html";
  } else {
    window.location.href = "passenger.html";
  }
}

onAuthStateChanged(auth, async (user) => {
  if (user && !isSubmittingAuth) {
    try {
      await redirectByRole(user);
    } catch (_) {}
  }
});

formLogin.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btn-login-submit");
  const email = document.getElementById("login-email").value.trim();
  const pass = document.getElementById("login-password").value;

  isSubmittingAuth = true;
  setButtonLoading(btn, true, "Verificando...");
  try {
    const cred = await signInWithEmailAndPassword(auth, email, pass);
    await redirectByRole(cred.user);
  } catch (err) {
    showToast("Error al iniciar sesión: " + friendlyAuthError(err), "error");
  } finally {
    isSubmittingAuth = false;
    setButtonLoading(btn, false);
  }
});

formPax.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btn-pax-submit");
  const name = document.getElementById("pax-name").value.trim();
  const phone = document.getElementById("pax-phone").value.trim();
  const email = document.getElementById("pax-email").value.trim();
  const pass = document.getElementById("pax-password").value;

  if (!name || !phone) return showToast("Completa tu nombre y teléfono.", "warning");

  isSubmittingAuth = true;
  setButtonLoading(btn, true, "Creando cuenta...");
  let createdUser = null;

  try {
    const cred = await createUserWithEmailAndPassword(auth, email, pass);
    createdUser = cred.user;

    await setDoc(doc(db, "users", cred.user.uid), {
      uid: cred.user.uid,
      name,
      phone,
      email,
      role: "passenger",
      photo: compressedDocs.paxPhoto || "",
      blocked: false,
      ratingSum: 0,
      ratingCount: 0,
      createdAt: serverTimestamp()
    });

    showToast("¡Cuenta de pasajero creada!", "success");
    window.location.href = "passenger.html";
  } catch (err) {
    if (createdUser) await deleteUser(createdUser).catch(() => {});
    showToast("Error en registro: " + friendlyAuthError(err), "error");
  } finally {
    isSubmittingAuth = false;
    setButtonLoading(btn, false);
  }
});

formDrv.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btn-drv-submit");
  const requiredKeys = ["cedFront", "cedBack", "propFront", "propBack", "platePhoto", "selfie"];
  for (const k of requiredKeys) {
    if (!compressedDocs[k]) {
      showToast(`Falta subir la foto obligatoria: ${DOC_LABELS[k] || k}.`, "warning");
      return;
    }
  }

  const name = document.getElementById("drv-name").value.trim();
  const phone = document.getElementById("drv-phone").value.trim();
  const email = document.getElementById("drv-email").value.trim();
  const pass = document.getElementById("drv-password").value;
  const category = document.getElementById("drv-category").value;
  const plate = document.getElementById("drv-plate").value.trim().replace(/\s+/g, "").toUpperCase();
  const model = document.getElementById("drv-model").value.trim();
  const color = document.getElementById("drv-color").value.trim();
  const paymentMethods = document.getElementById("drv-payment-methods").value.trim() || "Efectivo";

  if (!name || !phone || !plate || !model || !color) {
    return showToast("Completa todos los datos obligatorios.", "warning");
  }

  isSubmittingAuth = true;
  setButtonLoading(btn, true, "Subiendo documentos...");
  let createdUser = null;

  try {
    const cred = await createUserWithEmailAndPassword(auth, email, pass);
    createdUser = cred.user;
    const uid = cred.user.uid;

    await setDoc(doc(db, "users", uid), {
      uid,
      name,
      phone,
      email,
      role: "driver",
      kycStatus: "pending_approval",
      kycRejectionReason: "",
      isOnline: false,
      walletBalance: 0,
      ratingSum: 0,
      ratingCount: 0,
      blocked: false,
      vehicle: { category, plate, model, color },
      paymentMethods,
      docsMeta: { count: requiredKeys.length, keys: requiredKeys },
      expirations: { licenseExp: "", soatExp: "", techExp: "" },
      createdAt: serverTimestamp()
    });

    await Promise.all(
      requiredKeys.map((key) =>
        setDoc(doc(db, "users", uid, "kycDocs", key), {
          key,
          label: DOC_LABELS[key] || key,
          image: compressedDocs[key],
          updatedAt: serverTimestamp()
        })
      )
    );

    showToast("Registro enviado. Pendiente de aprobación manual (máx. 24h).", "success");
    window.location.href = "driver.html";
  } catch (err) {
    if (createdUser) await deleteUser(createdUser).catch(() => {});
    showToast("Error al registrar conductor: " + friendlyAuthError(err), "error");
  } finally {
    isSubmittingAuth = false;
    setButtonLoading(btn, false);
  }
});

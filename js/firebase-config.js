import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { initializeFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyCc6kciPm92pS4ms9-rFAbGZuE-GjwxYaE",
  authDomain: "nexia-fb351.firebaseapp.com",
  projectId: "nexia-fb351",
  storageBucket: "nexia-fb351.firebasestorage.app",
  messagingSenderId: "4201739899",
  appId: "1:4201739899:web:f9ea535e226be6531914de"
};

export const DATABASE_ID = "default";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = initializeFirestore(
  app,
  {
    experimentalForceLongPolling: true,
    useFetchStreams: false
  },
  DATABASE_ID
);

import { initializeApp, type FirebaseApp, type FirebaseOptions } from "firebase/app";
import { browserLocalPersistence, connectAuthEmulator, initializeAuth, type Auth } from "firebase/auth";

/**
 * Firebase is only used for login (Authentication, free Spark plan) and hosting the site.
 * Everything else goes through the SF360 API (a Cloudflare Worker) — see api.ts.
 */
let app: FirebaseApp;
export let auth: Auth;

/**
 * Local dev reads VITE_FIREBASE_* from web/.env.local.
 * On Firebase Hosting the config is served at /__/firebase/init.json, so nothing is baked into the build.
 */
async function loadConfig(): Promise<FirebaseOptions> {
  const env = import.meta.env;
  if (env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_PROJECT_ID) {
    return {
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      appId: env.VITE_FIREBASE_APP_ID,
    };
  }
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error("Firebase config not found. Deploy to Firebase Hosting or set VITE_FIREBASE_* in web/.env.local.");
  return (await res.json()) as FirebaseOptions;
}

export async function initFirebase(): Promise<void> {
  if (!import.meta.env.VITE_API_BASE) throw new Error("VITE_API_BASE (the SF360 API address) is not set in this build.");
  const config = await loadConfig();
  app = initializeApp(config);
  // E-mail/password only: no popup/redirect helper, so Google's extra iframe script is never loaded.
  auth = initializeAuth(app, { persistence: browserLocalPersistence });
  // Only for local end-to-end tests (e2e/run.sh); never set for a real deploy. Must run before any auth call.
  if (import.meta.env.VITE_USE_EMULATORS === "true") {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  }
}

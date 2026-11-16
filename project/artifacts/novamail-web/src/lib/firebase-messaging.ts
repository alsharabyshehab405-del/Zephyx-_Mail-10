import { getApp, getApps, initializeApp } from "firebase/app";
import {
  getMessaging,
  getToken,
  isSupported,
  type Messaging,
} from "firebase/messaging";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;

function getFirebaseApp() {
  return getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
}

function firebaseConfigDiagnostic() {
  return {
    hasApiKey: Boolean(firebaseConfig.apiKey),
    hasAuthDomain: Boolean(firebaseConfig.authDomain),
    hasProjectId: Boolean(firebaseConfig.projectId),
    hasStorageBucket: Boolean(firebaseConfig.storageBucket),
    hasMessagingSenderId: Boolean(firebaseConfig.messagingSenderId),
    hasAppId: Boolean(firebaseConfig.appId),
    hasVapidKey: Boolean(vapidKey),
    projectId: firebaseConfig.projectId || null,
    messagingSenderId: firebaseConfig.messagingSenderId || null,
    vapidKeyLength: vapidKey?.length ?? 0,
  };
}

function formatErrorDetails(error: unknown) {
  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown; name?: unknown; cause?: unknown };
    const details: Record<string, unknown> = {
      name: candidate.name || null,
      code: candidate.code || null,
      message: candidate.message || null,
    };
    if (candidate.cause instanceof Error) {
      details.cause = {
        name: candidate.cause.name,
        message: candidate.cause.message,
      };
    }
    return details;
  }
  return { message: String(error) };
}

async function getFirebaseMessaging(): Promise<Messaging | null> {
  if (typeof window === "undefined") return null;

  const supported = await isSupported().catch(() => false);
  if (!supported) return null;

  return getMessaging(getFirebaseApp());
}

type FirebasePushDiagnosticStage =
  | "start"
  | "permission"
  | "service-worker"
  | "firebase-support"
  | "firebase-messaging"
  | "fcm-token"
  | "api-register";

function diagnosticError(stage: FirebasePushDiagnosticStage, message: string, cause?: unknown) {
  const suffix = cause instanceof Error && cause.message ? ` ${cause.message}` : "";
  return new Error(`[FCM ${stage}] ${message}${suffix}`);
}

export async function registerFirebaseWebPush(accessToken: string) {
  console.info("[FCM start] Desktop notification registration started.");
  if (!accessToken) {
    throw new Error("Authentication is required to enable notifications.");
  }

  if (!vapidKey) {
    throw new Error("Firebase VAPID key is not configured.");
  }

  if (!("Notification" in window)) {
    throw new Error("Browser notifications are not supported.");
  }

  if (!("serviceWorker" in navigator)) {
    throw new Error("Service workers are not supported.");
  }

  console.info("[FCM permission] Current permission:", Notification.permission);
  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch (error) {
    throw diagnosticError("permission", "Notification.requestPermission() failed.", error);
  }

  console.info("[FCM permission] Result:", permission);

  if (permission !== "granted") {
    return { status: "permission-denied" as const, permission };
  }

  console.info("[FCM service-worker] Checking registrations...");
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    console.info("[FCM service-worker] Registrations:", registrations.map((r) => ({
      scope: r.scope,
      active: r.active?.scriptURL ?? null,
      state: r.active?.state ?? null,
    })));
  } catch (error) {
    throw diagnosticError("service-worker", "Could not inspect Service Worker registrations.", error);
  }

  let registration: ServiceWorkerRegistration;
  try {
    registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration>((_, reject) =>
        window.setTimeout(
          () => reject(new Error("Timed out waiting 10s for navigator.serviceWorker.ready.")),
          10_000,
        ),
      ),
    ]);
  } catch (error) {
    throw diagnosticError("service-worker", "Service Worker is not ready.", error);
  }

  console.info("[FCM service-worker] Ready:", {
    scope: registration.scope,
    active: registration.active?.scriptURL ?? null,
    state: registration.active?.state ?? null,
  });

  try {
    const config = firebaseConfigDiagnostic();
    console.info("[FCM firebase-config] Safe config diagnostics:", config);
    if (!config.hasApiKey || !config.hasProjectId || !config.hasMessagingSenderId || !config.hasAppId || !config.hasVapidKey) {
      throw diagnosticError("firebase-messaging", `Firebase Web configuration is incomplete. ${JSON.stringify(config)}`);
    }
  } catch (error) {
    throw error instanceof Error ? error : diagnosticError("firebase-messaging", "Firebase Web configuration check failed.", error);
  }

  try {
    const pushPermission = await registration.pushManager.permissionState({ userVisibleOnly: true }).catch(() => "unknown");
    const subscription = await registration.pushManager.getSubscription().catch(() => null);
    console.info("[FCM push-subscription] Browser Push state:", {
      permission: pushPermission,
      hasExistingSubscription: Boolean(subscription),
      endpointOrigin: subscription ? new URL(subscription.endpoint).origin : null,
    });
    if (pushPermission === "denied") {
      throw diagnosticError("firebase-messaging", "PushManager permission is denied by the browser.");
    }
  } catch (error) {
    throw diagnosticError("firebase-messaging", "Browser Push subscription check failed.", error);
  }

  let messaging: Messaging | null;
  try {
    console.info("[FCM firebase-support] Checking Firebase Messaging support...");
    messaging = await getFirebaseMessaging();
  } catch (error) {
    throw diagnosticError("firebase-support", "Firebase Messaging support check failed.", error);
  }

  if (!messaging) {
    throw diagnosticError("firebase-support", "Firebase Messaging is not supported in this browser.");
  }

  console.info("[FCM firebase-messaging] Firebase Messaging initialized.");

  let token: string;
  try {
    console.info("[FCM fcm-token] Requesting FCM token...");
    token = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
  } catch (error) {
    const details = formatErrorDetails(error);
    console.error("[FCM fcm-token] Detailed getToken failure:", details);
    const code = typeof details.code === "string" ? ` code=${details.code}.` : "";
    const name = typeof details.name === "string" ? ` name=${details.name}.` : "";
    const message = typeof details.message === "string" ? ` message=${details.message}` : "";
    throw diagnosticError("fcm-token", `Firebase getToken() failed.${code}${name}${message}`);
  }

  if (!token) {
    throw diagnosticError("fcm-token", "Firebase did not return a messaging token.");
  }

  console.info("[FCM fcm-token] Token received (value intentionally hidden).");
  console.info("[FCM api-register] Registering token with backend...");

  let response: Response;
  try {
    response = await fetch("/api/notifications/devices", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      platform: "web",
      pushToken: token,
    }),
  });

  } catch (error) {
    throw diagnosticError("api-register", "Request to notification device API failed.", error);
  }

  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 240);
    } catch {
      // Ignore response-body parsing errors.
    }
    throw diagnosticError(
      "api-register",
      `Backend rejected notification device registration (${response.status}).${detail ? ` Response: ${detail}` : ""}`,
    );
  }

  console.info("[FCM api-register] Backend registration succeeded.");

  return {
    status: "registered" as const,
    token,
  };
}

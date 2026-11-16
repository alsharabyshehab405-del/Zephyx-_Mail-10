// Dependency-free helpers for push notifications (unit-testable without a database or FCM).

export const MAX_PREVIEW_SUBJECT_LENGTH = 100;
export const MAX_PREVIEW_BODY_LENGTH = 140;
export const MAX_ACTIVE_DEVICES_PER_USER = 25;

/**
 * Notification text must stay short. deliverNotification() used to forward the ENTIRE message body (email.bodyText) as the
 * preview, which both leaks far more than a preview should to the push provider and exceeds FCM's payload limit for long
 * messages (every long email then failed with INVALID_ARGUMENT).
 */
export function previewText(value: string | undefined | null, limit: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const collapsed = value.replace(/\s+/g, " ").trim();
  const characters = Array.from(collapsed); // code points, so emoji / non-BMP letters are never cut in half
  return characters.length <= limit ? collapsed : `${characters.slice(0, Math.max(limit - 1, 0)).join("").trimEnd()}…`;
}

export type PushDeliveryStatus = "sent" | "failed" | "invalid_token";

type PushErrorShape = { httpStatus?: number; fcmStatus?: string; message?: string };

/** Decides whether a failed delivery means "this device token is dead" (revoke it) or a transient failure. */
export function classifyPushError(error: unknown): Exclude<PushDeliveryStatus, "sent"> {
  const candidate = (error ?? {}) as PushErrorShape;
  const status = typeof candidate.fcmStatus === "string" ? candidate.fcmStatus.toUpperCase() : "";
  if (status === "UNREGISTERED" || status === "NOT_FOUND") return "invalid_token";
  if (candidate.httpStatus === 404) return "invalid_token";
  const message = typeof candidate.message === "string" ? candidate.message : "";
  if (/UNREGISTERED|registration token is not a valid/i.test(message)) return "invalid_token";
  return "failed";
}

/** Extracts the google.rpc status (e.g. "UNREGISTERED") from an FCM v1 error response body, if it is JSON. */
export function parseFcmErrorStatus(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { status?: unknown } };
    return typeof parsed.error?.status === "string" ? parsed.error.status : undefined;
  } catch {
    return undefined;
  }
}

/** Mirrors the conditions under which createPushAdapter() builds a real FCM sender. */
export function isFcmConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return env["FCM_ENABLED"] === "true" && Boolean(env["FCM_PROJECT_ID"] && env["FCM_SERVICE_ACCOUNT_JSON"]);
}

/**
 * There is no Web Push sender in this codebase: createPushAdapter() returns NotConfiguredPushAdapter("web_push") whose
 * deliver() always throws. Anything that reports Web Push as configured/connected is therefore wrong.
 */
export const WEB_PUSH_SENDER_IMPLEMENTED = false;

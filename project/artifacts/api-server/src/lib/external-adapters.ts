import { ClamAvInstreamScanner } from "./clamav-instream.js";
import { logger } from "./logger.js";
import { parseFcmErrorStatus } from "../modules/notifications/push-rules.js";
import { JWT } from "google-auth-library";

export type ScanResult = { clean: boolean; reason?: string };

export interface AntivirusScanner {
  scan(input: Buffer, signal?: AbortSignal): Promise<ScanResult>;
}

export class NotConfiguredAntivirusScanner implements AntivirusScanner {
  async scan(): Promise<ScanResult> {
    return { clean: false, reason: "antivirus_not_configured" };
  }
}

export class FakeAntivirusScanner implements AntivirusScanner {
  constructor(private readonly result: ScanResult = { clean: true }) {}
  async scan(): Promise<ScanResult> {
    return this.result;
  }
}

export { ClamAvInstreamScanner } from "./clamav-instream.js";

export type PushMessage = { dataOnly?: boolean; token: string; title: string; body: string; data?: Record<string, string> };
export interface PushDeliveryAdapter { deliver(message: PushMessage, signal?: AbortSignal): Promise<void>; }

export class NotConfiguredPushAdapter implements PushDeliveryAdapter {
  constructor(private readonly provider: string) {}
  async deliver(): Promise<void> {
    throw new Error(`${this.provider}_not_configured`);
  }
}

export class FakePushAdapter implements PushDeliveryAdapter {
  readonly messages: PushMessage[] = [];
  async deliver(message: PushMessage): Promise<void> {
    this.messages.push({ ...message, data: message.data ? { ...message.data } : undefined });
  }
}

const FCM_TIMEOUT_MS = 10_000;

function withDeadline<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export class FcmHttpAdapter implements PushDeliveryAdapter {
  private readonly auth: JWT;

  constructor(
    private readonly projectId: string,
    serviceAccountJson: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    let credentials: { client_email?: string; private_key?: string };

    try {
      credentials = JSON.parse(serviceAccountJson);
    } catch {
      throw new Error(
        "FCM_SERVICE_ACCOUNT_JSON must contain valid Firebase service account JSON",
      );
    }

    if (!credentials.client_email || !credentials.private_key) {
      throw new Error(
        "FCM_SERVICE_ACCOUNT_JSON is missing client_email or private_key",
      );
    }

    this.auth = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
    });
  }

  async deliver(
    message: PushMessage,
    signal?: AbortSignal,
  ): Promise<void> {
    // Neither the token request nor the send had a deadline: a stalled Google endpoint blocked the caller indefinitely.
    const accessToken = await withDeadline(this.auth.getAccessToken(), FCM_TIMEOUT_MS, "FCM access token request timed out");

    if (!accessToken.token) {
      throw new Error("Unable to obtain Google access token for FCM");
    }

    const response = await this.fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.projectId)}/messages:send`,
      {
        method: "POST",
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(FCM_TIMEOUT_MS)]) : AbortSignal.timeout(FCM_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${accessToken.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token: message.token,
            ...(message.dataOnly ? {} : { notification: {
              title: message.title,
              body: message.body,
            } }),
            data: message.data ?? {},
          },
        }),
      },
    );

    if (!response.ok) {
      const details = await response.text().catch(() => "");
      // httpStatus / fcmStatus let the notification service tell a dead token (UNREGISTERED, 404) from a transient failure.
      throw Object.assign(
        new Error(
          `FCM delivery failed with status ${response.status}${
            details ? `: ${details.slice(0, 500)}` : ""
          }`,
        ),
        { httpStatus: response.status, fcmStatus: parseFcmErrorStatus(details) },
      );
    }
  }
}

export function createAntivirusScanner(env: NodeJS.ProcessEnv = process.env): AntivirusScanner {
  if (env.NODE_ENV === "test") return new FakeAntivirusScanner();
  if (env.ATTACHMENT_SCANNING_ENABLED !== "true") return new NotConfiguredAntivirusScanner();
  const host = env.CLAMAV_HOST?.trim();
  const port = Number(env.CLAMAV_PORT ?? "3310");
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error("ClamAV configuration is invalid");
  return new ClamAvInstreamScanner(host, port);
}

export function createPushAdapter(
  env: NodeJS.ProcessEnv = process.env,
): PushDeliveryAdapter {
  if (env.NODE_ENV === "test") return new FakePushAdapter();

  if (env.FCM_ENABLED === "true") {
    if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
      throw new Error(
        "FCM_PROJECT_ID and FCM_SERVICE_ACCOUNT_JSON are required",
      );
    }

    return new FcmHttpAdapter(
      env.FCM_PROJECT_ID,
      env.FCM_SERVICE_ACCOUNT_JSON,
    );
  }

  if (env.WEB_PUSH_ENABLED === "true") {
    logger.warn(
      "Web Push is enabled but requires a deployment-specific sender implementation",
    );
    return new NotConfiguredPushAdapter("web_push");
  }

  return new NotConfiguredPushAdapter("push");
}

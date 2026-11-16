import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import {
  db,
  deviceRegistrationsTable,
  notificationDeliveriesTable,
  notificationPreferencesTable,
} from "@workspace/db";
import { logger } from "../../lib/logger.js";
import {
  MAX_ACTIVE_DEVICES_PER_USER,
  MAX_PREVIEW_BODY_LENGTH,
  MAX_PREVIEW_SUBJECT_LENGTH,
  classifyPushError,
  previewText,
} from "./push-rules.js";

const TOKEN_ALGORITHM = "aes-256-gcm";
const MAX_TOKEN_LENGTH = 4096;
const ENVELOPE_VERSION = "v1";

type DeviceInput = { platform: "web" | "android" | "ios"; pushToken: string };

export type PushNotification = {
  eventId: string;
  eventType: string;
  userId: string;
  emailId?: string;
  subject?: string;
  bodyPreview?: string;
  showPreview?: boolean;
};

export interface PushProvider {
  readonly state?: "CONFIGURED" | "NOT_CONFIGURED";
  send(device: { platform: string; pushToken: string }, notification: PushNotification): Promise<"sent" | "failed" | "invalid_token">;
}

export class NotConfiguredPushProvider implements PushProvider {
  readonly state = "NOT_CONFIGURED" as const;
  async send(_device: { platform: string; pushToken: string }, _notification: PushNotification): Promise<"failed"> {
    return "failed";
  }
}

/** Test-only double. Production runtime must use an approved configured adapter or NotConfiguredPushProvider. */
export class FakePushProvider implements PushProvider {
  public readonly sent: PushNotification[] = [];
  async send(_device: { platform: string; pushToken: string }, notification: PushNotification): Promise<"sent"> {
    this.sent.push(notification);
    return "sent";
  }
}

function tokenKey(): Buffer {
  const raw = process.env.NOTIFICATION_TOKEN_ENCRYPTION_KEY?.trim();
  if (process.env.NODE_ENV === "production" && (!raw || !/^[0-9a-f]{64,}$/i.test(raw))) {
    throw new Error("NOTIFICATION_TOKEN_ENCRYPTION_KEY is required and must be a strong hex key in production");
  }
  return createHash("sha256").update(raw || "test-notification-key-for-tests-only").digest();
}

export function encryptPushToken(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(TOKEN_ALGORITHM, tokenKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_VERSION}.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptPushToken(envelope: string): string {
  const parts = envelope.split(".");

  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error("Invalid push token envelope");
  }

  const [, ivEncoded, tagEncoded, encryptedEncoded] = parts;

  try {
    const iv = Buffer.from(ivEncoded, "base64url");
    const tag = Buffer.from(tagEncoded, "base64url");
    const encrypted = Buffer.from(encryptedEncoded, "base64url");

    if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) {
      throw new Error("Invalid push token envelope");
    }

    const decipher = createDecipheriv(TOKEN_ALGORITHM, tokenKey(), iv);
    decipher.setAuthTag(tag);

    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);

    const token = decrypted.toString("utf8").trim();

    if (!token || token.length > MAX_TOKEN_LENGTH) {
      throw new Error("Invalid decrypted push token");
    }

    return token;
  } catch {
    throw new Error("Unable to decrypt push token");
  }
}

function hashPushToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function notificationPayload(input: PushNotification, showPreview: boolean): PushNotification {
  return showPreview
    ? { ...input, subject: previewText(input.subject, MAX_PREVIEW_SUBJECT_LENGTH), bodyPreview: previewText(input.bodyPreview, MAX_PREVIEW_BODY_LENGTH), showPreview: true }
    : { eventId: input.eventId, eventType: input.eventType, userId: input.userId, emailId: input.emailId, showPreview: false };
}

export async function registerDevice(userId: string, input: DeviceInput) {
  const token = input.pushToken.trim();
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    throw Object.assign(new Error("pushToken is required and must be bounded"), { statusCode: 400 });
  }
  const tokenHash = hashPushToken(token);
  const encryptedPushToken = encryptPushToken(token);
  const now = new Date();
  return db.transaction(async (tx) => {
    // A token can have only one active owner. Revoke any previous account atomically.
    await tx.update(deviceRegistrationsTable)
      .set({ isActive: false, revokedAt: now })
      .where(and(eq(deviceRegistrationsTable.tokenHash, tokenHash), eq(deviceRegistrationsTable.isActive, true)));
    const [device] = await tx
      .insert(deviceRegistrationsTable)
      .values({ userId, platform: input.platform, tokenHash, encryptedPushToken, isActive: true, revokedAt: null, lastSeenAt: now })
      .onConflictDoUpdate({
        target: [deviceRegistrationsTable.userId, deviceRegistrationsTable.tokenHash],
        set: { encryptedPushToken, platform: input.platform, isActive: true, revokedAt: null, lastSeenAt: now },
      })
      .returning({ id: deviceRegistrationsTable.id, platform: deviceRegistrationsTable.platform, isActive: deviceRegistrationsTable.isActive, lastSeenAt: deviceRegistrationsTable.lastSeenAt });
    // Registration had no upper bound: every new token created another active row for the account. Keep the most
    // recently seen devices and revoke the rest.
    const surplus = await tx.select({ id: deviceRegistrationsTable.id }).from(deviceRegistrationsTable)
      .where(and(eq(deviceRegistrationsTable.userId, userId), eq(deviceRegistrationsTable.isActive, true)))
      .orderBy(desc(deviceRegistrationsTable.lastSeenAt), desc(deviceRegistrationsTable.createdAt))
      .offset(MAX_ACTIVE_DEVICES_PER_USER);
    if (surplus.length > 0) {
      await tx.update(deviceRegistrationsTable).set({ isActive: false, revokedAt: now })
        .where(inArray(deviceRegistrationsTable.id, surplus.map((row) => row.id)));
    }
    return device;
  });
}

export async function listDevices(userId: string) {
  return db.select({ id: deviceRegistrationsTable.id, platform: deviceRegistrationsTable.platform, isActive: deviceRegistrationsTable.isActive, lastSeenAt: deviceRegistrationsTable.lastSeenAt, createdAt: deviceRegistrationsTable.createdAt })
    .from(deviceRegistrationsTable).where(eq(deviceRegistrationsTable.userId, userId));
}

export async function revokeDevice(userId: string, deviceId: string): Promise<void> {
  await db.update(deviceRegistrationsTable).set({ isActive: false, revokedAt: new Date() })
    .where(and(eq(deviceRegistrationsTable.id, deviceId), eq(deviceRegistrationsTable.userId, userId)));
}

export async function getNotificationPreferences(userId: string) {
  const [preferences] = await db.select().from(notificationPreferencesTable).where(eq(notificationPreferencesTable.userId, userId)).limit(1);
  return preferences ?? { userId, pushEnabled: true, showPreview: false };
}

export async function updateNotificationPreferences(userId: string, input: { pushEnabled?: boolean; showPreview?: boolean }) {
  const [preferences] = await db.insert(notificationPreferencesTable)
    .values({ userId, pushEnabled: input.pushEnabled ?? true, showPreview: input.showPreview ?? false })
    .onConflictDoUpdate({ target: notificationPreferencesTable.userId, set: { ...input, updatedAt: new Date() } })
    .returning();
  return preferences;
}

export async function recordNotificationDelivery(input: { userId: string; deviceId?: string | null; eventType: string; eventId: string; status: string }) {
  const [record] = await db.insert(notificationDeliveriesTable).values({ ...input, deviceId: input.deviceId ?? null })
    .onConflictDoNothing().returning({ id: notificationDeliveriesTable.id, status: notificationDeliveriesTable.status });
  return record ?? null;
}

export async function listNotificationDeliveries(userId: string) {
  return db.select({ id: notificationDeliveriesTable.id, deviceId: notificationDeliveriesTable.deviceId, eventType: notificationDeliveriesTable.eventType, eventId: notificationDeliveriesTable.eventId, status: notificationDeliveriesTable.status, createdAt: notificationDeliveriesTable.createdAt })
    .from(notificationDeliveriesTable)
    .where(eq(notificationDeliveriesTable.userId, userId))
    .orderBy(desc(notificationDeliveriesTable.createdAt))
    .limit(200);
}

export async function deliverNotification(provider: PushProvider, input: PushNotification): Promise<number> {
  const preferences = await getNotificationPreferences(input.userId);
  if (!preferences.pushEnabled) return 0;
  const devices = await db.select({ id: deviceRegistrationsTable.id, platform: deviceRegistrationsTable.platform, encryptedPushToken: deviceRegistrationsTable.encryptedPushToken })
    .from(deviceRegistrationsTable)
    .where(and(eq(deviceRegistrationsTable.userId, input.userId), eq(deviceRegistrationsTable.isActive, true)));

  // Idempotency: a retried event must not push the same notification to a device again.
  const alreadySent = new Set(
    (await db.select({ deviceId: notificationDeliveriesTable.deviceId }).from(notificationDeliveriesTable)
      .where(and(eq(notificationDeliveriesTable.userId, input.userId), eq(notificationDeliveriesTable.eventId, input.eventId), eq(notificationDeliveriesTable.status, "sent"))))
      .map((row) => row.deviceId),
  );

  const outcomes = await Promise.all(devices.map(async (device): Promise<boolean> => {
    if (alreadySent.has(device.id)) return false;
    const record = (status: string) => recordNotificationDelivery({ userId: input.userId, deviceId: device.id, eventType: input.eventType, eventId: input.eventId, status });

    let pushToken: string;
    try {
      pushToken = decryptPushToken(device.encryptedPushToken);
    } catch {
      await record("failed");
      return false;
    }

    // A provider failure (network, FCM outage, "not configured") used to propagate out of this function: the remaining
    // devices were skipped, nothing was recorded and - because the caller awaits this inside the e-mail delivery
    // transaction - the already stored message was reported as failed. One device must never affect the others.
    let result: "sent" | "failed" | "invalid_token";
    try {
      result = await provider.send({ platform: device.platform, pushToken }, notificationPayload(input, preferences.showPreview));
    } catch (error) {
      result = classifyPushError(error);
      logger.warn({ deviceId: device.id, platform: device.platform, status: result, errorName: error instanceof Error ? error.name : "unknown" }, "Push delivery failed");
    }

    if (result === "invalid_token") await revokeDevice(input.userId, device.id);
    await record(result);
    return result === "sent";
  }));

  return outcomes.filter(Boolean).length;
}

import { isOutlookConfigured } from "../outlook/outlook.oauth.js";
import { and, desc, eq, gt } from "drizzle-orm";
import { Router } from "express";
import {
  auditLogsTable,
  db,
  deviceRegistrationsTable,
  gmailConnectionsTable,
  notificationPreferencesTable,
  refreshTokensTable,
} from "@workspace/db";
import { requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";
import { getWorkspacePreferences, updateWorkspacePreferences } from "../productivity/productivity.service.js";
import { threatAnalysisProviderStatus } from "../security/threat-analysis-provider.js";
import { urlIntelligenceProviderStatus } from "../security/url-intelligence-provider.js";
import { attachmentSandboxStatus } from "../../lib/attachment-sandbox.js";
import { WEB_PUSH_SENDER_IMPLEMENTED, isFcmConfigured } from "../notifications/push-rules.js";

function userId(req: import("express").Request): string {
  return (req as unknown as AuthenticatedRequest).user.sub;
}

function statusOf(error: unknown): number {
  return (error as { statusCode?: number }).statusCode ?? 500;
}

function sendError(res: import("express").Response, error: unknown) {
  const status = statusOf(error);
  return res.status(status).json({ error: status >= 500 ? "Internal server error" : (error as Error).message });
}

export async function getPrivacyCenterState(ownerId: string) {
  const preferences = await getWorkspacePreferences(ownerId);
  const now = new Date();
  const [sessions, accessLog, connections, devices, pushPreference] = await Promise.all([
    db.select({ id: refreshTokensTable.id, deviceName: refreshTokensTable.deviceName, userAgent: refreshTokensTable.userAgent, createdAt: refreshTokensTable.createdAt, lastUsedAt: refreshTokensTable.lastUsedAt }).from(refreshTokensTable).where(and(eq(refreshTokensTable.userId, ownerId), eq(refreshTokensTable.revoked, false), gt(refreshTokensTable.expiresAt, now))).orderBy(desc(refreshTokensTable.lastUsedAt), desc(refreshTokensTable.createdAt)).limit(20),
    db.select({ id: auditLogsTable.id, action: auditLogsTable.action, targetType: auditLogsTable.targetType, success: auditLogsTable.success, createdAt: auditLogsTable.createdAt }).from(auditLogsTable).where(eq(auditLogsTable.userId, ownerId)).orderBy(desc(auditLogsTable.createdAt)).limit(30),
    db.select({ provider: gmailConnectionsTable.provider, syncStatus: gmailConnectionsTable.syncStatus }).from(gmailConnectionsTable).where(eq(gmailConnectionsTable.userId, ownerId)),
    db.select({ isActive: deviceRegistrationsTable.isActive }).from(deviceRegistrationsTable).where(eq(deviceRegistrationsTable.userId, ownerId)),
    db.select({ pushEnabled: notificationPreferencesTable.pushEnabled }).from(notificationPreferencesTable).where(eq(notificationPreferencesTable.userId, ownerId)).limit(1),
  ]);
  const gmailConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  const aiConfigured = Boolean(process.env.GEMINI_API_KEY);
  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_FROM);
  const clamavConfigured = Boolean(process.env.CLAMAV_HOST || process.env.CLAMAV_SOCKET);
  const fcmConfigured = isFcmConfigured();
  // Web Push was reported "connected" whenever the flags/keys were set, but no sender exists: every delivery fails.
  const webPushConfigured = WEB_PUSH_SENDER_IMPLEMENTED && process.env.WEB_PUSH_ENABLED === "true" && Boolean(process.env.WEB_PUSH_VAPID_PUBLIC_KEY && process.env.WEB_PUSH_VAPID_PRIVATE_KEY);
  const billingConfigured = process.env.ENABLE_BILLING === "true" && Boolean(process.env.BILLING_PROVIDER && process.env.BILLING_PROVIDER !== "fake" && process.env.BILLING_WEBHOOK_SECRET);
  const pushConfigured = (fcmConfigured || webPushConfigured) && devices.some((device) => device.isActive) && pushPreference[0]?.pushEnabled !== false;
  return {
    controls: {
      externalImagesBlocked: preferences.privacyExternalImagesBlocked,
      trackingPixelsBlocked: preferences.privacyTrackingPixelsBlocked,
    },
    encryption: {
      status: "transport_only" as const,
      label: "Transport encryption is active when HTTPS is configured; end-to-end encryption is not configured.",
    },
    sessions: sessions.map((session) => ({ ...session, createdAt: session.createdAt.toISOString(), lastUsedAt: session.lastUsedAt?.toISOString() ?? null, current: false })),
    accessLog: accessLog.map((entry) => ({ ...entry, createdAt: entry.createdAt.toISOString() })),
    providers: {
      ai: aiConfigured ? "connected" as const : "not_configured" as const,
      gmail: gmailConfigured && connections.some((connection) => connection.provider === "gmail" && connection.syncStatus === "connected") ? "connected" as const : "not_configured" as const,
      outlook: isOutlookConfigured() && connections.some(c => c.provider === "outlook" && c.syncStatus === "connected") ? "connected" as const : "not_configured" as const,
      smtp: smtpConfigured ? "connected" as const : "not_configured" as const,
      fcm: fcmConfigured ? "connected" as const : "not_configured" as const,
      webPush: webPushConfigured && pushConfigured ? "connected" as const : "not_configured" as const,
      clamav: clamavConfigured ? "connected" as const : "not_configured" as const,
      threatAnalysis: threatAnalysisProviderStatus().state === "CONFIGURED" ? "connected" as const : "not_configured" as const,
      urlIntelligence: urlIntelligenceProviderStatus().state === "CONFIGURED" ? "connected" as const : "not_configured" as const,
      attachmentSandbox: attachmentSandboxStatus().state === "CONFIGURED" ? "connected" as const : "not_configured" as const,
      billing: billingConfigured ? "connected" as const : "not_configured" as const,
    },
  };
}

export function privacyRouter(): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/center", async (req, res) => {
    try { return res.json(await getPrivacyCenterState(userId(req))); } catch (error) { return sendError(res, error); }
  });
  router.patch("/center", async (req, res) => {
    try {
      const body = req.body ?? {};
      if (body.externalImagesBlocked !== undefined && typeof body.externalImagesBlocked !== "boolean") throw Object.assign(new Error("externalImagesBlocked must be boolean"), { statusCode: 400 });
      if (body.trackingPixelsBlocked !== undefined && typeof body.trackingPixelsBlocked !== "boolean") throw Object.assign(new Error("trackingPixelsBlocked must be boolean"), { statusCode: 400 });
      await updateWorkspacePreferences(userId(req), { privacyExternalImagesBlocked: body.externalImagesBlocked, privacyTrackingPixelsBlocked: body.trackingPixelsBlocked });
      return res.json(await getPrivacyCenterState(userId(req)));
    } catch (error) { return sendError(res, error); }
  });
  return router;
}

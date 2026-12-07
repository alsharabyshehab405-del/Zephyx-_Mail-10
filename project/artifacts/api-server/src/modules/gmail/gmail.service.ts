import { notifyIncoming } from "../notifications/incoming.js";
import { createHash, randomUUID } from "node:crypto";
import { buildOutboundMime } from "../../lib/outbound-mime.js";
import type { OutboundMessage } from "../../lib/mailer.js";
import jwt, { type JwtPayload as JsonWebTokenPayload } from "jsonwebtoken";
import { and, desc, eq } from "drizzle-orm";
import {
  db,
  emailsTable,
  gmailConnectionsTable,
  type EmailAddress,
  type EmailAttachment,
  type GmailConnection,
} from "@workspace/db";
import { autoCategorizeIncomingEmail } from "../ai/ai.service.js";
import { reconcileFollowUpsForIncomingReply } from "../productivity/productivity.service.js";
import { persistThreatAnalysis } from "../security/threat-protection.service.js";
import {
  findSubjectThreadParent,
  type ThreadCandidate,
} from "../emails/email-threading.js";
import { logger } from "../../lib/logger.js";
import { gmailPubSubTopicName, tryStartGmailWatch } from "./gmail-pubsub.js";
import { fetchWithTimeout } from "../../lib/http-timeout.js";
import {
  cleanupAttachmentCandidates,
  createPersistentAttachment,
  MAX_ATTACHMENT_SIZE,
  MAX_TOTAL_ATTACHMENT_SIZE,
} from "../emails/attachments.service.js";
import {
  decryptGmailToken,
  deriveGmailOAuthStateSecret,
  encryptGmailToken,
} from "./gmail.crypto.js";
import type {
  GmailHeader,
  GmailHistoryListResponse,
  GmailMessage,
  GmailMessageListResponse,
  GmailMessagePart,
  GmailProfile,
  GoogleTokenResponse,
} from "./gmail.types.js";

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const GOOGLE_AUTHORIZATION_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_API_ROOT = "https://gmail.googleapis.com/gmail/v1/users/me";
const OAUTH_STATE_ISSUER = "novamail";
const OAUTH_STATE_AUDIENCE = "gmail-oauth";
export class GmailSyncLock {
  private readonly active = new Set<string>();
  acquire(userId: string, accountId?: string): boolean {
    const key = `${userId}:${accountId ?? "default"}`;
    if (this.active.has(key)) return false;
    this.active.add(key);
    return true;
  }
  release(userId: string, accountId?: string): void {
    this.active.delete(`${userId}:${accountId ?? "default"}`);
  }
  isLocked(userId: string, accountId?: string): boolean {
    return this.active.has(`${userId}:${accountId ?? "default"}`);
  }
}

export const gmailSyncLock = new GmailSyncLock();

// Every call to Google gets a deadline (see lib/http-timeout.ts); a timeout surfaces as a 504 and, unlike a 400 from
// the token endpoint, never marks the connection as revoked.
function googleFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  return fetchWithTimeout(input, init, { label: "Google API" });
}

class ExternalApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly upstreamStatus?: number,
  ) {
    super(message);
  }
}

type GmailConfiguration = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

type OAuthStatePayload = {
  sub: string;
  purpose: "gmail-connect";
};

type GmailAttachmentPartDescriptor = {
  filename: string;
  mimeType: string;
  size: number;
  attachmentId: string | null;
  inlineData: string | null;
};

type GmailAttachmentResponse = {
  data?: string;
  size?: number;
};

type ParsedGmailMessage = {
  gmailMessageId: string;
  gmailThreadId: string | null;
  gmailHistoryId: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  fromEmail: string;
  fromName: string | null;
  toAddresses: EmailAddress[];
  ccAddresses: EmailAddress[];
  bccAddresses: EmailAddress[];
  bodyText: string;
  bodyHtml: string;
  labels: string[];
  isRead: boolean;
  isStarred: boolean;
  attachmentParts: GmailAttachmentPartDescriptor[];
  authenticationResults: string | null;
  returnPath: string | null;
  replyTo: string | null;
  sentAt: Date;
};

type GmailBackedFolder =
  | "inbox"
  | "sent"
  | "drafts"
  | "archive"
  | "trash"
  | "spam";

function folderFromGmailLabels(labels: string[]): GmailBackedFolder {
  const current = new Set(labels);

  if (current.has("TRASH")) return "trash";
  if (current.has("SPAM")) return "spam";
  if (current.has("DRAFT")) return "drafts";
  if (current.has("INBOX")) return "inbox";
  if (current.has("SENT")) return "sent";

  return "archive";
}

function configurationValue(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw Object.assign(new Error(`Gmail integration is not configured: ${name} is missing`), {
      statusCode: 503,
    });
  }

  return value;
}

function getGmailConfiguration(): GmailConfiguration {
  return {
    clientId: configurationValue("GOOGLE_CLIENT_ID"),
    clientSecret: configurationValue("GOOGLE_CLIENT_SECRET"),
    redirectUri: configurationValue("GOOGLE_REDIRECT_URI"),
  };
}

export function isGmailConfigured(): boolean {
  try {
    getGmailConfiguration();
    deriveGmailOAuthStateSecret();
    return true;
  } catch {
    return false;
  }
}

function getPositiveInteger(name: string, fallback: number, maximum: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  const value = Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  return Math.min(value, maximum);
}

function createOAuthState(userId: string): string {
  return jwt.sign(
    {
      purpose: "gmail-connect",
      nonce: randomUUID(),
    },
    deriveGmailOAuthStateSecret(),
    {
      subject: userId,
      issuer: OAUTH_STATE_ISSUER,
      audience: OAUTH_STATE_AUDIENCE,
      expiresIn: "10m",
      algorithm: "HS256",
      jwtid: randomUUID(),
    },
  );
}

function verifyOAuthState(state: string): OAuthStatePayload {
  let decoded: string | JsonWebTokenPayload;

  try {
    decoded = jwt.verify(state, deriveGmailOAuthStateSecret(), {
      issuer: OAUTH_STATE_ISSUER,
      audience: OAUTH_STATE_AUDIENCE,
      algorithms: ["HS256"],
    });
  } catch {
    throw Object.assign(new Error("The Gmail connection request is invalid or expired"), {
      statusCode: 400,
    });
  }

  if (
    typeof decoded === "string" ||
    typeof decoded.sub !== "string" ||
    decoded.purpose !== "gmail-connect"
  ) {
    throw Object.assign(new Error("The Gmail connection request is invalid"), {
      statusCode: 400,
    });
  }

  return {
    sub: decoded.sub,
    purpose: "gmail-connect",
  };
}

export function createGmailAuthorizationUrl(userId: string): string {
  const config = getGmailConfiguration();
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent select_account",
    state: createOAuthState(userId),
  });

  return `${GOOGLE_AUTHORIZATION_URL}?${params.toString()}`;
}

async function readJsonResponse<T>(response: Response, fallback: string): Promise<T> {
  let data: unknown;

  try {
    data = await response.json();
  } catch {
    if (!response.ok) {
      throw new ExternalApiError(fallback, 502, response.status);
    }
    throw new ExternalApiError("Google returned an invalid response", 502, response.status);
  }

  if (!response.ok) {
    const candidate = data as {
      error?: string | { message?: string; status?: string };
      error_description?: string;
    };
    const message =
      candidate.error_description ||
      (typeof candidate.error === "string" ? candidate.error : candidate.error?.message) ||
      fallback;

    throw new ExternalApiError(message, response.status === 401 ? 401 : 502, response.status);
  }

  return data as T;
}

async function exchangeAuthorizationCode(code: string): Promise<GoogleTokenResponse> {
  const config = getGmailConfiguration();
  const response = await googleFetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: config.redirectUri,
    }),
  });

  return readJsonResponse<GoogleTokenResponse>(
    response,
    "Google rejected the Gmail authorization code",
  );
}

async function refreshGoogleAccessToken(refreshToken: string): Promise<GoogleTokenResponse> {
  const config = getGmailConfiguration();
  const response = await googleFetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  try {
    return await readJsonResponse<GoogleTokenResponse>(
      response,
      "Google could not refresh Gmail authorization",
    );
  } catch (error) {
    if (error instanceof ExternalApiError && error.upstreamStatus === 400) {
      throw Object.assign(new Error("Gmail authorization expired. Reconnect Gmail."), {
        statusCode: 401,
      });
    }
    throw error;
  }
}

// Per-mailbox pacing for the single API replica. Concurrent reads share cooldowns.
const nextGmailRead = new Map<string, number>();

async function waitForGmailRead(mailbox: string): Promise<void> {
  for (;;) {
    const now = Date.now();
    const wait = (nextGmailRead.get(mailbox) ?? 0) - now;
    if (wait <= 0) {
      for (const [key, until] of nextGmailRead) {
        if (until <= now) nextGmailRead.delete(key);
      }
      nextGmailRead.set(mailbox, now + 500);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(wait, 60_000)));
  }
}

async function gmailApiRequest<T>(
  path: string,
  accessToken: string,
  params?: URLSearchParams,
  mailbox?: string,
): Promise<T> {
  const url = new URL(`${GMAIL_API_ROOT}${path}`);
  if (params) url.search = params.toString();

  for (let attempt = 0; ; attempt++) {
    if (mailbox) await waitForGmailRead(mailbox);
    const response = await googleFetch(url, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
    try {
      return await readJsonResponse<T>(response, "Gmail API request failed");
    } catch (error) {
      const minuteQuota = response.status === 403 && error instanceof ExternalApiError &&
        /units per minute|user rate limit exceeded|rate limit exceeded/i.test(error.message);
      if (!mailbox || (!minuteQuota && response.status !== 429)) throw error;

      const retryAfter = response.headers.get("retry-after");
      let delay = minuteQuota ? 60_000 : 2_000 * 2 ** attempt;
      if (retryAfter) {
        const minimum = /^\d+$/.test(retryAfter)
          ? Number(retryAfter) * 1000
          : Date.parse(retryAfter) - Date.now();
        if (Number.isFinite(minimum)) delay = Math.max(delay, minimum);
      }
      delay += Math.floor(Math.random() * 500);
      nextGmailRead.set(mailbox, Math.max(nextGmailRead.get(mailbox) ?? 0, Date.now() + delay));
      if (attempt >= 2 || delay > 90_000) throw error;
    }
  }
}


type GmailWatchResponse = {
  historyId: string;
  expiration: string;
};

async function startGmailWatch(
  connection: GmailConnection,
): Promise<GmailWatchResponse> {
  async function doWatch(accessToken: string): Promise<GmailWatchResponse> {
    const response = await googleFetch(`${GMAIL_API_ROOT}/watch`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        topicName: gmailPubSubTopicName(),
      }),
    });
    return readJsonResponse<GmailWatchResponse>(
      response,
      "Google could not start Gmail push notifications",
    );
  }

  let credentials = await ensureFreshAccessToken(connection);
  try {
    return await doWatch(credentials.accessToken);
  } catch (error) {
    if (!(error instanceof ExternalApiError) || error.upstreamStatus !== 401) throw error;
    credentials = await ensureFreshAccessToken(credentials.connection, true);
    return await doWatch(credentials.accessToken);
  }
}

function tokenExpiry(expiresIn: number | undefined): Date | null {
  if (!expiresIn || !Number.isFinite(expiresIn)) {
    return null;
  }

  return new Date(Date.now() + Math.max(0, expiresIn - 30) * 1000);
}

async function getConnection(userId: string, accountId?: string): Promise<GmailConnection | null> {
  const [connection] = await db
    .select()
    .from(gmailConnectionsTable)
    .where(accountId
      ? and(and(eq(gmailConnectionsTable.userId, userId), eq(gmailConnectionsTable.provider, "gmail")), eq(gmailConnectionsTable.id, accountId))
      : and(eq(gmailConnectionsTable.userId, userId), eq(gmailConnectionsTable.provider, "gmail")))
    .orderBy(gmailConnectionsTable.createdAt)
    .limit(1);

  return connection ?? null;
}

export async function listGmailConnections(userId: string) {
  const rows = await db
    .select({ id: gmailConnectionsTable.id, provider: gmailConnectionsTable.provider, externalAccountId: gmailConnectionsTable.externalAccountId, emailAddress: gmailConnectionsTable.emailAddress, displayName: gmailConnectionsTable.displayName, scopes: gmailConnectionsTable.scopes, syncStatus: gmailConnectionsTable.syncStatus, lastSyncedAt: gmailConnectionsTable.lastSyncedAt, createdAt: gmailConnectionsTable.createdAt })
    .from(gmailConnectionsTable)
    .where(and(eq(gmailConnectionsTable.userId, userId), eq(gmailConnectionsTable.provider, "gmail")))
    .orderBy(gmailConnectionsTable.createdAt);
  return rows.map((row) => ({ ...row, lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString() }));
}

function databaseSchemaMissing(error: unknown): boolean {
  const candidate = error as {
    code?: string;
    cause?: { code?: string };
  };
  const code = candidate.code ?? candidate.cause?.code;
  return code === "42P01" || code === "42703";
}

function migrationRequiredError(): Error & { statusCode: number } {
  return Object.assign(new Error("Gmail database migration has not been applied"), {
    statusCode: 503,
  });
}

export async function getGmailStatus(userId: string, accountId?: string) {
  if (!isGmailConfigured()) {
    return {
      configured: false,
      connected: false,
      migrationRequired: false,
      email: null,
      lastSyncedAt: null,
    };
  }

  try {
    const connection = await getConnection(userId, accountId);
    const accounts = await listGmailConnections(userId);
    return {
      configured: true,
      connected: Boolean(connection && connection.syncStatus === "connected"),
      migrationRequired: false,
      email: connection?.gmailEmail ?? null,
      lastSyncedAt: connection?.lastSyncedAt?.toISOString() ?? null,
      accounts,
    };
  } catch (error) {
    if (databaseSchemaMissing(error)) {
      return {
        configured: true,
        connected: false,
        migrationRequired: true,
        email: null,
        lastSyncedAt: null,
      };
    }
    throw error;
  }
}

async function ensureFreshAccessToken(
  connection: GmailConnection,
  forceRefresh = false,
): Promise<{ connection: GmailConnection; accessToken: string }> {
  const accessToken = decryptGmailToken(connection.encryptedAccessToken);
  const expiresSoon =
    connection.tokenExpiry !== null && connection.tokenExpiry.getTime() <= Date.now() + 60_000;

  if (!forceRefresh && !expiresSoon) {
    return { connection, accessToken };
  }

  if (!connection.encryptedRefreshToken) {
    throw Object.assign(new Error("Gmail access expired. Reconnect Gmail."), {
      statusCode: 401,
    });
  }

  const refreshToken = decryptGmailToken(connection.encryptedRefreshToken);

  let refreshed: GoogleTokenResponse;

  try {
    refreshed = await refreshGoogleAccessToken(refreshToken);
  } catch (error) {
    const candidate = error as { statusCode?: number };

    if (candidate.statusCode === 401) {
      await db
        .update(gmailConnectionsTable)
        .set({
          syncStatus: "revoked",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(gmailConnectionsTable.userId, connection.userId),
            eq(gmailConnectionsTable.id, connection.id),
          ),
        );
    }

    throw error;
  }

  if (!refreshed.access_token) {
    throw new ExternalApiError("Google did not return a Gmail access token", 502);
  }

  const [updated] = await db
    .update(gmailConnectionsTable)
    .set({
      encryptedAccessToken: encryptGmailToken(refreshed.access_token),
      tokenExpiry: tokenExpiry(refreshed.expires_in),
      scope: refreshed.scope ?? connection.scope,
      tokenType: refreshed.token_type ?? connection.tokenType,
      syncStatus: "connected",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(gmailConnectionsTable.userId, connection.userId),
        eq(gmailConnectionsTable.id, connection.id),
      ),
    )
    .returning();

  if (!updated) {
    throw Object.assign(new Error("Gmail connection could not be updated"), {
      statusCode: 500,
    });
  }

  return { connection: updated, accessToken: refreshed.access_token };
}

async function requestWithConnection<T>(
  connection: GmailConnection,
  path: string,
  params?: URLSearchParams,
): Promise<{ data: T; connection: GmailConnection }> {
  let credentials = await ensureFreshAccessToken(connection);

  try {
    return {
      data: await gmailApiRequest<T>(path, credentials.accessToken, params, connection.gmailEmail.toLowerCase()),
      connection: credentials.connection,
    };
  } catch (error) {
    if (!(error instanceof ExternalApiError) || error.upstreamStatus !== 401) {
      throw error;
    }

    credentials = await ensureFreshAccessToken(credentials.connection, true);
    return {
      data: await gmailApiRequest<T>(path, credentials.accessToken, params, connection.gmailEmail.toLowerCase()),
      connection: credentials.connection,
    };
  }
}


async function gmailWriteRequest<T>(
  userId: string,
  accountId: string | null | undefined,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (!accountId) {
    throw Object.assign(
      new Error("Gmail account is not associated with this email"),
      { statusCode: 409 },
    );
  }

  const connection = await getConnection(userId, accountId);

  if (!connection) {
    throw Object.assign(new Error("Gmail is not connected"), {
      statusCode: 401,
    });
  }

  let credentials = await ensureFreshAccessToken(connection);

  async function perform(accessToken: string): Promise<T> {
    const init: RequestInit = {
      signal,
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
        "content-type": "application/json",
      },
    };

    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const response = await googleFetch(`${GMAIL_API_ROOT}${path}`, init);

    return readJsonResponse<T>(
      response,
      "Gmail write request failed",
    );
  }

  try {
    return await perform(credentials.accessToken);
  } catch (error) {
    if (
      !(error instanceof ExternalApiError) ||
      error.upstreamStatus !== 401
    ) {
      throw error;
    }

    credentials = await ensureFreshAccessToken(
      credentials.connection,
      true,
    );

    return perform(credentials.accessToken);
  }
}

export async function gmailSenderAddress(userId: string, accountId: string): Promise<string> {
  const connection = await getConnection(userId, accountId);
  if (!connection || connection.syncStatus === "revoked") {
    throw Object.assign(new Error("Reconnect the selected Gmail account before sending."), { statusCode: 409 });
  }
  return connection.gmailEmail;
}

export async function sendFromGmail(userId: string, accountId: string, message: OutboundMessage, signal?: AbortSignal) {
  const from = await gmailSenderAddress(userId, accountId);
  const raw = (await buildOutboundMime(from, message)).toString("base64url");
  try {
    const result = await gmailWriteRequest<{ id: string; threadId: string }>(userId, accountId, "/messages/send", { raw }, signal);
    if (!result?.id) throw new Error("Gmail returned no message ID");
    return result;
  } catch (error) {
    if (error instanceof ExternalApiError && error.upstreamStatus && error.upstreamStatus >= 400 && error.upstreamStatus < 500) {
      throw Object.assign(new Error(error.message), { statusCode: error.upstreamStatus });
    }
    // After a lost response Google may already have accepted the message.
    throw Object.assign(new Error("Gmail delivery could not be confirmed. Check Gmail Sent before retrying.", { cause: error }), { code: "DELIVERY_UNKNOWN" });
  }
}

export async function modifyGmailMessageLabels(
  userId: string,
  accountId: string | null | undefined,
  gmailMessageId: string,
  addLabelIds: string[] = [],
  removeLabelIds: string[] = [],
): Promise<void> {
  await gmailWriteRequest(
    userId,
    accountId,
    `/messages/${encodeURIComponent(gmailMessageId)}/modify`,
    {
      addLabelIds,
      removeLabelIds,
    },
  );
}

export async function trashGmailMessage(
  userId: string,
  accountId: string | null | undefined,
  gmailMessageId: string,
): Promise<void> {
  await gmailWriteRequest(
    userId,
    accountId,
    `/messages/${encodeURIComponent(gmailMessageId)}/trash`,
  );
}

export async function untrashGmailMessage(
  userId: string,
  accountId: string | null | undefined,
  gmailMessageId: string,
): Promise<void> {
  await gmailWriteRequest(
    userId,
    accountId,
    `/messages/${encodeURIComponent(gmailMessageId)}/untrash`,
  );
}

export async function completeGmailConnection(code: string, state: string) {
  const oauthState = verifyOAuthState(state);
  const tokens = await exchangeAuthorizationCode(code);

  if (!tokens.access_token) {
    throw new ExternalApiError("Google did not return a Gmail access token", 502);
  }

  const profile = await gmailApiRequest<GmailProfile>("/profile", tokens.access_token);
  const gmailEmail = profile.emailAddress?.trim().toLowerCase();

  if (!gmailEmail) {
    throw new ExternalApiError("Google did not return the Gmail account address", 502);
  }

  try {
    const [existing] = await db
      .select()
      .from(gmailConnectionsTable)
      .where(and(and(eq(gmailConnectionsTable.userId, oauthState.sub), eq(gmailConnectionsTable.provider, "gmail")), eq(gmailConnectionsTable.gmailEmail, gmailEmail)))
      .limit(1);
    const sameMailbox = existing?.gmailEmail.toLowerCase() === gmailEmail;
    const encryptedRefreshToken = tokens.refresh_token
      ? encryptGmailToken(tokens.refresh_token)
      : sameMailbox
        ? existing?.encryptedRefreshToken ?? null
        : null;

    const values = {
      provider: "gmail",
      externalAccountId: gmailEmail,
      emailAddress: gmailEmail,
      displayName: profile.emailAddress ?? gmailEmail,
      scopes: tokens.scope ?? GMAIL_SCOPE,
      syncStatus: "connected",
      gmailEmail,
      encryptedAccessToken: encryptGmailToken(tokens.access_token),
      encryptedRefreshToken,
      tokenExpiry: tokenExpiry(tokens.expires_in),
      scope: tokens.scope ?? GMAIL_SCOPE,
      tokenType: tokens.token_type ?? "Bearer",
      lastHistoryId: sameMailbox ? existing?.lastHistoryId ?? null : null,
      lastSyncedAt: sameMailbox ? existing?.lastSyncedAt ?? null : null,
      updatedAt: new Date(),
    };

    if (existing) {
      await db
        .update(gmailConnectionsTable)
        .set(values)
        .where(eq(gmailConnectionsTable.id, existing.id));
    } else {
      await db.insert(gmailConnectionsTable).values({
        userId: oauthState.sub,
        ...values,
      });
    }

    const savedConnection = await getConnection(oauthState.sub);
    if (!savedConnection) {
      throw Object.assign(new Error("Gmail connection could not be saved"), { statusCode: 500 });
    }

    // The mailbox that was just connected is not necessarily the user's oldest connection.
    const connectedAccount =
      savedConnection.gmailEmail === gmailEmail
        ? savedConnection
        : (
            await db
              .select()
              .from(gmailConnectionsTable)
              .where(and(and(eq(gmailConnectionsTable.userId, oauthState.sub), eq(gmailConnectionsTable.provider, "gmail")), eq(gmailConnectionsTable.gmailEmail, gmailEmail)))
              .limit(1)
          )[0];

    if (!connectedAccount) throw new Error("Connected Gmail account could not be loaded");
    // Import in the background so a large mailbox does not hold up the OAuth redirect.
    void syncGmail(oauthState.sub, connectedAccount.id).catch((error: Error & { statusCode?: number }) => {
      if (error.statusCode !== 409) logger.warn({ errorName: error.name }, "Initial Gmail sync failed");
    });

    // The OAuth tokens are already stored, so a Pub/Sub/watch failure must not be reported as "connection failed".
    // tryStartGmailWatch() logs the failure and returns false instead of throwing.
    const watchStarted = await tryStartGmailWatch(connectedAccount, startGmailWatch, (fields, message) => logger.warn(fields, message));

    return {
      userId: oauthState.sub,
      gmailEmail,
      hasRefreshToken: Boolean(encryptedRefreshToken),
      watchStarted,
    };
  } catch (error) {
    if (databaseSchemaMissing(error)) {
      throw migrationRequiredError();
    }
    throw error;
  }
}

export async function disconnectGmail(userId: string, accountId?: string): Promise<void> {
  try {
    if (accountId) {
      await db
        .delete(gmailConnectionsTable)
        .where(
          and(
            and(eq(gmailConnectionsTable.userId, userId), eq(gmailConnectionsTable.provider, "gmail")),
            eq(gmailConnectionsTable.id, accountId),
          ),
        );
      return;
    }

    const connections = await db
      .select({ id: gmailConnectionsTable.id })
      .from(gmailConnectionsTable)
      .where(and(eq(gmailConnectionsTable.userId, userId), eq(gmailConnectionsTable.provider, "gmail")));

    if (connections.length === 0) {
      return;
    }

    if (connections.length > 1) {
      throw Object.assign(
        new Error("Specify accountId when multiple Gmail accounts are connected"),
        { statusCode: 409 },
      );
    }

    await db
      .delete(gmailConnectionsTable)
      .where(
        and(
          and(eq(gmailConnectionsTable.userId, userId), eq(gmailConnectionsTable.provider, "gmail")),
          eq(gmailConnectionsTable.id, connections[0]!.id),
        ),
      );
  } catch (error) {
    if (databaseSchemaMissing(error)) {
      throw migrationRequiredError();
    }
    throw error;
  }
}

function decodeMimeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_match, charset, encoding, data) => {
    try {
      let bytes: Buffer;
      if (String(encoding).toUpperCase() === "B") {
        bytes = Buffer.from(String(data), "base64");
      } else {
        const quoted = String(data)
          .replace(/_/g, " ")
          .replace(/=([0-9A-F]{2})/gi, (_hexMatch, hex) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          );
        bytes = Buffer.from(quoted, "binary");
      }

      const normalizedCharset = String(charset).toLowerCase();
      if (normalizedCharset === "utf-8" || normalizedCharset === "utf8") {
        return bytes.toString("utf8");
      }
      if (normalizedCharset === "iso-8859-1" || normalizedCharset === "latin1") {
        return bytes.toString("latin1");
      }
      return bytes.toString("utf8");
    } catch {
      return _match;
    }
  });
}

function splitAddressHeader(value: string): string[] {
  const entries: string[] = [];
  let current = "";
  let quoted = false;
  let angleDepth = 0;

  for (const character of value) {
    if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === "<") {
      angleDepth += 1;
    } else if (!quoted && character === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
    }

    if (character === "," && !quoted && angleDepth === 0) {
      if (current.trim()) entries.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }

  if (current.trim()) entries.push(current.trim());
  return entries;
}

function parseAddressList(value: string | undefined): EmailAddress[] {
  if (!value) return [];

  const seen = new Set<string>();
  const addresses: EmailAddress[] = [];

  for (const rawEntry of splitAddressHeader(decodeMimeWords(value))) {
    const angleMatch = rawEntry.match(/^(.*)<([^<>]+)>\s*$/);
    const emailCandidate = (angleMatch?.[2] ?? rawEntry).trim().replace(/^mailto:/i, "");
    const emailMatch = emailCandidate.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+/i);

    if (!emailMatch) continue;

    const email = emailMatch[0].toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);

    const rawName = angleMatch?.[1]?.trim().replace(/^"|"$/g, "");
    addresses.push({
      email,
      name: rawName ? decodeMimeWords(rawName) : null,
    });
  }

  return addresses;
}

function getHeader(headers: GmailHeader[] | undefined, name: string): string | undefined {
  return headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())?.value;
}

function decodeBase64Url(value: string): string {
  try {
    return Buffer.from(value, "base64url").toString("utf8");
  } catch {
    return "";
  }
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_match, decimal) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function htmlToText(value: string): string {
  return decodeHtmlEntities(
    value
      .replace(/<\s*(script|style|head|iframe|object|svg)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
      .replace(/<\s*br\s*\/?\s*>/gi, "\n")
      .replace(/<\s*\/\s*(p|div|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\r/g, "")
    .replace(/[\t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[\t ]{2,}/g, " ")
    .trim();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function collectBodies(part: GmailMessagePart | undefined, bodies: { plain: string[]; html: string[] }) {
  if (!part) return;

  const disposition = getHeader(part.headers, "Content-Disposition")?.toLowerCase() ?? "";
  const isAttachment = Boolean(part.filename?.trim()) || disposition.includes("attachment");
  const data = part.body?.data ? decodeBase64Url(part.body.data) : "";
  const mimeType = part.mimeType?.toLowerCase() ?? "";

  if (!isAttachment && data) {
    if (mimeType === "text/plain") bodies.plain.push(data);
    if (mimeType === "text/html") bodies.html.push(data);
  }

  for (const child of part.parts ?? []) {
    collectBodies(child, bodies);
  }
}

function collectAttachmentParts(
  part: GmailMessagePart | undefined,
  attachments: GmailAttachmentPartDescriptor[],
): void {
  if (!part) return;

  const disposition = getHeader(part.headers, "Content-Disposition")?.toLowerCase() ?? "";
  const filename = decodeMimeWords(part.filename?.trim() || "");
  const isAttachment =
    Boolean(filename) ||
    disposition.includes("attachment") ||
    (disposition.includes("inline") && Boolean(part.body?.attachmentId));

  if (isAttachment && (part.body?.attachmentId || part.body?.data)) {
    attachments.push({
      filename: filename || `gmail-attachment-${attachments.length + 1}`,
      mimeType: part.mimeType || "application/octet-stream",
      size: Math.max(0, part.body?.size ?? 0),
      attachmentId: part.body?.attachmentId ?? null,
      inlineData: part.body?.data ?? null,
    });
  }

  for (const child of part.parts ?? []) {
    collectAttachmentParts(child, attachments);
  }
}

function parseMessageDate(message: GmailMessage, dateHeader: string | undefined): Date {
  const internalDate = Number(message.internalDate);
  if (Number.isFinite(internalDate) && internalDate > 0) {
    return new Date(internalDate);
  }

  if (dateHeader) {
    const parsed = new Date(dateHeader);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  return new Date();
}

function parseGmailMessage(message: GmailMessage, gmailEmail: string): ParsedGmailMessage {
  if (!message.id) {
    throw new ExternalApiError("Gmail returned a message without an id", 502);
  }

  const headers = message.payload?.headers;
  const from = parseAddressList(getHeader(headers, "From"))[0] ?? {
    email: "unknown@unknown.invalid",
    name: null,
  };
  const bodies = { plain: [] as string[], html: [] as string[] };
  const attachmentParts: GmailAttachmentPartDescriptor[] = [];
  collectBodies(message.payload, bodies);
  collectAttachmentParts(message.payload, attachmentParts);

  const plainBody = bodies.plain.join("\n\n").trim();
  const htmlBodyText = htmlToText(bodies.html.join("\n"));
  const bodyText = plainBody || htmlBodyText || message.snippet?.trim() || "";
  const subject = decodeMimeWords(getHeader(headers, "Subject")?.trim() || "(No subject)");
  const sentAt = parseMessageDate(message, getHeader(headers, "Date"));
  const labelIds = message.labelIds ?? [];
  const messageId = getHeader(headers, "Message-ID")?.trim() || null;
  const inReplyTo = getHeader(headers, "In-Reply-To")?.trim() || null;
  const rawReferences = getHeader(headers, "References") ?? "";
  const references = rawReferences.match(/<[^>]+>/g) ?? rawReferences.split(/\s+/).filter(Boolean);
  const authenticationResults = getHeader(headers, "Authentication-Results") ?? null;
  const returnPath = getHeader(headers, "Return-Path") ?? null;
  const replyTo = getHeader(headers, "Reply-To") ?? null;

  const toAddresses = parseAddressList(getHeader(headers, "To"));
  if (toAddresses.length === 0) {
    toAddresses.push({ email: gmailEmail, name: null });
  }

  return {
    gmailMessageId: message.id,
    gmailThreadId: message.threadId ?? null,
    gmailHistoryId: message.historyId ?? null,
    messageId,
    inReplyTo,
    references,
    subject,
    fromEmail: from.email,
    fromName: from.name ?? null,
    toAddresses,
    ccAddresses: parseAddressList(getHeader(headers, "Cc")),
    bccAddresses: parseAddressList(getHeader(headers, "Bcc")),
    bodyText,
    bodyHtml: `<p>${escapeHtml(bodyText).replace(/\n/g, "<br/>")}</p>`,
    labels: labelIds,
    isRead: !labelIds.includes("UNREAD"),
    isStarred: labelIds.includes("STARRED"),
    attachmentParts,
    authenticationResults,
    returnPath,
    replyTo,
    sentAt,
  };
}

async function importInitialMailbox(userId: string, connection: GmailConnection) {
  // Capture history before paging so changes during the import can be replayed.
  const profile = await requestWithConnection<GmailProfile>(connection, "/profile");
  const pageSize = getPositiveInteger("GMAIL_INITIAL_SYNC_PAGE_SIZE", 20, 500);
  let current = profile.connection;
  let pageToken: string | undefined;
  let imported = 0;
  let checked = 0;
  do {
    const params = new URLSearchParams({ maxResults: String(pageSize) });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await requestWithConnection<GmailMessageListResponse>(current, "/messages", params);
    const ids = (page.data.messages ?? []).flatMap(message => message.id ? [message.id] : []);
    const details = await fetchMessageDetails(page.connection, ids);
    const batch = await importMessages(userId, current.gmailEmail, details.messages, details.connection);
    current = batch.connection;
    imported += batch.imported;
    checked += ids.length;
    pageToken = page.data.nextPageToken;
  } while (pageToken);
  return { imported, checked, connection: current, historyId: profile.data.historyId ?? null, fullSync: true };
}

async function importMailboxChanges(userId: string, connection: GmailConnection) {
  if (!connection.lastHistoryId) return importInitialMailbox(userId, connection);

  const ids = new Set<string>();
  let pageToken: string | undefined;
  let currentConnection = connection;
  let latestHistoryId: string | null = null;

  try {
    do {
      const params = new URLSearchParams({
        startHistoryId: connection.lastHistoryId,
        maxResults: "500",
      });
      if (pageToken) params.set("pageToken", pageToken);

      const response = await requestWithConnection<GmailHistoryListResponse>(
        currentConnection,
        "/history",
        params,
      );
      currentConnection = response.connection;
      latestHistoryId = response.data.historyId ?? latestHistoryId;

      for (const history of response.data.history ?? []) {
      const historyRecord = history as typeof history & {
        labelsAdded?: Array<{
          message?: { id?: string | null } | null;
        }>;
        labelsRemoved?: Array<{
          message?: { id?: string | null } | null;
        }>;
      };

      for (const added of history.messagesAdded ?? []) {
        if (added.message?.id) {
          ids.add(added.message.id);
        }
      }

      for (const changed of historyRecord.labelsAdded ?? []) {
        if (changed.message?.id) {
          ids.add(changed.message.id);
        }
      }

      for (const changed of historyRecord.labelsRemoved ?? []) {
        if (changed.message?.id) {
          ids.add(changed.message.id);
        }
      }
    }

      pageToken = response.data.nextPageToken;
    } while (pageToken);

  } catch (error) {
    if (error instanceof ExternalApiError && error.upstreamStatus === 404) {
      return importInitialMailbox(userId, currentConnection);
    }
    throw error;
  }
  const details = await fetchMessageDetails(currentConnection, Array.from(ids));
  const batch = await importMessages(userId, currentConnection.gmailEmail, details.messages, details.connection);
  return { ...batch, checked: ids.size, historyId: latestHistoryId ?? connection.lastHistoryId, fullSync: false };
}

async function fetchMessageDetails(
  connection: GmailConnection,
  ids: string[],
): Promise<{ messages: GmailMessage[]; connection: GmailConnection }> {
  let currentConnection = connection;
  const messages: GmailMessage[] = [];

  for (const id of ids) {
    try {
      const result = await requestWithConnection<GmailMessage>(
        currentConnection,
        `/messages/${encodeURIComponent(id)}`,
        new URLSearchParams({ format: "full" }),
      );
      currentConnection = result.connection;
      messages.push(result.data);
    } catch (error) {
      if (!(error instanceof ExternalApiError && error.upstreamStatus === 404)) throw error;
    }
  }

  return { messages, connection: currentConnection };
}

async function getRecentThreadCandidates(userId: string, accountId: string): Promise<ThreadCandidate[]> {
  const rows = await db
    .select({
      id: emailsTable.id,
      subject: emailsTable.subject,
      threadId: emailsTable.threadId,
      replyToId: emailsTable.replyToId,
      fromEmail: emailsTable.fromEmail,
      toAddresses: emailsTable.toAddresses,
      isDraft: emailsTable.isDraft,
      createdAt: emailsTable.createdAt,
    })
    .from(emailsTable)
    .where(and(eq(emailsTable.userId, userId), eq(emailsTable.accountId, accountId)))
    .orderBy(desc(emailsTable.createdAt))
    .limit(200);

  return rows;
}

async function findLatestGmailThreadMessage(userId: string, accountId: string, gmailThreadId: string) {
  const [row] = await db
    .select({
      id: emailsTable.id,
      threadId: emailsTable.threadId,
    })
    .from(emailsTable)
    .where(
      and(
        eq(emailsTable.userId, userId),
        eq(emailsTable.accountId, accountId),
        eq(emailsTable.gmailThreadId, gmailThreadId),
      ),
    )
    .orderBy(desc(emailsTable.createdAt))
    .limit(1);

  return row ?? null;
}

async function storeGmailAttachments(
  userId: string,
  message: ParsedGmailMessage,
  connection: GmailConnection,
): Promise<{ attachments: EmailAttachment[]; connection: GmailConnection }> {
  let currentConnection = connection;
  const attachments: EmailAttachment[] = [];
  const seen = new Set<string>();
  let totalSize = 0;

  try {
    for (const part of message.attachmentParts) {
      const dedupeKey = [part.attachmentId ?? "inline", part.filename, part.size].join(":");
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      if (part.size > MAX_ATTACHMENT_SIZE) {
        logger.warn(
          { attachmentSize: part.size },
          "A Gmail attachment exceeded Zephyx Mail's 25 MB attachment limit and was skipped",
        );
        continue;
      }

      let encoded = part.inlineData;

      if (!encoded && part.attachmentId) {
        const response = await requestWithConnection<GmailAttachmentResponse>(
          currentConnection,
          `/messages/${encodeURIComponent(message.gmailMessageId)}/attachments/${encodeURIComponent(part.attachmentId)}`,
        );
        currentConnection = response.connection;
        encoded = response.data.data ?? null;
      }

      if (!encoded) continue;

      const contents = Buffer.from(encoded, "base64url");
      if (contents.length === 0) continue;

      if (contents.length > MAX_ATTACHMENT_SIZE) {
        logger.warn(
          { attachmentSize: contents.length },
          "A Gmail attachment exceeded Zephyx Mail's 25 MB attachment limit and was skipped",
        );
        continue;
      }

      if (totalSize + contents.length > MAX_TOTAL_ATTACHMENT_SIZE) {
        logger.warn(
          { totalSize: totalSize + contents.length },
          "A Gmail message exceeded Zephyx Mail's 50 MB combined attachment limit; remaining attachments were skipped",
        );
        break;
      }

      attachments.push(
        await createPersistentAttachment({
          ownerUserId: userId,
          organizationId: "personal",
          filename: part.filename,
          mimeType: part.mimeType,
          contents,
        }),
      );
      totalSize += contents.length;
    }

    return { attachments, connection: currentConnection };
  } catch (error) {
    await cleanupAttachmentCandidates(attachments);
    throw error;
  }
}

async function importMessages(
  userId: string,
  gmailEmail: string,
  messages: GmailMessage[],
  connection: GmailConnection,
): Promise<{ imported: number; connection: GmailConnection }> {
  const parsed = messages
    .map((message) => parseGmailMessage(message, gmailEmail))
    .sort((first, second) => first.sentAt.getTime() - second.sentAt.getTime());
  const candidates = await getRecentThreadCandidates(userId, connection.id);
  let imported = 0;
  let currentConnection = connection;

  for (const message of parsed) {
    const storedAttachments = await storeGmailAttachments(
      userId,
      message,
      currentConnection,
    );
    currentConnection = storedAttachments.connection;
    let threadId = message.gmailThreadId ? `gmail:${connection.id}:${message.gmailThreadId}` : null;
    let replyToId: string | null = null;

    if (message.gmailThreadId) {
      const existingThreadMessage = await findLatestGmailThreadMessage(
        userId,
        connection.id,
        message.gmailThreadId,
      );
      if (existingThreadMessage) {
        threadId = existingThreadMessage.threadId ?? existingThreadMessage.id;
        replyToId = existingThreadMessage.id;
      }
    }

    if (!replyToId) {
      const subjectParent = findSubjectThreadParent(candidates, {
        subject: message.subject,
        before: message.sentAt,
        participantEmails: [
          message.fromEmail,
          ...message.toAddresses.map((address) => address.email),
          ...message.ccAddresses.map((address) => address.email),
        ],
      });

      if (subjectParent) {
        threadId = subjectParent.threadId ?? subjectParent.id;
        replyToId = subjectParent.id;
      }
    }

    const [inserted] = await db
      .insert(emailsTable)
      .values({
        userId,
        accountId: currentConnection.id,
        subject: message.subject,
        fromEmail: message.fromEmail,
        fromName: message.fromName,
        toAddresses: message.toAddresses,
        ccAddresses: message.ccAddresses,
        bccAddresses: message.bccAddresses,
        bodyHtml: message.bodyHtml,
        bodyText: message.bodyText,
        folder: folderFromGmailLabels(message.labels),
        isRead: message.isRead,
        isStarred: message.isStarred,
        isDraft: message.labels.includes("DRAFT"),
        attachments: storedAttachments.attachments,
        threadId,
        replyToId,
        messageId: message.messageId,
        inReplyTo: message.inReplyTo,
        references: message.references,
        status: message.labels.includes("DRAFT") ? "draft" : "sent",
        labels: message.labels,
        gmailMessageId: message.gmailMessageId,
        gmailThreadId: message.gmailThreadId,
        gmailHistoryId: message.gmailHistoryId,
        sentAt: message.sentAt,
        createdAt: message.sentAt,
      })
      .onConflictDoNothing({
        target: [emailsTable.userId, emailsTable.accountId, emailsTable.gmailMessageId],
      })
      .returning();

    if (inserted) {
      imported += 1;
      if (connection.lastSyncedAt && inserted.createdAt >= connection.lastSyncedAt) await notifyIncoming(inserted, gmailEmail);
      await persistThreatAnalysis(userId, inserted.id, {
        fromEmail: message.fromEmail,
        fromName: message.fromName,
        subject: message.subject,
        bodyText: message.bodyText,
        authenticationResults: message.authenticationResults,
        returnPath: message.returnPath,
        replyTo: message.replyTo,
        accountId: currentConnection.id,
        hasAttachments: storedAttachments.attachments.length > 0,
      });
      await reconcileFollowUpsForIncomingReply(userId, inserted.id);
      void autoCategorizeIncomingEmail(userId, inserted.id).catch(() => undefined);
      candidates.unshift({
        id: inserted.id,
        subject: inserted.subject,
        threadId: inserted.threadId,
        replyToId: inserted.replyToId,
        fromEmail: inserted.fromEmail,
        toAddresses: inserted.toAddresses,
        isDraft: inserted.isDraft,
        createdAt: inserted.createdAt,
      });
    } else {
        // Message already exists: refresh Gmail-owned mutable state.
        await db
          .update(emailsTable)
          .set({
            folder: folderFromGmailLabels(message.labels),
            labels: message.labels,
            isRead: message.isRead,
            isStarred: message.isStarred,
            isDraft: message.labels.includes("DRAFT"),
            status: message.labels.includes("DRAFT") ? "draft" : "sent",
            messageId: message.messageId,
            inReplyTo: message.inReplyTo,
            references: message.references,
          })
          .where(
            and(
              eq(emailsTable.userId, userId),
              eq(emailsTable.accountId, connection.id),
              eq(emailsTable.gmailMessageId, message.gmailMessageId),
            ),
          );

        await cleanupAttachmentCandidates(storedAttachments.attachments);
      }
  }

  return { imported, connection: currentConnection };
}

export async function syncGmail(userId: string, accountId?: string) {
  const connection = await getConnection(userId, accountId).catch(error => {
    if (databaseSchemaMissing(error)) throw migrationRequiredError();
    throw error;
  });
  if (!connection) {
    throw Object.assign(new Error("Connect a Gmail account before syncing"), { statusCode: 400 });
  }
  if (!gmailSyncLock.acquire(userId, connection.id)) {
    throw Object.assign(new Error("A Gmail sync is already running"), { statusCode: 409 });
  }

  try {
    const result = await importMailboxChanges(userId, connection);
    const syncedAt = new Date();

    await db
      .update(gmailConnectionsTable)
      .set({
        lastHistoryId: result.historyId,
        lastSyncedAt: syncedAt,
        updatedAt: syncedAt,
      })
      .where(eq(gmailConnectionsTable.id, connection.id));

    return {
      imported: result.imported,
      checked: result.checked,
      fullSync: result.fullSync,
      email: connection.gmailEmail,
      lastSyncedAt: syncedAt.toISOString(),
    };
  } catch (error) {
    logger.warn(
      {
        userIdHash: createHash("sha256").update(userId).digest("hex").slice(0, 12),
        accountId: accountId ? createHash("sha256").update(accountId).digest("hex").slice(0, 12) : undefined,
        errorName: error instanceof Error ? error.name : "unknown",
      },
      "Gmail sync failed",
    );
    throw error;
  } finally {
    gmailSyncLock.release(userId, connection.id);
  }
}

// NOVAMAIL_GMAIL_PUBSUB_SYNC_START
export async function syncGmailFromPushNotification(
  emailAddress: string,
) {
  const normalizedEmail = emailAddress.trim().toLowerCase();

  if (!normalizedEmail) {
    return {
      matched: false,
      imported: 0,
    };
  }

    const [connection] = await db
    .select({
      userId: gmailConnectionsTable.userId,
      accountId: gmailConnectionsTable.id,
    })
    .from(gmailConnectionsTable)
    .where(and(eq(gmailConnectionsTable.gmailEmail, normalizedEmail), eq(gmailConnectionsTable.provider, "gmail")))
    .limit(1);

  if (!connection) {
    return {
      matched: false,
      imported: 0,
    };
  }

  try {
    const result = await syncGmail(connection.userId, connection.accountId);

    return {
      matched: true,
      imported: result.imported,
    };
  } catch (error) {
    const candidate = error as Error & { statusCode?: number };

    // توجد مزامنة أخرى تعمل بالفعل؛ نقرّ إشعار Pub/Sub دون تكرارها.
    if (candidate.statusCode === 409) {
      return {
        matched: true,
        imported: 0,
      };
    }

    throw error;
  }
}
// NOVAMAIL_GMAIL_PUBSUB_SYNC_END


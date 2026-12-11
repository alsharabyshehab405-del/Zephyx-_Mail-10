import { itemKey } from "./outlook-edit.js";
import { sendLargeOutlook } from "./outlook-large-send.js";
import { buildOutboundMime } from "../../lib/outbound-mime.js";
import { fetchWithTimeout } from "../../lib/http-timeout.js";
import type { OutboundMessage } from "../../lib/mailer.js";
import { notifyIncoming } from "../notifications/incoming.js";
import { createHash } from "node:crypto";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import {
  db,
  gmailConnectionsTable as accounts,
  foldersTable,
  emailsTable,
  type GmailConnection,
} from "@workspace/db";
import {
  graphRequest,
  isOutlookConfigured,
  oauthError,
  outlookConfig,
  SCOPES,
  ORGANIZER_SCOPES,
  seal,
  tokenRequest,
  unseal,
} from "./outlook.oauth.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const owned = (userId: string, accountId?: string) =>
  and(
    eq(accounts.userId, userId),
    eq(accounts.provider, "outlook"),
    accountId ? eq(accounts.id, accountId) : undefined,
  );
export async function outlookStatus(userId: string) {
  const rows = await db
    .select({
      id: accounts.id,
      email: accounts.emailAddress,
      name: accounts.displayName,
      syncStatus: accounts.syncStatus,
      lastSyncedAt: accounts.lastSyncedAt,
    })
    .from(accounts)
    .where(owned(userId));
  return { configured: isOutlookConfigured(), accounts: rows };
}
export async function completeOutlookConnection(userId: string, code: string, verifier: string, organizer = false) {
  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    ...(organizer && { scope: ORGANIZER_SCOPES }),
    redirect_uri: outlookConfig().redirectUri,
  });
  const profile = await graphRequest<{
    id: string;
    mail?: string;
    userPrincipalName?: string;
    displayName?: string;
  }>("me?$select=id,mail,userPrincipalName,displayName", tokens.access_token);
  const email = (profile.mail || profile.userPrincipalName || "").trim().toLowerCase();
  if (!profile.id || !email.includes("@") || email.length > 255 || !tokens.refresh_token)
    throw oauthError("Microsoft did not return a mailbox and offline access", 502);
  const values = {
    outlookSyncDueAt: new Date(),
    emailAddress: email,
    gmailEmail: email,
    displayName: profile.displayName?.slice(0, 255) ?? email,
    encryptedAccessToken: seal(tokens.access_token),
    encryptedRefreshToken: seal(tokens.refresh_token),
    tokenExpiry: new Date(Date.now() + tokens.expires_in * 1000),
    scope: tokens.scope ?? SCOPES,
    scopes: tokens.scope ?? SCOPES,
    tokenType: "Bearer",
    syncStatus: "connected",
    updatedAt: new Date(),
  };
  // Match the encoding in the Outlook connection migration. Hex fields cannot contain ":".
  const externalAccountId = [
    "outlook:v1",
    Buffer.from(userId, "utf8").toString("hex"),
    Buffer.from(profile.id, "utf8").toString("hex"),
  ].join(":");
  await db.transaction(async (tx) => {
    // Older deployments may have written a raw Graph ID during rollout.
    // Preserve that owner's local account ID and all imported message references.
    await tx.update(accounts)
      .set({ externalAccountId })
      .where(and(owned(userId), eq(accounts.externalAccountId, profile.id)));
    const saved = await tx.insert(accounts)
      .values({ userId, provider: "outlook", externalAccountId, ...values })
      .onConflictDoUpdate({
        target: [accounts.provider, accounts.externalAccountId],
        set: values,
        setWhere: eq(accounts.userId, userId),
      })
      .returning({ id: accounts.id });
    if (!saved.length) throw oauthError("This Microsoft mailbox is linked to another user", 409);
  });
}
async function freshToken(tx: Tx, account: GmailConnection, force = false) {
  if (!force && account.tokenExpiry && account.tokenExpiry.getTime() > Date.now() + 60_000)
    return unseal(account.encryptedAccessToken);
  if (!account.encryptedRefreshToken) throw oauthError("Reconnect Microsoft account", 401);
  const tokens = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: unseal(account.encryptedRefreshToken),
  });
  await tx
    .update(accounts)
    .set({
      encryptedAccessToken: seal(tokens.access_token),
      encryptedRefreshToken: tokens.refresh_token
        ? seal(tokens.refresh_token)
        : account.encryptedRefreshToken,
      tokenExpiry: new Date(Date.now() + tokens.expires_in * 1000),
      syncStatus: "connected",
      updatedAt: new Date(),
    })
    .where(owned(account.userId, account.id));
  return tokens.access_token;
}
export async function mailboxToken(userId: string, accountId: string) {
  if (!accountId) throw oauthError("Select an Outlook account", 400);
  return db.transaction(async tx => {
    const [account] = await tx.select().from(accounts).where(owned(userId, accountId)).for("update");
    if (!account || account.syncStatus !== "connected") throw oauthError("Reconnect Outlook", 409);
    return freshToken(tx, account);
  });
}

export async function moveOutlookToFolder(userId: string, accountId: string, messageId: string, folderId: string) {
  const token = await mailboxToken(userId, accountId);
  const folder = await graphRequest<{ displayName: string; id: string }>("me/mailFolders/" + itemKey(folderId) + "?$select=id,displayName", token);
  const localFolderId = "outlook-folder-" + createHash("sha256").update(JSON.stringify([userId,accountId,folder.id])).digest("hex");
  await db.transaction(async tx => {
    await tx.select({ id: accounts.id }).from(accounts).where(owned(userId, accountId)).for("update");
    const where = and(eq(emailsTable.userId,userId),eq(emailsTable.accountId,accountId),eq(emailsTable.outlookMessageId,messageId));
    const [copy] = await tx.select({ id: emailsTable.id }).from(emailsTable).where(where).for("update");
    const path = "me/messages/" + itemKey(messageId);
    const current = await graphRequest<{ parentFolderId: string }>(path + "?$select=parentFolderId", token);
    const moved = current.parentFolderId === folder.id ? { id: messageId } :
      await graphRequest<{ id: string }>(path + "/move", token, { method:"POST",body:{ destinationId:folder.id } });
    if (copy) {
      await tx.insert(foldersTable).values({id:localFolderId,userId,name:folder.displayName.slice(0,100)}).onConflictDoNothing();
      await tx.update(emailsTable).set({folder:"archive",customFolderId:localFolderId,outlookMessageId:moved.id}).where(where);
    }
  });
}

export async function outlookMessageAccess(userId: string, emailId: string) {
  return db.transaction(async tx => {
    const [copy] = await tx.select({
      accountId: emailsTable.accountId, messageId: emailsTable.outlookMessageId,
    }).from(emailsTable).where(and(eq(emailsTable.userId, userId), eq(emailsTable.id, emailId)));
    if (!copy?.messageId || !copy.accountId) throw oauthError("Outlook message unavailable", 404);
    const [account] = await tx.select().from(accounts).where(owned(userId, copy.accountId)).for("update");
    if (!account || account.syncStatus !== "connected") throw oauthError("Reconnect Outlook", 409);
    return { token: await freshToken(tx, account), messageId: copy.messageId };
  });
}

export async function sendFromOutlook(userId: string, accountId: string, message: OutboundMessage, signal?: AbortSignal) {
  if (!accountId) throw oauthError("Select an Outlook account", 400);
  async function credentials(force = false) {
    return db.transaction(async tx => {
      const [account] = await tx.select().from(accounts).where(owned(userId, accountId)).limit(1).for("update");
      if (!account || !account.encryptedAccessToken || account.syncStatus === "revoked") {
        throw oauthError("Reconnect the selected Outlook account", 409);
      }
      if (!hasOutlookSendScope(account.scope)) {
        throw oauthError("Reconnect Outlook and allow Mail.Send", 403);
      }
      return { from: account.emailAddress, token: await freshToken(tx, account, force) };
    });
  }

  const { from, token } = await credentials();
  if (message.attachments?.some(file => file.content.length >= 3 * 1024 * 1024)) {
    return sendLargeOutlook(from, token, message, signal);
  }
  const raw = (await buildOutboundMime(from, message)).toString("base64");
  if (Buffer.byteLength(raw) >= 4 * 1024 * 1024) {
    if (message.attachments?.length) return sendLargeOutlook(from, token, message, signal);
    throw oauthError("This message exceeds the Outlook direct-send size limit. Reduce the attachments.", 413);
  }
  async function submit(accessToken: string) {
    signal?.throwIfAborted();
    try {
      return await fetchWithTimeout("https://graph.microsoft.com/v1.0/me/sendMail", {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "text/plain" },
        body: raw,
      }, { label: "Outlook send" });
    } catch (cause) {
      throw Object.assign(new Error("Check Outlook Sent Items before retrying", { cause }), { code: "DELIVERY_UNKNOWN" });
    }
  }
  let response = await submit(token);
  if (response.status === 401) response = await submit((await credentials(true)).token);
  if (response.status === 202) return;
  if (response.status >= 500 || response.status === 408 || response.ok) {
    throw Object.assign(new Error("Outlook delivery could not be confirmed"), { code: "DELIVERY_UNKNOWN" });
  }
  throw oauthError(response.status === 403 ? "Reconnect Outlook and allow Mail.Send" : `Outlook rejected the send request (HTTP ${response.status})`, response.status);
}

// Serialize provider edits with the delta worker by locking the same account.
export async function editOutlookCopy(
  userId: string, accountId: string | null, emailId: string,
  edit: { isRead: boolean } | { isStarred: boolean | undefined } |
    { folder: "inbox" | "archive" | "spam" | "trash" },
) {
  if (!accountId) throw oauthError("Outlook account missing", 409);
  const result = await db.transaction(async tx => {
    const [account] = await tx.select().from(accounts).where(owned(userId, accountId)).for("update");
    if (!account || account.syncStatus !== "connected") throw oauthError("Reconnect Outlook", 409);
    if (!(account.scope ?? "").split(/\s+/).some(s => s.split("/").pop()?.toLowerCase() === "mail.readwrite"))
      throw oauthError("Reconnect Outlook and allow Mail.ReadWrite", 403);
    const where = and(eq(emailsTable.userId, userId), eq(emailsTable.accountId, accountId), eq(emailsTable.id, emailId));
    const [copy] = await tx.select().from(emailsTable).where(where).for("update");
    if (!copy?.outlookMessageId) throw oauthError("Wait for Outlook inbox sync and retry", 409);
    const token = await freshToken(tx, account);
    const path = "me/messages/" + encodeURIComponent(copy.outlookMessageId);
    if ("folder" in edit) {
      const destinations = { inbox: "inbox", trash: "deleteditems", archive: "archive", spam: "junkemail" };
      if (copy.folder !== edit.folder) {
        let moved: { id: string };
        try {
          moved = await graphRequest<{ id: string }>(path + "/move", token, {
            method: "POST", body: { destinationId: destinations[edit.folder] },
          });
          if (!moved?.id) throw oauthError("Missing Outlook message ID", 502);
        } catch (error) {
          // Commit any rotated credentials, but do not change the local message.
          return { ok: false as const, error };
        }
        const [saved] = await tx.update(emailsTable).set({
          folder: edit.folder, customFolderId: null, outlookMessageId: moved.id,
        }).where(where).returning();
        return { ok: true as const, copy: saved! };
      }
      return { ok: true as const, copy };
    }
    const state = "isRead" in edit ? { isRead: edit.isRead } : { isStarred: edit.isStarred ?? !copy.isStarred };
    const body = "isRead" in edit ? { isRead: edit.isRead } :
      { flag: { flagStatus: state.isStarred ? "flagged" : "notFlagged" } };
    try {
      await graphRequest(path, token, { method: "PATCH", body });
    } catch (error) {
      // A provider failure must not roll back a successful token rotation.
      return { ok: false as const, error };
    }
    const [saved] = await tx.update(emailsTable).set(state).where(where).returning();
    return { ok: true as const, copy: saved! };
  });
  if (!result.ok) throw result.error;
  return result.copy;
}

export function hasOutlookSendScope(scope: string | null) {
  return (scope ?? "").split(/\s+/).some(value => /^(?:https:\/\/graph\.microsoft\.com\/)?Mail\.Send$/i.test(value));
}

type Recipient = { emailAddress?: { address?: string; name?: string } };
export type OutlookMessage = {
  id: string;
  subject?: string;
  from?: Recipient;
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  body?: { content?: string; contentType?: string };
  bodyPreview?: string;
  conversationId?: string;
  importance?: string;
  receivedDateTime?: string;
  internetMessageId?: string;
  isRead?: boolean;
  flag?: { flagStatus?: string };
  hasAttachments?: boolean;
};
const addresses = (rows: Recipient[] = []) =>
  rows
    .filter((r) => r.emailAddress?.address)
    .map((r) => ({
      email: r.emailAddress!.address!.slice(0, 255),
      name: r.emailAddress?.name ?? null,
    }));
export function importedMessage(userId: string, accountId: string, message: OutlookMessage) {
  if (!message.id) throw oauthError("Microsoft returned an invalid message", 502);
  const text =
    message.body?.contentType?.toLowerCase() === "text"
      ? (message.body.content ?? "")
      : (message.bodyPreview ?? "");
  const escaped = text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
  const received = new Date(message.receivedDateTime ?? "");
  return {
    id: `outlook-${createHash("sha256")
      .update(JSON.stringify([userId, accountId, message.id]))
      .digest("hex")}`,
    userId,
    accountId,
    outlookMessageId: message.id,
    subject: (message.subject ?? "(No subject)").slice(0, 998),
    fromEmail: (message.from?.emailAddress?.address ?? "unknown@unknown.invalid").slice(0, 255),
    fromName: message.from?.emailAddress?.name?.slice(0, 255) ?? null,
    toAddresses: addresses(message.toRecipients),
    ccAddresses: addresses(message.ccRecipients),
    bodyText: text,
    bodyHtml: `<p>${escaped.replace(/\n/g, "<br/>")}</p>`,
    folder: "inbox" as const,
    isRead: Boolean(message.isRead),
    isStarred: message.flag?.flagStatus === "flagged",
    status: "sent" as const,
    threadId: message.conversationId ?? null,
    messageId: message.internetMessageId ?? null,
    labels: [
      "Outlook · local copy",
      ...(message.importance === "high" ? ["IMPORTANT"] : []),
      ...(message.hasAttachments ? ["Attachments available in Outlook"] : []),
    ],
    sentAt: Number.isNaN(received.getTime()) ? new Date() : received,
    createdAt: Number.isNaN(received.getTime()) ? new Date() : received,
  };
}
const POLL_MS = 5_000;
const SYNC_RETRY_MS = 5 * 60_000;

type DeltaPage = {
  value: (OutlookMessage & { "@removed"?: unknown })[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
};

export async function syncOutlook(userId: string, accountId: string) {
  const result = await syncPage({ userId, accountId });
  if (!result) throw oauthError("Microsoft account not found", 404);
  return result;
}

// A transaction claims one page. Other replicas skip its locked account.
export async function syncDueOutlookPage() {
  return syncPage();
}

async function syncPage(manual?: { userId: string; accountId: string }) {
  const result = await db.transaction(async (tx) => {
    const selector = manual ? owned(manual.userId, manual.accountId) : and(
      eq(accounts.provider, "outlook"), eq(accounts.syncStatus, "connected"),
      or(isNull(accounts.outlookSyncDueAt), lte(accounts.outlookSyncDueAt, new Date())),
    );
    const [account] = await tx.select().from(accounts).where(selector)
      .orderBy(sql`${accounts.outlookSyncDueAt} asc nulls first`, accounts.id)
      .limit(1).for("update", manual ? {} : { skipLocked: true });
    if (!account) return null;
    if (account.syncStatus !== "connected") throw oauthError("Reconnect Microsoft account", 401);
    const userId = account.userId;
    const accountId = account.id;
    try {
      let token = await freshToken(tx, account);
      const params = new URLSearchParams({
        $top: "50",
        $orderby: "receivedDateTime desc",
        $select:
          "id,subject,from,toRecipients,ccRecipients,body,bodyPreview,receivedDateTime,internetMessageId,isRead,flag,hasAttachments,conversationId,importance",
      });
      const path = account.outlookSyncCursor ?? `me/mailFolders/inbox/messages/delta?${params}`;
      let page: DeltaPage;
      try {
        page = await graphRequest(path, token);
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 401) throw error;
        const [latest] = await tx.select().from(accounts).where(owned(userId, accountId));
        token = await freshToken(tx, latest!, true);
        page = await graphRequest(path, token);
      }
      if (!Array.isArray(page.value)) throw oauthError("Invalid Microsoft mailbox response", 502);
      const next = page["@odata.nextLink"];
      const cursor = next ?? page["@odata.deltaLink"];
      if (typeof cursor !== "string" || !cursor)
        throw oauthError("Missing Microsoft sync cursor", 502);
      const fresh: (typeof emailsTable.$inferSelect)[] = [];
      let imported = 0;
      for (const message of page.value) {
        if (message["@removed"]) continue;
        const values = importedMessage(userId, accountId, message);
        const inserted = await tx
          .insert(emailsTable)
          .values(values)
          .onConflictDoNothing({ target: emailsTable.id })
          .returning();
        if (!inserted.length) {
          await tx.update(emailsTable).set({
            outlookMessageId: message.id,
            ...(typeof message.isRead === "boolean" && { isRead: message.isRead }),
            ...(message.flag?.flagStatus && { isStarred: message.flag.flagStatus === "flagged" }),
          }).where(and(eq(emailsTable.id, values.id), eq(emailsTable.userId, userId), eq(emailsTable.accountId, accountId)));
        }
        if (inserted[0] && account.lastSyncedAt && inserted[0].createdAt >= account.lastSyncedAt) fresh.push(inserted[0]);
        imported += inserted.length;
      }
      await tx
        .update(accounts)
        .set({
          outlookSyncCursor: cursor,
          outlookSyncDueAt: new Date(Date.now() + (next ? 0 : POLL_MS)),
          lastSyncedAt: next ? account.lastSyncedAt : new Date(),
          updatedAt: new Date(),
        })
        .where(owned(userId, accountId));
      return { fresh, address: account.emailAddress, imported, checked: page.value.length };
    } catch (error) {
      const failure = error as { graphStatus?: number; retryMs?: number; statusCode?: number };
      await tx.update(accounts).set({
        outlookSyncDueAt: new Date(Date.now() + Math.max(SYNC_RETRY_MS, failure.retryMs ?? 0)),
        ...(failure.graphStatus === 410 ? { outlookSyncCursor: null, lastSyncedAt: null } : {}),
        ...(failure.statusCode === 401 ? { syncStatus: "revoked" } : {}),
        updatedAt: new Date(),
      }).where(owned(userId, accountId));
      return { error };
    }
  });
  if (!result) return null;
  if ("error" in result) throw result.error;
  for (const email of result.fresh) await notifyIncoming(email, result.address);
  return { imported: result.imported, checked: result.checked };
}
export async function disconnectOutlook(userId: string, accountId: string) {
  // Clearing credentials retains the account id and imported copies for account filtering.
  await db
    .update(accounts)
    .set({
      encryptedAccessToken: "",
      encryptedRefreshToken: null,
      tokenExpiry: null,
      syncStatus: "revoked",
      updatedAt: new Date(),
    })
    .where(owned(userId, accountId));
}

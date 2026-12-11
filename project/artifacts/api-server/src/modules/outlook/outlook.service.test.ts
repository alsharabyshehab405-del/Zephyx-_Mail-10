import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { readFile, readdir } from "node:fs/promises";
import { eq } from "drizzle-orm";
import * as schema from "@workspace/db/schema";
const fixture = await vi.hoisted(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@workspace/db/schema");
  const client = new PGlite({ extensions: { pg_trgm } });
  return { client, db: drizzle(client, { schema }) };
});
vi.mock("@workspace/db", async () => ({
  ...(await import("@workspace/db/schema")),
  db: fixture.db,
}));
import {
  completeOutlookConnection,
  disconnectOutlook,
  editOutlookCopy,
  importedMessage,
  outlookStatus,
  syncOutlook,
  syncDueOutlookPage,
} from "./outlook.service.js";
import { seal, unseal } from "./outlook.oauth.js";
const accounts = schema.gmailConnectionsTable;
beforeAll(async () => {
  const root = new URL("../../../prisma/migrations/", import.meta.url);
  for (const folder of (await readdir(root)).sort()) {
    if (folder === "migration_lock.toml") continue;
    await fixture.client.exec(await readFile(new URL(`${folder}/migration.sql`, root), "utf8"));
  }
}, 60_000);
beforeEach(async () => {
  vi.stubEnv("ENABLE_OUTLOOK", "true");
  vi.stubEnv("MICROSOFT_CLIENT_ID", "client");
  vi.stubEnv("MICROSOFT_CLIENT_SECRET", "secret");
  vi.stubEnv("MICROSOFT_TOKEN_ENCRYPTION_KEY", "ab".repeat(32));
  vi.stubEnv("MICROSOFT_REDIRECT_URI", "https://app.example/api/auth/microsoft/callback");
  vi.stubEnv("NOVAMAIL_WEB_URL", "https://app.example");
  await fixture.client.exec("TRUNCATE TABLE users CASCADE");
  await fixture.db.insert(schema.usersTable).values(
    ["alice", "bob"].map((id) => ({
      id,
      email: `${id}@example.com`,
      passwordHash: "test",
      firstName: id,
      lastName: "Test",
    })),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(async () => fixture.client.close());
async function account(provider = "outlook", expired = false) {
  const [row] = await fixture.db
    .insert(accounts)
    .values({
      id: "account-1",
      userId: "alice",
      provider,
      externalAccountId: "external-1",
      emailAddress: "alice@outlook.com",
      gmailEmail: "alice@outlook.com",
      encryptedAccessToken: seal("access-old"),
      encryptedRefreshToken: seal("refresh-old"),
      tokenExpiry: new Date(Date.now() + (expired ? -1000 : 3600000)),
    })
    .returning();
  return row!;
}
const deltaLink = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?token=delta";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
it("rejects cross-user and Gmail-account sync before making network requests", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await account("gmail");
  await expect(syncOutlook("alice", "account-1")).rejects.toMatchObject({ statusCode: 404 });
  await expect(syncOutlook("bob", "account-1")).rejects.toMatchObject({ statusCode: 404 });
  expect(fetch).not.toHaveBeenCalled();
});
it("imports safely, deduplicates, and preserves edits without using Gmail ids", async () => {
  await account();
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        json({
          "@odata.deltaLink": deltaLink,
          value: [
            {
              id: "m1",
              subject: "Hello",
              body: { contentType: "text", content: "<script>alert(1)</script>" },
              receivedDateTime: "2026-01-01T12:00:00Z",
              from: { emailAddress: { address: "sender@example.com" } },
            },
          ],
        }),
      ),
    ),
  );
  expect(await syncOutlook("alice", "account-1")).toMatchObject({ imported: 1 });
  const [mail] = await fixture.db.select().from(schema.emailsTable);
  expect(mail!.bodyHtml).not.toContain("<script>");
  expect(mail!.gmailMessageId).toBeNull();
  await fixture.db
    .update(schema.emailsTable)
    .set({ folder: "archive", isRead: true })
    .where(eq(schema.emailsTable.id, mail!.id));
  expect(await syncOutlook("alice", "account-1")).toMatchObject({ imported: 0 });
  const [again] = await fixture.db.select().from(schema.emailsTable);
  expect(again!.folder).toBe("archive");
  expect(again!.isRead).toBe(true);
});
it("persists rotated refresh tokens even if the mailbox API later fails", async () => {
  await account("outlook", true);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }),
    )
    .mockResolvedValueOnce(json({ error: "unavailable" }, 503));
  vi.stubGlobal("fetch", fetch);
  await expect(syncOutlook("alice", "account-1")).rejects.toMatchObject({ statusCode: 502 });
  const [saved] = await fixture.db.select().from(accounts);
  expect(unseal(saved!.encryptedRefreshToken!)).toBe("new-refresh");
});
it("marks revoked refresh grants as requiring reconnection", async () => {
  await account("outlook", true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "invalid_grant" }, 400)));
  await expect(syncOutlook("alice", "account-1")).rejects.toMatchObject({ statusCode: 401 });
  expect((await outlookStatus("alice")).accounts[0]!.syncStatus).toBe("revoked");
});
it("disconnect is owner-scoped and clears tokens without deleting local copies", async () => {
  await account();
  await disconnectOutlook("bob", "account-1");
  expect((await outlookStatus("alice")).accounts[0]!.syncStatus).toBe("connected");
  await disconnectOutlook("alice", "account-1");
  const [saved] = await fixture.db.select().from(accounts);
  expect(saved!.encryptedAccessToken).toBe("");
  expect(saved!.encryptedRefreshToken).toBeNull();
  expect(saved!.syncStatus).toBe("revoked");
});
it("isolates two authorized connections to one mailbox and preserves legacy imports", async () => {
  await account();
  const message = { id: "m1", subject: "Shared inbox" };
  const token = (access: string) => json({
    access_token: access, refresh_token: access + "-refresh", expires_in: 3600,
  });
  const profile = () => json({ id: "external-1", mail: "alice@outlook.com" });
  const fetch = vi.fn()
    .mockResolvedValueOnce(json({ value: [message], "@odata.deltaLink": deltaLink }))
    .mockResolvedValueOnce(token("bob-access")).mockResolvedValueOnce(profile())
    .mockResolvedValueOnce(token("alice-access")).mockResolvedValueOnce(profile())
    .mockResolvedValueOnce(json({ value: [message], "@odata.deltaLink": deltaLink }))
    .mockResolvedValueOnce(json({ value: [message], "@odata.deltaLink": deltaLink }));
  vi.stubGlobal("fetch", fetch);
  await syncOutlook("alice", "account-1");
  await completeOutlookConnection("bob", "bob-code", "bob-verifier");
  const [bob] = (await outlookStatus("bob")).accounts;
  expect(bob!.id).not.toBe("account-1");
  const [original] = await fixture.db.select().from(accounts).where(eq(accounts.id, "account-1"));
  expect(unseal(original!.encryptedAccessToken)).toBe("access-old");
  await completeOutlookConnection("alice", "alice-code", "alice-verifier");
  expect((await outlookStatus("alice")).accounts.map(a => a.id)).toEqual(["account-1"]);
  expect(await syncOutlook("alice", "account-1")).toMatchObject({ imported: 0 });
  await disconnectOutlook("alice", "account-1");
  expect((await outlookStatus("bob")).accounts[0]!.syncStatus).toBe("connected");
  await expect(syncOutlook("alice", bob!.id)).rejects.toMatchObject({ statusCode: 404 });
  expect(await syncOutlook("bob", bob!.id)).toMatchObject({ imported: 1 });
  const copies = await fixture.db.select().from(schema.emailsTable);
  expect(copies.map(m => m.userId).sort()).toEqual(["alice", "bob"]);
  const [saved] = await fixture.db.select().from(accounts).where(eq(accounts.id, bob!.id));
  expect(unseal(saved!.encryptedAccessToken)).toBe("bob-access");
});
it("saves a new connection encrypted and reconnects it without adding a duplicate", async () => {
  const fetch = vi
    .fn()
    .mockImplementation((url: string) =>
      Promise.resolve(
        String(url).includes("/token")
          ? json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 })
          : json({ id: "ms-id", mail: "Alice@Outlook.com", displayName: "Alice" }),
      ),
    );
  vi.stubGlobal("fetch", fetch);
  await completeOutlookConnection("alice", "code-1", "verifier");
  await completeOutlookConnection("alice", "code-2", "verifier");
  const rows = await fixture.db.select().from(accounts);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.provider).toBe("outlook");
  expect(rows[0]!.emailAddress).toBe("alice@outlook.com");
  expect(rows[0]!.encryptedAccessToken).not.toBe("new-access");
  expect(unseal(rows[0]!.encryptedRefreshToken!)).toBe("new-refresh");
});
it("keeps a connection usable after a temporary Microsoft token endpoint failure", async () => {
  await account("outlook", true);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(json({ error: "temporarily_unavailable" }, 503)),
  );
  await expect(syncOutlook("alice", "account-1")).rejects.toMatchObject({ statusCode: 502 });
  expect((await outlookStatus("alice")).accounts[0]!.syncStatus).toBe("connected");
});

it("continues past 1000 messages, resumes the saved cursor and skips a disconnected account", async () => {
  await account();
  const fetch = vi.fn(async (url: URL) => {
    const page = Number(url.searchParams.get("page") ?? 0);
    const value = Array.from({ length: page === 20 ? 1 : 50 }, (_, i) => ({ id: String(page * 50 + i) }));
    return json(page === 20 ? { value, "@odata.deltaLink": deltaLink } : {
      value, "@odata.nextLink": deltaLink + "&page=" + (page + 1),
    });
  });
  vi.stubGlobal("fetch", fetch);
  for (let page = 0; page <= 20; page++) {
    expect(await syncDueOutlookPage()).toMatchObject({ imported: page === 20 ? 1 : 50 });
  }
  expect(await syncDueOutlookPage()).toBeNull();
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => {
    expect(url.href).toBe(deltaLink);
    return json({ value: [{ id: "new" }], "@odata.deltaLink": deltaLink });
  }));
  expect(await syncOutlook("alice", "account-1")).toMatchObject({ imported: 1 });
  await disconnectOutlook("alice", "account-1");
  await fixture.db.update(accounts).set({ outlookSyncDueAt: null });
  expect(await syncDueOutlookPage()).toBeNull();
}, 60_000);

// These tests use the existing isolated PGlite database and mock every Graph call.
const actionScope = "https://graph.microsoft.com/Mail.ReadWrite";
async function actionCopy(expired = false, scope: string | null = actionScope) {
  await account("outlook", expired);
  await fixture.db.update(accounts).set({ scope }).where(eq(accounts.id, "account-1"));
  const [copy] = await fixture.db.insert(schema.emailsTable).values(
    importedMessage("alice", "account-1", { id: "message/immutable+1", isRead: false, flag: { flagStatus: "notFlagged" } }),
  ).returning();
  return copy!;
}
async function savedActionCopy(id: string) {
  const [copy] = await fixture.db.select().from(schema.emailsTable).where(eq(schema.emailsTable.id, id));
  return copy!;
}

it("writes read and unread state to Graph before saving locally", async () => {
  const copy = await actionCopy();
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.href).toBe("https://graph.microsoft.com/v1.0/me/messages/message%2Fimmutable%2B1");
    expect(init.method).toBe("PATCH");
    expect(new Headers(init.headers).get("Prefer")).toContain('IdType="ImmutableId"');
    return json({ id: copy.outlookMessageId, ...JSON.parse(String(init.body)) });
  });
  vi.stubGlobal("fetch", fetch);
  for (const isRead of [true, false]) {
    expect(await editOutlookCopy("alice", "account-1", copy.id, { isRead })).toMatchObject({ isRead });
    expect(await savedActionCopy(copy.id)).toMatchObject({ isRead });
  }
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([{ isRead: true }, { isRead: false }]);
});

it("flags, unflags, and toggles an Outlook message", async () => {
  const copy = await actionCopy();
  const fetch = vi.fn(async (_url: URL, init: RequestInit) => {
    expect(init.method).toBe("PATCH");
    return json({ id: copy.outlookMessageId });
  });
  vi.stubGlobal("fetch", fetch);
  for (const [isStarred, expected] of [[true, true], [false, false], [undefined, true]] as const) {
    expect(await editOutlookCopy("alice", "account-1", copy.id, { isStarred })).toMatchObject({ isStarred: expected });
    expect(await savedActionCopy(copy.id)).toMatchObject({ isStarred: expected });
  }
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
    { flag: { flagStatus: "flagged" } }, { flag: { flagStatus: "notFlagged" } }, { flag: { flagStatus: "flagged" } },
  ]);
});

it.each([
  ["archive", "archive"], ["trash", "deleteditems"], ["spam", "junkemail"], ["inbox", "inbox"],
] as const)("moves an Outlook message to %s", async (folder, destinationId) => {
  const copy = await actionCopy();
  if (folder === "inbox") {
    await fixture.db.update(schema.emailsTable).set({ folder: "archive" }).where(eq(schema.emailsTable.id, copy.id));
  }
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.pathname).toBe("/v1.0/me/messages/message%2Fimmutable%2B1/move");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ destinationId });
    return json({ id: copy.outlookMessageId }, 201);
  });
  vi.stubGlobal("fetch", fetch);
  expect(await editOutlookCopy("alice", "account-1", copy.id, { folder })).toMatchObject({ id: copy.id, folder });
  expect(await savedActionCopy(copy.id)).toMatchObject({ folder, outlookMessageId: copy.outlookMessageId });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([{ isRead: true }, { isStarred: true }, { folder: "trash" }] as const)("keeps local message unchanged when Graph rejects %j", async (edit) => {
  const copy = await actionCopy();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "unavailable" }, 503)));
  await expect(editOutlookCopy("alice", "account-1", copy.id, edit)).rejects.toMatchObject({ graphStatus: 503 });
  expect(await savedActionCopy(copy.id)).toMatchObject({ isRead: false, isStarred: false, folder: "inbox", outlookMessageId: copy.outlookMessageId });
});

it("does not discard rotated refresh credentials when a Graph edit fails", async () => {
  const copy = await actionCopy(true);
  const fetch = vi.fn()
    .mockResolvedValueOnce(json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }))
    .mockResolvedValueOnce(json({ error: "unavailable" }, 503));
  vi.stubGlobal("fetch", fetch);
  await expect(editOutlookCopy("alice", "account-1", copy.id, { isRead: true })).rejects.toMatchObject({ graphStatus: 503 });
  const [saved] = await fixture.db.select().from(accounts).where(eq(accounts.id, "account-1"));
  expect(unseal(saved!.encryptedRefreshToken!)).toBe("new-refresh");
  expect((await savedActionCopy(copy.id)).isRead).toBe(false);
});

it("rejects edits without write consent and edits by another user before contacting Graph", async () => {
  const copy = await actionCopy(false, "Mail.Read");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(editOutlookCopy("alice", "account-1", copy.id, { isRead: true })).rejects.toMatchObject({ statusCode: 403 });
  await fixture.db.update(accounts).set({ scope: actionScope }).where(eq(accounts.id, "account-1"));
  await expect(editOutlookCopy("bob", "account-1", copy.id, { isRead: true })).rejects.toMatchObject({ statusCode: 409 });
  expect(fetch).not.toHaveBeenCalled();
  expect((await savedActionCopy(copy.id)).isRead).toBe(false);
});

it("rejects a legacy copy without a provider message ID before contacting Graph", async () => {
  const copy = await actionCopy();
  await fixture.db.update(schema.emailsTable).set({ outlookMessageId: null }).where(eq(schema.emailsTable.id, copy.id));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(editOutlookCopy("alice", "account-1", copy.id, { isRead: true })).rejects.toMatchObject({ statusCode: 409 });
  expect(fetch).not.toHaveBeenCalled();
});

it("updates existing inbox read and flag state from a Graph delta without creating a duplicate", async () => {
  const copy = await actionCopy();
  const delta = (isRead: boolean, flagStatus: string) => json({
    value: [{ id: copy.outlookMessageId, isRead, flag: { flagStatus } }], "@odata.deltaLink": deltaLink,
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(delta(true, "flagged")).mockResolvedValueOnce(delta(false, "notFlagged")));
  expect(await syncOutlook("alice", "account-1")).toMatchObject({ imported: 0 });
  expect(await savedActionCopy(copy.id)).toMatchObject({ isRead: true, isStarred: true });
  expect(await syncOutlook("alice", "account-1")).toMatchObject({ imported: 0 });
  expect(await savedActionCopy(copy.id)).toMatchObject({ isRead: false, isStarred: false });
  expect(await fixture.db.select().from(schema.emailsTable)).toHaveLength(1);
});

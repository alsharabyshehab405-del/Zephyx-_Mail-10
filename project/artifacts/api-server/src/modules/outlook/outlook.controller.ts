import { logger } from "../../lib/logger.js";
import { editorKind, itemKey, readEditor, saveEditor } from "./outlook-edit.js";
import { browseMailbox } from "./outlook-browser.js";
import { listOutlookFiles, downloadOutlookFile } from "./outlook-files.js";
import { Router, type Request, type Response } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import { createAuthRateLimit } from "../../middlewares/rate-limit.js";
import {
  beginAuthorization,
  graphRequest,
  CALLBACK_PATH,
  outlookConfig,
  verifyAuthorization,
} from "./outlook.oauth.js";
import {
  completeOutlookConnection,
  disconnectOutlook,
  outlookStatus,
  outlookMessageAccess,
  mailboxToken,
  moveOutlookToFolder,
  syncOutlook,
} from "./outlook.service.js";
function ownerId(req: object): string {
  const user: unknown = "user" in req ? req.user : undefined;
  if (user && typeof user === "object" && "sub" in user &&
      typeof user.sub === "string" && user.sub.trim()) return user.sub;
  throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
}

const COOKIE = "zephyx_microsoft_oauth";
const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: CALLBACK_PATH,
});
function failure(res: Response, error: unknown) {
  const graphStatus = (error as { graphStatus?: number }).graphStatus;
  if (graphStatus === 412 || graphStatus === 403) {
    res.status(graphStatus).json({error: graphStatus === 412 ? "This item changed in Outlook. Reopen it to edit the latest version." : "Microsoft permission is required. Reconnect the account with the requested access."});
    return;
  }
  const status = (error as { statusCode?: number }).statusCode ?? 500;
  res.status(status).json({
    error:
      status >= 500
        ? "Microsoft integration unavailable. Check configuration and try again."
        : (error as Error).message,
  });
}
export async function microsoftOAuthCallback(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  const cookie: unknown = req.cookies?.[COOKIE];
  res.clearCookie(COOKIE, cookieOptions());
  let destination: URL;
  try {
    destination = new URL("/settings", outlookConfig().webOrigin);
  } catch (error) {
    failure(res, error);
    return;
  }
  try {
    if (typeof req.query.state !== "string" || typeof cookie !== "string")
      {
        logger.warn(`OUTLOOK_STATE_CHECK queryState=${typeof req.query.state === "string"} oauthCookie=${typeof cookie === "string"}`);
        throw new Error("Missing OAuth state");
      }
    const state = verifyAuthorization(cookie, req.query.state);
    if (req.query.error || typeof req.query.code !== "string")
      throw new Error("Microsoft authorization denied");
    if (state.organizer) await completeOutlookConnection(state.userId, req.query.code, state.verifier, true);
    else await completeOutlookConnection(state.userId, req.query.code, state.verifier);
    destination.searchParams.set("outlook", "connected");
  } catch (error) {
    const known = ["Missing OAuth state", "Invalid or expired Microsoft connection data", "Invalid or expired Microsoft connection request", "Microsoft authorization denied", "Reconnect Microsoft account", "Microsoft authorization failed", "Microsoft returned invalid tokens", "Microsoft mailbox request failed", "Microsoft did not return a mailbox and offline access", "This Microsoft mailbox is linked to another user"];
    const message = error instanceof Error ? error.message : "";
    logger.warn(`OUTLOOK_LINK: ${known.includes(message) ? message : "Unexpected server error"}`);
    destination.searchParams.set("outlook", "error");
  }
  res.redirect(303, destination.href);
}
export function outlookRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/status", async (req, res) => {
    try {
      res.json(await outlookStatus(ownerId(req)));
    } catch (error) {
      failure(res, error);
    }
  });
  const readerPath = "/accounts/:accountId/reader/:messageId";
  router.get(readerPath, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      const path = "me/messages/" + itemKey(req.params.messageId);
      const message = await graphRequest<{ body?: { content?: string }; hasAttachments?: boolean }>(
        path + "?$select=body,hasAttachments", token);
      res.json({ text: message.body?.content ?? "", files: message.hasAttachments === true });
    } catch (error) { failure(res, error); }
  });
  router.get("/accounts/:accountId/reader/:messageId/files", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      itemKey(req.params.messageId);
      res.json(await listOutlookFiles(req.params.messageId, token));
    } catch (error) { failure(res, error); }
  });
  router.get("/accounts/:accountId/reader/:messageId/files/:fileId", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      itemKey(req.params.messageId);
      itemKey(req.params.fileId);
      const bytes = await downloadOutlookFile(req.params.messageId, req.params.fileId, token);
      res.set({ "Content-Disposition": "attachment", "X-Content-Type-Options": "nosniff" });
      res.type("application/octet-stream").send(bytes);
    } catch (error) { failure(res, error); }
  });
  router.get("/accounts/:accountId/editor/:kind/:id", async (req, res) => {
    try {
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      res.setHeader("Cache-Control", "private, no-store");
      res.json(await readEditor(token, editorKind(req.params.kind), req.params.id));
    } catch (error) { failure(res, error); }
  });
  router.post("/accounts/:accountId/editor/:kind", async (req, res) => {
    try {
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      await saveEditor(token, editorKind(req.params.kind), req.body.id, req.body.fields, req.body.etag);
      res.sendStatus(204);
    } catch (error) { failure(res, error); }
  });
  router.post("/accounts/:accountId/meeting-response", async (req, res) => {
    try {
      const action = req.body.action;
      if (!["accept", "decline", "tentativelyAccept"].includes(action)) { res.sendStatus(400); return; }
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      await graphRequest("me/events/" + itemKey(req.body.id) + "/" + action, token, { method: "POST", body: { sendResponse: true } });
      res.sendStatus(204);
    } catch (error) { failure(res, error); }
  });
  router.post("/accounts/:accountId/move", async (req, res) => {
    try {
      const userId = ownerId(req);
      const accountId = req.params.accountId;
      await moveOutlookToFolder(userId, accountId, req.body.id, req.body.folder);
      res.sendStatus(204);
    } catch (error) { failure(res, error); }
  });
  router.post("/accounts/:accountId/folders", async (req, res) => {
    const name = req.body?.name;
    if (typeof name !== "string" || !name.trim() || name.length > 255) {
      res.status(400).json({ error: "Enter a folder name (1–255 characters)" });
      return;
    }
    try {
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      const result = await graphRequest<{ id: string }>("me/mailFolders", token, {
        method: "POST", body: { displayName: name.trim() },
      });
      res.status(201).json({ id: result.id });
    } catch (error) { failure(res, error); }
  });
  router.get("/accounts/:accountId/browse/:view", async (req, res) => {
    try {
      const folder = String(req.query.folder ?? "");
      const cursor = String(req.query.cursor ?? "");
      if (folder === "." || folder === ".." || cursor.length > 8192) {
        res.status(400).json({ error: "Invalid mailbox options" });
        return;
      }
      const token = await mailboxToken(ownerId(req), req.params.accountId);
      res.setHeader("Cache-Control", "private, no-store");
      res.json(await browseMailbox(token, req.params.view, folder, String(req.query.q ?? ""), cursor));
    } catch (error) {
      if ((error as { graphStatus?: number }).graphStatus === 403) {
        res.status(403).json({ error: "Allow this account access to calendar and contacts in Microsoft settings." });
        return;
      }
      failure(res, error);
    }
  });
  router.get("/messages/:id/files", async (req, res) => {
    try {
      const access = await outlookMessageAccess(ownerId(req), req.params.id);
      res.setHeader("Cache-Control", "private, no-store");
      res.json(await listOutlookFiles(access.messageId, access.token));
    } catch (error) { failure(res, error); }
  });
  router.get("/messages/:id/files/:fileId", async (req, res) => {
    try {
      const id = req.params.fileId;
      if (id === "." || id === "..") throw Object.assign(new Error("Invalid attachment"), { statusCode: 400 });
      const access = await outlookMessageAccess(ownerId(req), req.params.id);
      const contents = await downloadOutlookFile(access.messageId, id, access.token);
      res.set({ "Content-Disposition": "attachment", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
      res.type("application/octet-stream").send(contents);
    } catch (error) { failure(res, error); }
  });
  router.use(createAuthRateLimit({ max: 10, windowMs: 600_000 }));
  router.post("/connect", (req, res) => {
    try {
      const authorization = beginAuthorization(ownerId(req), req.body?.organizer === true);
      res.setHeader("Cache-Control", "no-store");
      res.cookie(COOKIE, authorization.cookie, { ...cookieOptions(), maxAge: 600_000 });
      res.json({ url: authorization.url });
    } catch (error) {
      failure(res, error);
    }
  });
  router.post("/sync", async (req, res) => {
    if (typeof req.body?.accountId !== "string" || !req.body.accountId) {
      res.status(400).json({ error: "accountId is required" });
      return;
    }
    try {
      res.json(await syncOutlook(ownerId(req), req.body.accountId));
    } catch (error) {
      failure(res, error);
    }
  });
  router.delete("/connection", async (req, res) => {
    if (typeof req.query.accountId !== "string" || !req.query.accountId) {
      res.status(400).json({ error: "accountId is required" });
      return;
    }
    try {
      await disconnectOutlook(ownerId(req), req.query.accountId);
      res.sendStatus(204);
    } catch (error) {
      failure(res, error);
    }
  });
  return router;
}

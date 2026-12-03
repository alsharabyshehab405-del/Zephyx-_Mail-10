import { Router, type Request, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../../middlewares/auth.js";
import { createAuthRateLimit } from "../../middlewares/rate-limit.js";
import {
  beginAuthorization,
  CALLBACK_PATH,
  outlookConfig,
  verifyAuthorization,
} from "./outlook.oauth.js";
import {
  completeOutlookConnection,
  disconnectOutlook,
  outlookStatus,
  syncOutlook,
} from "./outlook.service.js";
const COOKIE = "zephyx_microsoft_oauth";
const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: CALLBACK_PATH,
});
function failure(res: Response, error: unknown) {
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
        console.warn("OUTLOOK_STATE_CHECK", {
          hasQueryState: typeof req.query.state === "string",
          hasOAuthCookie: typeof cookie === "string",
        });
        throw new Error("Missing OAuth state");
      }
    const state = verifyAuthorization(cookie, req.query.state);
    if (req.query.error || typeof req.query.code !== "string")
      throw new Error("Microsoft authorization denied");
    await completeOutlookConnection(state.userId, req.query.code, state.verifier);
    destination.searchParams.set("outlook", "connected");
  } catch (error) {
    const known = ["Missing OAuth state", "Invalid or expired Microsoft connection data", "Invalid or expired Microsoft connection request", "Microsoft authorization denied", "Reconnect Microsoft account", "Microsoft authorization failed", "Microsoft returned invalid tokens", "Microsoft mailbox request failed", "Microsoft did not return a mailbox and offline access", "This Microsoft mailbox is linked to another user"];
    const message = error instanceof Error ? error.message : "";
    console.warn("OUTLOOK_LINK:", known.includes(message) ? message : "Unexpected server error");
    destination.searchParams.set("outlook", "error");
  }
  res.redirect(303, destination.href);
}
export function outlookRouter() {
  const router = Router();
  router.use(requireAuth);
  router.get("/status", async (req, res) => {
    try {
      res.json(await outlookStatus((req as AuthenticatedRequest).user.sub));
    } catch (error) {
      failure(res, error);
    }
  });
  router.use(createAuthRateLimit({ max: 10, windowMs: 600_000 }));
  router.post("/connect", (req, res) => {
    try {
      const authorization = beginAuthorization((req as AuthenticatedRequest).user.sub);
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
      res.json(await syncOutlook((req as AuthenticatedRequest).user.sub, req.body.accountId));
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
      await disconnectOutlook((req as AuthenticatedRequest).user.sub, req.query.accountId);
      res.sendStatus(204);
    } catch (error) {
      failure(res, error);
    }
  });
  return router;
}

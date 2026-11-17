import { afterEach, beforeEach, expect, it, vi } from "vitest";
import express, { type Request, type Response, type NextFunction } from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
vi.mock("../../middlewares/auth.js", () => ({
  requireAuth: (req: Request & { user?: { sub: string } }, res: Response, next: NextFunction) => {
    if (req.get("authorization") !== "Bearer test") { res.sendStatus(401); return; }
    req.user = { sub: "owner" };
    next();
  },
}));
vi.mock("../../middlewares/rate-limit.js", () => ({
  createAuthRateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock("./outlook.service.js", () => ({
  completeOutlookConnection: vi.fn(),
  outlookStatus: vi.fn().mockResolvedValue({ configured: true, accounts: [] }),
  syncOutlook: vi.fn().mockResolvedValue({ imported: 1 }),
  disconnectOutlook: vi.fn(),
}));
import { microsoftOAuthCallback, outlookRouter } from "./outlook.controller.js";
import { completeOutlookConnection, syncOutlook } from "./outlook.service.js";
const app = express();
app.use(express.json(), cookieParser());
app.get("/api/auth/microsoft/callback", microsoftOAuthCallback);
app.use("/api/outlook", outlookRouter());
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ENABLE_OUTLOOK", "true");
  vi.stubEnv("MICROSOFT_CLIENT_ID", "client");
  vi.stubEnv("MICROSOFT_CLIENT_SECRET", "secret");
  vi.stubEnv("MICROSOFT_TOKEN_ENCRYPTION_KEY", "ab".repeat(32));
  vi.stubEnv("MICROSOFT_REDIRECT_URI", "https://app.example/api/auth/microsoft/callback");
  vi.stubEnv("NOVAMAIL_WEB_URL", "https://app.example");
  vi.stubEnv("NODE_ENV", "production");
});
afterEach(() => vi.unstubAllEnvs());
it("requires app authentication for linking and mailbox actions", async () => {
  await request(app).post("/api/outlook/connect").expect(401);
  await request(app).post("/api/outlook/sync").send({ accountId: "other" }).expect(401);
});
it("binds callback to the initiating browser and clears its secure cookie", async () => {
  const start = await request(app)
    .post("/api/outlook/connect")
    .set("Authorization", "Bearer test")
    .expect(200);
  const cookie = start.headers["set-cookie"][0];
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Lax");
  const state = new URL(start.body.url).searchParams.get("state")!;
  await request(app)
    .get("/api/auth/microsoft/callback")
    .query({ code: "one-time-code", state })
    .expect(303)
    .expect("Location", "https://app.example/settings?outlook=error");
  expect(completeOutlookConnection).not.toHaveBeenCalled();
  const result = await request(app)
    .get("/api/auth/microsoft/callback")
    .set("Cookie", cookie.split(";")[0])
    .query({ code: "one-time-code", state })
    .expect(303);
  expect(result.headers.location).toBe("https://app.example/settings?outlook=connected");
  expect(completeOutlookConnection).toHaveBeenCalledWith(
    "owner",
    "one-time-code",
    expect.any(String),
  );
  expect(result.headers["set-cookie"][0]).toContain("Expires=Thu, 01 Jan 1970");
});
it("passes authenticated owner and explicit account id to sync", async () => {
  await request(app)
    .post("/api/outlook/sync")
    .set("Authorization", "Bearer test")
    .send({})
    .expect(400);
  await request(app)
    .post("/api/outlook/sync")
    .set("Authorization", "Bearer test")
    .send({ accountId: "account-1" })
    .expect(200);
  expect(syncOutlook).toHaveBeenCalledWith("owner", "account-1");
});

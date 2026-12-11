import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  beginAuthorization,
  graphRequest,
  outlookConfig,
  seal,
  tokenRequest,
  unseal,
  verifyAuthorization,
} from "./outlook.oauth.js";
const base = "https://zephyx-mail--shehabalsharaby.replit.app";
beforeEach(() => {
  vi.stubEnv("ENABLE_OUTLOOK", "true");
  vi.stubEnv("MICROSOFT_CLIENT_ID", "client-test");
  vi.stubEnv("MICROSOFT_CLIENT_SECRET", "secret-test");
  vi.stubEnv("MICROSOFT_TOKEN_ENCRYPTION_KEY", "ab".repeat(32));
  vi.stubEnv("MICROSOFT_REDIRECT_URI", base + "/api/auth/microsoft/callback");
  vi.stubEnv("NOVAMAIL_WEB_URL", base);
  vi.stubEnv("MICROSOFT_TENANT_ID", "common");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("Microsoft OAuth security", () => {
  it("uses authorization code + S256 PKCE and required delegated scopes", () => {
    const auth = beginAuthorization("user-a");
    const url = new URL(auth.url);
    const state = verifyAuthorization(auth.cookie, url.searchParams.get("state")!);
    expect(state.userId).toBe("user-a");
    expect(url.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(state.verifier).digest("base64url"),
    );
    expect(url.searchParams.get("scope")).toContain("offline_access");
    expect((url.searchParams.get("scope") ?? "").split(" ").sort()).toEqual(["offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"].sort());
    expect(url.searchParams.get("client_secret")).toBeNull();
    expect(auth.cookie).not.toContain(state.verifier);
  });
  it("rejects another browser's state and tampered cookies", () => {
    const a = beginAuthorization("a"),
      b = beginAuthorization("b");
    expect(() =>
      verifyAuthorization(a.cookie, new URL(b.url).searchParams.get("state")!),
    ).toThrow();
    expect(() => unseal(a.cookie.replace(/^v1\./, "v2."), "oauth-cookie")).toThrow();
  });
  it("rejects expired state", () => {
    vi.useFakeTimers();
    const a = beginAuthorization("a");
    vi.advanceTimersByTime(600_001);
    expect(() =>
      verifyAuthorization(a.cookie, new URL(a.url).searchParams.get("state")!),
    ).toThrow();
  });
  it("encrypts tokens with randomized authenticated encryption and separates purposes", () => {
    const a = seal("refresh-sensitive");
    expect(a).not.toContain("refresh-sensitive");
    expect(seal("refresh-sensitive")).not.toBe(a);
    expect(unseal(a)).toBe("refresh-sensitive");
    expect(() => unseal(a, "oauth-cookie")).toThrow();
    vi.stubEnv("MICROSOFT_TOKEN_ENCRYPTION_KEY", "cd".repeat(32));
    expect(() => unseal(a)).toThrow();
  });
  it.each([
    "https://evil.example/api/auth/microsoft/callback",
    base + "/api/auth/google/callback",
    "http://public.example/api/auth/microsoft/callback",
  ])("rejects unsafe/mismatched callback %s", (value) => {
    vi.stubEnv("MICROSOFT_REDIRECT_URI", value);
    expect(() => outlookConfig()).toThrow();
  });
  it("requires valid encryption key and explicit enable flag", () => {
    vi.stubEnv("MICROSOFT_TOKEN_ENCRYPTION_KEY", "short");
    expect(() => outlookConfig()).toThrow();
    vi.stubEnv("ENABLE_OUTLOOK", "false");
    expect(() => outlookConfig()).toThrow();
  });
  it("never forwards a bearer token to arbitrary next-link URLs", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(graphRequest("https://evil.example/steal", "sensitive")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("exchanges code with verifier, exact callback and secret only server-side", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ access_token: "access", refresh_token: "refresh", expires_in: 3600 }),
        ),
      );
    vi.stubGlobal("fetch", fetch);
    await tokenRequest({
      grant_type: "authorization_code",
      code: "code",
      code_verifier: "verifier",
      redirect_uri: outlookConfig().redirectUri,
    });
    const init = fetch.mock.calls[0]![1] as RequestInit;
    expect((init.body as URLSearchParams).get("code_verifier")).toBe("verifier");
    expect((init.body as URLSearchParams).get("client_secret")).toBe("secret-test");
    expect(init.redirect).toBe("error");
  });
  it("classifies revoked refresh grants without leaking provider response", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ error: "invalid_grant", error_description: "sensitive details" }),
            { status: 400 },
          ),
        ),
    );
    await expect(
      tokenRequest({ grant_type: "refresh_token", refresh_token: "old" }),
    ).rejects.toMatchObject({ statusCode: 401, message: "Reconnect Microsoft account" });
  });
});

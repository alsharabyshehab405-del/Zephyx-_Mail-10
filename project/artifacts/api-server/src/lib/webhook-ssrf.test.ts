import dns from "node:dns/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSafeWebhookTarget } from "./webhook-ssrf.js";

async function rejection(url: string): Promise<(Error & { statusCode?: number; retryable?: boolean }) | undefined> {
  try {
    await resolveSafeWebhookTarget(url);
    return undefined;
  } catch (error) {
    return error as Error & { statusCode?: number; retryable?: boolean };
  }
}

describe("webhook SSRF guard: IPv6 forms that embed an IPv4 address", () => {
  it("rejects IPv4-compatible, NAT64 and 6to4 addresses that embed loopback, private or metadata IPv4", async () => {
    for (const url of [
      "https://[::127.0.0.1]/hook",
      "https://[::10.0.0.1]/hook",
      "https://[::169.254.169.254]/hook",
      "https://[64:ff9b::7f00:1]/hook",
      "https://[64:ff9b::a9fe:a9fe]/hook",
      "https://[2002:7f00:1::]/hook",
      "https://[2002:a9fe:a9fe::1]/hook",
      "https://[2002:c0a8:101::1]/hook",
    ]) {
      const error = await rejection(url);
      expect(error?.statusCode).toBe(400);
    }
  });

  it("still rejects the previously covered forms", async () => {
    for (const url of ["https://[::1]/hook", "https://[::]/hook", "https://[::ffff:127.0.0.1]/hook", "https://[fe80::1]/hook", "https://[fc00::1]/hook", "https://127.0.0.1/hook"]) {
      expect((await rejection(url))?.statusCode).toBe(400);
    }
  });

  it("keeps allowing public IPv4 and global IPv6 destinations (no over-blocking)", async () => {
    for (const url of ["https://8.8.8.8/hook", "https://[2001:4860:4860::8888]/hook", "https://[64:ff9b::808:808]/hook", "https://[2002:808:808::1]/hook"]) {
      expect(await rejection(url)).toBe(undefined);
    }
  });
});

describe("webhook SSRF guard: DNS failures", () => {
  afterEach(() => vi.restoreAllMocks());

  it("flags temporary resolver failures as retryable (statusCode stays 400 for registration)", async () => {
    for (const code of ["EAI_AGAIN", "ETIMEOUT", "ESERVFAIL"]) {
      vi.spyOn(dns, "lookup").mockRejectedValue(Object.assign(new Error("lookup failed"), { code }));
      const error = await rejection("https://hooks.example.com/hook");
      expect(error?.statusCode).toBe(400);
      expect(error?.retryable).toBe(true);
    }
  });

  it("keeps a definitive 'not found' failure permanent", async () => {
    vi.spyOn(dns, "lookup").mockRejectedValue(Object.assign(new Error("not found"), { code: "ENOTFOUND" }));
    const error = await rejection("https://does-not-exist.example.com/hook");
    expect(error?.statusCode).toBe(400);
    expect(error?.retryable).toBe(false);
  });
});

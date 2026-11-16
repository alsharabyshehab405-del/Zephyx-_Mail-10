import { afterEach, describe, expect, it } from "vitest";
import { decryptWebhookSecret, encryptWebhookSecret } from "./webhook-crypto.js";
import { assertSafeWebhookUrl } from "./webhook-ssrf.js";
import { isRetryableWebhookStatus } from "./webhook-delivery.js";

describe("webhook delivery", () => {
  const previous = process.env.WEBHOOK_ENCRYPTION_KEY;
  afterEach(() => {
    if (previous === undefined) delete process.env.WEBHOOK_ENCRYPTION_KEY;
    else process.env.WEBHOOK_ENCRYPTION_KEY = previous;
  });

  it("encrypts and decrypts webhook secrets with a dedicated key", () => {
    process.env.WEBHOOK_ENCRYPTION_KEY = "a".repeat(64);
    const encrypted = encryptWebhookSecret("whsec_test_secret");
    expect(encrypted).toMatch(/^v1:/);
    expect(encrypted).not.toContain("whsec_test_secret");
    expect(decryptWebhookSecret(encrypted)).toBe("whsec_test_secret");
  });

  it("rejects local and private webhook destinations", async () => {
    await expect(assertSafeWebhookUrl("https://127.0.0.1/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://localhost/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://192.168.1.10/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://10.0.0.1/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://172.16.0.1/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://169.254.169.254/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://0.0.0.0/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://[::1]/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://[fc00::1]/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://[fe80::1]/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://[::ffff:127.0.0.1]/hook")).rejects.toThrow();
    await expect(assertSafeWebhookUrl("https://user:pass@example.com/hook")).rejects.toThrow(/credentials/);
  });

  it("requires HTTPS", async () => {
    await expect(assertSafeWebhookUrl("http://example.com/hook")).rejects.toThrow(/HTTPS/);
  });

  it("classifies transient endpoint failures for PostgreSQL-owned retries", () => {
    expect(isRetryableWebhookStatus(408)).toBe(true);
    expect(isRetryableWebhookStatus(429)).toBe(true);
    expect(isRetryableWebhookStatus(500)).toBe(true);
    expect(isRetryableWebhookStatus(404)).toBe(false);
    expect(isRetryableWebhookStatus(401)).toBe(false);
  });
});

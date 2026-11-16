import { describe, expect, it } from "vitest";
import { redactedText, sanitizeProviderText } from "./redaction.js";

describe("redactedText", () => {
  it("keeps the credential keyword while removing the secret value", () => {
    expect(redactedText("Please confirm: password: hunter2 now", 500)).toBe("Please confirm: password: [redacted] now");
    expect(redactedText("API key=abc123XYZ and OTP: 998877", 500)).toBe("API key: [redacted] and OTP: [redacted]");
    expect(redactedText("passcode = 5555", 500)).toBe("passcode: [redacted]");
  });

  it("never leaves the literal text $1 behind", () => {
    expect(redactedText("secret: a, password: b, passwd=c", 500).includes("$1")).toBe(false);
  });

  it("redacts e-mail addresses, phone numbers, long numbers, bearer and provider tokens", () => {
    const text = "Mail bob@example.com or call +1 (555) 123-4567, card 4111111111111111, Authorization: Bearer abc.def.ghi token sk-live1234567890";
    const redacted = redactedText(text, 1_000);
    expect(redacted.includes("bob@example.com")).toBe(false);
    expect(redacted.includes("555")).toBe(false);
    expect(redacted.includes("4111111111111111")).toBe(false);
    expect(redacted.includes("abc.def.ghi")).toBe(false);
    expect(redacted.includes("sk-live1234567890")).toBe(false);
    expect(redacted.includes("[redacted-email]")).toBe(true);
  });

  it("truncates after redacting and tolerates null", () => {
    expect(redactedText(null, 10)).toBe("");
    expect(redactedText("x".repeat(50), 10)).toBe("x".repeat(10));
  });
});

describe("sanitizeProviderText", () => {
  it("redacts addresses and credentials in provider-written text and keeps the label", () => {
    expect(sanitizeProviderText("Send password: abc to ops@example.org", 200)).toBe("Send password: [redacted] to [redacted-email]");
    expect(sanitizeProviderText("a".repeat(30), 10)).toBe("a".repeat(10));
  });
});

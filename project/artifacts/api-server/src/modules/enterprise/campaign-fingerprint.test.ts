import { describe, expect, it } from "vitest";
import { campaignFingerprint } from "./campaign-fingerprint.js";

describe("campaignFingerprint", () => {
  it("ignores differences in spacing, line breaks and letter case", () => {
    const a = campaignFingerprint("Verify   your  account", "evil.example", "Hello,\n\n  please   click\tthe link now");
    const b = campaignFingerprint("verify your account", "evil.example", "hello, please click the link now");
    expect(a).toBe(b);
  });

  it("separates different senders, subjects and bodies", () => {
    const base = campaignFingerprint("Invoice", "a.example", "pay now");
    expect(campaignFingerprint("Invoice", "b.example", "pay now") === base).toBe(false);
    expect(campaignFingerprint("Invoice 2", "a.example", "pay now") === base).toBe(false);
    expect(campaignFingerprint("Invoice", "a.example", "pay later") === base).toBe(false);
  });

  it("only looks at the first 160 characters of the subject and 240 of the body", () => {
    const subject = "s".repeat(160);
    const body = "b".repeat(240);
    expect(campaignFingerprint(`${subject}X`, "a.example", body)).toBe(campaignFingerprint(`${subject}Y`, "a.example", body));
    expect(campaignFingerprint(subject, "a.example", `${body}X`)).toBe(campaignFingerprint(subject, "a.example", `${body}Y`));
  });

  it("works for Arabic text", () => {
    expect(campaignFingerprint("تأكيد  الحساب", "a.example", "اضغط\nهنا")).toBe(campaignFingerprint("تأكيد الحساب", "a.example", "اضغط هنا"));
  });
});

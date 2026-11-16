import { describe, expect, it } from "vitest";
import { MAX_PREVIEW_BODY_LENGTH, WEB_PUSH_SENDER_IMPLEMENTED, classifyPushError, isFcmConfigured, parseFcmErrorStatus, previewText } from "./push-rules.js";

describe("previewText", () => {
  it("keeps short text and collapses whitespace", () => {
    expect(previewText("  Hello \n\n  world  ", 100)).toBe("Hello world");
    expect(previewText(undefined, 10)).toBe(undefined);
    expect(previewText(null, 10)).toBe(undefined);
  });

  it("truncates a whole message body to the preview limit with an ellipsis", () => {
    const body = "word ".repeat(5_000);
    const preview = previewText(body, MAX_PREVIEW_BODY_LENGTH)!;
    expect(Array.from(preview).length <= MAX_PREVIEW_BODY_LENGTH).toBe(true);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("never cuts an emoji or an Arabic letter in half", () => {
    const preview = previewText("😀".repeat(50), 11)!;
    expect(Array.from(preview).length).toBe(11);
    expect(preview).toBe(`${"😀".repeat(10)}…`);
    expect(previewText("مرحبا بالعالم", 5)).toBe("مرحب…");
  });
});

describe("classifyPushError", () => {
  it("treats unregistered / not found tokens as dead (device must be revoked)", () => {
    expect(classifyPushError(Object.assign(new Error("x"), { fcmStatus: "UNREGISTERED" }))).toBe("invalid_token");
    expect(classifyPushError(Object.assign(new Error("x"), { fcmStatus: "not_found" }))).toBe("invalid_token");
    expect(classifyPushError(Object.assign(new Error("x"), { httpStatus: 404 }))).toBe("invalid_token");
    expect(classifyPushError(new Error('FCM delivery failed with status 404: {"error":{"status":"NOT_FOUND"}} UNREGISTERED'))).toBe("invalid_token");
    expect(classifyPushError(new Error("The registration token is not a valid FCM registration token"))).toBe("invalid_token");
  });

  it("keeps every other failure retryable and never revokes on it", () => {
    for (const error of [
      new Error("FCM delivery failed with status 503"),
      Object.assign(new Error("x"), { httpStatus: 500, fcmStatus: "UNAVAILABLE" }),
      Object.assign(new Error("x"), { httpStatus: 429, fcmStatus: "QUOTA_EXCEEDED" }),
      new Error("push_not_configured"),
      new Error("FCM access token request timed out"),
      "boom",
      undefined,
    ]) {
      expect(classifyPushError(error)).toBe("failed");
    }
  });
});

describe("parseFcmErrorStatus", () => {
  it("reads the google.rpc status from an FCM error body", () => {
    expect(parseFcmErrorStatus('{"error":{"code":404,"status":"UNREGISTERED","message":"x"}}')).toBe("UNREGISTERED");
    expect(parseFcmErrorStatus("not json")).toBe(undefined);
    expect(parseFcmErrorStatus('{"error":{}}')).toBe(undefined);
  });
});

describe("push provider status", () => {
  it("reports FCM as configured only when enabled with project id and credentials", () => {
    expect(isFcmConfigured({})).toBe(false);
    expect(isFcmConfigured({ FCM_ENABLED: "true" })).toBe(false);
    expect(isFcmConfigured({ FCM_ENABLED: "true", FCM_PROJECT_ID: "p", FCM_SERVICE_ACCOUNT_JSON: "{}" })).toBe(true);
    expect(isFcmConfigured({ FCM_ENABLED: "false", FCM_PROJECT_ID: "p", FCM_SERVICE_ACCOUNT_JSON: "{}" })).toBe(false);
  });

  it("never reports Web Push as available because no sender exists", () => {
    expect(WEB_PUSH_SENDER_IMPLEMENTED).toBe(false);
  });
});

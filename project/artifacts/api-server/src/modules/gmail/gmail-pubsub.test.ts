import { describe, expect, it } from "vitest";
import { DEFAULT_GMAIL_PUBSUB_TOPIC_NAME, gmailPubSubTopicName, tryStartGmailWatch } from "./gmail-pubsub.js";

describe("gmailPubSubTopicName", () => {
  it("keeps the previous topic when the variable is unset or blank", () => {
    expect(gmailPubSubTopicName({})).toBe(DEFAULT_GMAIL_PUBSUB_TOPIC_NAME);
    expect(gmailPubSubTopicName({ GMAIL_PUBSUB_TOPIC_NAME: "   " })).toBe(DEFAULT_GMAIL_PUBSUB_TOPIC_NAME);
    expect(DEFAULT_GMAIL_PUBSUB_TOPIC_NAME).toBe("projects/novamail-504404/topics/novamail-gmail-events");
  });

  it("uses a valid override", () => {
    expect(gmailPubSubTopicName({ GMAIL_PUBSUB_TOPIC_NAME: " projects/my-project-123/topics/zephyx-gmail-events " })).toBe(
      "projects/my-project-123/topics/zephyx-gmail-events",
    );
  });

  it("rejects malformed values with a 503 configuration error", () => {
    for (const bad of ["zephyx-gmail-events", "projects/x/topics/abc", "projects/my-project-123/topics/", "projects/my-project-123/subscriptions/abc", "http://evil.example/topics/abc"]) {
      let caught: (Error & { statusCode?: number }) | undefined;
      try {
        gmailPubSubTopicName({ GMAIL_PUBSUB_TOPIC_NAME: bad });
      } catch (error) {
        caught = error as Error & { statusCode?: number };
      }
      expect(caught?.statusCode).toBe(503);
    }
  });
});

describe("tryStartGmailWatch", () => {
  it("returns true when the watch starts", async () => {
    const started: string[] = [];
    const ok = await tryStartGmailWatch({ id: "c1" }, async (account) => { started.push(account.id); }, () => { throw new Error("must not log"); });
    expect(ok).toBe(true);
    expect(started).toEqual(["c1"]);
  });

  it("does not throw when the watch fails: it logs a warning and returns false", async () => {
    const logs: Array<{ fields: Record<string, unknown>; message: string }> = [];
    const failure = Object.assign(new Error("Pub/Sub topic not found"), { statusCode: 502, upstreamStatus: 404 });
    const ok = await tryStartGmailWatch({ id: "c1" }, async () => { throw failure; }, (fields, message) => { logs.push({ fields, message }); });
    expect(ok).toBe(false);
    expect(logs.length).toBe(1);
    expect(logs[0]?.fields).toEqual({ errorName: "Error", statusCode: 502, upstreamStatus: 404 });
  });

  it("does nothing without an account", async () => {
    let called = false;
    const ok = await tryStartGmailWatch(undefined, async () => { called = true; }, () => undefined);
    expect(ok).toBe(false);
    expect(called).toBe(false);
  });
});

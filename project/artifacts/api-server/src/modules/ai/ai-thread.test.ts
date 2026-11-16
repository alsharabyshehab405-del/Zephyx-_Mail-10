import { describe, expect, it } from "vitest";
import { buildThreadText } from "./ai-thread.js";

const message = (index: number, body: string) => ({ fromEmail: `p${index}@example.com`, subject: `Subject ${index}`, bodyText: body });

describe("buildThreadText", () => {
  it("joins a short thread chronologically", () => {
    const text = buildThreadText([message(1, "first"), message(2, "second")]);
    expect(text).toBe("From: p1@example.com\nSubject: Subject 1\nfirst\n\n---\n\nFrom: p2@example.com\nSubject: Subject 2\nsecond");
  });

  it("keeps the NEWEST messages when the thread exceeds the budget", () => {
    const rows = Array.from({ length: 100 }, (_, index) => message(index, `body-${index} ${"x".repeat(1_000)}`));
    const text = buildThreadText(rows, 5_000);
    expect(text.length <= 5_000).toBe(true);
    expect(text.includes("body-99 ")).toBe(true); // newest kept
    expect(text.includes("body-0 ")).toBe(false); // oldest dropped
    expect(text.indexOf("body-98 ") < text.indexOf("body-99 ")).toBe(true); // order stays chronological
  });

  it("always includes the newest message, truncated if it alone is too large", () => {
    const text = buildThreadText([message(1, "old"), message(2, "y".repeat(50_000))], 1_000, 60_000);
    expect(text.length).toBe(1_000);
    expect(text.startsWith("From: p2@example.com")).toBe(true);
  });

  it("caps a single huge message and tolerates a null body", () => {
    const text = buildThreadText([message(1, "z".repeat(20_000)), { fromEmail: "a@b.c", subject: "s", bodyText: null }], 40_000, 8_000);
    expect(text.includes("z".repeat(8_001))).toBe(false);
    expect(text.endsWith("From: a@b.c\nSubject: s\n")).toBe(true);
  });
});

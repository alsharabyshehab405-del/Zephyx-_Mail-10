import { describe, expect, it } from "vitest";
import { FOLLOW_UP_STATUSES, LIMITS, TASK_PRIORITIES, assertUuid, boundedStringList, boundedText, normalizeAttendees, oneOf, parseQueryDate, sanitizeShortcuts } from "./productivity-limits.js";

function failure(run: () => unknown): (Error & { statusCode?: number }) | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error as Error & { statusCode?: number };
  }
}

describe("assertUuid", () => {
  it("accepts UUIDs and reports 404 for anything else", () => {
    expect(assertUuid("3f2b8c1e-5d4a-4b6c-8e7f-123456789abc", "x")).toBe("3f2b8c1e-5d4a-4b6c-8e7f-123456789abc");
    for (const bad of ["abc", "", undefined, null, 5, "3f2b8c1e-5d4a-4b6c-8e7f-123456789abz"]) {
      const error = failure(() => assertUuid(bad, "Task not found"));
      expect(error?.statusCode).toBe(404);
      expect(error?.message).toBe("Task not found");
    }
  });
});

describe("boundedText", () => {
  it("trims, requires and bounds", () => {
    expect(boundedText("  hi  ", "title", 10)).toBe("hi");
    expect(boundedText(undefined, "notes", 10)).toBe("");
    expect(failure(() => boundedText("   ", "title", 10, true))?.message).toBe("title is required");
    const tooLong = failure(() => boundedText("x".repeat(11), "title", 10));
    expect(tooLong?.statusCode).toBe(400);
    expect(boundedText("م".repeat(LIMITS.taskTitle), "title", LIMITS.taskTitle).length).toBe(LIMITS.taskTitle);
  });
});

describe("oneOf / parseQueryDate", () => {
  it("rejects values that would have become database enum errors", () => {
    expect(oneOf("high", TASK_PRIORITIES, "priority")).toBe("high");
    expect(failure(() => oneOf("urgent", TASK_PRIORITIES, "priority"))?.statusCode).toBe(400);
    expect(failure(() => oneOf(undefined, FOLLOW_UP_STATUSES, "status"))?.statusCode).toBe(400);
  });

  it("returns undefined for empty dates and 400 for invalid ones", () => {
    expect(parseQueryDate(undefined, "from")).toBe(undefined);
    expect(parseQueryDate("", "from")).toBe(undefined);
    expect(parseQueryDate("2026-01-02T00:00:00Z", "from")?.toISOString()).toBe("2026-01-02T00:00:00.000Z");
    expect(failure(() => parseQueryDate("not-a-date", "from"))?.statusCode).toBe(400);
  });
});

describe("normalizeAttendees / lists / shortcuts", () => {
  it("validates, de-duplicates and bounds attendees", () => {
    expect(normalizeAttendees(undefined)).toEqual([]);
    expect(normalizeAttendees([" a@example.com ", "a@example.com", "b@example.org"])).toEqual(["a@example.com", "b@example.org"]);
    expect(failure(() => normalizeAttendees(["not-an-address"]))?.statusCode).toBe(400);
    expect(failure(() => normalizeAttendees("a@example.com"))?.statusCode).toBe(400);
    expect(failure(() => normalizeAttendees(Array.from({ length: 101 }, (_, index) => `u${index}@example.com`)))?.statusCode).toBe(400);
  });

  it("bounds string lists and shortcut maps", () => {
    expect(boundedStringList(["a", " a ", "b", 5, ""], ["fallback"])).toEqual(["a", "b"]);
    expect(boundedStringList("nope", ["fallback"])).toEqual(["fallback"]);
    expect(boundedStringList(["x".repeat(500)], [])[0]?.length).toBe(200);
    expect(boundedStringList(Array.from({ length: 100 }, (_, index) => `s${index}`), []).length).toBe(24);
    expect(sanitizeShortcuts({ compose: "c", bad: 5, long: "x".repeat(101) })).toEqual({ compose: "c" });
    expect(sanitizeShortcuts([1, 2])).toEqual({});
    expect(Object.keys(sanitizeShortcuts(Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`k${index}`, "v"])))).length).toBe(50);
  });
});

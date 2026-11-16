import { describe, expect, it } from "vitest";
import { escapeLike, isValidIsoDate, parseWorkspaceQuery } from "./workspace-query.js";

describe("parseWorkspaceQuery: Arabic keywords", () => {
  it("recognises Arabic filters that never matched before", () => {
    expect(parseWorkspaceQuery("غير مقروء").filters).toEqual(["unread"]);
    expect(parseWorkspaceQuery("اجتماع الغد").filters).toEqual(["meeting"]);
    expect(parseWorkspaceQuery("رسائل اليوم").filters).toEqual(["today"]);
    expect(parseWorkspaceQuery("مرفقات فاتورة").filters).toEqual(["has_attachment"]);
    expect(parseWorkspaceQuery("مهام هذا الأسبوع").filters).toEqual(["this_week", "has_task"]);
    expect(parseWorkspaceQuery("موعد نهائي شخصي").filters).toEqual(["deadline", "personal"]);
  });

  it("removes the matched keywords from the free-text terms and keeps the rest", () => {
    expect(parseWorkspaceQuery("غير مقروء فاتورة اليوم").terms).toBe("فاتورة");
    expect(parseWorkspaceQuery("unread invoice today").terms).toBe("invoice");
  });

  it("does not match keywords inside longer words", () => {
    expect(parseWorkspaceQuery("باليوم").filters).toEqual([]);
    expect(parseWorkspaceQuery("untasked mailbox").filters).toEqual([]);
  });

  it("does not treat the Arabic word 'من' inside another word as a sender filter", () => {
    expect(parseWorkspaceQuery("مرض مزمن حاد").filters).toEqual([]);
    expect(parseWorkspaceQuery("رسالة من ahmed@example.com").filters).toEqual(["from:ahmed@example.com"]);
    expect(parseWorkspaceQuery("from:bob").filters).toEqual(["from:bob"]);
  });
});

describe("parseWorkspaceQuery: structured filters", () => {
  it("parses priority, folder and dates in English and Arabic", () => {
    expect(parseWorkspaceQuery("priority:high folder:inbox after:2026-01-05 before:2026-02-01").filters).toEqual(["priority:high", "folder:inbox", "after:2026-01-05", "before:2026-02-01"]);
    expect(parseWorkspaceQuery("أولوية عالية مجلد الوارد").filters).toEqual(["priority:عالية", "folder:الوارد"]);
  });

  it("ignores impossible dates instead of crashing the query later", () => {
    expect(parseWorkspaceQuery("after:2026-13-45").filters).toEqual([]);
    expect(parseWorkspaceQuery("before:2026-02-30").filters).toEqual([]);
    expect(isValidIsoDate("2026-02-28")).toBe(true);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("26-2-3")).toBe(false);
  });

  it("keeps the previous English behaviour", () => {
    const plan = parseWorkspaceQuery("  Unread   STARRED invoice from:bob  ");
    expect(plan.raw).toBe("Unread STARRED invoice from:bob");
    expect(plan.filters).toEqual(["unread", "starred", "from:bob"]);
    expect(plan.terms).toBe("invoice");
  });
});

describe("escapeLike", () => {
  it("makes %, _ and backslash literal", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("snake_case")).toBe("snake\\_case");
    expect(escapeLike("a\\b")).toBe("a\\\\b");
    expect(escapeLike("plain text")).toBe("plain text");
  });
});

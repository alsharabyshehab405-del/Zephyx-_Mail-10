import { describe, expect, it } from "vitest";
import { MAX_STORED_URL_FINDINGS, prioritizeUrlFindings } from "./url-priority.js";

type Finding = { host: string; verdict: "safe" | "suspicious" | "malicious" };

describe("prioritizeUrlFindings", () => {
  it("puts malicious first, then suspicious, then safe, keeping the original order inside each group", () => {
    const input: Finding[] = [
      { host: "a", verdict: "safe" }, { host: "b", verdict: "suspicious" }, { host: "c", verdict: "malicious" },
      { host: "d", verdict: "safe" }, { host: "e", verdict: "malicious" }, { host: "f", verdict: "suspicious" },
    ];
    expect(prioritizeUrlFindings(input).map((item) => item.host)).toEqual(["c", "e", "b", "f", "a", "d"]);
    expect(input.map((item) => item.host)).toEqual(["a", "b", "c", "d", "e", "f"]); // input untouched
  });

  it("keeps a malicious link that follows 60 harmless ones inside the first 50", () => {
    const input: Finding[] = [...Array.from({ length: 60 }, (_, index) => ({ host: `ok${index}`, verdict: "safe" as const })), { host: "evil", verdict: "malicious" }];
    expect(input.slice(0, 50).some((item) => item.host === "evil")).toBe(false); // the old behaviour
    expect(prioritizeUrlFindings(input).slice(0, 50)[0]?.host).toBe("evil");
  });

  it("bounds what is stored without losing the severe findings", () => {
    const input: Finding[] = [...Array.from({ length: 500 }, (_, index) => ({ host: `ok${index}`, verdict: "safe" as const })), { host: "evil", verdict: "malicious" }];
    const stored = prioritizeUrlFindings(input).slice(0, MAX_STORED_URL_FINDINGS);
    expect(stored.length).toBe(100);
    expect(stored[0]?.host).toBe("evil");
  });
});

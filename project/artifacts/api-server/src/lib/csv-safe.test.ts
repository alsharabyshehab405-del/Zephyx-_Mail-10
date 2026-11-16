import { describe, expect, it } from "vitest";
import { csvEscape } from "./csv-safe.js";

describe("csvEscape", () => {
  it("neutralizes spreadsheet formulas", () => {
    expect(csvEscape('=HYPERLINK("https://evil.example","x")')).toBe('"\'=HYPERLINK(""https://evil.example"",""x"")"');
    expect(csvEscape("=1+1")).toBe("'=1+1");
    expect(csvEscape("+SUM(A1:A9)")).toBe("'+SUM(A1:A9)");
    expect(csvEscape("-2+3")).toBe("'-2+3");
    expect(csvEscape("@cmd")).toBe("'@cmd");
    expect(csvEscape("\t=1")).toBe("'\t=1");
  });

  it("keeps ordinary values and applies RFC 4180 quoting", () => {
    expect(csvEscape("plain")).toBe("plain");
    expect(csvEscape("2026-01-01T00:00:00.000Z")).toBe("2026-01-01T00:00:00.000Z");
    expect(csvEscape("a,b")).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape("line1\nline2")).toBe('"line1\nline2"');
    expect(csvEscape("محمد أحمد")).toBe("محمد أحمد");
    expect(csvEscape("organization / 123")).toBe("organization / 123");
  });

  it("renders null and undefined as empty cells", () => {
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(undefined)).toBe("");
    expect(csvEscape(0)).toBe("0");
  });
});

import { describe, expect, it } from "vitest";
import { requireUuidParam } from "./uuid-param.js";

function failure(run: () => unknown): (Error & { statusCode?: number }) | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error as Error & { statusCode?: number };
  }
}

describe("requireUuidParam", () => {
  it("returns well-formed UUIDs unchanged (random, nil-like and upper-case ones too)", () => {
    for (const id of ["3f2b8c1e-5d4a-4b6c-8e7f-123456789abc", "00000000-0000-0000-0000-000000000000", "3F2B8C1E-5D4A-4B6C-8E7F-123456789ABC"]) {
      expect(requireUuidParam(id, "organization id")).toBe(id);
    }
  });

  it("turns anything else into a 400 instead of a database error", () => {
    for (const bad of ["abc", "", "personal", "3f2b8c1e-5d4a-4b6c-8e7f-123456789ab", "3f2b8c1e5d4a4b6c8e7f123456789abc", "' OR 1=1 --", "3f2b8c1e-5d4a-4b6c-8e7f-123456789abc/../x", undefined, null, 42, ["3f2b8c1e-5d4a-4b6c-8e7f-123456789abc"]]) {
      const error = failure(() => requireUuidParam(bad, "organization id"));
      expect(error?.statusCode).toBe(400);
      expect(error?.message).toBe("Invalid organization id");
    }
  });
});

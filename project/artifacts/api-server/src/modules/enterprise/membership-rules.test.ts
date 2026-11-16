import { describe, expect, it } from "vitest";
import { OWNER_CHANGE_MESSAGE, assertMembershipChangeAllowed, nextResolvedAt } from "./membership-rules.js";

function failure(run: () => void): (Error & { statusCode?: number }) | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error as Error & { statusCode?: number };
  }
}

describe("assertMembershipChangeAllowed", () => {
  it("refuses to change an existing owner (the addMember upsert bypass)", () => {
    for (const next of ["admin", "security_analyst", "auditor", "member"]) {
      const error = failure(() => assertMembershipChangeAllowed("owner", next));
      expect(error?.statusCode).toBe(400);
      expect(error?.message).toBe(OWNER_CHANGE_MESSAGE);
    }
  });

  it("refuses to make anyone owner", () => {
    expect(failure(() => assertMembershipChangeAllowed("member", "owner"))?.statusCode).toBe(400);
    expect(failure(() => assertMembershipChangeAllowed(undefined, "owner"))?.statusCode).toBe(400);
  });

  it("allows ordinary role changes and new members", () => {
    expect(failure(() => assertMembershipChangeAllowed("member", "admin"))).toBe(undefined);
    expect(failure(() => assertMembershipChangeAllowed("admin", "member"))).toBe(undefined);
    expect(failure(() => assertMembershipChangeAllowed(undefined, "auditor"))).toBe(undefined);
    expect(failure(() => assertMembershipChangeAllowed(null, "member"))).toBe(undefined);
  });
});

describe("nextResolvedAt", () => {
  const earlier = new Date("2026-01-01T00:00:00Z");
  const now = new Date("2026-02-02T00:00:00Z");

  it("leaves the column alone when the patch has no status", () => {
    expect(nextResolvedAt({ status: "open", resolvedAt: null }, undefined, now)).toBe(undefined);
  });

  it("sets the time when an incident becomes resolved", () => {
    expect(nextResolvedAt({ status: "investigating", resolvedAt: null }, "resolved", now)).toBe(now);
  });

  it("keeps the original time when an already resolved incident is patched again", () => {
    expect(nextResolvedAt({ status: "resolved", resolvedAt: earlier }, "resolved", now)).toBe(earlier);
  });

  it("clears the time when a resolved incident is re-opened or moved to another status", () => {
    for (const status of ["open", "investigating", "contained"]) {
      expect(nextResolvedAt({ status: "resolved", resolvedAt: earlier }, status, now)).toBe(null);
    }
  });
});

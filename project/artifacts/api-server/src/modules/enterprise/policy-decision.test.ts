import { describe, expect, it } from "vitest";
import { decidePolicyAction, domainMatchesEntry, type EvaluablePolicy } from "./policy-decision.js";

function policy(id: string, overrides: Partial<EvaluablePolicy> = {}): EvaluablePolicy {
  return { id, riskThreshold: 80, linkAction: "warn", attachmentAction: "quarantine", senderAction: "warn", allowlist: [], blocklist: [], ...overrides };
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

describe("domainMatchesEntry", () => {
  it("matches the domain itself and its subdomains only", () => {
    expect(domainMatchesEntry("example.com", "example.com")).toBe(true);
    expect(domainMatchesEntry("mail.example.com", "example.com")).toBe(true);
    expect(domainMatchesEntry("notexample.com", "example.com")).toBe(false);
    expect(domainMatchesEntry("example.com.evil.io", "example.com")).toBe(false);
  });
});

describe("decidePolicyAction", () => {
  it("blocks when ANY policy lists the domain, whatever the order and whatever other policies say", () => {
    const policies = [
      policy("a-threshold", { riskThreshold: 10, linkAction: "allow" }),
      policy("b-allow", { allowlist: ["evil.example"] }),
      policy("c-block", { blocklist: ["evil.example"] }),
    ];
    for (const ordering of permutations(policies)) {
      const decision = decidePolicyAction(ordering, "mail.evil.example", 95, "link");
      expect(decision.action).toBe("block");
      expect(decision.policyId).toBe("c-block");
    }
  });

  it("lets an allowlist beat the risk threshold when nothing blocks", () => {
    const decision = decidePolicyAction([policy("p1", { allowlist: ["partner.example"] }), policy("p2", { riskThreshold: 0, linkAction: "block" })], "partner.example", 99, "link");
    expect(decision.action).toBe("allow");
    expect(decision.policyId).toBe("p1");
  });

  it("uses the strictest action among policies whose threshold is reached, independent of order", () => {
    const policies = [
      policy("p1", { riskThreshold: 50, linkAction: "warn" }),
      policy("p2", { riskThreshold: 60, linkAction: "quarantine" }),
      policy("p3", { riskThreshold: 95, linkAction: "block" }),
    ];
    for (const ordering of permutations(policies)) {
      const decision = decidePolicyAction(ordering, "x.example", 70, "link");
      expect(decision.action).toBe("quarantine");
      expect(decision.policyId).toBe("p2");
    }
    expect(decidePolicyAction(policies, "x.example", 99, "link").action).toBe("block");
  });

  it("picks the action of the requested signal and breaks ties by the lowest policy id", () => {
    const a = policy("b", { attachmentAction: "block", senderAction: "allow" });
    const b = policy("a", { attachmentAction: "block", senderAction: "allow" });
    expect(decidePolicyAction([a, b], "x.example", 90, "attachment")).toEqual({ action: "block", reason: "Risk score reached policy threshold 80", policyId: "a" });
    expect(decidePolicyAction([a, b], "x.example", 90, "sender").action).toBe("allow");
  });

  it("allows when no policy matches (below every threshold, no lists)", () => {
    expect(decidePolicyAction([policy("p1")], "x.example", 79, "link")).toEqual({ action: "allow", reason: "No matching enterprise policy", policyId: null });
    expect(decidePolicyAction([], "x.example", 100, "link").policyId).toBe(null);
  });

  it("keeps the single-policy behaviour of the previous implementation", () => {
    expect(decidePolicyAction([policy("p", { blocklist: ["a.example"], allowlist: ["a.example"] })], "a.example", 0, "link").action).toBe("block");
    expect(decidePolicyAction([policy("p", { allowlist: ["a.example"] })], "a.example", 100, "attachment").action).toBe("allow");
    expect(decidePolicyAction([policy("p")], "a.example", 80, "attachment").action).toBe("quarantine");
  });
});

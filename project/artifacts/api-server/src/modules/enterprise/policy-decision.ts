// Pure decision logic for enterprise email policies (no database), so it can be unit-tested.

export type PolicyAction = "allow" | "warn" | "quarantine" | "block";
export type PolicySignal = "link" | "attachment" | "sender";

export interface EvaluablePolicy {
  id: string;
  riskThreshold: number;
  linkAction: PolicyAction;
  attachmentAction: PolicyAction;
  senderAction: PolicyAction;
  allowlist: readonly string[];
  blocklist: readonly string[];
}

export interface PolicyDecision {
  action: PolicyAction;
  reason: string;
  policyId: string | null;
}

const SEVERITY: Record<PolicyAction, number> = { allow: 0, warn: 1, quarantine: 2, block: 3 };

export function domainMatchesEntry(domain: string, entry: string): boolean {
  return domain === entry || domain.endsWith(`.${entry}`);
}

/**
 * Decision over ALL applicable policies, independent of the order the database returns them in. Previously the first
 * policy that matched *any* condition won, so with several policies the outcome depended on row order and a blocklist
 * entry in one policy could be ignored because another policy's risk threshold matched first.
 *
 *   1. a blocklist match in any policy            -> block
 *   2. else an allowlist match in any policy      -> allow
 *   3. else policies whose risk threshold is met  -> the strictest action for this signal (allow < warn < quarantine < block)
 *   4. else                                       -> allow
 * Ties are resolved by the lowest policy id so the reported policyId is stable.
 */
export function decidePolicyAction(
  policies: readonly EvaluablePolicy[],
  domain: string,
  riskScore: number,
  signal: PolicySignal,
): PolicyDecision {
  const ordered = [...policies].sort((a, b) => a.id.localeCompare(b.id));

  const blocking = ordered.find((policy) => policy.blocklist.some((entry) => domainMatchesEntry(domain, entry)));
  if (blocking) return { action: "block", reason: "Sender domain is on the organization blocklist", policyId: blocking.id };

  const allowing = ordered.find((policy) => policy.allowlist.some((entry) => domainMatchesEntry(domain, entry)));
  if (allowing) return { action: "allow", reason: "Sender domain is on the organization allowlist", policyId: allowing.id };

  let strictest: { policy: EvaluablePolicy; action: PolicyAction } | null = null;
  for (const policy of ordered) {
    if (riskScore < policy.riskThreshold) continue;
    const action = policy[`${signal}Action`];
    if (!strictest || SEVERITY[action] > SEVERITY[strictest.action]) strictest = { policy, action };
  }
  if (strictest) {
    return { action: strictest.action, reason: `Risk score reached policy threshold ${strictest.policy.riskThreshold}`, policyId: strictest.policy.id };
  }
  return { action: "allow", reason: "No matching enterprise policy", policyId: null };
}

import { describe, expect, it } from "vitest";
import { AiRequestPolicy, countsTowardCircuit } from "./ai-policy.js";
import { emptyProviderOutputError, providerHttpError } from "./ai-errors.js";

const config = { timeoutMs: 200, maxRetries: 1, failureThreshold: 3, circuitOpenMs: 60_000, maxRequestsPerWindow: 100, maxInputTokensPerWindow: 1_000_000, windowMs: 60_000 };

async function run(policy: AiRequestPolicy, scopeKey: string, request: () => Promise<string>): Promise<unknown> {
  try {
    return await policy.execute({ scopeKey, inputText: "hi", consentGranted: true, request });
  } catch (error) {
    return error;
  }
}

describe("AI circuit breaker health accounting", () => {
  it("three prompts rejected with 400 or filtered do NOT disable the AI for other users", async () => {
    const policy = new AiRequestPolicy(config);
    await run(policy, "user:a", async () => { throw providerHttpError(400); });
    await run(policy, "user:a", async () => { throw emptyProviderOutputError(); });
    await run(policy, "user:a", async () => { throw providerHttpError(422); });
    expect(await run(policy, "user:b", async () => "fine")).toBe("fine");
    expect(policy.getSnapshot().failures).toBe(0);
  });

  it("real provider failures still open the circuit (5xx, 429, 401/403)", async () => {
    const policy = new AiRequestPolicy({ ...config, maxRetries: 0 });
    await run(policy, "user:a", async () => { throw providerHttpError(500); });
    await run(policy, "user:a", async () => { throw providerHttpError(429); });
    await run(policy, "user:a", async () => { throw providerHttpError(403); });
    const blocked = (await run(policy, "user:b", async () => "never")) as { code?: string };
    expect(blocked.code).toBe("AI_CIRCUIT_OPEN");
  });

  it("does not retry errors flagged as non-retryable, but still retries transient ones", async () => {
    const policy = new AiRequestPolicy(config);
    let permanentCalls = 0;
    await run(policy, "user:a", async () => { permanentCalls += 1; throw providerHttpError(401); });
    expect(permanentCalls).toBe(1);
    let transientCalls = 0;
    await run(policy, "user:b", async () => { transientCalls += 1; throw providerHttpError(500); });
    expect(transientCalls).toBe(2);
  });

  it("counts plain network errors and timeouts as provider failures", () => {
    expect(countsTowardCircuit(new Error("socket hang up"))).toBe(true);
    expect(countsTowardCircuit(Object.assign(new Error("t"), { statusCode: 504 }))).toBe(true);
    expect(countsTowardCircuit(Object.assign(new Error("x"), { statusCode: 400 }))).toBe(false);
    expect(countsTowardCircuit(Object.assign(new Error("x"), { statusCode: 502, countsTowardCircuit: false }))).toBe(false);
  });
});

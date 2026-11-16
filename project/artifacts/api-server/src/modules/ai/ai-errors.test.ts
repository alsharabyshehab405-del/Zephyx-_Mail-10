import { describe, expect, it } from "vitest";
import { emptyProviderOutputError, mapProviderFailure, providerHttpError } from "./ai-errors.js";

describe("mapProviderFailure", () => {
  it("keeps request-specific rejections out of the provider-health bucket", () => {
    for (const status of [400, 404, 413, 422]) {
      expect(mapProviderFailure(status)).toMatchObject({ statusCode: 422, retryable: false, countsTowardCircuit: false });
    }
  });

  it("treats rate limits, auth problems and outages as provider health", () => {
    expect(mapProviderFailure(429)).toMatchObject({ statusCode: 429, retryable: false, countsTowardCircuit: true });
    expect(mapProviderFailure(401)).toMatchObject({ statusCode: 503, retryable: false, countsTowardCircuit: true });
    expect(mapProviderFailure(403)).toMatchObject({ statusCode: 503, retryable: false, countsTowardCircuit: true });
    expect(mapProviderFailure(500)).toMatchObject({ statusCode: 502, retryable: true, countsTowardCircuit: true });
    expect(mapProviderFailure(503)).toMatchObject({ statusCode: 502, retryable: true, countsTowardCircuit: true });
    expect(mapProviderFailure(408)).toMatchObject({ statusCode: 504, retryable: true, countsTowardCircuit: true });
  });

  it("builds errors that carry the flags and never leak the provider body", () => {
    const error = providerHttpError(400) as Error & { statusCode?: number; countsTowardCircuit?: boolean };
    expect(error.statusCode).toBe(422);
    expect(error.countsTowardCircuit).toBe(false);
    expect(error.message).toBe("The AI service could not process this request");
    expect((emptyProviderOutputError() as Error & { statusCode?: number }).statusCode).toBe(422);
  });
});

// Error mapping for the AI provider (dependency-free, unit-tested).
//
// Every non-OK provider answer used to become `statusCode: 502`, and so did "no text returned". The policy retries and counts
// 5xx as provider failures, and its circuit breaker is GLOBAL: three prompts that Gemini rejected (400) or filtered (empty
// answer) were enough for one user to switch the AI features off for everybody for a minute.

export type ProviderFailure = { statusCode: number; message: string; retryable: boolean; countsTowardCircuit: boolean };

export function mapProviderFailure(status: number): ProviderFailure {
  if (status === 429) return { statusCode: 429, message: "The AI service is busy, try again shortly", retryable: false, countsTowardCircuit: true };
  if (status === 408 || status === 425) return { statusCode: 504, message: "AI service is temporarily unavailable", retryable: true, countsTowardCircuit: true };
  if (status === 401 || status === 403) return { statusCode: 503, message: "AI service is not available", retryable: false, countsTowardCircuit: true }; // key/permission problem: affects everybody
  if (status >= 400 && status < 500) return { statusCode: 422, message: "The AI service could not process this request", retryable: false, countsTowardCircuit: false }; // specific to this request
  return { statusCode: 502, message: "AI service is temporarily unavailable", retryable: true, countsTowardCircuit: true };
}

export function providerHttpError(status: number): Error {
  const { message, ...flags } = mapProviderFailure(status);
  return Object.assign(new Error(message), flags);
}

/** The provider answered 200 without text (typically a safety block on this particular prompt): not a provider outage. */
export function emptyProviderOutputError(): Error {
  return Object.assign(new Error("The AI service returned no usable text for this request"), { statusCode: 422, retryable: false, countsTowardCircuit: false });
}

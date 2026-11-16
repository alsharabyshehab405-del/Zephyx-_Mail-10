// Dependency-free helper that puts a deadline on outbound HTTP calls.
//
// Several integrations (Google token/Gmail APIs, the chat proxy) called fetch() without any signal, so a stalled
// upstream kept the request - and, for Gmail sync, its lock - open until undici's own multi-minute defaults fired.

export const DEFAULT_EXTERNAL_API_TIMEOUT_MS = 20_000;

export class UpstreamTimeoutError extends Error {
  readonly statusCode = 504;

  constructor(
    readonly label: string,
    readonly timeoutMs: number,
  ) {
    super(`${label} request timed out after ${timeoutMs} ms`);
    this.name = "UpstreamTimeoutError";
  }
}

/** Deadline for outbound calls; override with EXTERNAL_API_TIMEOUT_MS (1000-120000), invalid values fall back to the default. */
export function externalApiTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env["EXTERNAL_API_TIMEOUT_MS"];
  if (!raw) return DEFAULT_EXTERNAL_API_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1_000 && value <= 120_000 ? value : DEFAULT_EXTERNAL_API_TIMEOUT_MS;
}

/**
 * fetch() with a deadline covering the response headers and body. A deadline hit is reported as UpstreamTimeoutError
 * (statusCode 504); an abort requested by the caller's own signal is passed through unchanged.
 */
export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  options: { label: string; timeoutMs?: number },
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? externalApiTimeoutMs();
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  try {
    return await fetch(input, { ...init, signal });
  } catch (error) {
    if (deadline.aborted && !init.signal?.aborted) throw new UpstreamTimeoutError(options.label, timeoutMs);
    throw error;
  }
}

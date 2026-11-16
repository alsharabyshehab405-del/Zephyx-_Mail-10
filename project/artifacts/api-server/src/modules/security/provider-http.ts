// Retry policy for external provider calls (dependency-free).

/** Only transient statuses are worth retrying; a 400/401/403/404 will fail identically every time (and 401s lock keys). */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

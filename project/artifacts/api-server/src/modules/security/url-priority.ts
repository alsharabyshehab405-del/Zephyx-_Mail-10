// Ordering of URL findings by severity (dependency-free).

export const MAX_STORED_URL_FINDINGS = 100;

const RANK: Record<string, number> = { malicious: 0, suspicious: 1, safe: 2 };

/**
 * Most severe first, original order kept inside a severity. Findings used to be cut to "the first N" (50 for the URL
 * intelligence provider), so a message that listed 50 harmless links before a malicious one hid it from the provider
 * and from the stored analysis. Risk scoring itself always sees every finding.
 */
export function prioritizeUrlFindings<T extends { verdict: string }>(findings: readonly T[]): T[] {
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => (RANK[a.finding.verdict] ?? 3) - (RANK[b.finding.verdict] ?? 3) || a.index - b.index)
    .map((entry) => entry.finding);
}

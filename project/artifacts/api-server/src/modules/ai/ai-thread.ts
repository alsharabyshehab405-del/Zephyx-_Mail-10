// Builds the text of an email thread for the AI provider (dependency-free).

const SEPARATOR = "\n\n---\n\n";

/**
 * Newest messages win the character budget. The text used to be the whole thread joined oldest-first and then cut at
 * the limit, so for a long thread the provider saw the beginning and never the latest messages - the ones a summary or a
 * reply suggestion is actually about. Chronological order is kept in the result.
 */
export function buildThreadText(
  rows: ReadonlyArray<{ fromEmail: string; subject: string; bodyText: string | null }>,
  maxChars = 40_000,
  perMessageChars = 8_000,
): string {
  const blocks = rows.map((row) => `From: ${row.fromEmail}\nSubject: ${row.subject}\n${(row.bodyText ?? "").slice(0, perMessageChars)}`);
  const kept: string[] = [];
  let used = 0;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    const cost = block.length + (kept.length ? SEPARATOR.length : 0);
    if (used + cost > maxChars) {
      if (kept.length === 0) kept.push(block.slice(0, maxChars));
      break;
    }
    kept.push(block);
    used += cost;
  }
  return kept.reverse().join(SEPARATOR);
}

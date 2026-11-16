// Dependency-free domain helpers for spoofing checks.

// Second-level labels that, under a two-letter country TLD, belong to the public suffix (co.uk, com.au, ac.jp, gov.sa ...).
const GENERIC_SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne", "go", "gob", "mil", "nom", "ltd", "plc", "sch"]);

/**
 * Registrable ("organizational") domain. It used to be the last two labels, so mail.example.co.uk and evil.co.uk both
 * became "co.uk" and a From / Return-Path mismatch between two different companies was not detected. This keeps three
 * labels under common country-code second-level suffixes; it is a heuristic, not the full Public Suffix List.
 */
export function registrableDomain(domain: string | null): string | null {
  if (!domain) return null;
  const parts = domain.split(".").filter(Boolean);
  if (parts.length < 2) return domain;
  const tld = parts[parts.length - 1]!;
  const second = parts[parts.length - 2]!;
  if (parts.length >= 3 && tld.length === 2 && GENERIC_SECOND_LEVEL.has(second)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

import { createHash } from "node:crypto";

/**
 * Stable fingerprint of a message for threat-campaign correlation (sender domain + subject + start of the body).
 *
 * The whitespace normalisation used to be written as /\\s+/g in the source, i.e. "a backslash followed by s's" instead
 * of "any whitespace", so it never normalised anything and the same campaign mail produced different fingerprints
 * whenever its spacing or line breaks differed. NOTE: fingerprints already stored by the old code will not match the
 * new ones for texts containing repeated whitespace; those messages simply start new campaign rows.
 */
export function campaignFingerprint(subject: string, domain: string, body: string): string {
  const normalize = (value: string, limit: number) => value.trim().toLowerCase().replace(/\s+/g, " ").slice(0, limit);
  return createHash("sha256").update(`${domain}|${normalize(subject, 160)}|${normalize(body, 240)}`).digest("hex");
}

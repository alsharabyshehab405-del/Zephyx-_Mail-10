// Redaction applied before text leaves the system for an external AI provider (dependency-free, unit-tested).
//
// Bug fixed: the credential rule was written with a NON-capturing group `(?:password|...)` but replaced with "$1: [redacted]".
// JavaScript leaves "$1" literally when the group does not exist, so "password: hunter2" reached the provider as
// "$1: [redacted]" - the secret was removed, but so was the word "password", which is exactly the signal a phishing
// analyst needs to recognise a credential-harvesting message.

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const LONG_NUMBER = /\b\d{12,19}\b/g;
const BEARER = /Bearer\s+\S+/gi;
const CREDENTIAL = /(password|passwd|passcode|otp|secret|api[- ]?key)\s*[:=]\s*\S+/gi;
const TOKEN = /\b(?:sk|ghp|xoxb|AIza)[A-Za-z0-9_-]{10,}\b/g;

/** Light-weight redaction for text written by the provider itself (answers, recommendations). */
export function sanitizeProviderText(value: string, maxLength: number): string {
  return value
    .replaceAll("\u0000", "")
    .replace(EMAIL, "[redacted-email]")
    .replace(BEARER, "Bearer [redacted]")
    .replace(CREDENTIAL, "$1: [redacted]")
    .slice(0, maxLength);
}

/** Full redaction for message content that is sent to the provider. */
export function redactedText(value: string | null | undefined, maxLength: number): string {
  return (value ?? "")
    .replaceAll("\u0000", "")
    .replace(EMAIL, "[redacted-email]")
    .replace(PHONE, "[redacted-phone]")
    .replace(LONG_NUMBER, "[redacted-number]")
    .replace(BEARER, "Bearer [redacted]")
    .replace(CREDENTIAL, "$1: [redacted]")
    .replace(TOKEN, "[redacted-token]")
    .slice(0, maxLength);
}

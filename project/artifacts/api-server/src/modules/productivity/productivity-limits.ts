// Input validation helpers for the productivity endpoints (dependency-free, unit-tested).
// The service stored whatever it was given: unbounded text (up to the 10 MB body limit per record), arbitrary enum values
// (surfacing as database errors -> HTTP 500), malformed ids/dates (also 500) and unbounded result sets.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // the shape PostgreSQL accepts
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

function badRequest(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export const TASK_STATUSES = ["open", "completed"] as const;
export const FOLLOW_UP_STATUSES = ["open", "snoozed", "completed", "dismissed"] as const;

export const LIMITS = {
  templateName: 200, templateSubject: 998, templateHtml: 200_000, templateText: 100_000,
  taskTitle: 500, taskNotes: 20_000, eventTitle: 500, eventDescription: 20_000, eventLocation: 500,
  followUpNote: 5_000, attendees: 100, listItem: 200, shortcuts: 50, shortcutText: 100,
} as const;

/** A path/body id that is not a UUID can never exist: report "not found" instead of letting PostgreSQL fail with a 500. */
export function assertUuid(value: unknown, notFoundMessage: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw Object.assign(new Error(notFoundMessage), { statusCode: 404 });
  return value;
}

export function boundedText(value: unknown, field: string, max: number, required = false): string {
  const text = String(value ?? "").trim();
  if (required && !text) badRequest(`${field} is required`);
  if (text.length > max) badRequest(`${field} must be at most ${max} characters`);
  return text;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) badRequest(`Invalid ${field}`);
  return value as T;
}

export function parseQueryDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) badRequest(`Invalid ${field} date`);
  return date;
}

export function normalizeAttendees(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) badRequest("attendees must be a list");
  if (value.length > LIMITS.attendees) badRequest(`At most ${LIMITS.attendees} attendees are allowed`);
  return Array.from(new Set(value.map((item) => {
    const address = String(item ?? "").trim();
    if (address.length > 320 || !EMAIL.test(address)) badRequest("Invalid attendee address");
    return address;
  })));
}

export function sanitizeShortcuts(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key, item]) => typeof item === "string" && key.length > 0 && key.length <= LIMITS.shortcutText && item.length <= LIMITS.shortcutText)
    .slice(0, LIMITS.shortcuts) as Array<[string, string]>;
  return Object.fromEntries(entries);
}

export function boundedStringList(value: unknown, fallback: string[], maxItems = 24, maxLength: number = LIMITS.listItem): string[] {
  if (!Array.isArray(value)) return fallback;
  const items = value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter((item) => item.length > 0).map((item) => item.slice(0, maxLength));
  return Array.from(new Set(items)).slice(0, maxItems);
}

// Path-parameter UUID check (dependency-free, unit-tested).
//
// A path id that is not a UUID can never match a row, but it used to reach PostgreSQL, whose "invalid input syntax for type
// uuid" error (22P02) carries no statusCode and was therefore answered with HTTP 500. The shape check mirrors what
// PostgreSQL itself accepts (8-4-4-4-12 hex digits), so no id the database could hold is rejected.

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireUuidParam(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID_SHAPE.test(value)) {
    throw Object.assign(new Error(`Invalid ${label}`), { statusCode: 400 });
  }
  return value;
}

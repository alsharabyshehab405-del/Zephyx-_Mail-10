// CSV cell escaping for exports that people open in spreadsheet software.
//
// Besides RFC 4180 quoting, cells that start with = + - @ (or TAB/CR) are prefixed with an apostrophe: Excel/LibreOffice/
// Sheets would otherwise evaluate them as formulas (CSV injection). The security report contains values controlled by
// other people (member display names, user-agent/device names), e.g. a member called `=HYPERLINK("https://evil","x")`.

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function csvEscape(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

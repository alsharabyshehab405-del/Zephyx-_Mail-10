// Smart-inbox query parser and LIKE escaping (dependency-free, unit-tested).
//
// Bug fixed: the keywords were matched with /\b(...)\b/. In JavaScript \b only knows ASCII word characters, so a
// boundary never exists next to an Arabic letter: "غير مقروء", "اجتماع", "اليوم" ... never matched and the Arabic half of the
// smart search was dead. The Arabic word "من" ("from") was also matched inside other words ("مزمن حاد" became a
// sender filter "حاد"). Unicode-aware boundaries are used instead.

const BEFORE = "(?<![\\p{L}\\p{N}_])";
const AFTER = "(?![\\p{L}\\p{N}_])";
const keyword = (alternatives: string, flags = "iu") => new RegExp(`${BEFORE}(?:${alternatives})${AFTER}`, flags);
const prefixed = (labels: string, value: string, flags = "iu") => new RegExp(`${BEFORE}(?:${labels})[:\\s]+(${value})`, flags);

const FOLDERS = "inbox|sent|archive|trash|drafts|spam|الوارد|المرسل|الأرشيف|المحذوفات|المسودات|مزعج";
const PRIORITIES = "high|normal|low|عالية|متوسطة|منخفضة";

const KEYWORD_FILTERS: Array<[string, RegExp]> = [
  ["unread", keyword("unread|غير مقروء|غير مقروءة")],
  ["starred", keyword("starred|مهم|مميزة")],
  ["has_attachment", keyword("attachment|attachments|مرفق|مرفقات")],
  ["today", keyword("today|اليوم")],
  ["this_week", keyword("this week|هذا الأسبوع")],
  ["has_task", keyword("task|tasks|مهمة|مهام")],
  ["deadline", keyword("deadline|deadlines|due|استحقاق|موعد نهائي")],
  ["personal", keyword("personal|شخصي|شخصية")],
  ["meeting", keyword("meeting|meetings|اجتماع|اجتماعات")],
];

const FROM = prefixed("from|من", "[^\\s]+");
const PRIORITY = prefixed("priority|أولوية", PRIORITIES);
const FOLDER = prefixed("folder|مجلد", FOLDERS);
const AFTER_DATE = prefixed("after|بعد", "\\d{4}-\\d{2}-\\d{2}");
const BEFORE_DATE = prefixed("before|قبل", "\\d{4}-\\d{2}-\\d{2}");
const STRIP_WORDS = keyword("unread|starred|attachment|attachments|today|this week|task|tasks|deadline|deadlines|due|personal|meeting|meetings|غير مقروء|مرفق|اليوم|هذا الأسبوع|أولوية|مجلد|مهمة|مهام|استحقاق|موعد نهائي|شخصي|شخصية|اجتماع|اجتماعات", "giu");

/** A real calendar date in YYYY-MM-DD form ("2026-13-45" matched the old digit-only pattern and crashed the query). */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

export function parseWorkspaceQuery(query: string): { raw: string; terms: string; filters: string[] } {
  const normalized = query.trim().replace(/\s+/g, " ");
  const filters: string[] = [];
  for (const [name, pattern] of KEYWORD_FILTERS) if (pattern.test(normalized)) filters.push(name);
  const from = normalized.match(FROM)?.[1];
  if (from) filters.push(`from:${from}`);
  const priority = normalized.match(PRIORITY)?.[1];
  if (priority) filters.push(`priority:${priority.toLowerCase()}`);
  const folder = normalized.match(FOLDER)?.[1];
  if (folder) filters.push(`folder:${folder.toLowerCase()}`);
  const after = normalized.match(AFTER_DATE)?.[1];
  if (after && isValidIsoDate(after)) filters.push(`after:${after}`);
  const before = normalized.match(BEFORE_DATE)?.[1];
  if (before && isValidIsoDate(before)) filters.push(`before:${before}`);

  const terms = normalized
    .replace(new RegExp(FROM.source, "giu"), " ")
    .replace(new RegExp(PRIORITY.source, "giu"), " ")
    .replace(new RegExp(FOLDER.source, "giu"), " ")
    .replace(new RegExp(`${BEFORE}(?:after|before|بعد|قبل)[:\\s]+\\d{4}-\\d{2}-\\d{2}`, "giu"), " ")
    .replace(STRIP_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { raw: normalized, terms, filters };
}

/** Escapes LIKE/ILIKE metacharacters so "100%" or "snake_case" are searched literally ("_" or "%" alone matched every row). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Checks of values that the schema lets through but that no reference should get: a type that is not
 * a CSL type, an empty id, a date that does not exist (#157).
 *
 * They apply to what is added or changed (`add`, `update`, `edit`, `check --fix`), not to a library
 * file that is read: a value written by another tool must not make the library unreadable, and a field
 * that a change leaves as it is is not checked again. See spec/core/data-model.md.
 */

/** The item types of CSL 1.0.2. */
export const CSL_TYPES: readonly string[] = [
  "article",
  "article-journal",
  "article-magazine",
  "article-newspaper",
  "bill",
  "book",
  "broadcast",
  "chapter",
  "classic",
  "collection",
  "dataset",
  "document",
  "entry",
  "entry-dictionary",
  "entry-encyclopedia",
  "event",
  "figure",
  "graphic",
  "hearing",
  "interview",
  "legal_case",
  "legislation",
  "manuscript",
  "map",
  "motion_picture",
  "musical_score",
  "pamphlet",
  "paper-conference",
  "patent",
  "performance",
  "periodical",
  "personal_communication",
  "post",
  "post-weblog",
  "regulation",
  "report",
  "review",
  "review-book",
  "software",
  "song",
  "speech",
  "standard",
  "thesis",
  "treaty",
  "webpage",
];

const TYPES = new Set(CSL_TYPES);

/** Date fields that the library knows; others are kept as they are. */
const DATE_FIELDS = ["issued", "accessed"] as const;

/** A `raw` date in this form is checked like `date-parts`; other forms are left to citeproc. */
const ISO_RAW_DATE = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/;

/** A value that must not be saved. */
export interface InvalidValue {
  /** `id`, `type`, `issued` or `accessed` */
  field: string;
  /** What is wrong, e.g. `month 13 is not between 1 and 12` */
  message: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one. setUTCFullYear, unlike Date.UTC, does not
  // take the years 0–99 for 1900–1999
  const date = new Date(0);
  date.setUTCFullYear(year, month, 0);
  return date.getUTCDate();
}

/** Months that stand for seasons, as citeproc-js reads them: 13–16 (CSL) and 21–24 (EDTF). */
const isSeason = (month: number) => (month >= 13 && month <= 16) || (month >= 21 && month <= 24);

/** What is wrong with one date, given as year, month and day; undefined if it exists. */
export function checkDateParts(parts: readonly unknown[]): string | undefined {
  if (parts.length > 3) return "a date has at most year, month and day";
  const wrong = parts.find((part) => typeof part === "number" && !Number.isInteger(part));
  if (wrong !== undefined) return `${wrong} is not a whole number`;
  const [year, month, day] = parts;
  if (typeof month !== "number") return undefined;
  if (month < 1 || month > 12) {
    if (isSeason(month) && day === undefined) return undefined;
    return `month ${month} is not between 1 and 12, nor a season (13–16, 21–24) without a day`;
  }
  if (typeof year !== "number" || typeof day !== "number") return undefined;
  if (day < 1 || day > daysInMonth(year, month)) {
    return `day ${day} is not in ${year}-${pad(month)}`;
  }
  return undefined;
}

function checkDate(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { "date-parts": dateParts, raw } = value as Record<string, unknown>;
  if (Array.isArray(dateParts)) {
    for (const parts of dateParts) {
      const problem = Array.isArray(parts) ? checkDateParts(parts) : undefined;
      if (problem) return problem;
    }
  }
  const match = typeof raw === "string" ? ISO_RAW_DATE.exec(raw.trim()) : null;
  if (match) {
    return checkDateParts(
      match
        .slice(1)
        .filter((part) => part !== undefined)
        .map(Number)
    );
  }
  return undefined;
}

function checkType(value: unknown): string | undefined {
  if (typeof value !== "string" || TYPES.has(value)) return undefined;
  return `"${value}" is not a CSL type (such as article-journal, book, chapter, paper-conference, report, thesis, webpage)`;
}

/**
 * Find the values that must not be saved among the fields given. A value of the wrong JSON type is
 * left to the schema, which reports it.
 *
 * @param fields - A reference, or the fields that a change sets
 */
export function findInvalidValues(fields: Record<string, unknown>): InvalidValue[] {
  const issues: InvalidValue[] = [];
  if (typeof fields.id === "string" && fields.id.trim() === "") {
    issues.push({ field: "id", message: "must not be empty" });
  }
  const type = checkType(fields.type);
  if (type) issues.push({ field: "type", message: type });
  for (const field of DATE_FIELDS) {
    const message = checkDate(fields[field]);
    if (message) issues.push({ field, message });
  }
  return issues;
}

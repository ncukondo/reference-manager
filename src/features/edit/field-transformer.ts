import { checkDateParts } from "../../core/csl-json/value-checks.js";
import { isPlainObject } from "../../utils/object.js";

/**
 * Regex for validating ISO partial date strings (YYYY, YYYY-MM, YYYY-MM-DD).
 */
export const ISO_DATE_REGEX = /^\d{4}(-\d{2})?(-\d{2})?$/;

/**
 * Transforms CSL-JSON date fields between internal and edit formats.
 * Internal: { "date-parts": [[2024, 3, 15]] }
 * Edit: "2024-03-15"
 */
export function datePartsToIso(dateParts: number[][]): string {
  if (!dateParts || dateParts.length === 0 || !dateParts[0]) {
    return "";
  }

  const firstPart = dateParts[0];
  const year = firstPart[0];
  const month = firstPart[1];
  const day = firstPart[2];
  const parts: string[] = [String(year)];

  if (month !== undefined) {
    parts.push(String(month).padStart(2, "0"));
  }
  if (day !== undefined) {
    parts.push(String(day).padStart(2, "0"));
  }

  return parts.join("-");
}

/**
 * Transforms ISO date string to CSL-JSON date-parts format.
 * Edit: "2024-03-15"
 * Internal: { "date-parts": [[2024, 3, 15]] }
 */
export function isoToDateParts(isoDate: string): number[][] {
  const parts = isoDate.split("-").map(Number);
  return [parts];
}

/**
 * Transforms a CSL date object to ISO string for editing.
 */
export function transformDateToEdit(
  date: { "date-parts"?: number[][] | undefined } | undefined
): string | undefined {
  if (!date || !date["date-parts"]) {
    return undefined;
  }
  return datePartsToIso(date["date-parts"]);
}

/**
 * Transforms an ISO date string back to CSL date object.
 */
export function transformDateFromEdit(isoDate: string): { "date-parts": number[][] } {
  return {
    "date-parts": isoToDateParts(isoDate),
  };
}

/**
 * A date as the editor shows it: `YYYY`, `YYYY-MM` or `YYYY-MM-DD` if that says all that the date
 * holds, and reads back as the same date. Otherwise the date object itself, so that each of its parts
 * (season, end of a range, `raw`, unknown keys) can be changed or deleted (#157).
 */
export function dateForEdit(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const keys = Object.keys(value);
  const dateParts = value["date-parts"];
  if (keys.length !== 1 || !Array.isArray(dateParts) || dateParts.length !== 1) return value;
  const [parts] = dateParts as unknown[];
  if (!Array.isArray(parts) || parts.length === 0) return value;
  const [year] = parts;
  const shown =
    parts.every((part) => Number.isInteger(part)) &&
    (year as number) >= 1000 &&
    (year as number) <= 9999 &&
    checkDateParts(parts) === undefined;
  return shown ? datePartsToIso(dateParts as number[][]) : value;
}

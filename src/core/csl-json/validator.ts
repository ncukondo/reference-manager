import type { z } from "zod";
import { toVisibleLine } from "../../utils/printable";
import { CslItemSchema, CslLibrarySchema } from "./types";
import type { CslItem, CslLibrary } from "./types";
import { findInvalidValues } from "./value-checks";

type ZodIssue = z.core.$ZodIssue;

/** One schema violation, located by item and field. */
export interface CslValidationIssue {
  /** Citation ID of the item, if it has a usable one */
  id?: string;
  /** Zero-based position in the library; undefined for a single item or for non-array data */
  index?: number;
  /** Field path such as `page` or `author[0].given`; empty when the item itself is invalid */
  field: string;
  /** What is wrong, e.g. `expected string, received null` */
  message: string;
}

/** Data does not match the CSL-JSON schema that the library file must satisfy to be read back. */
export class CslValidationError extends Error {
  readonly issues: CslValidationIssue[];

  constructor(message: string, issues: CslValidationIssue[]) {
    super(message);
    this.name = "CslValidationError";
    this.issues = issues;
  }
}

export interface ValidateCslJsonOptions {
  /** First line of the error message */
  heading?: string;
  /** Last line of the error message */
  footer?: string;
}

const DEFAULT_HEADING = "Invalid CSL-JSON structure";
const MAX_LISTED_ISSUES = 20;
const REQUIRED_FIELDS = new Set(["id", "type"]);

function formatFieldPath(path: PropertyKey[]): string {
  return path.reduce<string>((acc, key) => {
    if (typeof key === "number") return `${acc}[${key}]`;
    return acc === "" ? String(key) : `${acc}.${String(key)}`;
  }, "");
}

function getAtPath(data: unknown, path: PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (value, key) => (value as Record<PropertyKey, unknown> | null | undefined)?.[key],
    data
  );
}

/** Tell the user how to repair the value at `path`. */
function suggestFix(item: unknown, path: PropertyKey[], issue: ZodIssue): string | undefined {
  // A check of its own names the fix in `params.fix` (e.g. `keyword`)
  if (issue.code === "custom" && typeof issue.params?.fix === "string") return issue.params.fix;
  if (issue.code !== "invalid_type" || path.length === 0) return undefined;

  const value = getAtPath(item, path);
  const article = /^[aeiou]/.test(issue.expected) ? "an" : "a";
  const expected = `${article} ${issue.expected}`;

  if (value === undefined) return `add it as ${expected}`;
  if (issue.expected === "string" && (typeof value === "number" || typeof value === "boolean")) {
    return `replace it with "${value}"`;
  }
  if (value === null && !REQUIRED_FIELDS.has(formatFieldPath(path))) {
    return `remove it or replace it with ${expected}`;
  }
  return `replace it with ${expected}`;
}

/** Label an item so that it can be found in the file: its id, else its title. */
function describeItem(item: unknown, id: string | undefined): string {
  if (id !== undefined) return `[${id}]`;
  const title = getAtPath(item, ["title"]);
  return typeof title === "string" ? `(no id, title "${title}")` : "(no id)";
}

function toIssue(
  item: unknown,
  path: PropertyKey[],
  issue: ZodIssue,
  location: { id?: string | undefined; index?: number },
  withFix = true
): { issue: CslValidationIssue; line: string } {
  const itemId = getAtPath(item, ["id"]);
  const id = location.id ?? (typeof itemId === "string" && itemId !== "" ? itemId : undefined);
  const { index } = location;
  const field = formatFieldPath(path);
  const message = issue.message.replace(/^Invalid input: /, "");
  const fix = withFix ? suggestFix(item, path, issue) : undefined;

  const label = describeItem(item, id);
  const position = index === undefined ? "" : ` (item ${index + 1})`;
  const line = `  - ${label}${field && ` ${field}`}: ${message}${position}${fix ? ` → ${fix}` : ""}`;

  return {
    issue: {
      ...(id !== undefined && { id }),
      ...(index !== undefined && { index }),
      field,
      message,
    },
    line,
  };
}

function buildError(
  entries: { issue: CslValidationIssue; line: string }[],
  { heading = DEFAULT_HEADING, footer }: ValidateCslJsonOptions
): CslValidationError {
  const lines = [
    `${heading}:`,
    ...entries.slice(0, MAX_LISTED_ISSUES).map((e) => toVisibleLine(e.line)),
  ];
  if (entries.length > MAX_LISTED_ISSUES) {
    lines.push(`  ... and ${entries.length - MAX_LISTED_ISSUES} more`);
  }
  if (footer) lines.push(footer);
  return new CslValidationError(
    lines.join("\n"),
    entries.map((e) => e.issue)
  );
}

/**
 * Validate CSL-JSON library structure
 * @param data - Data to validate (can be any type)
 * @param options - Text placed around the list of problems in the error message
 * @returns Validated CSL-JSON library
 * @throws CslValidationError naming the item, the field and the fix for each problem
 */
export function validateCslJson(data: unknown, options: ValidateCslJsonOptions = {}): CslLibrary {
  const parseResult = CslLibrarySchema.safeParse(data);

  if (!parseResult.success) {
    const entries = parseResult.error.issues.map((issue) => {
      const [index, ...path] = issue.path;
      if (typeof index !== "number") {
        // The data itself is not an array
        const message = issue.message.replace(/^Invalid input: /, "");
        return { issue: { field: "", message }, line: `  - ${message}` };
      }
      return toIssue((data as unknown[])[index], path, issue, { index });
    });
    throw buildError(entries, options);
  }

  return parseResult.data;
}

interface ValidateCslItemOptions extends ValidateCslJsonOptions {
  /** Names the item when its own `id` may be missing or be the invalid value */
  id?: string;
  /**
   * Suggest how to repair each value (default). Off for a record fetched from a service, which the
   * user cannot repair before it is added
   */
  fixes?: boolean;
}

/** Turn the schema's complaints about a single item into a readable error. */
export function toCslItemError(
  item: unknown,
  error: z.ZodError,
  options: ValidateCslItemOptions = {}
): CslValidationError {
  return buildError(
    error.issues.map((issue) =>
      toIssue(item, issue.path, issue, { id: options.id }, options.fixes !== false)
    ),
    options
  );
}

/**
 * Reject a single item that could not be read back once written to the library file.
 * @throws CslValidationError
 */
export function assertValidCslItem(
  item: unknown,
  options: ValidateCslItemOptions = {}
): asserts item is CslItem {
  const parseResult = CslItemSchema.safeParse(item);
  if (!parseResult.success) throw toCslItemError(item, parseResult.error, options);
}

/**
 * Reject values that the schema lets through but that must not be saved: an unknown type, an empty id,
 * a date that does not exist (`findInvalidValues()`).
 *
 * @param fields - A reference, or the fields that a change sets
 * @throws CslValidationError, worded like the schema's errors
 */
export function assertValidValues(
  fields: Record<string, unknown>,
  options: ValidateCslItemOptions = {}
): void {
  const invalid = findInvalidValues(fields);
  if (invalid.length === 0) return;
  const id = options.id ?? (typeof fields.id === "string" && fields.id ? fields.id : undefined);
  const label = describeItem(fields, id);
  throw buildError(
    invalid.map(({ field, message }) => ({
      issue: { ...(id !== undefined && { id }), field, message },
      line: `  - ${label} ${field}: ${message}`,
    })),
    options
  );
}

const ADD_HEADING = "Cannot add an invalid reference";

/**
 * Reject an item that is to be added: one that the schema rejects, or that has a value that must not
 * be saved (`assertValidValues()`). The id may be absent or empty, as one is made up for it; such an
 * item is named by its title.
 * @throws CslValidationError
 */
export function assertValidNewItem(item: CslItem): void {
  assertValidCslItem({ ...item, id: item?.id || "" }, { heading: ADD_HEADING });
  const { id, ...fields } = item;
  assertValidValues(fields, { ...(id?.trim() && { id }), heading: ADD_HEADING });
}

/**
 * Validate a single CSL-JSON item
 * @param data - Data to validate (can be any type)
 * @returns Validation result with valid flag and errors
 */
export function validateCslItem(data: unknown): {
  valid: boolean;
  data?: CslItem;
  errors?: string[];
} {
  const parseResult = CslItemSchema.safeParse(data);

  if (!parseResult.success) {
    return {
      valid: false,
      errors: parseResult.error.issues.map((issue) => issue.message),
    };
  }

  return {
    valid: true,
    data: parseResult.data,
  };
}

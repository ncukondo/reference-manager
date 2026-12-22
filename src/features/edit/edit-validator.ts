import type { CslItem } from "../../core/csl-json/types.js";
import { CslItemSchema } from "../../core/csl-json/types.js";
import { findInvalidValues } from "../../core/csl-json/value-checks.js";
import { isPlainObject } from "../../utils/object.js";
import type { EditFormat } from "./edit-session.js";
import { ISO_DATE_REGEX, transformDateFromEdit } from "./field-transformer.js";
import { matchOriginal } from "./match-originals.js";
import { getUserChanges } from "./user-changes.js";

export interface EditValidationError {
  field: string;
  message: string;
}

export interface EditValidationResult {
  valid: boolean;
  errors: Map<number, EditValidationError[]>;
}

const DATE_FIELDS = ["issued", "accessed"] as const;
const DATE_ERROR_MESSAGE = "Invalid date format (use YYYY, YYYY-MM, or YYYY-MM-DD)";

export function validateEditFormat(items: Record<string, unknown>[]): EditValidationResult {
  const errors = new Map<number, EditValidationError[]>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i] as Record<string, unknown>;
    const itemErrors: EditValidationError[] = [];

    for (const field of DATE_FIELDS) {
      const value = item[field];
      if (typeof value === "string" && !ISO_DATE_REGEX.test(value)) {
        itemErrors.push({ field, message: DATE_ERROR_MESSAGE });
      }
    }

    if (itemErrors.length > 0) {
      errors.set(i, itemErrors);
    }
  }

  return { valid: errors.size === 0, errors };
}

/** Fields that cannot be removed. */
const REQUIRED_FIELDS = new Set(["id", "type"]);

/**
 * Stage 2: Validates items against CslItemSchema after transforming date fields. A field left empty
 * (`null`) is removed, so it is not validated (#157).
 */
export function validateCslItems(items: Record<string, unknown>[]): EditValidationResult {
  const errors = new Map<number, EditValidationError[]>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i] as Record<string, unknown>;
    const transformed = withoutRemovals(transformDatesForValidation(item));
    const parseResult = CslItemSchema.safeParse(transformed);

    if (!parseResult.success) {
      const itemErrors: EditValidationError[] = parseResult.error.issues.map((issue) => {
        const field = issue.path.join(".") || issue.code;
        const removed = REQUIRED_FIELDS.has(field) && transformed[field] === undefined;
        return { field, message: removed ? "required; it cannot be removed" : issue.message };
      });
      errors.set(i, itemErrors);
    }
  }

  return { valid: errors.size === 0, errors };
}

/**
 * Stage 3: the values that the user changed must be ones that can be saved: a CSL type, an id that is
 * not empty, dates that exist. A value that was shown and left as it is is not checked again (#157).
 *
 * @param opened - The references that the editor showed; an item that is none of them is checked as a whole
 */
export function validateChangedValues(
  items: Record<string, unknown>[],
  opened: CslItem[],
  format: EditFormat
): EditValidationResult {
  const errors = new Map<number, EditValidationError[]>();

  items.forEach((item, i) => {
    const original = matchOriginal(item, items, opened);
    const changes =
      typeof original === "object" ? (getUserChanges(original, item, format) ?? {}) : item;
    const itemErrors = findInvalidValues(changes);
    if (itemErrors.length > 0) errors.set(i, itemErrors);
  });

  return { valid: errors.size === 0, errors };
}

/**
 * Validation in stages: edit format first, then the CSL schema and the values that were changed.
 * Short-circuits on Stage 1 failure.
 *
 * @param opened - The references that the editor showed. Without them, only stages 1 and 2 run
 */
export function validateEditedItems(
  items: Record<string, unknown>[],
  opened?: CslItem[],
  format: EditFormat = "yaml"
): EditValidationResult {
  const stage1 = validateEditFormat(items);
  if (!stage1.valid) {
    return stage1;
  }
  const stage2 = validateCslItems(items);
  if (!opened) return stage2;
  const stage3 = validateChangedValues(items, opened, format);
  const errors = new Map(stage2.errors);
  for (const [i, itemErrors] of stage3.errors) {
    errors.set(i, [...(errors.get(i) ?? []), ...itemErrors]);
  }
  return { valid: errors.size === 0, errors: new Map([...errors].sort(([a], [b]) => a - b)) };
}

function transformDatesForValidation(item: Record<string, unknown>): Record<string, unknown> {
  const result = { ...item };
  for (const field of DATE_FIELDS) {
    const value = result[field];
    if (typeof value === "string" && ISO_DATE_REGEX.test(value)) {
      result[field] = transformDateFromEdit(value);
    }
  }
  return result;
}

/** The item without the fields left empty, at the top level and directly under `custom`. */
function withoutRemovals(item: Record<string, unknown>): Record<string, unknown> {
  const result = Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null));
  if (isPlainObject(result.custom)) {
    result.custom = Object.fromEntries(
      Object.entries(result.custom).filter(([, value]) => value !== null)
    );
  }
  return result;
}

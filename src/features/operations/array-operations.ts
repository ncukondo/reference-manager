/**
 * `+=` and `-=` of `ref update --set`: `{ $add: value }` or `{ $remove: value }` in place of the new
 * value of a list, where the value is one element or several. Several of them on one list are
 * `{ $steps: [...] }`, applied in order (#176). They are resolved against the reference as it is when
 * the change is written, so that simultaneous commands add to the same list (ADR-018, section 3).
 */

import type { CslItem } from "../../core/csl-json/types.js";

/** Elements to add to or remove from a list, or several such operations in order */
export type ArrayOperation =
  | { $add?: string | string[]; $remove?: string | string[] }
  | { $steps: ArrayOperation[] };

const OPERATION_KEYS = ["$add", "$remove", "$steps"];

/**
 * Check if updates contain $add, $remove or $steps operations that need resolution.
 */
export function hasArrayOperations(updates: Record<string, unknown>): boolean {
  for (const value of Object.values(updates)) {
    if (typeof value !== "object" || value === null) continue;
    if (isArrayOperation(value)) return true;
    if (hasArrayOperations(value as Record<string, unknown>)) return true;
  }
  return false;
}

/**
 * Resolve $add/$remove operations against existing item data.
 *
 * @param updates - Updates object potentially containing $add/$remove operations
 * @param existingItem - The existing item to resolve against
 * @returns Updates object with $add/$remove resolved to actual arrays; an emptied list is undefined
 *   (removed)
 */
export function resolveArrayOperations(
  updates: Record<string, unknown>,
  existingItem: CslItem
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(updates)) {
    if (key === "custom" && typeof value === "object" && value !== null) {
      result.custom = resolveCustomArrayOperations(
        value as Record<string, unknown>,
        existingItem.custom as Record<string, unknown> | undefined
      );
    } else if (isArrayOperation(value)) {
      result[key] = resolveTopLevelArrayOperation(
        value as ArrayOperation,
        (existingItem as Record<string, unknown>)[key] as string[] | undefined
      );
    } else {
      result[key] = value;
    }
  }

  return result;
}

function isArrayOperation(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return OPERATION_KEYS.some((key) => key in value);
}

function resolveCustomArrayOperations(
  customUpdates: Record<string, unknown>,
  existingCustom: Record<string, unknown> | undefined
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [customKey, customValue] of Object.entries(customUpdates)) {
    if (isArrayOperation(customValue)) {
      const op = customValue as ArrayOperation;
      const existingArray = (existingCustom?.[customKey] as string[] | undefined) ?? [];
      result[customKey] = orRemoval(applyArrayOperation(existingArray, op));
    } else {
      result[customKey] = customValue;
    }
  }

  return result;
}

function resolveTopLevelArrayOperation(
  op: ArrayOperation,
  existingArray: string[] | undefined
): string[] | undefined {
  return orRemoval(applyArrayOperation(existingArray ?? [], op));
}

/** A list that no element is left in is removed, as `keyword` is (#157). */
function orRemoval(list: string[]): string[] | undefined {
  return list.length > 0 ? list : undefined;
}

/**
 * Apply an operation to a list: its additions, then its removals, or its steps in order.
 * @returns A new list; the given one is not changed
 */
export function applyArrayOperation(existingArray: string[], op: ArrayOperation): string[] {
  if ("$steps" in op) return op.$steps.reduce(applyArrayOperation, existingArray);
  const newArray = [...existingArray];

  for (const value of toList(op.$add)) {
    if (!newArray.includes(value)) newArray.push(value);
  }
  for (const value of toList(op.$remove)) {
    const idx = newArray.indexOf(value);
    if (idx >= 0) newArray.splice(idx, 1);
  }

  return newArray;
}

function toList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).filter((v) => v !== "");
}

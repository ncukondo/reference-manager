/**
 * Changes that a user made to a reference while looking at it (`edit`, `check --fix`). Another
 * command may have changed the reference meanwhile, so only these fields are written, to the
 * reference as it is now (ADR-018, section 3).
 */

import type { CslItem } from "../../core/csl-json/types.js";
import type {
  Ambiguity,
  LibraryDraft,
  UpdateOptions,
  UpdateResult,
} from "../../core/library-interface.js";
import { isEqual, isPlainObject } from "../../utils/object.js";

/** The result of `applyUserChanges()`. */
export type UserChangesResult =
  | UpdateResult
  | {
      updated: false;
      errorType: "conflict";
      /** The fields that no longer have the value that was shown, such as `title`, `custom.rating` */
      conflicts: string[];
      /** The reference as it is now */
      item: CslItem;
    }
  | {
      updated: false;
      errorType: "ambiguous";
      /** Which references cannot be told apart */
      ambiguity: Ambiguity;
    };

type Fields = Record<string, unknown>;

const asList = (value: unknown): unknown[] | undefined =>
  Array.isArray(value) ? value : undefined;

/** The tags as they are now, with those the user added and without those the user removed. */
function mergeTags(shown: unknown, ours: unknown, current: unknown): unknown[] | undefined {
  const [before, after, now] = [asList(shown) ?? [], asList(ours), asList(current) ?? []];
  if (!after) return undefined;
  const removed = before.filter((tag) => !after.includes(tag));
  const added = after.filter((tag) => !before.includes(tag));
  const kept = now.filter((tag) => !removed.includes(tag));
  return [...kept, ...added.filter((tag) => !kept.includes(tag))];
}

/** The note as it is now, with what the user added at its end. */
function mergeNote(shown: unknown, ours: unknown, current: unknown): string | undefined {
  const before = typeof shown === "string" ? shown : "";
  if (typeof ours !== "string" || !ours.startsWith(before) || ours === before) return undefined;
  if (typeof current !== "string" || current === "") return ours;
  const addition = ours.slice(before.length);
  if (before === "") return `${current}\n\n${addition}`;
  // The shown note ended a line, the current one may not
  const separator = current.endsWith("\n") || addition.startsWith("\n") ? "" : "\n";
  return current + separator + addition;
}

/**
 * The value to write for one field, or undefined if it no longer has the value that was shown.
 * Tags and notes are added to, as with `tags+=`.
 */
function resolveField(
  field: string,
  shown: unknown,
  ours: unknown,
  current: unknown
): { value: unknown } | undefined {
  if (isEqual(current, shown) || isEqual(current, ours)) return { value: ours };
  if (field === "custom.tags") {
    // Removing the field removes the tags that were shown; those added meanwhile stay
    const tags = mergeTags(shown, ours === undefined ? [] : ours, current);
    if (ours === undefined && tags?.length === 0) return { value: undefined };
    return tags ? { value: tags } : undefined;
  }
  if (field === "note") {
    const note = mergeNote(shown, ours, current);
    return note !== undefined ? { value: note } : undefined;
  }
  return undefined;
}

/**
 * Write the fields that the user changed to the reference as it is now.
 *
 * If one of them no longer has the value that the user was shown, the reference is left alone:
 * writing would replace a change of another command without the user knowing it. Tags and notes are
 * added to instead, as with `tags+=`.
 *
 * @param shown - The reference as the user was shown it
 * @param changes - The fields that the user changed, with their new values; `undefined` removes a
 *   field. Fields directly under `custom` count one by one
 */
export function applyUserChanges(
  draft: LibraryDraft,
  shown: CslItem,
  changes: Partial<CslItem>,
  options: UpdateOptions = {}
): UserChangesResult {
  const found = draft.findAgain(shown);
  if (!found.item) {
    if (found.problem === "removed") return { updated: false, errorType: "not_found" };
    return { updated: false, errorType: "ambiguous", ambiguity: found.ambiguity };
  }
  const current = found.item;
  const updates: Fields = {};
  const conflicts: string[] = [];

  const resolve = (field: string, before: unknown, ours: unknown, now: unknown) => {
    const resolved = resolveField(field, before, ours, now);
    if (!resolved) conflicts.push(field);
    return resolved?.value;
  };

  for (const [key, ours] of Object.entries(changes as Fields)) {
    if (key !== "custom" || !isPlainObject(ours)) {
      updates[key] = resolve(key, (shown as Fields)[key], ours, (current as Fields)[key]);
      continue;
    }
    const before: Fields = shown.custom ?? {};
    const now: Fields = current.custom ?? {};
    updates.custom = Object.fromEntries(
      Object.entries(ours).map(([name, value]) => [
        name,
        resolve(`custom.${name}`, before[name], value, now[name]),
      ])
    );
  }

  if (conflicts.length > 0)
    return { updated: false, errorType: "conflict", conflicts, item: current };
  return draft.update(current, updates as Partial<CslItem>, options);
}

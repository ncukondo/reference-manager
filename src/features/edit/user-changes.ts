import type { CslItem } from "../../core/csl-json/types.js";
import { MANAGED_CUSTOM_FIELDS } from "../../core/library-interface.js";
import { isEqual, isPlainObject } from "../../utils/object.js";
import type { EditFormat } from "./edit-session.js";
import { deserialize, serialize } from "./serializer.js";

type Fields = Record<string, unknown>;

/**
 * The fields of `edited` that are new or have another value, and those it no longer has. A field that
 * was shown but whose line was deleted, or whose value was left empty (`null`), is removed: its value
 * is `undefined`. A `null` that the field already had is not a change (#157).
 */
function pickChanged(before: Fields, edited: Fields): Fields {
  const changed: Fields = {};
  for (const [key, value] of Object.entries(edited)) {
    if (value === null) {
      if (key in before && before[key] !== null) changed[key] = undefined;
    } else if (!(key in before && isEqual(before[key], value))) {
      changed[key] = value;
    }
  }
  for (const key of Object.keys(before)) {
    if (!(key in edited)) changed[key] = undefined;
  }
  return changed;
}

function pickChangedCustom(before: unknown, edited: unknown): unknown {
  // `custom:` deleted, or with all its lines deleted (null): each of its fields is removed
  const fields = edited ?? {};
  if (!isPlainObject(fields)) return fields; // refused by validation
  const changed = Object.entries(pickChanged(isPlainObject(before) ? before : {}, fields));
  const own = changed.filter(([key]) => !MANAGED_CUSTOM_FIELDS.has(key));
  return own.length > 0 ? Object.fromEntries(own) : undefined;
}

/**
 * The fields that the user changed in the editor, to be applied to the reference as it is now.
 * Another command can have changed the others since the editor was opened, so they must not be
 * written back.
 *
 * The original goes through the text as well. So what the text cannot show (the season of a date)
 * or shows in another form is not taken for a change.
 *
 * @param original - The reference that the editor showed
 * @param edited - The same reference as read back from the text
 * @returns undefined if nothing was changed. A removed field has the value `undefined`
 */
export function getUserChanges(
  original: CslItem,
  edited: Fields,
  format: EditFormat
): Partial<CslItem> | undefined {
  const [before = {}] = deserialize(serialize([original], format), format);
  const { _extractedUuid, custom: _custom, ...changes } = pickChanged(before, edited);
  const changedCustom = pickChangedCustom(before.custom, edited.custom);
  if (changedCustom !== undefined) changes.custom = changedCustom;
  return Object.keys(changes).length > 0 ? changes : undefined;
}

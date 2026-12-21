import type { CslItem } from "../../core/csl-json/types.js";
import { MANAGED_CUSTOM_FIELDS } from "../../core/library-interface.js";
import { isEqual, isPlainObject } from "../../utils/object.js";
import type { EditFormat } from "./edit-session.js";
import { deserialize, serialize } from "./serializer.js";

type Fields = Record<string, unknown>;

/** The fields of `edited` that are new or have another value. One that is absent does not count. */
function pickChanged(before: Fields, edited: Fields): Fields {
  return Object.fromEntries(
    Object.entries(edited).filter(([key, value]) => !(key in before && isEqual(before[key], value)))
  );
}

function pickChangedCustom(before: unknown, edited: unknown): unknown {
  if (!isPlainObject(edited)) {
    // `custom:` with all its lines deleted reads as null
    return edited ?? undefined;
  }
  const changed = Object.entries(pickChanged(isPlainObject(before) ? before : {}, edited));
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
 * @returns undefined if nothing was changed. A deleted line is not a change
 */
export function getUserChanges(
  original: CslItem,
  edited: Fields,
  format: EditFormat
): Partial<CslItem> | undefined {
  const [before = {}] = deserialize(serialize([original], format), format);
  const { _extractedUuid, custom, ...changes } = pickChanged(before, edited);
  const changedCustom = pickChangedCustom(before.custom, custom);
  if (changedCustom !== undefined) changes.custom = changedCustom;
  return Object.keys(changes).length > 0 ? changes : undefined;
}

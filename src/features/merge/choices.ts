/**
 * What a merge took for a reference that both sides have, and what it left (ADR-019, section 3).
 *
 * Found by comparing each side with the result, not from the reasons of the merge: so a choice that is
 * wrong, because the common ancestor was, is shown too.
 */

import type { CslItem } from "../../core/csl-json/types.js";
import { PROTECTED_CUSTOM_FIELDS } from "../../core/library-interface.js";
import { isEqual } from "../../utils/object.js";
import { CHECK_FIELD } from "./check-records.js";
import { fieldsOf, isList, isSameValue, partsOf } from "./fields.js";
import type { DroppedValue, FilledValue, MergeSide, MergedReference } from "./types.js";

export interface Choices {
  dropped: DroppedValue[];
  filled: FilledValue[];
}

/** The parts of a list, and what an attachment list has besides its files, under an empty name */
function describeParts(field: string, value: unknown): Map<string, unknown> {
  const parts = partsOf(field, value);
  if (field !== "custom.attachments" || typeof value !== "object" || value === null) return parts;
  const { files: _files, ...rest } = value as Record<string, unknown>;
  return parts.set("", rest);
}

/** `custom.check` is reported by the merge itself */
const isCompared = (field: string) =>
  field !== CHECK_FIELD &&
  !(field.startsWith("custom.") && PROTECTED_CUSTOM_FIELDS.has(field.slice("custom.".length)));

type Fields = Map<string, unknown>;

/** What of a side is not in the result, or in the result and not in the side */
function compareField(
  reference: MergedReference,
  field: string,
  [side, values]: [MergeSide, Fields],
  merged: Fields
): Choices {
  const choices: Choices = { dropped: [], filled: [] };
  const own = describeParts(field, values.get(field));
  const taken = describeParts(field, merged.get(field));
  for (const name of new Set([...own.keys(), ...taken.keys()])) {
    const [has, gets] = [own.get(name), taken.get(name)];
    if (isEqual(has, gets)) continue;
    const place = { ...reference, field, ...(isList(field) && name !== "" && { name }) };
    if (has === undefined) choices.filled.push({ ...place, missingFrom: side, taken: gets });
    else {
      const instead = gets === undefined ? {} : { taken: gets };
      choices.dropped.push({ ...place, droppedFrom: side, dropped: has, ...instead });
    }
  }
  return choices;
}

/** @param isOpen - Whether a field is a conflict that nobody has decided: nothing is taken for it yet */
export function findChoices(
  reference: MergedReference,
  { library, copy }: Record<MergeSide, CslItem>,
  result: CslItem,
  isOpen: (field: string) => boolean
): Choices {
  const merged = fieldsOf(result);
  const sides: [MergeSide, Fields][] = [
    ["library", fieldsOf(library)],
    ["copy", fieldsOf(copy)],
  ];
  const fields = new Set(sides.flatMap(([, values]) => [...values.keys()]));
  const choices = [...fields]
    .filter((field) => isCompared(field) && !isOpen(field))
    .flatMap((field) =>
      sides
        .filter(([, values]) => !isSameValue(field, values.get(field), merged.get(field)))
        .map((side) => compareField(reference, field, side, merged))
    );
  return {
    dropped: choices.flatMap(({ dropped }) => dropped),
    filled: choices.flatMap(({ filled }) => filled),
  };
}

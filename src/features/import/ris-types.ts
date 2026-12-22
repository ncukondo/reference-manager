/**
 * RIS types and what citation-js reads of a record of each (#190)
 */

import { Cite, plugins } from "@citation-js/core";
import "@citation-js/plugin-ris";
import type { CslItem } from "../../core/csl-json/types.js";

/** Type that a record without a usable one is read as; it gives the CSL type `document` */
export const DEFAULT_RIS_TYPE = "GEN";

/** Types that citation-js reads no field of or does not list, and the type they are read as */
const RIS_TYPE_ALIASES = new Map([
  ["WEB", "ELEC"],
  ["JOURN", "JOUR"],
]);

const knownRisTypes = new Map<string, boolean>();

/** Convert RIS with citation-js, without guessing the format from the text */
export function convertRis(ris: string): CslItem[] {
  return new Cite(ris, { forceType: "@ris/file" }).get({
    format: "real",
    type: "json",
  }) as CslItem[];
}

/**
 * The type as which citation-js reads records of the given one, or undefined if it knows none: it
 * reads no field but the id of a record with an unknown type
 *
 * @param type - Value of a `TY` line, in any letter case
 */
export function resolveRisType(type: string): string | undefined {
  const upperCase = type.toUpperCase();
  const resolved = RIS_TYPE_ALIASES.get(upperCase) ?? upperCase;
  if (!/^[A-Z]+$/.test(resolved)) {
    return undefined;
  }
  let known = knownRisTypes.get(resolved);
  if (known === undefined) {
    const [item] = convertRis(`TY  - ${resolved}\nTI  - Title\nER  - `);
    known = item?.type !== undefined && item.title !== undefined;
    knownRisTypes.set(resolved, known);
  }
  return known ? resolved : undefined;
}

/** A value that every tag accepts, also a date or a DOI */
const PROBE = "10.1000/1";

/** Tags whose reading depends on other tags of the record */
const RELATED_TAGS: Record<string, string[]> = { BT: ["TI", "T1", "T2"], EP: ["SP"] };

const unreadTags = new Map<string, boolean>();

/** Whether citation-js drops a tag of a `GEN` record that has the given tags */
function isUnread(tag: string, tags: Set<string>, recordType: string): boolean {
  const related = (RELATED_TAGS[tag] ?? []).filter((other) => tags.has(other));
  const key = [recordType, tag, ...related].join(" ");
  let unread = unreadTags.get(key);
  if (unread === undefined) {
    const without = {
      TY: DEFAULT_RIS_TYPE,
      ...Object.fromEntries(related.map((other) => [other, "x"])),
    };
    const read = (record: Record<string, string>) =>
      JSON.stringify(plugins.input.data(record, recordType));
    unread = read(without) === read({ ...without, [tag]: PROBE });
    unreadTags.set(key, unread);
  }
  return unread;
}

/**
 * Tags of a record read as `GEN` that citation-js drops (`IS`, `JA`, ...)
 *
 * It has three readings of RIS and chooses one by the tags of the record.
 */
export function unreadTagsOfDefaultType(tags: Set<string>): string[] {
  const record = Object.fromEntries([...tags].map((tag) => [tag, "x"]));
  const recordType = plugins.input.type({ TY: DEFAULT_RIS_TYPE, ...record });
  return [...tags].filter((tag) => isUnread(tag, tags, recordType));
}

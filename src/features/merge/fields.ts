/**
 * Merge the fields of one reference (ADR-019, section 3).
 */

import type { CslItem } from "../../core/csl-json/types.js";
import { PROTECTED_CUSTOM_FIELDS } from "../../core/library-interface.js";
import { isEqual, isPlainObject } from "../../utils/object.js";
import type { MergeSide } from "./types.js";

/** A field in the three versions; `undefined` where a version does not have it */
export interface FieldValues {
  base: unknown;
  library: unknown;
  copy: unknown;
}

type Merged = { value: unknown } | "conflict";

/** Told about entries of the file list for which one side's change is not in the result */
export interface FileReports {
  /** Both sides describe the file differently: the library's entry stays */
  onDifference(difference: { filename: string; library: unknown; copy: unknown }): void;
  /** One side removed the file, and the other one changed its entry: it stays */
  onKept(file: { filename: string; removedFrom: MergeSide }): void;
}

type Fields = Record<string, unknown>;

/** Say one thing together, so they are one field, with an object of them as its value */
const SUPERSEDED_FIELD = "custom.superseded_by";
const SUPERSEDED_KEYS = ["superseded_by", "superseded_reason", "superseded_at"];

/**
 * The fields of a reference: CSL fields, and the keys of `custom` as `custom.<key>`. The successor, the
 * reason and the date of a superseded reference are one, `custom.superseded_by`.
 */
export function fieldsOf(item: CslItem | undefined): Map<string, unknown> {
  const { custom, ...fields } = (item ?? {}) as Fields;
  const entries = Object.entries(fields);
  if (isPlainObject(custom)) {
    const own = Object.entries(custom).filter(([, value]) => value !== undefined);
    const mark = own.filter(([key]) => SUPERSEDED_KEYS.includes(key));
    for (const [key, value] of own) {
      if (!SUPERSEDED_KEYS.includes(key)) entries.push([`custom.${key}`, value]);
    }
    if (mark.length > 0) entries.push([SUPERSEDED_FIELD, Object.fromEntries(mark)]);
  }
  return new Map(entries.filter(([, value]) => value !== undefined));
}

const sorted = (list: unknown[]) => list.map((entry) => JSON.stringify(entry)).sort();

/** Whether two values of a field say the same. The order of tags and attached files does not count */
export function isSameValue(field: string, a: unknown, b: unknown): boolean {
  if (isEqual(a, b)) return true;
  if (field === "custom.tags") {
    return isEqual([...new Set(sorted(asList(a)))], [...new Set(sorted(asList(b)))]);
  }
  if (field !== "custom.attachments") return false;
  const [ofA, ofB] = [splitAttachments(a), splitAttachments(b)];
  // An entry whose keys are in another order is found by its name
  const byName = ({ files }: Attachments) =>
    [...files].sort((x, y) => (String(x.filename) < String(y.filename) ? -1 : 1));
  return isEqual(ofA.rest, ofB.rest) && isEqual(byName(ofA), byName(ofB));
}

/** The opposite of `fieldsOf()` */
export function itemOf(fields: ReadonlyMap<string, unknown>): CslItem {
  const own: [string, unknown][] = [];
  const custom: [string, unknown][] = [];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    if (field === SUPERSEDED_FIELD) custom.push(...Object.entries(value as Fields));
    else if (field.startsWith("custom.")) custom.push([field.slice("custom.".length), value]);
    else own.push([field, value]);
  }
  return { ...Object.fromEntries(own), custom: Object.fromEntries(custom) } as CslItem;
}

const isProtected = (field: string) =>
  field.startsWith("custom.") && PROTECTED_CUSTOM_FIELDS.has(field.slice("custom.".length));

/**
 * The fields that differ, without uuid, created_at and timestamp
 * @param isSame - `isSameValue` to leave out lists that are only in another order
 */
export function differingFields(
  a: CslItem,
  b: CslItem,
  isSame: typeof isSameValue = (_field, x, y) => isEqual(x, y)
): string[] {
  const [fieldsOfA, fieldsOfB] = [fieldsOf(a), fieldsOf(b)];
  return [...new Set([...fieldsOfA.keys(), ...fieldsOfB.keys()])].filter(
    (field) => !isProtected(field) && !isSame(field, fieldsOfA.get(field), fieldsOfB.get(field))
  );
}

/** @returns undefined if neither is later, or one is not a time */
export function laterSide(library: CslItem, copy: CslItem): MergeSide | undefined {
  const difference =
    Date.parse(library.custom?.timestamp ?? "") - Date.parse(copy.custom?.timestamp ?? "");
  if (Number.isNaN(difference) || difference === 0) return undefined;
  return difference > 0 ? "library" : "copy";
}

/**
 * The value of the side that changed the field.
 * @param hasBase - false if there is no common ancestor: then which side changed it is not known
 */
function mergeValue(field: string, values: FieldValues, hasBase: boolean): Merged {
  const { base, library, copy } = values;
  if (isSameValue(field, library, copy)) return { value: library };
  if (hasBase && isSameValue(field, copy, base)) return { value: library };
  if (hasBase && isSameValue(field, library, base)) return { value: copy };
  return "conflict";
}

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The additions and removals of both sides, in the order of the library. No tag left: no field */
function mergeTags(values: FieldValues): Merged {
  const [base, library, copy] = [asList(values.base), asList(values.library), asList(values.copy)];
  const kept = library.filter((tag) => copy.includes(tag) || !base.includes(tag));
  const added = copy.filter((tag) => !base.includes(tag) && !kept.includes(tag));
  const tags = [...kept, ...added];
  return { value: tags.length > 0 ? tags : undefined };
}

interface Attachments {
  files: Fields[];
  rest: Fields | undefined;
}

function splitAttachments(value: unknown): Attachments {
  if (!isPlainObject(value)) return { files: [], rest: undefined };
  const { files, ...rest } = value;
  return { files: asList(files) as Fields[], rest };
}

export type ListField = "custom.tags" | "custom.attachments";

/** Fields that are merged by their elements */
export const isList = (field: string): field is ListField =>
  field === "custom.tags" || field === "custom.attachments";

/** What is merged on its own in a field: each tag, each attached file by its name, or the whole value */
export type Parts = Map<string, unknown>;

export function partsOf(field: string, value: unknown): Parts {
  if (field === "custom.tags") return new Map(asList(value).map((tag) => [String(tag), tag]));
  if (field === "custom.attachments") {
    return new Map(splitAttachments(value).files.map((file) => [String(file.filename), file]));
  }
  return new Map([["", value]]);
}

/** One entry of the file list; undefined if a side removed it and the other one did not change it. */
function mergeFile(
  filename: string,
  { base, library, copy }: FieldValues,
  reports: FileReports
): unknown {
  if (isEqual(library, copy) || isEqual(copy, base)) return library;
  if (isEqual(library, base)) return copy;
  if (library !== undefined && copy !== undefined) {
    reports.onDifference({ filename, library, copy });
  } else if (base !== undefined) {
    reports.onKept({ filename, removedFrom: library === undefined ? "library" : "copy" });
  }
  return library ?? copy;
}

/**
 * The additions and removals of both sides in the file list. The names in it are those of files in the
 * reference's folder: if the sides name different folders, the lists cannot be joined.
 */
function mergeAttachments(values: FieldValues, hasBase: boolean, reports: FileReports): Merged {
  const [base, library, copy] = [values.base, values.library, values.copy].map(
    splitAttachments
  ) as [Attachments, Attachments, Attachments];
  if (library.rest && copy.rest && !isEqual(library.rest, copy.rest)) return "conflict";

  const names = new Set([...library.files, ...copy.files].map((file) => file.filename));
  const entry = (side: Attachments, name: unknown) =>
    side.files.find((file) => file.filename === name);
  const files = [...names].flatMap((name) => {
    const merged = mergeFile(
      String(name),
      {
        base: hasBase ? entry(base, name) : undefined,
        library: entry(library, name),
        copy: entry(copy, name),
      },
      reports
    );
    return merged === undefined ? [] : [merged];
  });
  // An empty list stays only where both have a folder
  if (files.length === 0 && !(library.rest && copy.rest)) return { value: undefined };
  return { value: { ...(library.rest ?? copy.rest), files } };
}

export function mergeField(
  field: string,
  values: FieldValues,
  hasBase: boolean,
  reports: FileReports
): Merged {
  if (field === "custom.tags" && !isSameValue(field, values.library, values.copy)) {
    return mergeTags(values);
  }
  const simple = mergeValue(field, values, hasBase);
  if (simple !== "conflict") return simple;
  if (field === "custom.attachments") return mergeAttachments(values, hasBase, reports);
  return simple;
}

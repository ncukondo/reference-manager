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

export interface FileDifference {
  filename: string;
  library: unknown;
  copy: unknown;
}

type Fields = Record<string, unknown>;

/** The fields of a reference: CSL fields, and the keys of `custom` as `custom.<key>` */
export function fieldsOf(item: CslItem | undefined): Map<string, unknown> {
  const { custom, ...fields } = (item ?? {}) as Fields;
  const entries = Object.entries(fields);
  if (isPlainObject(custom)) {
    entries.push(...Object.entries(custom).map(([k, v]): [string, unknown] => [`custom.${k}`, v]));
  }
  return new Map(entries.filter(([, value]) => value !== undefined));
}

/** The opposite of `fieldsOf()` */
export function itemOf(fields: ReadonlyMap<string, unknown>): CslItem {
  const own: [string, unknown][] = [];
  const custom: [string, unknown][] = [];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    if (field.startsWith("custom.")) custom.push([field.slice("custom.".length), value]);
    else own.push([field, value]);
  }
  return { ...Object.fromEntries(own), custom: Object.fromEntries(custom) } as CslItem;
}

const isProtected = (field: string) =>
  field.startsWith("custom.") && PROTECTED_CUSTOM_FIELDS.has(field.slice("custom.".length));

/** The fields that differ, without uuid, created_at and timestamp */
export function differingFields(a: CslItem, b: CslItem): string[] {
  const [fieldsOfA, fieldsOfB] = [fieldsOf(a), fieldsOf(b)];
  return [...new Set([...fieldsOfA.keys(), ...fieldsOfB.keys()])].filter(
    (field) => !isProtected(field) && !isEqual(fieldsOfA.get(field), fieldsOfB.get(field))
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
function mergeValue({ base, library, copy }: FieldValues, hasBase: boolean): Merged {
  if (isEqual(library, copy)) return { value: library };
  if (hasBase && isEqual(copy, base)) return { value: library };
  if (hasBase && isEqual(library, base)) return { value: copy };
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

/**
 * One entry of the file list; undefined if a side removed it and the other one did not change it.
 * If both changed it differently, the library's stays, and `report` is told.
 */
function mergeFile(
  { base, library, copy }: FieldValues,
  report: (difference: { library: unknown; copy: unknown }) => void
): unknown {
  if (isEqual(library, copy) || isEqual(copy, base)) return library;
  if (isEqual(library, base)) return copy;
  if (library !== undefined && copy !== undefined) report({ library, copy });
  return library ?? copy;
}

/**
 * The additions and removals of both sides in the file list. The names in it are those of files in the
 * reference's folder: if the sides name different folders, the lists cannot be joined.
 */
function mergeAttachments(
  values: FieldValues,
  hasBase: boolean,
  report: (difference: FileDifference) => void
): Merged {
  const [base, library, copy] = [values.base, values.library, values.copy].map(
    splitAttachments
  ) as [Attachments, Attachments, Attachments];
  if (library.rest && copy.rest && !isEqual(library.rest, copy.rest)) return "conflict";

  const names = new Set([...library.files, ...copy.files].map((file) => file.filename));
  const entry = (side: Attachments, name: unknown) =>
    side.files.find((file) => file.filename === name);
  const files = [...names].flatMap((name) => {
    const merged = mergeFile(
      {
        base: hasBase ? entry(base, name) : undefined,
        library: entry(library, name),
        copy: entry(copy, name),
      },
      (difference) => report({ filename: String(name), ...difference })
    );
    return merged === undefined ? [] : [merged];
  });
  // An empty list stays only where both have a folder
  if (files.length === 0 && !(library.rest && copy.rest)) return { value: undefined };
  return { value: { ...(library.rest ?? copy.rest), files } };
}

/** @param report - Told about a file that both sides describe differently: the library's entry stays */
export function mergeField(
  field: string,
  values: FieldValues,
  hasBase: boolean,
  report: (difference: FileDifference) => void
): Merged {
  // One side only, or both the same: also keeps the order of a list that one side has sorted
  const simple = mergeValue(values, hasBase);
  if (simple !== "conflict") return simple;
  if (field === "custom.tags") return mergeTags(values);
  if (field === "custom.attachments") return mergeAttachments(values, hasBase, report);
  return simple;
}

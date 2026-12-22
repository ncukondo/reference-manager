/**
 * Merge a conflict copy into the library, from their common ancestor (ADR-019, section 3).
 *
 * Pure and synchronous: it runs under the library's lock, and can run more than once.
 */

import type { CslItem } from "../../core/csl-json/types.js";
import { resolveIdCollision } from "../../core/identifier/id-collision.js";
import type { LibraryDraft } from "../../core/library-interface.js";
import { isEqual } from "../../utils/object.js";
import { DuplicateIndex } from "../duplicate/duplicate-index.js";
import { differingFields, fieldsOf, itemOf, laterSide, mergeField } from "./fields.js";
import { type MatchedReference, RepeatedIdentifierError, matchReferences } from "./match.js";
import type { FieldConflict, LibraryVersion, MergeOptions, MergeResult } from "./types.js";

const uuidOf = (item: CslItem) => item.custom?.uuid ?? "";

/** A reference of the result, before ids that are taken are replaced */
interface Entry {
  /** What the library has now */
  current?: CslItem;
  item: CslItem;
  /** On one side only: gives way if another reference has its id */
  isAdded: boolean;
}

/**
 * `custom.superseded_by` holds a uuid. Where the versions gave a reference different ones, it must
 * name the one of the library.
 */
function translatePointers(matched: MatchedReference[]): MatchedReference[] {
  const uuids = new Map<string, string>();
  for (const { uuid, base, copy } of matched) {
    for (const item of [base, copy])
      if (item && uuidOf(item) !== uuid) uuids.set(uuidOf(item), uuid);
  }
  if (uuids.size === 0) return matched;
  const translate = (item: CslItem): CslItem => {
    const target = uuids.get(item.custom?.superseded_by ?? "");
    return target ? { ...item, custom: { ...item.custom, superseded_by: target } } : item;
  };
  return matched.map((reference) => ({
    ...reference,
    ...(reference.base && { base: translate(reference.base) }),
    ...(reference.copy && { copy: translate(reference.copy) }),
  }));
}

/**
 * Whether a side changed a reference since the base. Only its time tells of a change that was undone,
 * or that undid one made after the base. The time of a reference without a uuid may be made up.
 */
function createChangeTest(versions: (LibraryVersion | undefined)[]) {
  const isStored = (item: CslItem) =>
    !versions.some((version) => version?.generatedUuids?.has(uuidOf(item)));
  const timeOf = (item: CslItem) => Date.parse(item.custom?.timestamp ?? "");
  return (base: CslItem, item: CslItem): boolean =>
    differingFields(base, item).length > 0 ||
    (isStored(base) && isStored(item) && timeOf(item) > timeOf(base));
}

class Merge {
  readonly entries: Entry[] = [];
  readonly result: MergeResult = {
    items: [],
    updated: [],
    added: [],
    removed: [],
    kept: [],
    renamed: [],
    onlyInLibrary: [],
    duplicates: [],
    attachmentDifferences: [],
    conflicts: [],
  };

  constructor(
    private readonly hasBase: boolean,
    private readonly isChanged: (base: CslItem, item: CslItem) => boolean,
    private readonly options: MergeOptions
  ) {}

  add(reference: MatchedReference): void {
    const { library, copy } = reference;
    if (library && copy) {
      const item = this.mergeReference(reference, library, copy);
      this.entries.push({ current: library, item, isAdded: false });
    } else if (library) {
      this.addFromLibrary(reference, library);
    } else if (copy) {
      this.addFromCopy(reference, copy);
    }
  }

  private addFromLibrary({ uuid, base }: MatchedReference, library: CslItem): void {
    const { removed, kept, onlyInLibrary } = this.result;
    if (base && !this.isChanged(base, library)) {
      removed.push({ uuid, id: library.id });
      return;
    }
    if (base) kept.push({ uuid, id: library.id, removedFrom: "copy" });
    else onlyInLibrary.push({ uuid, id: library.id });
    this.entries.push({ current: library, item: library, isAdded: !base });
  }

  private addFromCopy({ uuid, base }: MatchedReference, copy: CslItem): void {
    if (base && !this.isChanged(base, copy)) return;
    if (base) this.result.kept.push({ uuid, id: copy.id, removedFrom: "library" });
    this.entries.push({ item: copy, isAdded: true });
  }

  private mergeReference(
    { uuid, base }: MatchedReference,
    library: CslItem,
    copy: CslItem
  ): CslItem {
    const later = laterSide(library, copy);
    const [ofBase, ofLibrary, ofCopy] = [fieldsOf(base), fieldsOf(library), fieldsOf(copy)];
    const merged = new Map<string, unknown>();
    for (const field of new Set([...ofLibrary.keys(), ...ofCopy.keys()])) {
      const values = {
        base: ofBase.get(field),
        library: ofLibrary.get(field),
        copy: ofCopy.get(field),
      };
      if (field === "custom.uuid" || field === "custom.created_at") {
        merged.set(field, values.library);
      } else if (field === "custom.timestamp") {
        merged.set(field, later === "copy" ? values.copy : values.library);
      } else {
        const outcome = mergeField(field, values, this.hasBase, (difference) =>
          this.result.attachmentDifferences.push({ uuid, id: library.id, ...difference })
        );
        merged.set(
          field,
          outcome === "conflict"
            ? this.resolve({ uuid, id: library.id, field, ...values, ...(later && { later }) })
            : outcome.value
        );
      }
    }
    const item = itemOf(merged);
    return isEqual(item, library) ? library : item;
  }

  /** @returns The value of the side decided for; that of the library if there is no decision */
  private resolve(conflict: FieldConflict): unknown {
    const resolution = this.options.decide?.(conflict);
    this.result.conflicts.push({ ...conflict, ...(resolution && { resolution }) });
    return resolution === "copy" ? conflict.copy : conflict.library;
  }

  /** Give an added reference whose id another one has a new id, as `add` does. */
  replaceTakenIds(): void {
    const used = new Set<string>();
    for (const { item } of this.entries.filter((entry) => !entry.isAdded)) {
      if (used.has(item.id)) throw new RepeatedIdentifierError("id", item.id, "after the merge");
      used.add(item.id);
    }
    // Also the ids of those that come later are not free
    const all = new Set(this.entries.map((entry) => entry.item.id));
    const ofLibrary = new Set<string>();
    // The library's come first in the list, so they keep their ids
    for (const entry of this.entries.filter(({ isAdded }) => isAdded)) {
      const { item, current } = entry;
      if (current && ofLibrary.has(item.id)) {
        throw new RepeatedIdentifierError("id", item.id, "in the library");
      }
      if (current) ofLibrary.add(item.id);
      if (used.has(item.id)) {
        const id = resolveIdCollision(item.id, all);
        this.result.renamed.push({ uuid: uuidOf(item), id, originalId: item.id });
        entry.item = { ...item, id };
        all.add(id);
      }
      used.add(entry.item.id);
    }
  }

  finish(): MergeResult {
    const { result } = this;
    const finalIds = new Map<string, string>();
    for (const { current, item } of this.entries) {
      const [uuid, id] = [uuidOf(item), item.id];
      finalIds.set(uuid, id);
      result.items.push(item);
      if (!current) {
        result.added.push({ uuid, id, item });
      } else if (item !== current) {
        const fields = differingFields(current, item);
        result.updated.push({
          uuid,
          id,
          fields: fields.length > 0 ? fields : ["custom.timestamp"],
          item,
        });
      }
    }
    for (const reference of [...result.kept, ...result.onlyInLibrary]) {
      reference.id = finalIds.get(reference.uuid) ?? reference.id;
    }
    this.findDuplicates();
    return result;
  }

  /** The same work added on both computers: both stay, for `ref duplicates` */
  private findDuplicates(): void {
    const { result } = this;
    if (result.added.length === 0) return;
    const inLibrary = new DuplicateIndex(
      this.entries.flatMap(({ current, item }) => (current ? [item] : []))
    );
    for (const { uuid, id, item } of result.added) {
      const match = inLibrary.findFirst(item);
      if (!match) continue;
      const existing = { uuid: uuidOf(match.existing), id: match.existing.id };
      result.duplicates.push({ uuid, id, type: match.type, existing });
    }
  }
}

/**
 * Merge a copy into the library.
 *
 * Without a base, nothing is known to be removed: references of one side stay, and every field that
 * differs is a conflict, except tags and the file list of attachments, which are joined.
 *
 * A conflict that `options.decide` leaves open has the library's value in the result: check
 * `result.conflicts` before using it.
 *
 * @throws RepeatedIdentifierError if the library or the copy has a uuid twice, or the result an id
 */
export function mergeLibraries(
  versions: { base?: LibraryVersion | undefined; library: LibraryVersion; copy: LibraryVersion },
  options: MergeOptions = {}
): MergeResult {
  const { base, library, copy } = versions;
  const merge = new Merge(base !== undefined, createChangeTest([base, library, copy]), options);
  const matched = matchReferences({ library, copy, ...(base && { base }) });
  for (const reference of translatePointers(matched)) merge.add(reference);
  merge.replaceTakenIds();
  return merge.finish();
}

/** Conflicts that nobody has decided */
export function openConflicts(result: Pick<MergeResult, "conflicts">): FieldConflict[] {
  return result.conflicts.filter((conflict) => !conflict.resolution);
}

/** Make the changes of a merge to the draft whose references were merged. */
export function applyMerge(draft: LibraryDraft, result: MergeResult): void {
  const removed = new Set(result.removed.map(({ uuid }) => uuid));
  for (const item of removed.size > 0 ? draft.getAll() : []) {
    if (!removed.has(uuidOf(item))) continue;
    if (!draft.remove(item).removed) {
      throw new Error(
        `The reference ${item.id} cannot be removed: it is not certain which one is meant`
      );
    }
  }
  for (const { item } of result.updated) draft.replace(item);
  for (const { item } of result.added) draft.add(item);
}

/**
 * Merge a conflict copy into the library, from their common ancestor (ADR-019, section 3).
 *
 * Pure and synchronous: it runs under the library's lock, and can run more than once.
 */

import type { CslItem } from "../../core/csl-json/types.js";
import { resolveIdCollision } from "../../core/identifier/id-collision.js";
import type { LibraryDraft } from "../../core/library-interface.js";
import { isEqual } from "../../utils/object.js";
import { toVisibleLine } from "../../utils/printable.js";
import { DuplicateIndex } from "../duplicate/duplicate-index.js";
import {
  buildUuidIndex,
  getSupersededMark,
  resolveFinalSuccessor,
} from "../superseded/resolver.js";
import { CHECK_FIELD, chooseCheck, findDroppedFindings } from "./check-records.js";
import { findChoices } from "./choices.js";
import {
  type FieldValues,
  type FileReports,
  type ListField,
  type Parts,
  differingFields,
  fieldsOf,
  isList,
  isSameValue,
  itemOf,
  laterSide,
  mergeField,
  partsOf,
} from "./fields.js";
import {
  IdTakenTwiceError,
  type MatchedReference,
  RepeatedIdentifierError,
  matchReferences,
} from "./match.js";
import type {
  FieldConflict,
  LibraryVersion,
  MergeOptions,
  MergeResult,
  MergeSide,
  MergedReference,
  OtherStates,
  SuccessorProblem,
} from "./types.js";

const uuidOf = (item: CslItem) => item.custom?.uuid ?? "";
const timeOf = (item: CslItem) => Date.parse(item.custom?.timestamp ?? "");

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
 * What the times of the references say about who changed them since the common ancestor. Every change
 * that `ref` makes gives a reference the time of the change.
 */
class ChangeHistory {
  constructor(private readonly versions: (LibraryVersion | undefined)[]) {}

  /** That of a reference without a uuid may have been made up when the file was read */
  private timeOf(item: CslItem): number {
    const isStored = !this.versions.some((version) => version?.generatedUuids?.has(uuidOf(item)));
    return isStored ? timeOf(item) : Number.NaN;
  }

  /** A later time tells also of a change that was undone, or that undid one made after the base */
  isChanged(base: CslItem, item: CslItem): boolean {
    return differingFields(base, item).length > 0 || this.timeOf(item) > this.timeOf(base);
  }

  /**
   * Whether it is not certain, for a field that differs, that the side whose value is not that of the
   * base is the one that changed it:
   *
   * - The side's reference differs from the base, but is not later: the base may be newer than the split,
   *   and have a change of the other side
   * - The other side's reference is as in the base, but later: the base may be older than the split, and
   *   the other side have undone a change made between them
   */
  createDoubt(base: CslItem | undefined, library: CslItem, copy: CslItem) {
    // Without the time of the base nothing can be compared: such a file was not written by `ref`
    if (!base || Number.isNaN(this.timeOf(base))) return () => false;
    const describe = (item: CslItem) => {
      const isLater = this.timeOf(item) > this.timeOf(base);
      const differs = differingFields(base, item).length > 0;
      return { isStale: differs && !isLater, isUndone: !differs && isLater };
    };
    const [ofLibrary, ofCopy] = [describe(library), describe(copy)];
    return (values: FieldValues): boolean => {
      if (isEqual(values.library, values.copy)) return false;
      const isLibrarys = !isEqual(values.library, values.base);
      const isCopys = !isEqual(values.copy, values.base);
      return (
        (isLibrarys && (ofLibrary.isStale || ofCopy.isUndone)) ||
        (isCopys && (ofCopy.isStale || ofLibrary.isUndone))
      );
    };
  }
}

/**
 * Whether an older backup has another value than the base, where a side differs from the base. The backups are
 * not one line of versions after a merge, or after a version that came by sync: such a side may come from the
 * older one, and never have had the change that the base has.
 */
function mayBeUnseen(field: string, values: FieldValues, olderStates: OtherStates): boolean {
  if (olderStates.length === 0) return false;
  const [base, library, copy] = [values.base, values.library, values.copy].map((value) =>
    partsOf(field, value)
  ) as [Parts, Parts, Parts];
  const older = olderStates.flatMap((state) =>
    state ? [partsOf(field, fieldsOf(state).get(field))] : []
  );
  return [...new Set([...base.keys(), ...library.keys(), ...copy.keys()])].some((name) => {
    if (isEqual(library.get(name), copy.get(name))) return false;
    return [library, copy].some(
      (side) =>
        !isEqual(side.get(name), base.get(name)) &&
        older.some((state) => !isEqual(state.get(name), base.get(name)))
    );
  });
}

/** Marks of superseded references that lead nowhere or in a circle, as `<uuid> <type> <successor>` */
function findSuccessorProblems(items: CslItem[]): Map<string, SuccessorProblem> {
  const index = buildUuidIndex(items);
  const problems = new Map<string, SuccessorProblem>();
  for (const item of items) {
    const successor = getSupersededMark(item)?.supersededBy;
    if (!successor) continue;
    const isMissing = !index.has(successor);
    if (!isMissing && !resolveFinalSuccessor(item, index)?.cycle) continue;
    const type = isMissing ? "missing" : "cycle";
    const uuid = uuidOf(item);
    problems.set(`${uuid} ${type} ${successor}`, { uuid, id: item.id, type, successor });
  }
  return problems;
}

function findNewSuccessorProblems(before: CslItem[], after: CslItem[]): SuccessorProblem[] {
  const problems = findSuccessorProblems(after);
  if (problems.size === 0) return [];
  for (const key of findSuccessorProblems(before).keys()) problems.delete(key);
  return [...problems.values()];
}

/** What the merge of the fields of one reference has to report */
type FieldReports = Pick<
  MergeResult,
  "conflicts" | "attachmentDifferences" | "keptAttachments" | "keptElements"
> & { isLeft: boolean };

class Merge {
  readonly entries: Entry[] = [];
  readonly result: MergeResult = {
    items: [],
    updated: [],
    added: [],
    removed: [],
    omitted: [],
    kept: [],
    renamed: [],
    onlyInLibrary: [],
    duplicates: [],
    attachmentDifferences: [],
    keptAttachments: [],
    successorProblems: [],
    keptElements: [],
    droppedValues: [],
    filledValues: [],
    checks: [],
    timeOnly: [],
    otherIdentity: [],
    leftReferences: [],
    conflicts: [],
  };

  constructor(
    private readonly hasBase: boolean,
    private readonly history: ChangeHistory,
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
    const reason = base && this.findReasonToKeep(uuid, base, library);
    if (base && !reason) {
      removed.push({ uuid, id: library.id });
      return;
    }
    if (reason) kept.push({ uuid, id: library.id, removedFrom: "copy", reason });
    else onlyInLibrary.push({ uuid, id: library.id });
    this.entries.push({ current: library, item: library, isAdded: !base });
  }

  private addFromCopy({ uuid, base }: MatchedReference, copy: CslItem): void {
    const reason = base && this.findReasonToKeep(uuid, base, copy);
    if (base && !reason) {
      this.result.omitted.push({ uuid, id: copy.id });
      return;
    }
    if (reason) this.result.kept.push({ uuid, id: copy.id, removedFrom: "library", reason });
    this.entries.push({ item: copy, isAdded: true });
  }

  /** @returns Why a reference stays that one side does not have; undefined if that side removed it */
  private findReasonToKeep(uuid: string, base: CslItem, item: CslItem) {
    if (this.history.isChanged(base, item)) return "changed";
    return this.options.otherStates?.has(uuid) ? "unseen" : undefined;
  }

  private mergeReference(
    { uuid, base }: MatchedReference,
    library: CslItem,
    copy: CslItem
  ): CslItem {
    const later = laterSide(library, copy);
    const [ofBase, ofLibrary, ofCopy] = [fieldsOf(base), fieldsOf(library), fieldsOf(copy)];
    const reports: FieldReports = {
      conflicts: [],
      attachmentDifferences: [],
      keptAttachments: [],
      keptElements: [],
      isLeft: false,
    };
    const mergeOne = this.createFieldMerge(uuid, base, { library, copy }, reports);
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
      } else if (field === CHECK_FIELD) {
        merged.set(field, values[chooseCheck(values)]);
      } else {
        merged.set(field, mergeOne(field, values));
      }
    }
    const reference = { uuid, id: library.id };
    const item = reports.isLeft ? library : itemOf(merged);
    const conflicts = this.reportFields(reference, reports);
    this.reportChoices(reference, { library, copy }, item, conflicts);
    this.reportCheck(reference, { library, copy }, item, reports.isLeft);
    return isEqual(item, library) ? library : item;
  }

  /** @returns The conflicts of the reference: all settled if it is left as it is */
  private reportFields(reference: MergedReference, reports: FieldReports): FieldConflict[] {
    const { result } = this;
    const conflicts = reports.isLeft
      ? reports.conflicts.map((conflict) => ({ ...conflict, resolution: "library" as const }))
      : reports.conflicts;
    result.conflicts.push(...conflicts);
    if (reports.isLeft) {
      // The rest tells of what the merge has joined, and it has joined nothing
      result.leftReferences.push({ ...reference });
      return conflicts;
    }
    result.attachmentDifferences.push(...reports.attachmentDifferences);
    result.keptAttachments.push(...reports.keptAttachments);
    result.keptElements.push(...reports.keptElements);
    return conflicts;
  }

  private reportCheck(
    reference: MergedReference,
    { library, copy }: Record<MergeSide, CslItem>,
    merged: CslItem,
    isLeft: boolean
  ): void {
    const takenFrom = isLeft
      ? "library"
      : chooseCheck({ library: library.custom?.check, copy: copy.custom?.check });
    const [by, checked] = takenFrom === "copy" ? [copy, library] : [library, copy];
    const [taken, dropped] = [by.custom?.check, checked.custom?.check];
    if (isEqual(taken, dropped)) return;
    this.result.checks.push({
      ...reference,
      takenFrom,
      taken,
      ...(dropped !== undefined && { dropped }),
      ...findDroppedFindings({ dropped, taken }, { checked, merged }),
    });
  }

  private reportChoices(
    reference: MergedReference,
    sides: Record<MergeSide, CslItem>,
    item: CslItem,
    conflicts: FieldConflict[]
  ): void {
    const { result } = this;
    const { library, copy } = sides;
    const isOpen = (name: string) =>
      conflicts.some(({ field, resolution }) => field === name && !resolution);
    const { dropped, filled } = findChoices(reference, sides, item, isOpen);
    const withConflict = <T extends { field: string }>(value: T) => {
      const isConflict = conflicts.some(({ field }) => field === value.field);
      return { ...value, ...(isConflict && { isConflict }) };
    };
    for (const value of dropped) result.droppedValues.push(withConflict(value));
    for (const value of filled) result.filledValues.push(withConflict(value));
    const differs = (key: "uuid" | "created_at" | "timestamp") =>
      library.custom?.[key] !== copy.custom?.[key];
    if (differs("uuid") || differs("created_at")) result.otherIdentity.push({ ...reference });
    if (differs("timestamp") && differingFields(library, copy, isSameValue).length === 0) {
      result.timeOnly.push({ ...reference });
    }
  }

  /** @returns Gives the value of a field in the result, and reports what is not certain */
  private createFieldMerge(
    uuid: string,
    base: CslItem | undefined,
    { library, copy }: Record<MergeSide, CslItem>,
    fieldReports: FieldReports
  ) {
    const id = library.id;
    const { attachmentDifferences, keptAttachments, keptElements } = fieldReports;
    const later = laterSide(library, copy);
    const isUncertain = this.history.createDoubt(base, library, copy);
    const olderStates = (base && this.options.otherStates?.get(uuid)) ?? [];
    // Both have it, so they have it from one state, which the base is older than
    const hasBase = this.hasBase && base !== undefined;
    const reports: FileReports = {
      onDifference: (file) => attachmentDifferences.push({ uuid, id, ...file }),
      onKept: (file) => keptAttachments.push({ uuid, id, ...file }),
    };
    return (field: string, values: FieldValues): unknown => {
      const conflict = { uuid, id, field, ...values, ...(later && { later }) };
      const isDoubtful =
        !isSameValue(field, values.library, values.copy) &&
        (isUncertain(values) || mayBeUnseen(field, values, olderStates));
      if (isDoubtful && !isList(field)) {
        return this.resolve({ ...conflict, isUncertain: true }, fieldReports);
      }
      // A list in doubt is joined, as without a base
      const known = isDoubtful ? { ...values, base: undefined } : values;
      const outcome = mergeField(field, known, hasBase && !isDoubtful, reports);
      if (outcome === "conflict") return this.resolve(conflict, fieldReports);
      if (isDoubtful && isList(field)) {
        const kept = this.findKept(field, values, outcome.value);
        keptElements.push(...kept.map((element) => ({ uuid, id, ...element })));
      }
      return outcome.value;
    };
  }

  /** @returns Tags and files that would have been removed if there were no doubt */
  private findKept(field: ListField, values: FieldValues, result: unknown) {
    const [base, library, copy] = [values.base, values.library, values.copy].map((value) =>
      partsOf(field, value)
    ) as [Parts, Parts, Parts];
    return [...partsOf(field, result).keys()]
      .filter((name) => base.has(name) && !(library.has(name) && copy.has(name)))
      .map((name) => {
        const missingFrom: MergeSide = library.has(name) ? "copy" : "library";
        return { field, name, missingFrom };
      });
  }

  /** @returns The value of the side decided for; that of the library if there is no decision */
  private resolve(conflict: FieldConflict, reports: FieldReports): unknown {
    const decision = reports.isLeft ? "leave" : this.options.decide?.(conflict);
    if (decision === "leave") reports.isLeft = true;
    const resolution = decision === "leave" ? "library" : decision;
    reports.conflicts.push({ ...conflict, ...(resolution && { resolution }) });
    return resolution === "copy" ? conflict.copy : conflict.library;
  }

  /** Give an added reference whose id another one has a new id, as `add` does. */
  replaceTakenIds(): void {
    const used = new Set<string>();
    const existing = this.entries.filter((entry) => !entry.isAdded);
    for (const { item } of existing) {
      if (used.has(item.id)) {
        const ofLibrary = existing.find(({ current }) => current?.id === item.id)?.item ?? item;
        throw new IdTakenTwiceError(item.id, uuidOf(ofLibrary));
      }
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

  /** @param before - The references of the library */
  finish(before: CslItem[]): MergeResult {
    const { result } = this;
    const finalIds = new Map<string, string>();
    for (const { current, item } of this.entries) {
      const [uuid, id] = [uuidOf(item), item.id];
      finalIds.set(uuid, id);
      result.items.push(item);
      if (!current) {
        const isInBase = result.kept.some((reference) => reference.uuid === uuid);
        const wasInBackup = !isInBase && this.options.otherStates?.has(uuid);
        result.added.push({ uuid, id, item, ...(wasInBackup && { wasInBackup }) });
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
    for (const reference of [
      ...result.kept,
      ...result.onlyInLibrary,
      ...result.attachmentDifferences,
      ...result.keptAttachments,
      ...result.keptElements,
      ...result.droppedValues,
      ...result.filledValues,
      ...result.checks,
      ...result.timeOnly,
      ...result.otherIdentity,
      ...result.leftReferences,
    ]) {
      reference.id = finalIds.get(reference.uuid) ?? reference.id;
    }
    this.findDuplicates();
    result.successorProblems = findNewSuccessorProblems(before, result.items);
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
  const merge = new Merge(base !== undefined, new ChangeHistory([base, library, copy]), options);
  const matched = matchReferences({ library, copy, ...(base && { base }) });
  for (const reference of translatePointers(matched)) merge.add(reference);
  merge.replaceTakenIds();
  return merge.finish(library.items);
}

/** Conflicts that nobody has decided */
export function openConflicts(result: Pick<MergeResult, "conflicts">): FieldConflict[] {
  return result.conflicts.filter((conflict) => !conflict.resolution);
}

/**
 * Whether something of the library or the copy is not in the result, apart from times, uuids and older
 * records of `ref check` without a finding that the later one lacks
 */
export function hasDrops(
  result: Pick<MergeResult, "droppedValues" | "removed" | "omitted" | "renamed" | "checks">
): boolean {
  const { droppedValues, removed, omitted, renamed } = result;
  const findings = result.checks.flatMap(({ droppedFindings, droppedNotices }) => [
    ...droppedFindings,
    ...droppedNotices,
  ]);
  return [droppedValues, removed, omitted, renamed, findings].some((list) => list.length > 0);
}

/** Make the changes of a merge to the draft whose references were merged. */
export function applyMerge(draft: LibraryDraft, result: MergeResult): void {
  const removed = new Set(result.removed.map(({ uuid }) => uuid));
  for (const item of removed.size > 0 ? draft.getAll() : []) {
    if (!removed.has(uuidOf(item))) continue;
    if (!draft.remove(item).removed) {
      throw new Error(
        `The reference ${toVisibleLine(item.id)} cannot be removed: it is not certain which one is meant`
      );
    }
  }
  for (const { item } of result.updated) draft.replace(item);
  for (const { item } of result.added) draft.add(item);
}

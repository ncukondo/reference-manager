/**
 * Merge conflict copies into the library (ADR-019, section 3): plan without the lock, then make the
 * changes in one write each.
 */

import { readFile } from "node:fs/promises";
import { parseLibraryFile } from "../../core/csl-json/parser";
import type { Library } from "../../core/library";
import type { LibraryDraft } from "../../core/library-interface";
import { getLibraryBackupDirectory, listBackups } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import { isEqual } from "../../utils/object";
import { applyMerge, mergeLibraries, openConflicts } from "../merge/merge-libraries";
import type { FieldConflict, LibraryVersion, MergeOptions, MergeResult } from "../merge/types";
import { type MergeBase, chooseBase, readChosenBase } from "./base";
import type { ConflictCopy } from "./find";
import { ConflictCopyChangedError } from "./set-aside";
import { compareWithLibrary, getLibraryKeys } from "./similarity";

/** What a merge of one copy would do */
export interface MergePlan {
  copy: ConflictCopy;
  /** Absent: a two-way merge */
  base?: MergeBase;
  /** The content of the copy */
  version: LibraryVersion;
  result: MergeResult;
  /** Set if references would go that the user has not agreed to: it cannot be saved */
  refusedRemovals?: RefusedRemovals;
  allowRemovals: boolean;
  /** Of the copies before it in the run */
  removalsBefore: RunRemovals;
}

/**
 * A run may remove this many references without being asked for it: this share of the version that has
 * them, or this number if that is more; but of several, not half. A copy that a person made from a part of
 * the library, or the library of a computer that did not have it yet, looks like one from which all else
 * was removed.
 */
export const MAX_REMOVALS = { share: 0.1, count: 5, lessThan: 0.5 };

export interface RefusedRemovals {
  /** `unlike`: one version has less than half of the other's references; `many`: see `MAX_REMOVALS` */
  reason: "unlike" | "many";
  /** In the library now, and not in the result */
  fromLibrary: number;
  /** In the copy, unchanged, and not in the result, as the library does not have them */
  fromCopy: number;
  /** By the copies that are merged before this one in the same run; absent if none */
  before?: number;
}

/** What the merges of a run have removed so far: the limit is for all of them together */
interface RunRemovals {
  /** References in the library at the start of the run */
  librarySize: number;
  /** Uuids */
  fromLibrary: ReadonlySet<string>;
  fromCopies: ReadonlySet<string>;
}

const withRemovals = (before: RunRemovals, { removed, omitted }: MergeResult): RunRemovals => ({
  ...before,
  fromLibrary: new Set([...before.fromLibrary, ...removed.map(({ uuid }) => uuid)]),
  fromCopies: new Set([...before.fromCopies, ...omitted.map(({ uuid }) => uuid)]),
});

const isMany = (removed: number, size: number) =>
  removed > Math.max(MAX_REMOVALS.count, size * MAX_REMOVALS.share) ||
  (removed > 1 && removed >= size * MAX_REMOVALS.lessThan);

/** @returns undefined if the merge removes nothing, or few of what both versions had */
function refuseRemovals(
  library: LibraryVersion,
  copy: LibraryVersion,
  result: MergeResult,
  before: RunRemovals
): RefusedRemovals | undefined {
  const inRun = withRemovals(before, result);
  const judge = (
    removed: number,
    from: LibraryVersion,
    by: LibraryVersion,
    [removedInRun, size]: [number, number]
  ): RefusedRemovals["reason"] | undefined => {
    if (removed === 0) return undefined;
    if (!compareWithLibrary(by.items, getLibraryKeys(from.items)).likeLibrary) return "unlike";
    return isMany(removedInRun, size) ? "many" : undefined;
  };
  const [fromLibrary, fromCopy] = [result.removed.length, result.omitted.length];
  const reasons = [
    judge(fromLibrary, library, copy, [inRun.fromLibrary.size, before.librarySize]),
    judge(fromCopy, copy, library, [inRun.fromCopies.size, copy.items.length]),
  ];
  const reason = reasons.find((found) => found === "unlike") ?? reasons.find(Boolean);
  const count = before.fromLibrary.size + before.fromCopies.size;
  return reason && { reason, fromLibrary, fromCopy, ...(count > 0 && { before: count }) };
}

export interface PlanMergesOptions {
  libraryPath: string;
  backup: { directory: string; maxGenerations: number };
  /** A backup to use as the common ancestor, or none; default: the one that fits best */
  base?: { path: string } | "none";
  /** Whose value to take for a conflict; undefined leaves it open */
  decide?: MergeOptions["decide"];
  /** Also if the merge removes many references, or the copy is not like the library */
  allowRemovals?: boolean;
}

/** Something else changed the library since the plan, so that the merge now removes too much */
export class TooManyRemovalsError extends Error {
  override readonly name = "TooManyRemovalsError";

  constructor(readonly removals: RefusedRemovals) {
    super(
      `The library was changed by another command, and the merge would now drop ${removals.fromLibrary + removals.fromCopy} reference(s). Nothing was changed. Run the command again to see them.`
    );
  }
}

/** Something else changed the library since the plan, so that a decision is missing or no longer holds */
export class MergeOutdatedError extends Error {
  override readonly name = "MergeOutdatedError";

  constructor(readonly conflicts: FieldConflict[]) {
    const fields = conflicts.map(({ id, field }) => `${field} of ${id}`).join(", ");
    super(
      `The library has changed since the merge was planned, and what to do with these fields is no longer decided: ${fields}. Nothing was changed by this merge. Run the command again.`
    );
  }
}

/** @throws ConflictCopyChangedError if the file is no longer the copy that was listed */
async function readCopy(copy: ConflictCopy): Promise<LibraryVersion> {
  let content: Buffer;
  try {
    content = await readFile(copy.path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new ConflictCopyChangedError(
      `${copy.name} is no longer there: a sync client or another command may have moved or deleted it. Run 'ref conflicts' to see the copies now.`
    );
  }
  if (computeHash(content) !== copy.hash) {
    throw new ConflictCopyChangedError(
      `${copy.name} has changed since it was listed. Run the command again.`
    );
  }
  return parseLibraryFile(content, copy.path);
}

async function findBase(
  copy: ConflictCopy,
  sides: { library: LibraryVersion; copy: LibraryVersion },
  { libraryPath, backup, base }: PlanMergesOptions
): Promise<MergeBase | undefined> {
  if (base === "none") return undefined;
  if (base) return readChosenBase(base.path, sides);
  return chooseBase({
    ...sides,
    backups: listBackups(getLibraryBackupDirectory(libraryPath, backup.directory)),
    copyTime: copy.mtimeMs,
    maxGenerations: backup.maxGenerations,
  });
}

/** A library or a draft as a version to merge. Its references are read when this is called */
function toVersion(items: LibraryVersion["items"], source: Pick<LibraryDraft, "isGeneratedUuid">) {
  return { items, generatedUuids: { has: (uuid: string) => source.isGeneratedUuid(uuid) } };
}

/**
 * Plan the merges of several copies, one after another: each into the library as the ones before leave
 * it. Changes nothing.
 *
 * @throws ConflictCopyChangedError, RepeatedIdentifierError
 * @throws if a copy or the base that the user chose cannot be read
 */
export async function planMerges(
  library: Pick<Library, "getAll" | "isGeneratedUuid">,
  copies: ConflictCopy[],
  options: PlanMergesOptions
): Promise<MergePlan[]> {
  const plans: MergePlan[] = [];
  let current: LibraryVersion = toVersion(await library.getAll(), library);
  let removals: RunRemovals = {
    librarySize: current.items.length,
    fromLibrary: new Set(),
    fromCopies: new Set(),
  };
  for (const copy of copies) {
    const version = await readCopy(copy);
    const sides = { library: current, copy: version };
    const base = await findBase(copy, sides, options);
    const { decide, allowRemovals = false } = options;
    const result = mergeLibraries(
      { ...sides, base: base?.version },
      { ...(decide && { decide }), ...(base?.otherStates && { otherStates: base.otherStates }) }
    );
    const refused = allowRemovals ? undefined : refuseRemovals(current, version, result, removals);
    plans.push({
      copy,
      version,
      result,
      allowRemovals,
      removalsBefore: removals,
      ...(base && { base }),
      ...(refused && { refusedRemovals: refused }),
    });
    current = { ...current, items: result.items };
    removals = withRemovals(removals, result);
  }
  return plans;
}

const keyOf = ({ uuid, field }: FieldConflict) => `${uuid} ${field}`;

/**
 * Merge a copy as planned, on the library as it is now: changes that others have made since the plan
 * stay.
 *
 * @returns what was done
 * @throws MergeOutdatedError if a conflict is new, or the library no longer has the value for which it
 *   was decided. Nothing is saved then
 * @throws TooManyRemovalsError if it would drop too many references without `allowRemovals`
 */
export async function saveMerge(
  library: Pick<Library, "write">,
  plan: MergePlan
): Promise<MergeResult> {
  const planned = new Map(plan.result.conflicts.map((conflict) => [keyOf(conflict), conflict]));
  const decide = (conflict: FieldConflict) => {
    const shown = planned.get(keyOf(conflict));
    // The copy is the one that was planned with, so only the library's value can be another one
    return shown && isEqual(shown.library, conflict.library) ? shown.resolution : undefined;
  };
  return library.write((draft) => {
    const current = toVersion(draft.getAll(), draft);
    const otherStates = plan.base?.otherStates;
    const result = mergeLibraries(
      { base: plan.base?.version, library: current, copy: plan.version },
      { decide, ...(otherStates && { otherStates }) }
    );
    const open = openConflicts(result);
    if (open.length > 0) throw new MergeOutdatedError(open);
    const refused = plan.allowRemovals
      ? undefined
      : refuseRemovals(current, plan.version, result, plan.removalsBefore);
    if (refused) throw new TooManyRemovalsError(refused);
    applyMerge(draft, result);
    return result;
  });
}

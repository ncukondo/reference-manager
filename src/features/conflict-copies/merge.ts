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
import { toVisibleLine } from "../../utils/printable";
import { applyMerge, hasDrops, mergeLibraries, openConflicts } from "../merge/merge-libraries";
import type {
  FieldConflict,
  LibraryVersion,
  MergeOptions,
  MergeResult,
  OtherStates,
} from "../merge/types";
import { type MergeBase, chooseBase, readChosenBase } from "./base";
import { type ConflictCopy, readMergeRecords } from "./find";
import { type MergeRecord, withoutUndoneMerges } from "./merge-records";
import { ConflictCopyChangedError } from "./set-aside";
import { compareWithLibrary, getLibraryKeys } from "./similarity";

/** What a merge of one copy would do */
export interface MergePlan {
  copy: ConflictCopy;
  /** Absent: a two-way merge */
  base?: MergeBase;
  /** What other backups say about the references, by uuid */
  otherStates?: ReadonlyMap<string, OtherStates>;
  /** The content of the copy */
  version: LibraryVersion;
  result: MergeResult;
  /** Set if references would go that the user has not agreed to: it cannot be saved */
  refusedRemovals?: RefusedRemovals;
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
  /** What to do about a conflict; undefined leaves it open */
  decide?: MergeOptions["decide"];
  /**
   * Shown each plan in turn, and gives the decisions about its open conflicts before the next copy is
   * planned, as that depends on them; undefined if there are none. If it throws, no further copy is planned
   */
  review?: (plan: MergePlan) => Promise<MergeOptions["decide"] | undefined>;
  /** Also if the merge removes many references, or the copy is not like the library */
  allowRemovals?: boolean;
}

/** Something else changed the library since the plan, so that the merge would not do what was shown */
export class MergeOutdatedError extends Error {
  override readonly name = "MergeOutdatedError";

  constructor() {
    super(
      "The library was changed after the merge was planned, and the merge would no longer do what the plan shows. Nothing was changed by this merge. Run the command again."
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
      `${toVisibleLine(copy.name)} is no longer there: a sync client or another command may have moved or deleted it. Run 'ref conflicts' to see the copies now.`
    );
  }
  if (computeHash(content) !== copy.hash) {
    throw new ConflictCopyChangedError(
      `${toVisibleLine(copy.name)} has changed since it was listed. Run the command again.`
    );
  }
  return parseLibraryFile(content, copy.path);
}

async function findBase(
  copy: ConflictCopy,
  sides: { library: LibraryVersion; copy: LibraryVersion },
  { libraryPath, backup, base }: PlanMergesOptions,
  history: { merges: MergeRecord[]; libraryHash: string | null }
): Promise<MergeBase | undefined> {
  if (base === "none") return undefined;
  if (base) return readChosenBase(base.path, sides, copy);
  // The backup with its own content would be taken, and all that differs for a change of the library
  if (copy.verdict === "known-state") return undefined;
  const all = listBackups(getLibraryBackupDirectory(libraryPath, backup.directory));
  const backups = withoutUndoneMerges(all, history.merges, copy.hash, history.libraryHash);
  return chooseBase({
    ...sides,
    backups,
    copyTime: copy.mtimeMs,
    // Those left out take their place among the ones that are kept
    maxGenerations: backup.maxGenerations - (all.length - backups.length),
  });
}

/** Without a base, all that is known of a copy that is a backup itself: each of its references was in the library */
const statesOfKnown = ({ items }: LibraryVersion) =>
  new Map<string, OtherStates>(items.map((item) => [item.custom?.uuid ?? "", []]));

const isTimeOnly = ({ fields }: MergeResult["updated"][number]) =>
  fields.join() === "custom.timestamp";

/** The library has all that is in a known state, apart from times: such a copy need not be merged */
export function isNothingNew({ copy, result }: MergePlan): boolean {
  return (
    copy.verdict === "known-state" &&
    result.added.length === 0 &&
    result.updated.every(isTimeOnly) &&
    result.conflicts.length === 0 &&
    !hasDrops(result)
  );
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
  library: Pick<Library, "getAll" | "isGeneratedUuid" | "getCurrentHash">,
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
  const history = {
    merges: await readMergeRecords(options.libraryPath, options.backup.directory),
    libraryHash: library.getCurrentHash(),
  };
  for (const copy of copies) {
    const version = await readCopy(copy);
    const sides = { library: current, copy: version };
    const base = await findBase(copy, sides, options, history);
    const otherStates =
      base?.otherStates ??
      (!base && copy.verdict === "known-state" ? statesOfKnown(version) : undefined);
    const { review, allowRemovals = false } = options;
    const planWith = (decide: MergeOptions["decide"]): MergePlan => {
      const result = mergeLibraries(
        { ...sides, base: base?.version },
        { ...(decide && { decide }), ...(otherStates && { otherStates }) }
      );
      const refused = allowRemovals
        ? undefined
        : refuseRemovals(sides.library, version, result, removals);
      return {
        copy,
        version,
        result,
        ...(base && { base }),
        ...(otherStates && { otherStates }),
        ...(refused && { refusedRemovals: refused }),
      };
    };
    let plan = planWith(options.decide);
    const decide = await review?.(plan);
    if (decide) plan = planWith(decide);
    plans.push(plan);
    current = { ...current, items: plan.result.items };
    removals = withRemovals(removals, plan.result);
  }
  return plans;
}

const keyOf = ({ uuid, field }: FieldConflict) => `${uuid} ${field}`;

/** What the plan shows: all but the references themselves */
function toShown({ items: _items, ...result }: MergeResult) {
  const withoutItem = <T extends { item: unknown }>({ item: _item, ...rest }: T) => rest;
  return {
    ...result,
    updated: result.updated.map(withoutItem),
    added: result.added.map(withoutItem),
  };
}

/**
 * Merge a copy as planned. The merge is made again on the library as it is now, and saved only if it does
 * what the plan shows.
 *
 * @returns what was done
 * @throws MergeOutdatedError if others have changed the library so that it does something else. Nothing
 *   is saved then
 * @throws if the plan has open conflicts or removals that the user has not agreed to
 */
export async function saveMerge(
  library: Pick<Library, "write">,
  plan: MergePlan
): Promise<MergeResult> {
  if (openConflicts(plan.result).length > 0 || plan.refusedRemovals) {
    throw new Error("The merge has conflicts or removals that are not decided.");
  }
  const resolutions = new Map(
    plan.result.conflicts.map((conflict) => [keyOf(conflict), conflict.resolution])
  );
  const left = new Set(plan.result.leftReferences.map(({ uuid }) => uuid));
  const { otherStates } = plan;
  return library.write((draft) => {
    const result = mergeLibraries(
      { base: plan.base?.version, library: toVersion(draft.getAll(), draft), copy: plan.version },
      {
        decide: (conflict) =>
          left.has(conflict.uuid) ? "leave" : resolutions.get(keyOf(conflict)),
        ...(otherStates && { otherStates }),
      }
    );
    if (!isEqual(toShown(result), toShown(plan.result))) throw new MergeOutdatedError();
    applyMerge(draft, result);
    return result;
  });
}

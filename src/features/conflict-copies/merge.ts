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

/** What a merge of one copy would do */
export interface MergePlan {
  copy: ConflictCopy;
  /** Absent: a two-way merge */
  base?: MergeBase;
  /** The content of the copy */
  version: LibraryVersion;
  result: MergeResult;
}

export interface PlanMergesOptions {
  libraryPath: string;
  backup: { directory: string; maxGenerations: number };
  /** A backup to use as the common ancestor, or none; default: the one that fits best */
  base?: { path: string } | "none";
  /** Whose value to take for a conflict; undefined leaves it open */
  decide?: MergeOptions["decide"];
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
  for (const copy of copies) {
    const version = await readCopy(copy);
    const sides = { library: current, copy: version };
    const base = await findBase(copy, sides, options);
    const { decide } = options;
    const result = mergeLibraries(
      { ...sides, base: base?.version },
      decide === undefined ? {} : { decide }
    );
    plans.push({ copy, version, result, ...(base && { base }) });
    current = { ...current, items: result.items };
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
    const result = mergeLibraries(
      { base: plan.base?.version, library: toVersion(draft.getAll(), draft), copy: plan.version },
      { decide }
    );
    const open = openConflicts(result);
    if (open.length > 0) throw new MergeOutdatedError(open);
    applyMerge(draft, result);
    return result;
  });
}

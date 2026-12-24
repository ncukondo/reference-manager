/**
 * `ref conflicts merge`: merge conflict copies into the library (ADR-019, section 3).
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { expandTilde } from "../../config/loader.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import type { Library } from "../../core/library.js";
import { findingLabel } from "../../features/check/finding-types.js";
import {
  type ConflictCopy,
  markConflictCopyMerged,
  readBackups,
} from "../../features/conflict-copies/find.js";
import { type MergeOrigin, findOrigin } from "../../features/conflict-copies/merge-records.js";
import {
  MergeOutdatedError,
  type MergePlan,
  type PlanMergesOptions,
  isNothingNew,
  planMerges,
  saveMerge,
} from "../../features/conflict-copies/merge.js";
import { ConflictCopyChangedError } from "../../features/conflict-copies/set-aside.js";
import { dropTypedAhead } from "../../features/interactive/typed-ahead.js";
import type {
  CheckChoice,
  DroppedValue,
  FieldConflict,
  FilledValue,
  KeptReference,
  MergeResult,
  MergeSide,
  MergedReference,
  UpdatedReference,
} from "../../features/merge/index.js";
import { hasDrops, openConflicts } from "../../features/merge/index.js";
import { getLibraryBackupDirectory, listBackups } from "../../utils/backup.js";
import { asSentence, toVisibleJson, toVisibleLine } from "../../utils/printable.js";
import {
  ExitCode,
  PromptCancelledError,
  askConfirmation,
  exitCodeOf,
  exitWithError,
  isTTY,
  setExitCode,
} from "../helpers.js";
import { ignoreInterruptions, interruptionSignal } from "../interruption.js";
import { askAboutConflicts } from "./conflicts-merge-questions.js";
import {
  describeConflict,
  formatValue,
  formatValues,
  toOutputValue,
} from "./conflicts-merge-values.js";
import {
  type ConflictsContext,
  formatFileArgument,
  formatSetAside,
  formatTime,
  loadContext,
  messageOf,
  nameOf,
  refuseWithoutLibrary,
  selectCopies,
  setAside,
  suggestCommand,
} from "./conflicts.js";

export interface ConflictsMergeOptions {
  dryRun?: boolean;
  prefer?: string;
  /** Merge although many references go */
  allowRemovals?: boolean;
  /** `--base <file>`, or false with `--no-base` */
  base?: string | boolean;
  /** Both `--base` and `--no-base` were given; `base` has only one of them */
  isBaseContradictory?: boolean;
  /** Do not ask, and write also without a terminal if something is dropped */
  yes?: boolean;
  /** Leave the copies beside the library after their merge */
  keep?: boolean;
  output?: string;
}

/**
 * What is missing first; `needsAllowRemovals` and `needsYes` in the JSON tell also of the others
 *
 * - `conflicts`: needs --prefer, or answers in a terminal
 * - `removals`: needs --allow-removals
 * - `unconfirmed`: something is dropped, and there is no terminal to ask in: needs --yes
 * - `planned`: not saved, as with --dry-run, or because another copy cannot be merged or has failed
 */
type Status = "planned" | "conflicts" | "removals" | "unconfirmed" | "merged" | "failed";

interface Report {
  plan: MergePlan;
  /** Of the merge that was saved, otherwise as planned */
  result: MergeResult;
  status: Status;
  /** Where the copy is after its merge */
  copyNow?: CopyNow;
}

/**
 * - `aside`: moved to `path`
 * - `kept`: beside the library, with --keep
 * - `stuck`: beside the library, perhaps under another name, as it could not be moved
 * - `changed`: beside the library with another content, or gone
 */
type CopyNow = { type: "aside"; path: string } | { type: "kept" | "stuck" | "changed" };

/** At most this many ids in an error; the plan has all */
const MAX_LISTED = 20;

/** Every entry of the list is one line: `formatMergePlan` leaves no line break in it */
function formatSection<T>(
  title: string,
  items: T[],
  format: (item: T) => string | string[]
): string[] {
  if (items.length === 0) return [];
  return [
    `  ${title}: ${items.length}`,
    ...items.flatMap((item) => format(item)).map((line) => `    ${line}`),
  ];
}

function formatBase({ base, copy }: MergePlan): string {
  if (!base && copy.verdict === "known-state") {
    return "  What was removed from the library since then comes back, and you decide about each field that differs (no common ancestor is used, as the library has had this content)";
  }
  if (!base) {
    return "  No common ancestor: references that only one side has stay, and fields that differ are conflicts";
  }
  const name = base.time === undefined ? base.path : `backup of ${formatTime(base.time)}`;
  const place = base.time === undefined ? "" : ` (${base.path})`;
  return `  Common ancestor: ${name}${place}; the copy differs from it in ${base.differences} reference(s)`;
}

function formatConflict(conflict: FieldConflict): string[] {
  const [field, ...values] = describeConflict(conflict);
  return [`${conflict.id} ${field}`, ...values];
}

const otherSide = (side: MergeSide): MergeSide => (side === "library" ? "copy" : "library");

/** Who has decided the conflicts of a plan */
type DecidedBy = "--prefer" | "your answer";

const describeDecision = (decidedBy: DecidedBy) => `conflict, decided by ${decidedBy}`;

function formatDroppedValue(value: DroppedValue, decidedBy: DecidedBy): string[] {
  const { id, field, name, dropped, taken, droppedFrom, isConflict } = value;
  const [ofTaken, ofDropped] = formatValues(field, taken, dropped);
  const place = `${id} ${field}${name === undefined ? "" : ` ${name}`}`;
  return [
    `${place}${isConflict ? ` (${describeDecision(decidedBy)})` : ""}`,
    `  taken:   ${ofTaken} (${otherSide(droppedFrom)})`,
    `  dropped: ${ofDropped} (${droppedFrom})`,
  ];
}

function formatFilledValue(value: FilledValue, decidedBy: DecidedBy): string {
  const { id, field, name, taken, missingFrom, isConflict } = value;
  const side = isConflict
    ? `${otherSide(missingFrom)}; ${describeDecision(decidedBy)}: the ${missingFrom} does not have it`
    : otherSide(missingFrom);
  return `${id} ${field}: ${name ?? formatValue(field, taken)} (${side})`;
}

/** What `ref check` has found, one line for each reference */
function formatDroppedFindings(check: CheckChoice): string {
  const { id, takenFrom, droppedFindings, droppedNotices } = check;
  const texts = [
    ...droppedFindings.map(({ type, message }) => `${findingLabel(type)}: ${message}`),
    ...droppedNotices.map(({ message }) => `notice: ${message}`),
  ];
  return `${id}: ${texts.join("; ")} (${otherSide(takenFrom)})`;
}

/** Whether a reference was left as it is in the library */
const isLeft = (result: MergeResult, { uuid }: MergedReference) =>
  result.leftReferences.some((reference) => reference.uuid === uuid);

function formatChecksWithDrops(result: MergeResult): string[] {
  const checks = result.checks.filter(
    ({ droppedFindings, droppedNotices }) => droppedFindings.length + droppedNotices.length > 0
  );
  const lines = [
    ...formatSection(
      "Findings of 'ref check' that are dropped, because the later check does not have them, or was of another DOI or PMID",
      checks.filter((check) => !isLeft(result, check)),
      formatDroppedFindings
    ),
    ...formatSection(
      "Findings of 'ref check' that are dropped with the copy's changes of a reference that is left as it is",
      checks.filter((check) => isLeft(result, check)),
      formatDroppedFindings
    ),
  ];
  // Without --days, a recent check is not repeated
  return lines.length > 0
    ? [...lines, "    To check them again after the merge: ref check --days 0 <id>..."]
    : [];
}

const idOf = ({ id }: MergedReference) => id;

const KEPT_REASONS: Record<KeptReference["reason"], string> = {
  changed: "changed in the other",
  unseen: "may never have had it as it is now",
};

const isTimeOnly = ({ fields }: UpdatedReference) => fields.join() === "custom.timestamp";

/** Of things that need no look: only how many */
const formatCount = (title: string, items: unknown[]) =>
  items.length > 0 ? [`  ${title}: ${items.length}`] : [];

/** What the user should look at although the merge has decided it */
function formatChecks(result: MergeResult): string[] {
  return [
    ...formatSection(
      "Likely duplicates; see 'ref duplicates'",
      result.duplicates,
      ({ id, type, existing }) => `${id} and ${existing.id} (${type})`
    ),
    ...formatSection(
      "Attachments kept, because one side removed the entry and the other changed it",
      result.keptAttachments,
      ({ id, filename, removedFrom }) => `${id}: ${filename} (removed from the ${removedFrom})`
    ),
    ...formatSection(
      "Superseded references with no valid successor after the merge; see 'ref deprecate'",
      result.successorProblems,
      ({ id, type, successor }) =>
        type === "missing" ? `${id}: ${successor} is not there` : `${id}: the successors lead back`
    ),
    ...formatSection(
      "Tags and attachments kept, although one side does not have them; it may never have had them",
      result.keptElements,
      ({ id, name, missingFrom }) => `${id}: ${name} (not in the ${missingFrom})`
    ),
  ];
}

/** What is not in the result, of the library or of the copy */
function formatDrops(result: MergeResult, decidedBy: DecidedBy): string[] {
  return [
    ...formatSection(
      "Left as they are in the library, as you chose: all that the copy has otherwise is dropped",
      result.leftReferences,
      idOf
    ),
    ...formatSection("Values that are dropped", result.droppedValues, (value) =>
      formatDroppedValue(value, decidedBy)
    ),
    ...formatSection(
      "Removed, because the copy does not have them, and they are unchanged in the library",
      result.removed,
      idOf
    ),
    ...formatSection(
      "In the copy, but not added, because the library had them and does not have them now",
      result.omitted,
      idOf
    ),
    ...formatChecksWithDrops(result),
    ...formatSection(
      "Given another id, because theirs is taken",
      result.renamed,
      ({ originalId, id }) => `${originalId} -> ${id}`
    ),
  ];
}

/** What only one side has, and stays or is added */
function formatAdditions({ result, copy, base }: MergePlan, decidedBy: DecidedBy): string[] {
  // The library had them, as it had all of a known state
  const isBack = ({ field, missingFrom, isConflict }: FilledValue) =>
    !base &&
    copy.verdict === "known-state" &&
    missingFrom === "library" &&
    !isConflict &&
    (field === "custom.tags" || field === "custom.attachments");
  const format = (value: FilledValue) => formatFilledValue(value, decidedBy);
  return [
    ...formatSection(
      "Tags and attachments that come back, as the library does not have them now",
      result.filledValues.filter(isBack),
      format
    ),
    ...formatSection(
      "Values that only one side has, kept",
      result.filledValues.filter((value) => !isBack(value)),
      format
    ),
    ...formatSection(
      "Added",
      result.added.filter(({ wasInBackup }) => !wasInBackup),
      idOf
    ),
    ...formatSection(
      "Added again: a backup has them, so they were removed from the library, or a sync client replaced it",
      result.added.filter(({ wasInBackup }) => wasInBackup),
      idOf
    ),
    ...formatSection(
      "Kept, although one side does not have them",
      result.kept,
      ({ id, removedFrom, reason }) => `${id} (not in the ${removedFrom}; ${KEPT_REASONS[reason]})`
    ),
    ...formatSection(
      "Only in the library, and kept: they were added here, or removed from the copy",
      result.onlyInLibrary,
      idOf
    ),
  ];
}

const SEVERAL_COPIES =
  "The copies are merged one after another. Each plan is for the library as the copies before it leave it, so one reference can be in several plans, and what one copy leaves out can come from the next.";

/** What a merge would do to the library */
export function formatMergePlan(plan: MergePlan, decidedBy: DecidedBy = "--prefer"): string {
  const { result } = plan;
  const drops = formatDrops(result, decidedBy);
  const additions = formatAdditions(plan, decidedBy);
  const lines = [
    ...formatSection("Conflicts", openConflicts(result), formatConflict),
    ...drops,
    ...(drops.length > 0 && additions.length > 0 ? ["  Nothing is dropped by the following"] : []),
    ...additions,
    ...formatChecks(result),
    ...formatCount(
      "Another record of 'ref check', and the later one is taken",
      result.checks.filter((check) => !isLeft(result, check))
    ),
    ...formatCount(
      "Another record of 'ref check', and that of the library stays, as the reference is left as it is",
      result.checks.filter((check) => isLeft(result, check))
    ),
    ...formatCount(
      "Only the time of the last change differs, and the later one is taken",
      result.timeOnly
    ),
    ...formatCount(
      "Another uuid or time of creation in the copy, and that of the library stays",
      result.otherIdentity
    ),
  ];
  if (lines.length === 0) lines.push("  Nothing in it differs from the library.");
  return [`${plan.copy.name}:`, formatBase(plan), ...lines].map(toVisibleLine).join("\n");
}

const valueToJson = <T extends DroppedValue | FilledValue>(value: T) => ({
  ...value,
  ...("taken" in value && { taken: toOutputValue(value.field, value.taken) }),
  ...("dropped" in value && { dropped: toOutputValue(value.field, value.dropped) }),
});

function conflictToJson(conflict: FieldConflict) {
  const { base, library, copy, ...rest } = conflict;
  const values = Object.entries({ base, library, copy }).filter(([, value]) => value !== undefined);
  return {
    ...rest,
    ...Object.fromEntries(
      values.map(([side, value]) => [side, toOutputValue(conflict.field, value)])
    ),
  };
}

const withoutItem = <T extends { item: unknown }>({ item: _item, ...rest }: T) => rest;

function toJson(
  libraryPath: string,
  dryRun: boolean,
  reports: Report[],
  backup: string | undefined
) {
  return {
    library: libraryPath,
    dryRun,
    // Only after a merge
    ...(backup && { backup }),
    copies: reports.map(({ plan, result, status, copyNow }) => ({
      name: plan.copy.name,
      path: plan.copy.path,
      status,
      ...(copyNow?.type === "aside" && { setAside: copyNow.path }),
      base: plan.base
        ? {
            path: plan.base.path,
            ...(plan.base.time !== undefined && { time: new Date(plan.base.time).toISOString() }),
            differences: plan.base.differences,
          }
        : null,
      needsAllowRemovals: plan.refusedRemovals !== undefined,
      ...(plan.refusedRemovals && { refusedRemovals: plan.refusedRemovals }),
      // The decision about a conflict drops one of its values
      needsYes: hasDrops(result) || openConflicts(result).length > 0,
      droppedValues: result.droppedValues.map(valueToJson),
      filledValues: result.filledValues.map(valueToJson),
      updated: result.updated.map(withoutItem),
      added: result.added.map(withoutItem),
      removed: result.removed,
      omitted: result.omitted,
      kept: result.kept,
      renamed: result.renamed,
      onlyInLibrary: result.onlyInLibrary,
      duplicates: result.duplicates,
      attachmentDifferences: result.attachmentDifferences,
      keptAttachments: result.keptAttachments,
      successorProblems: result.successorProblems,
      keptElements: result.keptElements,
      checks: result.checks,
      timeOnly: result.timeOnly,
      otherIdentity: result.otherIdentity,
      conflicts: result.conflicts.map(conflictToJson),
    })),
  };
}

/** Why a copy that the user named has nothing to merge, as the end of a sentence; undefined if it has */
function describeNothingToMerge(
  copy: ConflictCopy,
  { library }: ConflictsContext
): string | undefined {
  // First: after a restored backup, a known state can be one only because of the merge
  if (copy.mergeRecorded) {
    return `it was merged already. If you have restored the library from a backup since, or a sync client has replaced it, first run: ${suggestCommand("ref conflicts ignore --undo", copy.name)}`;
  }
  if (copy.hash === library?.getCurrentHash()) return "it is the same as the library now.";
  return undefined;
}

const writeNothingToMerge = (copy: ConflictCopy, reason: string) =>
  process.stderr.write(`Nothing to merge from ${nameOf(copy)}: ${reason}\n`);

/** @returns whether there is nothing to merge */
function reportNothingToMerge(copy: ConflictCopy, context: ConflictsContext): boolean {
  const reason = describeNothingToMerge(copy, context);
  if (reason) writeNothingToMerge(copy, reason);
  return reason !== undefined;
}

/**
 * Report known states that bring nothing. Their plans were made for the library as the copies before them would leave
 * it, so whether it has all of them is looked at again, in the library as it is when this is called.
 *
 * @param isFinal - Nothing is written after this
 */
async function reportNothingNew(
  copies: ConflictCopy[],
  isFinal: boolean,
  library: Library,
  { config }: ConflictsContext
): Promise<void> {
  for (const copy of copies) {
    const plans = await planMerges(library, [copy], {
      libraryPath: config.library,
      backup: config.backup,
    }).catch(() => []); // Gone or changed meanwhile: then it cannot be said that the library has it
    if (!plans.some(isNothingNew)) {
      writeNothingToMerge(copy, "nothing is left to merge from it after the copies before it.");
      continue;
    }
    const command = suggestCommand("ref conflicts set-aside", copy.name);
    const advice = isFinal ? ` To move it out of the folder: ${command}` : "";
    writeNothingToMerge(copy, `the library has all that is in it.${advice}`);
  }
}

/**
 * All merged copies are reported, whatever their verdict: a known state may be one only because of the merge, and the
 * user may want to merge them again without having told that the merge was undone.
 */
function chooseChangedCopies(context: ConflictsContext): ConflictCopy[] {
  return context.copies.filter(
    (copy) =>
      !(copy.mergeRecorded && reportNothingToMerge(copy, context)) &&
      copy.verdict === "has-changes" &&
      !copy.ignored
  );
}

const isKnown = ({ verdict }: ConflictCopy) => verdict === "known-state";

/**
 * Without arguments, all copies with changes that are neither ignored nor merged. Known states only if they are
 * named, and after the others: what they bring back would change which ancestor fits the others, and these
 * could take it away again.
 * @returns undefined after reporting why a file cannot be merged
 */
async function chooseCopies(
  files: string[],
  context: ConflictsContext
): Promise<ConflictCopy[] | undefined> {
  const isLibraryEmpty = (await context.library?.getAll())?.length === 0;
  if (files.length === 0) {
    return chooseChangedCopies(context);
  }
  const selected = await selectCopies(files, context);
  if (!selected) return undefined;
  const errors: string[] = [];
  const copies: ConflictCopy[] = [];
  // Oldest first, however they were given
  for (const copy of context.copies.filter((found) => selected.includes(found))) {
    if (reportNothingToMerge(copy, context)) continue;
    if (isKnown(copy) || copy.verdict === "has-changes") copies.push(copy);
    else if (copy.verdict === "unreadable") errors.push(`${nameOf(copy)} cannot be read.`);
    else if (isLibraryEmpty)
      errors.push(
        `the library is empty, so ${nameOf(copy)} cannot be compared with it. If the library should have references, restore it from a backup first (see 'Backups' in the README), and run the command again.`
      );
    else
      errors.push(
        `${nameOf(copy)} is not a version of the library: too few of its references are in it. References that it does not have could be removed from the library.`
      );
  }
  if (errors.length === 0) {
    return copies.sort((a, b) => Number(isKnown(a)) - Number(isKnown(b)));
  }
  for (const error of errors) process.stderr.write(`Error: ${error}\n`);
  setExitCode(ExitCode.ERROR);
  return undefined;
}

/** The file given with `--base`: a name in the library's backup directory, or a path */
function resolveBase(
  base: ConflictsMergeOptions["base"],
  { config }: ConflictsContext
): PlanMergesOptions["base"] {
  if (base === false) return "none";
  if (typeof base !== "string") return undefined;
  if (!/[\\/]/.test(base)) {
    const path = join(getLibraryBackupDirectory(config.library, config.backup.directory), base);
    if (existsSync(path)) return { path };
  }
  const path = resolve(expandTilde(base));
  if (!existsSync(path)) throw new UsageError(`The file given with --base does not exist: ${path}`);
  return { path };
}

/** The user can correct the command */
class UsageError extends Error {}

function planAll(
  copies: ConflictCopy[],
  options: ConflictsMergeOptions,
  library: Library,
  context: ConflictsContext,
  review?: PlanMergesOptions["review"]
): Promise<MergePlan[]> {
  const { config } = context;
  const base = resolveBase(options.base, context);
  const prefer = options.prefer as MergeSide | undefined;
  return planMerges(library, copies, {
    libraryPath: config.library,
    backup: config.backup,
    ...(base && { base }),
    ...(prefer && { decide: () => prefer }),
    allowRemovals: options.allowRemovals === true,
    ...(review && { review }),
  });
}

const warnAfterMerge = (copy: ConflictCopy, text: string) =>
  process.stderr.write(`Warning: ${nameOf(copy)} was merged, but ${text}\n`);

/** @param isRecorded - Whether the copy is known as merged, so that it is not named again */
async function moveMergedCopy(
  copy: ConflictCopy,
  isRecorded: boolean,
  context: ConflictsContext
): Promise<CopyNow> {
  try {
    return { type: "aside", path: await setAside(copy, context) };
  } catch (error) {
    const isChanged = error instanceof ConflictCopyChangedError;
    const more =
      isRecorded && !isChanged ? " It is not named or merged again until it changes." : "";
    warnAfterMerge(copy, `not set aside: ${asSentence(messageOf(error))}${more}`);
    return { type: isChanged ? "changed" : "stuck" };
  }
}

/**
 * Set the copy aside. It is recorded as merged before, so that it is not named or merged again if it stays
 * or the command is ended after that. Ended before, or if the record cannot be saved, the copy is named again
 * although the library has the merge: nothing is lost, but where the library's value was taken or the
 * reference left, the two still differ, and the same questions come again.
 */
async function finishCopy(
  copy: ConflictCopy,
  keep: boolean,
  merge: MergeOrigin & { result: string },
  given: ConflictsContext
): Promise<CopyNow> {
  // The merge is saved: Ctrl+C must not leave it half recorded. A second one ends the command at once
  const { signal: _signal, ...findOptions } = given.findOptions;
  const context = { ...given, findOptions };
  const failure = await markConflictCopyMerged(copy, context.findOptions, merge).then(
    () => undefined,
    (error: unknown) => messageOf(error)
  );
  const now: CopyNow = keep
    ? { type: "kept" }
    : await moveMergedCopy(copy, failure === undefined, context);
  if (failure !== undefined && (now.type === "kept" || now.type === "stuck")) {
    warnAfterMerge(copy, `this could not be recorded, so it will be named again: ${failure}`);
  } else if (failure !== undefined && now.type === "aside") {
    warnAfterMerge(
      copy,
      `this could not be recorded: ${asSentence(failure)} If you undo the merge, ref may take the copy for a state that the library has had, or give another result.`
    );
  }
  return now;
}

interface Saved {
  /** Why a copy could not be merged */
  error?: unknown;
  /** Hash of the library that the first merge replaced: others can have written since the plan */
  replaced?: string | null | undefined;
}

/** Merge the copies one after another, until one fails */
async function saveAll(
  reports: Report[],
  keep: boolean,
  library: Library,
  context: ConflictsContext
): Promise<Saved> {
  const { config } = context;
  const directory = getLibraryBackupDirectory(config.library, config.backup.directory);
  let origin: MergeOrigin | undefined;
  let replaced: Saved["replaced"];
  for (const report of reports) {
    let before: Saved["replaced"];
    try {
      report.result = await saveMerge(
        {
          write: (change, options) =>
            library.write((draft) => {
              before = library.getCurrentHash();
              // One for the run: undoing it goes back to before the first copy
              origin ??= findOrigin(before, readBackups(directory));
              return change(draft);
            }, options),
        },
        report.plan
      );
    } catch (error) {
      report.status = "failed";
      return { error, replaced };
    }
    report.status = "merged";
    // Not if nothing had to be written
    if (library.getCurrentHash() !== before) replaced ??= before;
    const merge = { ...(origin as MergeOrigin), result: library.getCurrentHash() ?? "" };
    report.copyNow = await finishCopy(report.plan.copy, keep, merge, context);
  }
  return { replaced };
}

function describeRefusedRemovals({ plan }: Report): string[] {
  const { copy, refusedRemovals, result } = plan;
  if (!refusedRemovals) return [];
  const { reason, fromLibrary, fromCopy, before = 0 } = refusedRemovals;
  const list = (references: MergedReference[]) => {
    const more = references.length - MAX_LISTED;
    const ids = references
      .slice(0, MAX_LISTED)
      .map(({ id }) => toVisibleLine(id))
      .join(", ");
    return more > 0 ? `${ids} and ${more} more` : ids;
  };
  const parts = [
    ...(fromLibrary > 0
      ? [`remove ${fromLibrary} reference(s) from the library (${list(result.removed)})`]
      : []),
    ...(fromCopy > 0
      ? [`leave out ${fromCopy} reference(s) of the copy (${list(result.omitted)})`]
      : []),
  ];
  const why =
    reason === "unlike"
      ? " One of the two has less than half of the other's references, so it may be another library, or one that was not yet synced."
      : "";
  const earlier = before > 0 ? `, after ${before} by the copies before it` : "";
  return [`Merging ${nameOf(copy)} would ${parts.join(", and ")}${earlier}.${why}`];
}

/** What the merges drop together: what several copies drop counts once */
function describeDrops(reports: Report[]): string {
  const count = (list: (result: MergeResult) => unknown[][]) =>
    new Set(reports.flatMap(({ result }) => list(result)).map((key) => JSON.stringify(key))).size;
  const counts: [number, string][] = [
    [
      count(({ droppedValues }) =>
        droppedValues.map(({ uuid, field, name, dropped }) => [uuid, field, name, dropped])
      ),
      "value(s)",
    ],
    [
      count(({ checks }) =>
        checks.flatMap(({ uuid, droppedFindings, droppedNotices }) =>
          [...droppedFindings, ...droppedNotices].map(({ type, message }) => [uuid, type, message])
        )
      ),
      "finding(s) of 'ref check'",
    ],
    [
      count(({ removed, omitted }) => [...removed, ...omitted].map(({ uuid }) => [uuid])),
      "reference(s)",
    ],
    [count(({ renamed }) => renamed.map(({ uuid, originalId }) => [uuid, originalId])), "id(s)"],
  ];
  const parts = counts.flatMap(([number, what]) => (number > 0 ? [`${number} ${what}`] : []));
  return parts.join(", ");
}

/** Without a question before the write, it needs --yes, or will once the conflicts are decided */
function describeNeedOfYes(drops: string, hasConflicts: boolean): string[] {
  if (hasConflicts) {
    const now = drops ? `The merge drops ${drops} already, and a` : "A";
    return [
      `${now} decision about a conflict drops the value of the other side, so --yes is needed too. Look at the plan with your decision first: add --dry-run instead of --yes.`,
    ];
  }
  return drops
    ? [
        `The merge drops ${drops}, as the plan shows. If the plan is right, run the command again with --yes.`,
      ]
    : [];
}

/** How the command is used, as far as it matters for what it asks and tells */
interface Mode {
  dryRun: boolean;
  keep: boolean;
  isJson: boolean;
  /** Questions can be asked: text output in a terminal */
  canAsk: boolean;
  /** Without --yes, and without a terminal to confirm in */
  withoutQuestion: boolean;
}

function describeNeedOfDecision(count: number, { canAsk, dryRun }: Mode): string {
  if (canAsk) {
    const when = dryRun ? "without --dry-run" : "once nothing else is missing";
    return `${count} conflict(s) need a decision. The command asks about each of them ${when}. --prefer library or --prefer copy takes the value of that side for all of them.`;
  }
  return `${count} conflict(s) need a decision. Run the command again with --prefer library or --prefer copy to take the value of that side for all of them, or in a terminal, without -o json, to be asked about each. To take only some values from the copy, set these in the library with 'ref update' first, then use --prefer library.`;
}

/** Exit code 2: the user has to decide something first */
function reportUndecided(reports: Report[], mode: Mode): void {
  const count = reports.reduce((sum, { result }) => sum + openConflicts(result).length, 0);
  const removals = reports.flatMap(describeRefusedRemovals);
  const drops = describeDrops(reports);
  const lines = [
    ...(count > 0 ? [describeNeedOfDecision(count, mode)] : []),
    ...removals,
    ...(removals.length > 0
      ? [
          "If this is right, run the command again with --allow-removals. To keep all references of both, use --no-base. If the file is not a copy of this library, use 'ref conflicts ignore --by-name'.",
        ]
      : []),
    ...(mode.withoutQuestion ? describeNeedOfYes(drops, count > 0) : []),
  ];
  process.stderr.write(`Nothing was changed: ${lines.join("\n")}\n`);
  setExitCode(ExitCode.CANCELLED);
}

function reportFailure(error: unknown, reports: Report[]): void {
  const saved = reports.filter(({ status }) => status === "merged");
  const failed = reports.find(({ status }) => status === "failed");
  const before = saved
    .map(({ plan }) => plan.copy)
    .map(nameOf)
    .join(", ");
  exitWithError(
    [
      `${failed && nameOf(failed.plan.copy)} was not merged: ${messageOf(error)}`,
      ...(before ? [`Merged before that: ${before}.`] : []),
    ].join("\n"),
    error instanceof MergeOutdatedError || error instanceof CslValidationError
      ? ExitCode.ERROR
      : exitCodeOf(error)
  );
}

function formatMerged({ plan, result, copyNow }: Report): string {
  const { copy } = plan;
  const counts = [
    `${result.updated.filter((reference) => !isTimeOnly(reference)).length} changed`,
    `${result.added.length} added`,
    `${result.removed.length} removed`,
  ].join(", ");
  return [
    `Merged ${nameOf(copy)} into the library: ${counts}.`,
    ...(copyNow?.type === "aside" ? [formatSetAside(copy, copyNow.path)] : []),
    ...(copyNow?.type === "kept"
      ? [
          `It is still beside the library, but not named again until it changes. To move it out of the folder: ${suggestCommand("ref conflicts set-aside", copy.name)}`,
        ]
      : []),
  ].join("\n");
}

/** The backup of the library as it was before the merge */
function findBackup(
  hash: string | null | undefined,
  { config }: ConflictsContext
): string | undefined {
  const directory = getLibraryBackupDirectory(config.library, config.backup.directory);
  return listBackups(directory).find((backup) => hash?.startsWith(backup.hash))?.path;
}

function describeRestore(backup: string | undefined, merged: Report[]): string[] {
  if (!backup) return ["There is no backup of the library from before the merge."];
  const show = (path: string) => formatFileArgument(path) ?? toVisibleLine(path);
  const aside = merged.flatMap(({ plan, copyNow }) =>
    copyNow?.type === "aside" ? [`  ${show(copyNow.path)} -> ${show(plan.copy.path)}`] : []
  );
  const names = merged.flatMap(({ plan: { copy }, copyNow }) => {
    if (copyNow?.type === "kept" || copyNow?.type === "aside")
      return [formatFileArgument(copy.name) ?? "<file>"];
    // It may have got another name; 'ref conflicts' lists it
    return copyNow?.type === "stuck" ? ["<file>"] : [];
  });
  const files = [...new Set(names)].join(" ");
  const isKnownMerged = merged.some(({ plan }) => plan.copy.verdict === "known-state");
  return [
    `To undo the merge, decompress the backup from before it over the library (see 'Backups' in the README): ${show(backup)}`,
    ...(aside.length > 0
      ? ["To be able to merge again after that, decompress in the same way:", ...aside]
      : []),
    ...(names.length > 0
      ? [
          `${aside.length > 0 ? "Then" : "To be able to merge again after that,"} tell ref that the merge was undone: ref conflicts ignore --undo ${files}`,
          // Without its name, a known state would be left out
          `And merge again: ref conflicts merge${isKnownMerged ? ` ${files}` : ""}`,
        ]
      : []),
  ];
}

function createReport(plan: MergePlan, needsYes: boolean): Report {
  const { result, refusedRemovals } = plan;
  const statuses: [boolean, Status][] = [
    [openConflicts(result).length > 0, "conflicts"],
    [refusedRemovals !== undefined, "removals"],
    [needsYes && hasDrops(result), "unconfirmed"],
  ];
  return { plan, result, status: statuses.find(([is]) => is)?.[1] ?? "planned" };
}

const isShown = (plan: MergePlan) => !isNothingNew(plan);

const print = (text: string) => process.stdout.write(`${text}\n`);

/**
 * Show each plan and ask about its conflicts, copy by copy, as a plan depends on the answers about the ones
 * before; then show all plans with the answers.
 *
 * @param plan - Plans the merges with the answers that `review` gives
 * @throws PromptCancelledError if a question is not answered
 */
async function planWithAnswers(
  plan: (review: PlanMergesOptions["review"]) => Promise<MergePlan[]>
): Promise<MergePlan[]> {
  let isRefused = false;
  const plans = await plan(async (shown) => {
    if (isNothingNew(shown)) return undefined;
    print(formatMergePlan(shown));
    // The answers about an earlier copy can bring this about: then the merge stops, whatever is answered
    if (shown.refusedRemovals) isRefused = true;
    if (isRefused || openConflicts(shown.result).length === 0) return undefined;
    return askAboutConflicts(shown);
  });
  if (!isRefused) {
    const texts = plans.filter(isShown).map((answered) => formatMergePlan(answered, "your answer"));
    print(["", "With your answers:", ...texts].join("\n"));
  }
  return plans;
}

/**
 * Without a terminal that is settled already
 * @throws PromptCancelledError if the answer is not yes
 */
async function confirmMerge(reports: Report[]): Promise<void> {
  const drops = describeDrops(reports);
  const question = drops ? `This drops ${drops}. Merge as shown?` : "Merge as shown?";
  // A key pressed before the question, for another one or before the plan could be read, does not answer it
  if ((await dropTypedAhead()).isInterrupted) throw new PromptCancelledError();
  if (interruptionSignal.aborted) throw new PromptCancelledError();
  if (!(await askConfirmation(question, interruptionSignal))) throw new PromptCancelledError();
}

/** Save the plans, and tell what was done, or why nothing was */
async function finishMerge(
  reports: Report[],
  mode: Mode,
  library: Library,
  context: ConflictsContext
): Promise<void> {
  const { dryRun, isJson, keep } = mode;
  // All or nothing: a later copy may depend on what is decided about an earlier one
  const isOpen = reports.some(({ status }) => status !== "planned");
  const { error, replaced }: Saved =
    isOpen || dryRun ? {} : await saveAll(reports, keep, library, context);

  const merged = reports.filter(({ status }) => status === "merged");
  const backup = findBackup(replaced, context);
  const lines = [
    ...merged.map(formatMerged),
    ...(replaced ? describeRestore(backup, merged) : []),
    ...(dryRun && !isOpen && reports.length > 0 ? ["Dry run: nothing was changed."] : []),
  ];
  const text = isJson
    ? toVisibleJson(
        JSON.stringify(toJson(context.config.library, dryRun, reports, backup), null, 2)
      )
    : lines.join("\n");
  if (text) process.stdout.write(`${text}\n`);

  if (isOpen) reportUndecided(reports, mode);
  else if (error !== undefined) reportFailure(error, reports);
  else {
    setExitCode(ExitCode.SUCCESS);
    // Ctrl+C from here on interrupts nothing
    if (merged.length > 0) ignoreInterruptions();
  }
}

/** Plan the merges and show the plans; in a terminal, ask about the conflicts */
async function planAndShow(
  copies: ConflictCopy[],
  options: ConflictsMergeOptions,
  { canAsk, dryRun, isJson }: Mode,
  library: Library,
  context: ConflictsContext
): Promise<MergePlan[]> {
  const plans = await planAll(copies, options, library, context);
  if (plans.filter(isShown).length > 1 && !isJson) print(SEVERAL_COPIES);
  const isAsking =
    canAsk &&
    !dryRun &&
    plans.some(({ result }) => openConflicts(result).length > 0) &&
    !plans.some(({ refusedRemovals }) => refusedRemovals);
  if (isAsking) {
    const plan = (review: PlanMergesOptions["review"]) =>
      planAll(copies, options, library, context, review);
    return planWithAnswers(plan);
  }
  if (!isJson) {
    const text = plans
      .filter(isShown)
      .map((plan) => formatMergePlan(plan))
      .join("\n");
    print(text || "No conflict copy with changes to merge.");
  }
  return plans;
}

async function mergeCopies(
  copies: ConflictCopy[],
  options: ConflictsMergeOptions,
  library: Library,
  context: ConflictsContext
): Promise<void> {
  const { dryRun = false, yes = false, keep = false } = options;
  const isJson = options.output === "json";
  const canAsk = !isJson && isTTY();
  const mode: Mode = { dryRun, keep, isJson, canAsk, withoutQuestion: !canAsk && !yes };

  const planned = await planAndShow(copies, options, mode, library, context);
  const plans = planned.filter(isShown);
  const nothingNew = planned.filter(isNothingNew).map(({ copy }) => copy);
  const reports = plans.map((plan) => createReport(plan, mode.withoutQuestion && !dryRun));
  const isReady = reports.every(({ status }) => status === "planned");
  if (isReady && canAsk && !yes && !dryRun && reports.length > 0) {
    // The plans do not have them
    await reportNothingNew(nothingNew, false, library, context);
    await confirmMerge(reports);
  }
  await finishMerge(reports, mode, library, context);
  await reportNothingNew(nothingNew, true, library, context);
}

export async function handleConflictsMergeAction(
  files: string[],
  options: ConflictsMergeOptions,
  globalOpts: Record<string, unknown>
): Promise<void> {
  const { output = "text", prefer } = options;
  if (output !== "text" && output !== "json") {
    exitWithError(`Unknown output format '${output}'. Use text or json.`);
    return;
  }
  if (prefer !== undefined && prefer !== "library" && prefer !== "copy") {
    exitWithError(`Unknown side '${prefer}' for --prefer. Use library or copy.`);
    return;
  }
  if (options.isBaseContradictory) {
    exitWithError("--base and --no-base cannot be used together.");
    return;
  }
  try {
    const context = await loadContext(globalOpts);
    if (refuseWithoutLibrary(context) || !context.library) return;
    const copies = await chooseCopies(files, context);
    if (!copies) return;
    await mergeCopies(copies, options, context.library, context);
  } catch (error) {
    if (error instanceof PromptCancelledError) {
      process.stderr.write("Cancelled.\n");
      // Ctrl+C between two questions is a signal, and would give another code than at a question
      if (process.exitCode === ExitCode.SIGINT) process.exitCode = ExitCode.CANCELLED;
      else setExitCode(ExitCode.CANCELLED);
      return;
    }
    // Nothing was written: the plan could not be made
    exitWithError(messageOf(error));
  }
}

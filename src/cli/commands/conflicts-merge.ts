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
  type FindConflictCopiesOptions,
  markConflictCopyMerged,
} from "../../features/conflict-copies/find.js";
import {
  MergeOutdatedError,
  type MergePlan,
  type PlanMergesOptions,
  planMerges,
  saveMerge,
} from "../../features/conflict-copies/merge.js";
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
import { toVisibleJson, toVisibleLine } from "../../utils/printable.js";
import {
  ExitCode,
  PromptCancelledError,
  askConfirmation,
  exitCodeOf,
  exitWithError,
  isTTY,
  setExitCode,
} from "../helpers.js";
import { formatValue, formatValues, toOutputValue } from "./conflicts-merge-values.js";
import {
  type ConflictsContext,
  formatFileArgument,
  formatTime,
  loadContext,
  messageOf,
  nameOf,
  refuseWithoutLibrary,
  selectCopies,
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
  output?: string;
}

/**
 * What is missing first; `needsAllowRemovals` and `needsYes` in the JSON tell also of the others
 *
 * - `conflicts`: needs --prefer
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
}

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

function formatBase({ base }: MergePlan): string {
  if (!base) {
    return "  No common ancestor: references that only one side has stay, and fields that differ are conflicts";
  }
  const name = base.time === undefined ? base.path : `backup of ${formatTime(base.time)}`;
  const place = base.time === undefined ? "" : ` (${base.path})`;
  return `  Common ancestor: ${name}${place}; the copy differs from it in ${base.differences} reference(s)`;
}

function formatConflict(conflict: FieldConflict): string[] {
  const { id, field, library, copy, later, isUncertain } = conflict;
  const [ofLibrary, ofCopy] = formatValues(field, library, copy);
  const mark = (side: MergeSide) => (later === side ? " (reference changed later)" : "");
  return [
    `${id} ${field}${isUncertain ? " (not certain which side changed it)" : ""}`,
    `  library: ${ofLibrary}${mark("library")}`,
    `  copy:    ${ofCopy}${mark("copy")}`,
  ];
}

const otherSide = (side: MergeSide): MergeSide => (side === "library" ? "copy" : "library");

const DECIDED = "conflict, decided by --prefer";

function formatDroppedValue(value: DroppedValue): string[] {
  const { id, field, name, dropped, taken, droppedFrom, isConflict } = value;
  const [ofTaken, ofDropped] = formatValues(field, taken, dropped);
  const place = `${id} ${field}${name === undefined ? "" : ` ${name}`}`;
  return [
    `${place}${isConflict ? ` (${DECIDED})` : ""}`,
    `  taken:   ${ofTaken} (${otherSide(droppedFrom)})`,
    `  dropped: ${ofDropped} (${droppedFrom})`,
  ];
}

function formatFilledValue(value: FilledValue): string {
  const { id, field, name, taken, missingFrom, isConflict } = value;
  const side = isConflict
    ? `${otherSide(missingFrom)}; ${DECIDED}: the ${missingFrom} does not have it`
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

function formatChecksWithDrops({ checks }: MergeResult): string[] {
  const lines = formatSection(
    "Findings of 'ref check' that are dropped, because the later check does not have them, or was of another DOI or PMID",
    checks.filter(
      ({ droppedFindings, droppedNotices }) => droppedFindings.length + droppedNotices.length > 0
    ),
    formatDroppedFindings
  );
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
function formatDrops(result: MergeResult): string[] {
  return [
    ...formatSection("Values that are dropped", result.droppedValues, formatDroppedValue),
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
function formatAdditions(result: MergeResult): string[] {
  return [
    ...formatSection("Values that only one side has, kept", result.filledValues, formatFilledValue),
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
export function formatMergePlan(plan: MergePlan): string {
  const { result } = plan;
  const [drops, additions] = [formatDrops(result), formatAdditions(result)];
  const lines = [
    ...formatSection("Conflicts", openConflicts(result), formatConflict),
    ...drops,
    ...(drops.length > 0 && additions.length > 0 ? ["  Nothing is dropped by the following"] : []),
    ...additions,
    ...formatChecks(result),
    ...formatCount("Another record of 'ref check', and the later one is taken", result.checks),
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
    copies: reports.map(({ plan, result, status }) => ({
      name: plan.copy.name,
      path: plan.copy.path,
      status,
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

/** Why a copy that the user named has nothing to merge; undefined if it has */
function describeNothingToMerge(copy: ConflictCopy): string | undefined {
  if (copy.verdict === "known-state") {
    return "the library has had this content on this computer, so nothing in it is missing";
  }
  if (copy.merged) {
    return `it was merged already. If you have restored the library from a backup since, run '${suggestCommand("ref conflicts ignore --undo", copy.name)}' first`;
  }
  return undefined;
}

/**
 * Without arguments, all copies with changes that are neither ignored nor merged.
 * @returns undefined after reporting why a file cannot be merged
 */
async function chooseCopies(
  files: string[],
  context: ConflictsContext
): Promise<ConflictCopy[] | undefined> {
  const isLibraryEmpty = (await context.library?.getAll())?.length === 0;
  if (files.length === 0) {
    return context.copies.filter(
      (copy) => copy.verdict === "has-changes" && !copy.ignored && !copy.merged
    );
  }
  const selected = await selectCopies(files, context);
  if (!selected) return undefined;
  const errors: string[] = [];
  const copies: ConflictCopy[] = [];
  // Oldest first, however they were given
  for (const copy of context.copies.filter((found) => selected.includes(found))) {
    const reason = describeNothingToMerge(copy);
    if (reason) process.stderr.write(`Nothing to merge from ${nameOf(copy)}: ${reason}.\n`);
    else if (copy.verdict === "has-changes") copies.push(copy);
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
  if (errors.length === 0) return copies;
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
  context: ConflictsContext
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
  });
}

/** The copy is not named or merged again. If that cannot be saved, a second merge finds nothing to do */
async function rememberMerge(copy: ConflictCopy, options: FindConflictCopiesOptions) {
  await markConflictCopyMerged(copy, options).catch((error: unknown) => {
    process.stderr.write(
      `Warning: ${nameOf(copy)} was merged, but this could not be recorded, so it will be named again: ${messageOf(error)}\n`
    );
  });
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
  library: Library,
  context: ConflictsContext
): Promise<Saved> {
  let replaced: Saved["replaced"];
  for (const report of reports) {
    let before: Saved["replaced"];
    try {
      report.result = await saveMerge(
        {
          write: (change, options) =>
            library.write((draft) => {
              before = library.getCurrentHash();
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
    await rememberMerge(report.plan.copy, context.findOptions);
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

/** Exit code 2: the user has to decide something first */
function reportUndecided(reports: Report[], withoutQuestion: boolean): void {
  const count = reports.reduce((sum, { result }) => sum + openConflicts(result).length, 0);
  const removals = reports.flatMap(describeRefusedRemovals);
  const drops = describeDrops(reports);
  const lines = [
    ...(count > 0
      ? [
          `${count} conflict(s) need a decision. Run the command again with --prefer library or --prefer copy to take the value of that side for all of them. To take only some values from the copy, set these in the library with 'ref update' first, then use --prefer library.`,
        ]
      : []),
    ...removals,
    ...(removals.length > 0
      ? [
          "If this is right, run the command again with --allow-removals. To keep all references of both, use --no-base. If the file is not a copy of this library, use 'ref conflicts ignore --by-name'.",
        ]
      : []),
    ...(withoutQuestion ? describeNeedOfYes(drops, count > 0) : []),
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

function formatMerged({ plan, result }: Report): string {
  const { copy } = plan;
  const counts = [
    `${result.updated.filter((reference) => !isTimeOnly(reference)).length} changed`,
    `${result.added.length} added`,
    `${result.removed.length} removed`,
  ].join(", ");
  return [
    `Merged ${nameOf(copy)} into the library: ${counts}.`,
    `It is still beside the library, but not named again until it changes. To move it out of the folder: ${suggestCommand("ref conflicts set-aside", copy.name)}`,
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
  const names = merged.map(({ plan }) => formatFileArgument(plan.copy.name) ?? "<file>");
  return [
    `To undo the merge, decompress the backup from before it over the library (see 'Backups' in the README): ${toVisibleLine(backup)}`,
    `A copy counts as merged also after that. To be able to merge again: ref conflicts ignore --undo ${[...new Set(names)].join(" ")}`,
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

/** @returns Whether to write. Without a terminal that is settled already */
async function confirmMerge(reports: Report[], canAsk: boolean): Promise<boolean> {
  if (!canAsk || reports.length === 0) return true;
  const drops = describeDrops(reports);
  const question = drops ? `This drops ${drops}. Merge as shown?` : "Merge as shown?";
  return askConfirmation(question).catch((error: unknown) => {
    if (error instanceof PromptCancelledError) return false;
    throw error;
  });
}

/** Save the plans, and tell what was done, or why nothing was */
async function finishMerge(
  reports: Report[],
  { dryRun, isJson, withoutQuestion }: Record<"dryRun" | "isJson" | "withoutQuestion", boolean>,
  library: Library,
  context: ConflictsContext
): Promise<void> {
  // All or nothing: a later copy may depend on what is decided about an earlier one
  const isOpen = reports.some(({ status }) => status !== "planned");
  const { error, replaced }: Saved =
    isOpen || dryRun ? {} : await saveAll(reports, library, context);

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

  if (isOpen) reportUndecided(reports, withoutQuestion);
  else if (error !== undefined) reportFailure(error, reports);
  else setExitCode(ExitCode.SUCCESS);
}

async function mergeCopies(
  copies: ConflictCopy[],
  options: ConflictsMergeOptions,
  library: Library,
  context: ConflictsContext
): Promise<void> {
  const isJson = options.output === "json";
  const { dryRun = false, yes = false } = options;
  const isSettled = yes || dryRun;
  const canAsk = !isJson && isTTY();
  const needsYes = !canAsk && !isSettled;

  const plans = await planAll(copies, options, library, context);
  const reports = plans.map((plan) => createReport(plan, needsYes));
  if (!isJson) {
    const text = [
      ...(plans.length > 1 ? [SEVERAL_COPIES] : []),
      ...plans.map(formatMergePlan),
    ].join("\n");
    process.stdout.write(`${text || "No conflict copy with changes to merge."}\n`);
  }
  const isReady = reports.every(({ status }) => status === "planned");
  if (isReady && !(await confirmMerge(reports, canAsk && !isSettled))) {
    process.stderr.write("Cancelled.\n");
    setExitCode(ExitCode.CANCELLED);
    return;
  }
  const withoutQuestion = !canAsk && !yes;
  await finishMerge(reports, { dryRun, isJson, withoutQuestion }, library, context);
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
    // Nothing was written: the plan could not be made
    exitWithError(messageOf(error));
  }
}

/**
 * `ref conflicts merge`: merge conflict copies into the library (ADR-019, section 3).
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { expandTilde } from "../../config/loader.js";
import { joinKeywords } from "../../core/csl-json/keyword.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import type { Library } from "../../core/library.js";
import {
  type ConflictCopy,
  type FindConflictCopiesOptions,
  markConflictCopyMerged,
} from "../../features/conflict-copies/find.js";
import {
  MergeOutdatedError,
  type MergePlan,
  type PlanMergesOptions,
  TooManyRemovalsError,
  planMerges,
  saveMerge,
} from "../../features/conflict-copies/merge.js";
import type {
  FieldConflict,
  KeptReference,
  MergeResult,
  MergeSide,
  MergedReference,
  UpdatedReference,
} from "../../features/merge/index.js";
import { openConflicts } from "../../features/merge/index.js";
import { getLibraryBackupDirectory } from "../../utils/backup.js";
import { ExitCode, exitCodeOf, exitWithError, setExitCode } from "../helpers.js";
import {
  type ConflictsContext,
  formatTime,
  loadContext,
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
  output?: string;
}

/**
 * - `conflicts`: needs --prefer, and if `needsAllowRemovals` is set in the JSON, --allow-removals too
 * - `removals`: needs --allow-removals
 * - `planned`: not saved, as with --dry-run, or because another copy cannot be merged or has failed
 */
type Status = "planned" | "conflicts" | "removals" | "merged" | "failed";

interface Report {
  plan: MergePlan;
  /** Of the merge that was saved, otherwise as planned */
  result: MergeResult;
  status: Status;
}

/** At most this many references of each kind in the text; `-o json` has all */
const MAX_LISTED = 20;
const MAX_VALUE_LENGTH = 200;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Conflicts are shown as in JSON output, where keywords are one string */
function toOutputValue({ field }: FieldConflict, value: unknown): unknown {
  return field === "keyword" && Array.isArray(value) ? joinKeywords(value) : value;
}

function formatValue(conflict: FieldConflict, side: MergeSide): string {
  const value = conflict[side];
  if (value === undefined) return "(none)";
  const text = JSON.stringify(toOutputValue(conflict, value));
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}...` : text;
}

function formatSection<T>(title: string, items: T[], format: (item: T) => string): string[] {
  if (items.length === 0) return [];
  const listed = items.slice(0, MAX_LISTED).map((item) => `    ${format(item)}`);
  const more = items.length - MAX_LISTED;
  if (more > 0) listed.push(`    ... and ${more} more (-o json lists all)`);
  return [`  ${title}: ${items.length}`, ...listed];
}

function formatBase({ base }: MergePlan): string {
  if (!base) {
    return "  No common ancestor: references that only one side has stay, and fields that differ are conflicts";
  }
  const name = base.time === undefined ? base.path : `backup of ${formatTime(base.time)}`;
  const place = base.time === undefined ? "" : ` (${base.path})`;
  return `  Common ancestor: ${name}${place}; the copy differs from it in ${base.differences} reference(s)`;
}

function formatConflict(conflict: FieldConflict): string {
  const line = (side: MergeSide) => {
    const marks = [
      ...(conflict.later === side ? ["reference changed later"] : []),
      ...(conflict.resolution === side ? ["taken"] : []),
    ];
    const label = `${side}:`.padEnd("library:".length);
    return `      ${label} ${formatValue(conflict, side)}${marks.length > 0 ? ` (${marks.join(", ")})` : ""}`;
  };
  const doubt = conflict.isUncertain ? " (not certain which side changed it)" : "";
  return [`${conflict.id} ${conflict.field}${doubt}`, line("library"), line("copy")].join("\n");
}

const idOf = ({ id }: MergedReference) => id;

const KEPT_REASONS: Record<KeptReference["reason"], string> = {
  changed: "changed in the other",
  unseen: "may never have had it as it is now",
};

const isTimeOnly = ({ fields }: UpdatedReference) => fields.join() === "custom.timestamp";

/** What the user should look at although the merge has decided it */
function formatChecks(result: MergeResult): string[] {
  return [
    ...formatSection(
      "Likely duplicates; see 'ref duplicates'",
      result.duplicates,
      ({ id, type, existing }) => `${id} and ${existing.id} (${type})`
    ),
    ...formatSection(
      "Attachments that both sides describe differently; the library's entry stays",
      result.attachmentDifferences,
      ({ id, filename }) => `${id}: ${filename}`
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

/** What a merge does, or did, to the library */
export function formatMergePlan(plan: MergePlan, result: MergeResult = plan.result): string {
  const changed = result.updated.filter((reference) => !isTimeOnly(reference));
  const lines = [
    ...formatSection("Changed", changed, ({ id, fields }) => `${id}: ${fields.join(", ")}`),
    ...formatSection(
      "Only the time of the last change, which is later in the copy",
      result.updated.filter(isTimeOnly),
      idOf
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
      "Removed, because the copy does not have them, and they are unchanged in the library",
      result.removed,
      idOf
    ),
    ...formatSection(
      "In the copy, but not added, because the library had them and does not have them now",
      result.omitted,
      idOf
    ),
    ...formatSection(
      "Kept, although one side does not have them",
      result.kept,
      ({ id, removedFrom, reason }) => `${id} (not in the ${removedFrom}; ${KEPT_REASONS[reason]})`
    ),
    ...formatSection(
      "Given another id, because theirs is taken",
      result.renamed,
      ({ originalId, id }) => `${originalId} -> ${id}`
    ),
    ...formatChecks(result),
    ...formatSection("Conflicts", result.conflicts, formatConflict),
  ];
  if (lines.length === 0) lines.push("  Nothing in it is missing from the library.");
  lines.push(
    ...formatSection(
      "Only in the library, and kept: they were added here, or removed from the copy",
      result.onlyInLibrary,
      idOf
    )
  );
  return [`${plan.copy.name}:`, formatBase(plan), ...lines].join("\n");
}

function conflictToJson(conflict: FieldConflict) {
  const { base, library, copy, ...rest } = conflict;
  const values = Object.entries({ base, library, copy }).filter(([, value]) => value !== undefined);
  return {
    ...rest,
    ...Object.fromEntries(values.map(([side, value]) => [side, toOutputValue(conflict, value)])),
  };
}

const withoutItem = <T extends { item: unknown }>({ item: _item, ...rest }: T) => rest;

function toJson(libraryPath: string, dryRun: boolean, reports: Report[]) {
  return {
    library: libraryPath,
    dryRun,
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
    if (reason) process.stderr.write(`Nothing to merge from ${copy.name}: ${reason}.\n`);
    else if (copy.verdict === "has-changes") copies.push(copy);
    else if (copy.verdict === "unreadable") errors.push(`${copy.name} cannot be read.`);
    else if (isLibraryEmpty)
      errors.push(
        `the library is empty, so ${copy.name} cannot be compared with it. If the library should have references, restore it from a backup first (see 'Backups' in the README), and run the command again.`
      );
    else
      errors.push(
        `${copy.name} is not a version of the library: too few of its references are in it. References that it does not have could be removed from the library.`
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
      `Warning: ${copy.name} was merged, but this could not be recorded, so it will be named again: ${messageOf(error)}\n`
    );
  });
}

/** Merge the copies one after another, until one fails. @returns why it failed */
async function saveAll(
  reports: Report[],
  library: Library,
  context: ConflictsContext
): Promise<unknown> {
  for (const report of reports) {
    try {
      report.result = await saveMerge(library, report.plan);
    } catch (error) {
      report.status = "failed";
      return error;
    }
    report.status = "merged";
    await rememberMerge(report.plan.copy, context.findOptions);
  }
  return undefined;
}

function describeRefusedRemovals({ plan }: Report): string[] {
  const { copy, refusedRemovals, result } = plan;
  if (!refusedRemovals) return [];
  const { reason, fromLibrary, fromCopy, before = 0 } = refusedRemovals;
  const list = (references: MergedReference[]) => {
    const more = references.length - MAX_LISTED;
    const ids = references.slice(0, MAX_LISTED).map(idOf).join(", ");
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
  return [`Merging ${copy.name} would ${parts.join(", and ")}${earlier}.${why}`];
}

/** Exit code 2: the user has to decide something first */
function reportUndecided(reports: Report[]): void {
  const count = reports.reduce((sum, { result }) => sum + openConflicts(result).length, 0);
  const removals = reports.flatMap(describeRefusedRemovals);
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
  ];
  process.stderr.write(`Nothing was changed: ${lines.join("\n")}\n`);
  setExitCode(ExitCode.CANCELLED);
}

function reportFailure(error: unknown, reports: Report[]): void {
  const saved = reports.filter(({ status }) => status === "merged");
  const failed = reports.find(({ status }) => status === "failed");
  const before = saved.map(({ plan }) => plan.copy.name).join(", ");
  exitWithError(
    [
      `${failed?.plan.copy.name} was not merged: ${messageOf(error)}`,
      ...(before ? [`Merged before that: ${before}.`] : []),
    ].join("\n"),
    error instanceof MergeOutdatedError ||
      error instanceof TooManyRemovalsError ||
      error instanceof CslValidationError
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
    `Merged ${copy.name} into the library: ${counts}.`,
    `It is still beside the library, but not named again until it changes. To move it out of the folder: ${suggestCommand("ref conflicts set-aside", copy.name)}`,
  ].join("\n");
}

async function mergeCopies(
  copies: ConflictCopy[],
  options: ConflictsMergeOptions,
  library: Library,
  context: ConflictsContext
): Promise<void> {
  const isJson = options.output === "json";
  const dryRun = options.dryRun === true;
  const print = (text: string) => {
    if (!isJson) process.stdout.write(`${text}\n`);
  };

  const reports = (await planAll(copies, options, library, context)).map((plan): Report => {
    const { result, refusedRemovals } = plan;
    const withoutConflict = refusedRemovals ? "removals" : "planned";
    return {
      plan,
      result,
      status: openConflicts(result).length > 0 ? "conflicts" : withoutConflict,
    };
  });
  if (reports.length === 0) print("No conflict copy with changes to merge.");
  for (const { plan } of reports) print(formatMergePlan(plan));

  // All or nothing: a later copy may depend on what is decided about an earlier one
  const isOpen = reports.some(({ status }) => status !== "planned");
  let error: unknown;
  if (!isOpen && !dryRun) error = await saveAll(reports, library, context);

  if (isJson) {
    const json = toJson(context.config.library, dryRun, reports);
    process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
  }
  for (const report of reports) if (report.status === "merged") print(formatMerged(report));
  if (isOpen) reportUndecided(reports);
  else if (error !== undefined) reportFailure(error, reports);
  else {
    if (dryRun && reports.length > 0) print("Dry run: nothing was changed.");
    setExitCode(ExitCode.SUCCESS);
  }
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

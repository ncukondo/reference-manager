import type { Config } from "../../config/schema.js";
import { type SerializedCslItem, toSerializableCslItem } from "../../core/csl-json/serializer.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { getAttachmentLocations } from "../../features/attachments/cleanup.js";
import { findingLabel, mostSevereType } from "../../features/check/finding-types.js";
import type { FixInteractionResult } from "../../features/check/fix-interaction.js";
import type {
  CheckFinding,
  CheckNotice,
  CheckResult,
  NotCompared,
} from "../../features/check/types.js";
import type { ApiType } from "../../features/import/rate-limiter.js";
import { type RequestService, SERVICE_NAMES } from "../../features/import/request-run.js";
import {
  type Selection,
  identifiersOfSelected,
} from "../../features/interactive/selection-target.js";
import type {
  CheckOperationOptions,
  CheckOperationResult,
} from "../../features/operations/check.js";
import { toPrintable, toPrintableLine } from "../../utils/printable.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  isTTY,
  loadConfigWithOverrides,
  readIdentifiersFromStdin,
  setExitCode,
  setExitCodeAfterSave,
} from "../helpers.js";
import { savingOnInterruption, untilNextSignalEnds } from "../interruption.js";
import { createProgressLine, formatPause } from "../progress-line.js";

export interface CheckCommandOptions {
  identifiers: string[];
  uuid?: boolean;
  all?: boolean;
  search?: string;
  output?: "text" | "json";
  full?: boolean;
  save?: boolean;
  days?: number;
  fix?: boolean;
  metadata?: boolean;
}

export type CheckCommandResult = CheckOperationResult;

/**
 * Build check operation options from command options.
 */
function buildCheckOptions(
  options: CheckCommandOptions,
  appConfig?: Config
): CheckOperationOptions {
  const opOptions: CheckOperationOptions = {};

  if (options.all) {
    opOptions.all = true;
  } else if (options.search) {
    opOptions.searchQuery = options.search;
  } else if (options.identifiers.length > 0) {
    opOptions.identifiers = options.identifiers;
  }

  if (options.uuid) {
    opOptions.idType = "uuid";
  }
  if (options.days !== undefined) {
    opOptions.skipDays = options.days;
  }
  if (options.save === false) {
    opOptions.save = false;
  }
  if (options.metadata === false) {
    opOptions.metadata = false;
  }

  if (appConfig) {
    const pubmed: { email?: string; apiKey?: string } = {};
    if (appConfig.pubmed.email) pubmed.email = appConfig.pubmed.email;
    if (appConfig.pubmed.apiKey) pubmed.apiKey = appConfig.pubmed.apiKey;
    opOptions.config = {
      ...(appConfig.email ? { email: appConfig.email } : {}),
      pubmed,
    };
  }

  return opOptions;
}

/**
 * Execute check command.
 */
export async function executeCheck(
  options: CheckCommandOptions,
  context: ExecutionContext,
  appConfig?: Config,
  run: Pick<CheckOperationOptions, "stop" | "beforeSave" | "onProgress"> = {}
): Promise<CheckCommandResult> {
  return context.library.check({ ...buildCheckOptions(options, appConfig), ...run });
}

/**
 * Execute the command with its progress on a terminal. Ctrl+C ends the checks, and saves their results
 * until then.
 * @returns The result, and whether it was interrupted, which can be too late to stop anything
 */
async function executeInterruptibly(
  options: CheckCommandOptions,
  context: ExecutionContext,
  config: Config
): Promise<{ result: CheckCommandResult; isInterrupted: boolean }> {
  const line = config.logLevel === "silent" ? undefined : createProgressLine(process.stderr);
  let signal: AbortSignal | undefined;
  try {
    const result = await savingOnInterruption((stop) => {
      signal = stop;
      const end = () => {
        line?.remove();
        ignoreClosedOutput();
      };
      stop.addEventListener("abort", end, { once: true });
      const onProgress = line && { onProgress: line.update };
      return executeCheck(options, context, config, {
        stop,
        beforeSave: untilNextSignalEnds,
        ...onProgress,
      });
    });
    return { result, isInterrupted: signal?.aborted === true };
  } catch (error) {
    throw signal?.aborted ? new FailedAfterInterruptionError(error) : error;
  } finally {
    line?.remove();
  }
}

/** The results of checks that were stopped could not be saved */
class FailedAfterInterruptionError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "FailedAfterInterruptionError";
  }
}

/**
 * After Ctrl+C in a pipeline: the terminal has sent it to the reader of the output as well, so that
 * the report may not be written any more. That is no error; the exit code tells about the interruption,
 * or about what failed after it.
 */
function ignoreClosedOutput(): void {
  const code = process.exitCode;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") throw error;
      if (process.exitCode === ExitCode.SUCCESS) process.exitCode = code;
    });
  }
}

/**
 * Get status label for a check result.
 */
function getStatusLabel(result: CheckResult): string {
  if (result.status === "skipped") return "[SKIPPED]";
  if (result.status === "ok") return "[OK]";
  if (result.status === "unverified") return "[UNVERIFIED]";
  return `[${findingLabel(mostSevereType(result.findings))}]`;
}

/**
 * Format a field diff as "field: local → remote".
 */
function formatFieldDiff(diff: {
  field: string;
  local: string | null;
  remote: string | null;
}): string {
  const local = diff.local ?? "(none)";
  const remote = diff.remote ?? "(none)";
  return `  ${diff.field}: "${local}" → "${remote}"`;
}

/** What the DOI of a finding is */
const NOTICE_NAMES: { [type in CheckFinding["type"]]?: string } = {
  retracted: "Retraction notice",
  partially_retracted: "Retraction notice",
  withdrawn: "Withdrawal notice",
  removed: "Removal notice",
};

function formatNotice({ message, doi }: CheckNotice): string {
  return `  \u2139 ${message}${doi ? `: https://doi.org/${doi}` : ""}`;
}

const NOT_COMPARED_REASONS: [NotCompared["reason"], (count: number) => string][] = [
  ["only_in_japanese", (n) => `the record has ${n === 1 ? "it" : "them"} only in Japanese`],
  ["not_in_japanese", (n) => `the record does not have ${n === 1 ? "it" : "them"} in Japanese`],
  ["no_full_title", () => "the record has no full title of the journal"],
];

/** The fields that were not compared, by reason, in one line; none if all were */
function formatNotCompared(notCompared: NotCompared[] = []): string[] {
  const groups = NOT_COMPARED_REASONS.flatMap(([reason, describe]) => {
    const fields = notCompared.filter((entry) => entry.reason === reason).map(({ field }) => field);
    return fields.length > 0 ? [`${fields.join(", ")} (${describe(fields.length)})`] : [];
  });
  return groups.length > 0 ? [`  Not compared: ${groups.join("; ")}`] : [];
}

/**
 * Format a single finding's details.
 */
function formatFindingDetails(finding: CheckFinding, refArgument: string): string[] {
  const lines: string[] = [];

  // Show field diffs for metadata findings
  if (finding.details?.fieldDiffs && finding.details.fieldDiffs.length > 0) {
    for (const diff of finding.details.fieldDiffs) {
      lines.push(formatFieldDiff(diff));
    }
  }

  // Show message
  if (finding.type === "metadata_mismatch" || finding.type === "metadata_outdated") {
    const icon = finding.type === "metadata_mismatch" ? "\u26A0" : "\u2139";
    lines.push(`  ${icon} ${finding.message}`);
    lines.push(`  \u2192 Run: ref update ${refArgument}`);
  } else {
    lines.push(`  ${finding.message}`);
    if (finding.details?.retractionDoi) {
      const name = NOTICE_NAMES[finding.type] ?? "Notice";
      lines.push(`  ${name}: https://doi.org/${finding.details.retractionDoi}`);
    }
    if (finding.details?.newDoi) {
      lines.push(`  New DOI: https://doi.org/${finding.details.newDoi}`);
    }
  }
  if (finding.keptFrom !== undefined) {
    const day = finding.keptFrom.slice(0, 10);
    lines.push(`  Kept from the check of ${day}: it could not be checked again this time`);
  }
  return lines;
}

/** How the summary names the findings of each type, in its order */
const SUMMARY_NAMES: [CheckFinding["type"], string][] = [
  ["retracted", "retracted"],
  ["withdrawn", "withdrawn"],
  ["removed", "removed by the publisher"],
  ["partially_retracted", "partially retracted"],
  ["concern", "concern"],
  ["metadata_mismatch", "mismatch"],
  ["metadata_outdated", "outdated"],
  ["version_changed", "version changed"],
];

/** The findings of all results by type, such as `1 retracted`; those of unknown types come last */
function countFindings(result: CheckOperationResult): string[] {
  const names = new Map<string, string>(SUMMARY_NAMES);
  const counts = new Map([...names.keys()].map((type) => [type, 0]));
  for (const { type } of result.results.flatMap((r) => r.findings)) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts].flatMap(([type, n]) => (n > 0 ? [`${n} ${names.get(type) ?? type}`] : []));
}

/**
 * Format check result as text output.
 */
export function formatCheckTextOutput(result: CheckOperationResult): string {
  const lines = formatResults(result);

  const { summary } = result;
  const parts: string[] = [`${summary.total} checked`, ...countFindings(result)];
  if (summary.unverified > 0) parts.push(`${summary.unverified} unverified`);
  if (summary.ok > 0) parts.push(`${summary.ok} ok`);
  if (summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
  const withNotices = result.results.filter(({ notices = [] }) => notices.length > 0).length;
  if (withNotices > 0) parts.push(`${withNotices} with notices`);
  lines.push(`Summary: ${parts.join(", ")}`);
  if (result.notChecked) {
    const references =
      result.notChecked === 1 ? "1 reference was" : `${result.notChecked} references were`;
    lines.push(`Stopped before the end: ${references} not checked`);
  }

  lines.push(...formatNotationCount(result));
  lines.push(...formatNotSaved(result.notSaved ?? []));
  lines.push(...formatRepeated(result.repeated ?? []));

  // The texts of the services and of the library are not ours
  return lines.map(toPrintableLine).join("\n");
}

/** How many differences are no findings, as only the notation differs (#209) */
function formatNotationCount({ results, summary }: CheckOperationResult): string[] {
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const differences = summary.notationDifferences;
  if (!differences) return [];
  const references = results.filter(({ notationDiffs = [] }) => notationDiffs.length > 0).length;
  return [
    `Not reported: ${count(differences, "difference")} only in notation, in ${count(references, "reference")}`,
  ];
}

/** Each result with its findings and what could not be checked, followed by an empty line. */
function formatResults(result: CheckOperationResult): string[] {
  const lines: string[] = [];
  const argumentOf = commandArgumentOf(result.repeated ?? []);
  for (const r of result.results) {
    lines.push(`${getStatusLabel(r)} ${r.id}`);
    for (const finding of r.findings) {
      lines.push(...formatFindingDetails(finding, argumentOf(r)));
    }
    lines.push(...(r.notices ?? []).map(formatNotice));
    lines.push(...formatNotCompared(r.notCompared));
    lines.push(...(r.unverified ?? []).map(({ message }) => `  ${message}`));
    lines.push("");
  }
  return lines;
}

/**
 * How a suggested command names a reference: by its id, or by its uuid with `--uuid` if another
 * reference has the id and the library file has the uuid (#156).
 */
function commandArgumentOf(
  repeated: NonNullable<CheckOperationResult["repeated"]>
): (result: CheckResult) => string {
  const fileUuids = new Map<string, Set<string>>();
  for (const { key, value, references } of repeated) {
    if (key !== "id") continue;
    fileUuids.set(value, new Set(references.flatMap(({ uuid }) => (uuid ? [uuid] : []))));
  }
  return ({ id, uuid }) => (fileUuids.get(id)?.has(uuid) ? `${uuid} --uuid` : id);
}

/** Ids and uuids that several references have, with how to correct each. */
function formatRepeated(repeated: NonNullable<CheckOperationResult["repeated"]>): string[] {
  if (repeated.length === 0) return [];
  const count = (key: "id" | "uuid") => {
    const n = repeated.filter((r) => r.key === key).length;
    return n === 0 ? [] : [`${n} ${key}${n === 1 ? "" : "s"}`];
  };
  return [
    `Not unique, so commands refuse them: ${[...count("id"), ...count("uuid")].join(", ")}`,
    ...repeated.map(({ message }) => `  ${message}`),
  ];
}

/** Results that could not be saved into their references, or only beside another finding, and why. */
function formatNotSaved(notSaved: NonNullable<CheckOperationResult["notSaved"]>): string[] {
  const list = (heading: string, entries: typeof notSaved) => {
    if (entries.length === 0) return [];
    const references = entries.length === 1 ? "reference" : "references";
    return [
      `${heading}: the result of ${entries.length} ${references}`,
      ...entries.map(({ id, reason }) => `  ${id}: ${reason}`),
    ];
  };
  return [
    ...list(
      "Not saved",
      notSaved.filter(({ kept }) => !kept)
    ),
    ...list(
      "Saved beside a finding of another check",
      notSaved.filter(({ kept }) => kept)
    ),
  ];
}

export interface FormatCheckJsonOptions {
  full?: boolean;
  /** The references of the results, by the uuid of the result: another may have its id */
  items?: Map<string, CslItem>;
}

/**
 * The reference of a check result: by its uuid (and its id, if several have the uuid), or by its id if
 * only one reference has it. A uuid that the file lacks is made up again if the file has changed since
 * the check read it.
 */
export function itemOfResult(
  items: CslItem[],
  { id, uuid }: Pick<CheckResult, "id" | "uuid">
): CslItem | undefined {
  const withUuid = items.filter((item) => item.custom?.uuid === uuid);
  if (withUuid.length > 0) return withUuid.find((item) => item.id === id) ?? withUuid[0];
  const withId = items.filter((item) => item.id === id);
  return withId.length === 1 ? withId[0] : undefined;
}

/** A result in the JSON output: of the differences only in notation, it has the number */
export type CheckResultJson = Omit<CheckResult, "notationDiffs"> & {
  /** Absent if there are none */
  notationDifferences?: number;
  item?: SerializedCslItem;
};

function toResultJson({ notationDiffs, ...result }: CheckResult): CheckResultJson {
  if (!notationDiffs || notationDiffs.length === 0) return result;
  return { ...result, notationDifferences: notationDiffs.length };
}

/**
 * Format check result as JSON output.
 */
export function formatCheckJsonOutput(
  result: CheckOperationResult,
  options?: FormatCheckJsonOptions
): Omit<CheckOperationResult, "results"> & { results: CheckResultJson[] } {
  const results = result.results.map((r) => {
    const item = options?.full ? options.items?.get(r.uuid) : undefined;
    const json = toResultJson(r);
    return item ? { ...json, item: toSerializableCslItem(item) } : json;
  });

  return { ...result, results };
}

/**
 * Handle 'check' command action.
 */
export async function handleCheckAction(
  identifiers: string[],
  options: Omit<CheckCommandOptions, "identifiers">,
  globalOpts: Record<string, unknown>
): Promise<void> {
  const outputFormat = options.output ?? "text";

  // --fix requires TTY
  if (options.fix && !isTTY()) {
    outputCheckError(new Error("--fix requires an interactive terminal (TTY)"), outputFormat);
    setExitCode(ExitCode.ERROR);
    return;
  }

  try {
    const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
    const context = await createExecutionContext(config, Library.load);

    const resolved = await resolveIdentifiers(identifiers, options, context, config);
    if (resolved === null) return;

    const { result, isInterrupted } = await executeInterruptibly(
      { ...options, identifiers: resolved.ids, ...(resolved.uuid && { uuid: true }) },
      context,
      config
    );

    // Fetch all refs once for --full JSON and --fix (avoids redundant getAll calls)
    const needAllRefs = (options.full && outputFormat === "json") || options.fix;
    const allRefs = needAllRefs ? await context.library.getAll() : undefined;

    const jsonOptions = buildJsonOptionsFromRefs(options, outputFormat, result, allRefs);
    outputCheckResult(result, outputFormat, jsonOptions);

    const refsToFix = options.fix && result.summary.warnings > 0 ? allRefs : undefined;
    if (isInterrupted && (result.notChecked || refsToFix)) {
      // Not all was done that was asked for, so the exit code of the interruption stays
      setExitCodeAfterSave(ExitCode.SUCCESS);
      return;
    }
    setExitCode(refsToFix ? await repair(result, refsToFix, context, config) : ExitCode.SUCCESS);
  } catch (error) {
    reportFailure(error, outputFormat);
  }
}

function reportFailure(error: unknown, outputFormat: "text" | "json"): void {
  const isAfterInterruption = error instanceof FailedAfterInterruptionError;
  // The reader of stdout can have ended with the same Ctrl+C
  if (isAfterInterruption && outputFormat === "json") outputCheckError(error, "text");
  outputCheckError(error, outputFormat);
  setExitCode(ExitCode.ERROR);
  // The exit code of the interruption would say that the results are saved
  if (isAfterInterruption) process.exitCode = ExitCode.ERROR;
}

/**
 * Interactive repair of the findings.
 * @returns The exit code: an error if a chosen fix could not be saved
 */
async function repair(
  result: CheckOperationResult,
  allRefs: CslItem[],
  context: ExecutionContext,
  config: Config
): Promise<number> {
  const { runFixInteraction } = await import("../../features/check/fix-interaction.js");
  const { tellingPauses } = await import("../../features/import/rate-limiter.js");
  const fixResult = await tellingPauses(
    (api, until) => writePause(api, until, config),
    () =>
      runFixInteraction(
        result.results,
        context.library,
        (checkResult: CheckResult) => itemOfResult(allRefs, checkResult),
        allRefs,
        getAttachmentLocations(config),
        config.email !== undefined ? { email: config.email } : {}
      )
  );
  process.stderr.write(`\n${formatFixSummary(fixResult)}\n`);
  return fixResult.error ? ExitCode.ERROR : ExitCode.SUCCESS;
}

/** Tell that a fix waits for a service that refused requests of the checks. */
function writePause(api: ApiType, until: number, config: Config): void {
  if (!process.stderr.isTTY || config.logLevel === "silent") return;
  const service = api in SERVICE_NAMES ? SERVICE_NAMES[api as RequestService] : api;
  const text = formatPause(service, until, Date.now());
  if (text) process.stderr.write(`  ${text}\n`);
}

/**
 * Summarize `--fix`. Each fix is saved on its own, so if one could not be saved, say which were.
 */
export function formatFixSummary(result: FixInteractionResult): string {
  const removed = result.removed.length > 0 ? `, ${result.removed.length} removed` : "";
  const notApplied = result.notApplied > 0 ? `, ${result.notApplied} not applied` : "";
  const summary = `Fix summary: ${result.applied} applied, ${result.skipped} skipped${notApplied}${removed}`;
  if (result.interrupted) {
    return `${summary}\nStopped with Ctrl-C. The other findings were left as they are.`;
  }
  if (!result.error) return summary;
  const error = toPrintable(result.error);
  if (result.applied === 0) return `${summary}\nStopped: ${error}. No fix was saved.`;
  const saved =
    result.applied === 1
      ? "The 1 fix applied before was saved"
      : `The ${result.applied} fixes applied before were saved`;
  return `${summary}\nStopped: ${error}. ${saved}; the others were not.`;
}

/**
 * Build JSON formatting options for --full output using pre-fetched refs.
 */
function buildJsonOptionsFromRefs(
  options: Omit<CheckCommandOptions, "identifiers">,
  outputFormat: string,
  result: CheckOperationResult,
  allRefs?: CslItem[]
): FormatCheckJsonOptions | undefined {
  if (!options.full || outputFormat !== "json" || !allRefs) return undefined;

  const items = new Map<string, CslItem>();
  for (const r of result.results) {
    const item = itemOfResult(allRefs, r);
    if (item) items.set(r.uuid, item);
  }
  return { full: true, items };
}

/**
 * Resolve identifiers from args, stdin, or interactive selection, which gives uuids (`uuid: true`) if
 * another reference has one of the ids.
 * Returns null if the caller should return early (e.g. cancelled selection).
 */
async function resolveIdentifiers(
  identifiers: string[],
  options: Omit<CheckCommandOptions, "identifiers">,
  context: ExecutionContext,
  config: Config
): Promise<{ ids: string[]; uuid?: true } | null> {
  if (identifiers.length > 0 || options.all || options.search) {
    return { ids: identifiers };
  }

  if (isTTY()) {
    const { identifiers: ids, byUuid } = await selectReferencesInteractively(context, config);
    if (ids.length === 0) {
      setExitCode(ExitCode.SUCCESS);
      return null;
    }
    return { ids, ...(byUuid && { uuid: true as const }) };
  }

  const stdinIds = await readIdentifiersFromStdin();
  if (stdinIds.length === 0) {
    process.stderr.write(
      "Error: No identifiers provided. Provide IDs, use --all, --search, or run interactively.\n"
    );
    setExitCode(ExitCode.ERROR);
    return null;
  }
  return { ids: stdinIds };
}

/**
 * Output check result in the specified format.
 */
function outputCheckResult(
  result: CheckOperationResult,
  format: string,
  jsonOptions?: FormatCheckJsonOptions
): void {
  if (format === "json") {
    process.stdout.write(`${JSON.stringify(formatCheckJsonOutput(result, jsonOptions))}\n`);
  } else {
    process.stderr.write(`${formatCheckTextOutput(result)}\n`);
  }
}

/**
 * Output check error in the specified format.
 */
function outputCheckError(error: unknown, format: string): void {
  const message = error instanceof Error ? error.message : String(error);
  if (format === "json") {
    process.stdout.write(`${JSON.stringify({ error: message })}\n`);
  } else {
    process.stderr.write(`Error: ${toPrintable(message)}\n`);
  }
}

/**
 * Interactive reference selection for check command.
 */
async function selectReferencesInteractively(
  context: ExecutionContext,
  config: Config
): Promise<Selection> {
  const { withAlternateScreen } = await import("../../features/interactive/alternate-screen.js");
  const { selectReferenceItemsOrExit } = await import(
    "../../features/interactive/reference-select.js"
  );

  const allReferences = await context.library.getAll();

  if (allReferences.length === 0) {
    process.stderr.write("No references in library.\n");
    return { identifiers: [], byUuid: false };
  }

  const selectedItems = await withAlternateScreen(() =>
    selectReferenceItemsOrExit(allReferences, { multiSelect: true }, config.cli.tui)
  );

  return identifiersOfSelected(selectedItems, allReferences);
}

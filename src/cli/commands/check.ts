import type { Config } from "../../config/schema.js";
import { type SerializedCslItem, toSerializableCslItem } from "../../core/csl-json/serializer.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { getAttachmentLocations } from "../../features/attachments/cleanup.js";
import type { FixInteractionResult } from "../../features/check/fix-interaction.js";
import type { CheckFinding, CheckResult } from "../../features/check/types.js";
import {
  type Selection,
  identifiersOfSelected,
} from "../../features/interactive/selection-target.js";
import type {
  CheckOperationOptions,
  CheckOperationResult,
} from "../../features/operations/check.js";
import { type ExecutionContext, createExecutionContext } from "../execution-context.js";
import {
  ExitCode,
  isTTY,
  loadConfigWithOverrides,
  readIdentifiersFromStdin,
  setExitCode,
} from "../helpers.js";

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
  appConfig?: Config
): Promise<CheckCommandResult> {
  return context.library.check(buildCheckOptions(options, appConfig));
}

/**
 * Get status label for a check result.
 */
function getStatusLabel(result: CheckResult): string {
  if (result.status === "skipped") return "[SKIPPED]";
  if (result.status === "ok") return "[OK]";
  if (result.status === "unverified") return "[UNVERIFIED]";
  if (result.findings.length === 0) return "[WARNING]";

  // Priority order: most severe first
  const priorityOrder: Record<string, number> = {
    retracted: 0,
    concern: 1,
    version_changed: 2,
    metadata_mismatch: 3,
    metadata_outdated: 4,
  };

  let highestPriority = Number.MAX_SAFE_INTEGER;
  let highestType = "unknown";
  for (const finding of result.findings) {
    const priority = priorityOrder[finding.type] ?? 99;
    if (priority < highestPriority) {
      highestPriority = priority;
      highestType = finding.type;
    }
  }

  switch (highestType) {
    case "retracted":
      return "[RETRACTED]";
    case "concern":
      return "[CONCERN]";
    case "version_changed":
      return "[VERSION]";
    case "metadata_mismatch":
      return "[MISMATCH]";
    case "metadata_outdated":
      return "[OUTDATED]";
    default:
      return "[WARNING]";
  }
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
      lines.push(`  Retraction notice: https://doi.org/${finding.details.retractionDoi}`);
    }
    if (finding.details?.newDoi) {
      lines.push(`  New DOI: https://doi.org/${finding.details.newDoi}`);
    }
  }
  return lines;
}

const FINDING_TYPE_KEYS: Record<string, string> = {
  retracted: "retracted",
  concern: "concern",
  metadata_mismatch: "mismatch",
  metadata_outdated: "outdated",
  version_changed: "versionChanged",
};

/**
 * Count finding types across all results.
 */
function countFindingTypes(result: CheckOperationResult): Record<string, number> {
  const counts: Record<string, number> = {};
  const allFindings = result.results.flatMap((r) => r.findings);
  for (const f of allFindings) {
    const key = FINDING_TYPE_KEYS[f.type] ?? f.type;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/**
 * Format check result as text output.
 */
export function formatCheckTextOutput(result: CheckOperationResult): string {
  const lines = formatResults(result);

  const { summary } = result;
  const parts: string[] = [`${summary.total} checked`];
  // Count specific finding types
  const fc = countFindingTypes(result);
  const summaryItems: [string, string][] = [
    ["retracted", "retracted"],
    ["concern", "concern"],
    ["mismatch", "mismatch"],
    ["outdated", "outdated"],
    ["versionChanged", "version changed"],
  ];
  const knownKeys = new Set(summaryItems.map(([key]) => key));
  for (const [key, label] of summaryItems) {
    const count = fc[key] ?? 0;
    if (count > 0) parts.push(`${count} ${label}`);
  }
  // Include any finding types not in the known mapping
  for (const [key, count] of Object.entries(fc)) {
    if (!knownKeys.has(key) && count > 0) parts.push(`${count} ${key}`);
  }
  if (summary.unverified > 0) parts.push(`${summary.unverified} unverified`);
  if (summary.ok > 0) parts.push(`${summary.ok} ok`);
  if (summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
  lines.push(`Summary: ${parts.join(", ")}`);

  lines.push(...formatNotSaved(result.notSaved ?? []));
  lines.push(...formatRepeated(result.repeated ?? []));

  return lines.join("\n");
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

/** Results that could not be saved into their references, and why. */
function formatNotSaved(notSaved: NonNullable<CheckOperationResult["notSaved"]>): string[] {
  if (notSaved.length === 0) return [];
  const references = notSaved.length === 1 ? "reference" : "references";
  return [
    `Not saved: the result of ${notSaved.length} ${references}`,
    ...notSaved.map(({ id, reason }) => `  ${id}: ${reason}`),
  ];
}

export interface FormatCheckJsonOptions {
  full?: boolean;
  /** The references of the results, by the uuid of the result: another may have its id */
  items?: Map<string, CslItem>;
}

/**
 * The reference of a check result: by its uuid, or by its id if only one reference has it. A uuid
 * that the file lacks is made up again if the file has changed since the check read it.
 */
export function itemOfResult(
  items: CslItem[],
  { id, uuid }: Pick<CheckResult, "id" | "uuid">
): CslItem | undefined {
  const byUuid = items.find((item) => item.custom?.uuid === uuid);
  if (byUuid) return byUuid;
  const withId = items.filter((item) => item.id === id);
  return withId.length === 1 ? withId[0] : undefined;
}

/**
 * Format check result as JSON output.
 */
export function formatCheckJsonOutput(
  result: CheckOperationResult,
  options?: FormatCheckJsonOptions
): CheckOperationResult & { results: (CheckResult & { item?: SerializedCslItem })[] } {
  if (!options?.full || !options.items) {
    return result;
  }

  const results = result.results.map((r) => {
    const item = options.items?.get(r.uuid);
    return item ? { ...r, item: toSerializableCslItem(item) } : r;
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

    const result = await executeCheck(
      { ...options, identifiers: resolved.ids, ...(resolved.uuid && { uuid: true }) },
      context,
      config
    );

    // Fetch all refs once for --full JSON and --fix (avoids redundant getAll calls)
    const needAllRefs = (options.full && outputFormat === "json") || options.fix;
    const allRefs = needAllRefs ? await context.library.getAll() : undefined;

    const jsonOptions = buildJsonOptionsFromRefs(options, outputFormat, result, allRefs);
    outputCheckResult(result, outputFormat, jsonOptions);

    // Interactive repair if --fix and there are warnings
    if (options.fix && result.summary.warnings > 0 && allRefs) {
      const { runFixInteraction } = await import("../../features/check/fix-interaction.js");
      const findItem = (checkResult: CheckResult) => itemOfResult(allRefs, checkResult);

      const fixResult = await runFixInteraction(
        result.results,
        context.library,
        findItem,
        getAttachmentLocations(config),
        config.email !== undefined ? { email: config.email } : {}
      );

      process.stderr.write(`\n${formatFixSummary(fixResult)}\n`);
      if (fixResult.error) {
        setExitCode(ExitCode.ERROR);
        return;
      }
    }

    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    outputCheckError(error, outputFormat);
    setExitCode(ExitCode.ERROR);
  }
}

/**
 * Summarize `--fix`. Each fix is saved on its own, so if one could not be saved, say which were.
 */
export function formatFixSummary(result: FixInteractionResult): string {
  const removed = result.removed.length > 0 ? `, ${result.removed.length} removed` : "";
  const summary = `Fix summary: ${result.applied} applied, ${result.skipped} skipped${removed}`;
  if (!result.error) return summary;
  if (result.applied === 0) return `${summary}\nStopped: ${result.error}. No fix was saved.`;
  const saved =
    result.applied === 1
      ? "The 1 fix applied before was saved"
      : `The ${result.applied} fixes applied before were saved`;
  return `${summary}\nStopped: ${result.error}. ${saved}; the others were not.`;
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
    process.stderr.write(`Error: ${message}\n`);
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

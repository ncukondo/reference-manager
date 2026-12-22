/**
 * `ref conflicts`: conflict copies that sync clients leave beside the library (ADR-019).
 */

import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Config } from "../../config/schema.js";
import { Library } from "../../core/library.js";
import {
  type ConflictCopy,
  type FindConflictCopiesOptions,
  findConflictCopies,
  ignoreConflictCopy,
} from "../../features/conflict-copies/find.js";
import { setAsideConflictCopy } from "../../features/conflict-copies/set-aside.js";
import { ExitCode, exitWithError, loadConfigWithOverrides, setExitCode } from "../helpers.js";
import { interruptionSignal } from "../interruption.js";

const VERDICT_LABELS: Record<ConflictCopy["verdict"], string> = {
  "has-changes": "has changes",
  "known-state": "known state",
  "not-a-library": "not a library",
};

interface Context {
  config: Config;
  findOptions: FindConflictCopiesOptions;
  copies: ConflictCopy[];
}

async function loadContext(globalOpts: Record<string, unknown>): Promise<Context> {
  const config = await loadConfigWithOverrides(globalOpts);
  const library = await Library.load(config.library, {
    backup: config.backup,
    signal: interruptionSignal,
  });
  const findOptions = {
    libraryPath: config.library,
    backupDirectory: config.backup.directory,
    library,
  };
  return { config, findOptions, copies: await findConflictCopies(findOptions) };
}

const pad = (value: number) => String(value).padStart(2, "0");

function formatTime(mtimeMs: number): string {
  const date = new Date(mtimeMs);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatSize(size: number): string {
  if (size < 1000) return `${size} B`;
  if (size < 1_000_000) return `${(size / 1000).toFixed(1)} kB`;
  return `${(size / 1_000_000).toFixed(1)} MB`;
}

function describeVerdict(copy: ConflictCopy): string {
  const label = VERDICT_LABELS[copy.verdict];
  return copy.ignored ? `${label}, ignored` : label;
}

/** What the user can do about the copies listed */
function formatAdvice(copies: ConflictCopy[]): string[] {
  const lines: string[] = [];
  if (copies.some((copy) => copy.verdict === "has-changes" && !copy.ignored)) {
    lines.push(
      "",
      "A copy with changes holds what another computer saved while this one saved too; it is",
      "not in the library. Merging copies is not available yet. Until then, compare the copy with",
      "the library, add what is missing with 'ref update' or 'ref edit', and then run:",
      "  ref conflicts set-aside --force <file>"
    );
  }
  if (copies.some((copy) => copy.verdict === "known-state")) {
    lines.push(
      "",
      "A copy in a known state holds a state that the library has had on this computer, so",
      "nothing in it is missing. Move such copies out of the folder with: ref conflicts set-aside"
    );
  }
  if (copies.some((copy) => copy.verdict !== "known-state")) {
    lines.push("", "For a file that you keep there on purpose: ref conflicts ignore <file>");
  }
  return lines;
}

export function formatConflictsList(libraryPath: string, copies: ConflictCopy[]): string {
  if (copies.length === 0) return `No conflict copies beside ${libraryPath}.`;
  const nameWidth = Math.max(...copies.map((copy) => copy.name.length));
  const verdictWidth = Math.max(...copies.map((copy) => describeVerdict(copy).length));
  const rows = copies.map((copy) =>
    [
      `  ${copy.name.padEnd(nameWidth)}`,
      describeVerdict(copy).padEnd(verdictWidth),
      formatTime(copy.mtimeMs),
      formatSize(copy.size),
    ].join("  ")
  );
  return [
    `Files beside ${libraryPath} that may be sync conflict copies:`,
    "",
    ...rows,
    ...formatAdvice(copies),
  ].join("\n");
}

function toJson(libraryPath: string, copies: ConflictCopy[]) {
  return {
    library: libraryPath,
    copies: copies.map((copy) => ({
      name: copy.name,
      path: copy.path,
      verdict: copy.verdict,
      ignored: copy.ignored,
      size: copy.size,
      modified: new Date(copy.mtimeMs).toISOString(),
    })),
  };
}

/**
 * The copies that the arguments name: a file name in the library's folder, or a path.
 * @returns undefined after reporting the arguments that name no copy
 */
async function selectCopies(
  files: string[],
  context: Context
): Promise<ConflictCopy[] | undefined> {
  const selected: ConflictCopy[] = [];
  const unknown: string[] = [];
  for (const file of files) {
    const isPath = /[\\/]/.test(file);
    let path: string | undefined;
    if (isPath) path = await realpath(resolve(file)).catch(() => resolve(file));
    const name = file.normalize("NFC");
    const copy = context.copies.find((candidate) =>
      isPath ? candidate.path === path : candidate.name.normalize("NFC") === name
    );
    if (copy) {
      if (!selected.includes(copy)) selected.push(copy);
    } else {
      unknown.push(file);
    }
  }
  if (unknown.length === 0) return selected;
  for (const file of unknown) {
    process.stderr.write(
      `Error: ${file} is not a conflict copy beside ${context.config.library}. 'ref conflicts' lists them.\n`
    );
  }
  setExitCode(ExitCode.ERROR);
  return undefined;
}

export async function handleConflictsListAction(
  options: { output?: string },
  globalOpts: Record<string, unknown>
): Promise<void> {
  const output = options.output ?? "text";
  if (output !== "text" && output !== "json") {
    exitWithError(`Unknown output format '${output}'. Use text or json.`);
    return;
  }
  try {
    const context = await loadContext(globalOpts);
    const libraryPath = context.config.library;
    process.stdout.write(
      output === "json"
        ? `${JSON.stringify(toJson(libraryPath, context.copies), null, 2)}\n`
        : `${formatConflictsList(libraryPath, context.copies)}\n`
    );
    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    exitWithError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Without arguments, the copies in a known state. Copies of another state only with `--force`.
 * @returns undefined after reporting why there is nothing to do
 */
async function chooseCopiesToSetAside(
  files: string[],
  force: boolean,
  context: Context
): Promise<ConflictCopy[] | undefined> {
  if (files.length === 0) {
    const copies = context.copies.filter((copy) => copy.verdict === "known-state");
    if (copies.length > 0) return copies;
    process.stderr.write("No copy in a known state to set aside.\n");
    setExitCode(ExitCode.SUCCESS);
    return undefined;
  }
  const copies = await selectCopies(files, context);
  if (!copies) return undefined;
  const refused = force ? [] : copies.filter((copy) => copy.verdict !== "known-state");
  if (refused.length === 0) return copies;
  for (const copy of refused) {
    const reason =
      copy.verdict === "has-changes"
        ? "has changes that may not be in the library"
        : "is not a state of the library";
    process.stderr.write(`Error: ${copy.name} ${reason}. Use --force to set it aside anyway.\n`);
  }
  setExitCode(ExitCode.ERROR);
  return undefined;
}

/** @returns whether all were set aside */
async function setAsideAll(copies: ConflictCopy[], config: Config): Promise<boolean> {
  let isComplete = true;
  for (const copy of copies) {
    try {
      const { path } = await setAsideConflictCopy(copy, {
        libraryPath: config.library,
        backupDirectory: config.backup.directory,
        maxAgeDays: config.backup.maxAgeDays,
      });
      process.stdout.write(`Set aside ${copy.name}: ${path}\n`);
    } catch (error) {
      isComplete = false;
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Error: ${copy.name} was not set aside: ${reason}\n`);
    }
  }
  return isComplete;
}

export async function handleConflictsSetAsideAction(
  files: string[],
  options: { force?: boolean },
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const context = await loadContext(globalOpts);
    const copies = await chooseCopiesToSetAside(files, options.force === true, context);
    if (!copies) return;
    const isComplete = await setAsideAll(copies, context.config);
    setExitCode(isComplete ? ExitCode.SUCCESS : ExitCode.ERROR);
  } catch (error) {
    exitWithError(error instanceof Error ? error.message : String(error));
  }
}

export async function handleConflictsIgnoreAction(
  files: string[],
  options: { undo?: boolean },
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const context = await loadContext(globalOpts);
    const copies = await selectCopies(files, context);
    if (!copies) return;
    for (const copy of copies) {
      await ignoreConflictCopy(copy, context.findOptions, { undo: options.undo === true });
      process.stdout.write(
        options.undo
          ? `No longer ignoring ${copy.name}.\n`
          : `Ignoring ${copy.name} until it changes.\n`
      );
    }
    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    exitWithError(error instanceof Error ? error.message : String(error));
  }
}

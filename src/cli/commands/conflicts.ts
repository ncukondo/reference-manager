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
  forgetConflictCopy,
  ignoreConflictCopy,
} from "../../features/conflict-copies/find.js";
import { setAsideConflictCopy } from "../../features/conflict-copies/set-aside.js";
import { displayWidth, padEndToWidth } from "../../utils/display-width.js";
import { asSentence, toVisible, toVisibleJson, toVisibleLine } from "../../utils/printable.js";
import { ExitCode, exitWithError, loadConfigWithOverrides, setExitCode } from "../helpers.js";
import { interruptionSignal } from "../interruption.js";

const VERDICT_LABELS: Record<ConflictCopy["verdict"], string> = {
  "has-changes": "has changes",
  "known-state": "known state",
  unreadable: "unreadable",
  "not-a-library": "not a library",
};

export interface ConflictsContext {
  config: Config;
  /** Absent if it cannot be loaded */
  library?: Library;
  findOptions: FindConflictCopiesOptions;
  copies: ConflictCopy[];
  /** Why the library could not be loaded. The copies are still found: one may be its good version */
  libraryError?: Error;
}

export async function loadContext(globalOpts: Record<string, unknown>): Promise<ConflictsContext> {
  const config = await loadConfigWithOverrides(globalOpts);
  let library: Library | undefined;
  let libraryError: Error | undefined;
  try {
    library = await Library.load(config.library, {
      backup: config.backup,
      signal: interruptionSignal,
    });
  } catch (error) {
    libraryError = error instanceof Error ? error : new Error(String(error));
  }
  const findOptions = {
    libraryPath: config.library,
    backupDirectory: config.backup.directory,
    library,
    signal: interruptionSignal,
  };
  return {
    config,
    findOptions,
    copies: await findConflictCopies(findOptions),
    ...(library && { library }),
    ...(libraryError && { libraryError }),
  };
}

/** For the output */
export const nameOf = ({ name }: Pick<ConflictCopy, "name">) => toVisibleLine(name);

/** For the output */
export const messageOf = (error: unknown) =>
  toVisible(error instanceof Error ? error.message : String(error));

const fold = (text: string) => text.normalize("NFC").toLowerCase();

/**
 * The copies that a name or path can mean. Matched exactly first, then without case, as on the file
 * systems of Windows and macOS: more than one is then for the user to choose from.
 */
function matchCopies(copies: ConflictCopy[], file: string, path: string | undefined) {
  const key = (copy: ConflictCopy) => (path === undefined ? copy.name : copy.path);
  const wanted = path ?? file;
  const exact = copies.find((copy) => key(copy).normalize("NFC") === wanted.normalize("NFC"));
  if (exact) return [exact];
  return copies.filter((copy) => fold(key(copy)) === fold(wanted));
}

const pad = (value: number) => String(value).padStart(2, "0");

export function formatTime(mtimeMs: number): string {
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
  const label = copy.merged
    ? `${VERDICT_LABELS[copy.verdict]}, merged`
    : VERDICT_LABELS[copy.verdict];
  if (copy.ignoredByName) return `${label}, ignored by name`;
  if (copy.nameMarkLapsed) return `${label}, no longer ignored by name`;
  return copy.ignored ? `${label}, ignored` : label;
}

/** What the user can do while the library cannot be loaded: nothing can be compared with it */
const ADVICE_WITHOUT_LIBRARY = [
  "",
  "The library cannot be loaded, so the copies cannot be compared with it: those that may hold",
  "references are shown as having changes. They cannot be set aside or ignored until the library",
  "can be loaded. Restore it from a backup first (see 'Backups' in the README), keeping the",
  "damaged file, and then run 'ref conflicts' again. A copy may hold a recent good state.",
];

/** Quotes for PowerShell, which other shells take for letters */
const DOUBLE_QUOTES_OF_POWERSHELL = /[“”„]/;
const RULES = {
  posix: {
    /** Expanded even in double quotes, or ending them */
    needsSingleQuotes: /["$`\\!]/,
    /** The shells do not read these alike in single quotes */
    notInSingleQuotes: /['‘’‚‛]/,
  },
  windows: {
    // Two backslashes, as in \\server\share, are one in Git Bash
    needsSingleQuotes: /["$`!]|\\\\/,
    // cmd.exe does not know single quotes
    notInSingleQuotes: /[&|<>^%]/,
  },
};

/**
 * A file name or path as an argument that can be pasted into bash, zsh and PowerShell as it is: bare if none
 * of them needs quotes, otherwise in double quotes, which cmd.exe knows, too, or in single quotes if a shell
 * would expand something in these.
 *
 * @returns undefined if it cannot be pasted into every shell as it is, or has characters that are not seen,
 *   which would have to be shown
 */
export function formatFileArgument(
  name: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (toVisibleLine(name) !== name || DOUBLE_QUOTES_OF_POWERSHELL.test(name)) return undefined;
  // zsh replaces =name by the path of a command
  if (/^[\w.+:/-][\w.+:/=-]*$/.test(name)) return name;
  const isWindows = platform === "win32";
  const { needsSingleQuotes, notInSingleQuotes } = RULES[isWindows ? "windows" : "posix"];
  if (!needsSingleQuotes.test(name)) return `"${name}"`;
  if (notInSingleQuotes.test(name)) return undefined;
  // PowerShell takes the typographic ones for apostrophes, too. On POSIX there are none here
  return `'${name.replace(/['‘’‚‛]/g, "$&$&")}'`;
}

/** A command with a file name, or with `<file>` and the name after it if the name cannot be given as it is */
export function suggestCommand(command: string, name: string): string {
  const argument = formatFileArgument(name);
  return argument === undefined
    ? `${command} <file> (<file>: ${toVisibleLine(name)}, quoted for your shell)`
    : `${command} ${argument}`;
}

/** What the user can do about the copies listed */
function formatAdvice(copies: ConflictCopy[]): string[] {
  const lines: string[] = [];
  const withChanges = copies.filter(
    (copy) => copy.verdict === "has-changes" && !copy.ignored && !copy.merged
  );
  if (withChanges.length > 0) {
    lines.push(
      "",
      "A copy with changes may hold what another computer saved while this one saved too, which",
      "is not in the library. See what a merge would change, and then merge it:",
      "  ref conflicts merge --dry-run <file>",
      "  ref conflicts merge <file>",
      "To discard the changes instead: ref conflicts set-aside --force <file>"
    );
    if (withChanges.some((copy) => !copy.clientMarked)) {
      lines.push(
        "Do not merge or set aside a file that you named yourself and keep there on purpose, such as",
        "another library: references that it does not have could be removed from this one. Ignore it",
        "by name (below)."
      );
    }
    if (withChanges.some((copy) => copy.clientMarked)) {
      lines.push(
        "A file with a name that a sync client gives, such as 'library (1).json', is not ignored by",
        "name: the client reuses such names for new copies. If you keep one there on purpose, give",
        "it a name of your own, or set it aside."
      );
    }
  }
  if (copies.some((copy) => copy.merged)) {
    lines.push(
      "",
      "A merged copy is not named again until it changes. Move it out of the folder with:",
      "  ref conflicts set-aside <file>",
      "If you have restored the library from a backup since, or a sync client has replaced it,",
      "'ref conflicts ignore --undo <file>' makes it possible to merge it again."
    );
  }
  if (copies.some((copy) => copy.nameMarkLapsed && !copy.ignored)) {
    lines.push(
      "",
      "A file ignored by name is named again once it holds at least half of the library's",
      "references: a sync client may have reused the name for a copy. If it is still the file that",
      "you keep there, ignore it by name again."
    );
  }
  if (copies.some((copy) => copy.verdict === "unreadable" && !copy.ignored)) {
    lines.push(
      "",
      "An unreadable copy is not JSON: it may be damaged, or the sync client may still be writing",
      "it. Wait for the sync to finish; if it stays unreadable, open it in an editor to see what it",
      "holds, and set it aside with --force when you no longer need it."
    );
  }
  if (copies.some((copy) => copy.mergeRecorded && !copy.merged)) {
    lines.push(
      "",
      "A copy that was merged before is not in the library now: the library is as it was before that",
      "merge. To be able to merge it again: ref conflicts ignore --undo <file>"
    );
  }
  // One that was merged may be one only because of the merge
  if (copies.some((copy) => copy.verdict === "known-state" && !copy.mergeRecorded)) {
    lines.push(
      "",
      "A copy in a known state has the content that the library has, or had before, on this computer.",
      "Move such copies out of the folder with: ref conflicts set-aside",
      "If the library now lacks a change that is in one, such as after a sync client has replaced the",
      "library, see what a merge would bring back, and then merge it by its name:",
      "  ref conflicts merge --dry-run <file>",
      "  ref conflicts merge <file>"
    );
  }
  const isOwnFile = (copy: ConflictCopy) =>
    copy.verdict !== "known-state" && !copy.ignoredByName && !copy.clientMarked;
  if (copies.some(isOwnFile)) {
    lines.push(
      "",
      "For a file that you named yourself and keep there on purpose, such as another library:",
      "  ref conflicts ignore --by-name <file>",
      "Not for a name that a sync client gave: it reuses such names for new copies."
    );
  }
  return lines;
}

/**
 * @param options.libraryAvailable - false if the library cannot be loaded: then no copy can be
 * compared with it, set aside or ignored
 */
export function formatConflictsList(
  libraryPath: string,
  copies: ConflictCopy[],
  options: { libraryAvailable?: boolean } = {}
): string {
  if (copies.length === 0) return `No conflict copies beside ${libraryPath}.`;
  // By columns on the terminal: names can hold wide characters, such as a Japanese computer name
  const nameWidth = Math.max(...copies.map((copy) => displayWidth(nameOf(copy))));
  const verdictWidth = Math.max(...copies.map((copy) => describeVerdict(copy).length));
  const rows = copies.map((copy) =>
    [
      `  ${padEndToWidth(nameOf(copy), nameWidth)}`,
      describeVerdict(copy).padEnd(verdictWidth),
      formatTime(copy.mtimeMs),
      formatSize(copy.size),
    ].join("  ")
  );
  return [
    `Files beside ${libraryPath} that may be sync conflict copies:`,
    "",
    ...rows,
    ...(options.libraryAvailable === false ? ADVICE_WITHOUT_LIBRARY : formatAdvice(copies)),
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
      ignoredByName: copy.ignoredByName,
      nameMarkLapsed: copy.nameMarkLapsed,
      merged: copy.merged,
      size: copy.size,
      modified: new Date(copy.mtimeMs).toISOString(),
    })),
  };
}

/**
 * The copies that the arguments name: a file name in the library's folder, or a path.
 * @returns undefined after reporting the arguments that name no copy
 */
export async function selectCopies(
  files: string[],
  context: ConflictsContext
): Promise<ConflictCopy[] | undefined> {
  const selected: ConflictCopy[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const isPath = /[\\/]/.test(file);
    let path: string | undefined;
    if (isPath) path = await realpath(resolve(file)).catch(() => resolve(file));
    const matches = matchCopies(context.copies, file, path);
    const [copy] = matches;
    if (matches.length > 1) {
      const names = matches.map(nameOf).join(", ");
      errors.push(
        `${toVisibleLine(file)} can mean more than one copy: ${names}. Give the name exactly.`
      );
    } else if (copy) {
      if (!selected.includes(copy)) selected.push(copy);
    } else {
      errors.push(
        `${toVisibleLine(file)} is not a conflict copy beside ${context.config.library}. 'ref conflicts' lists them.`
      );
    }
  }
  if (errors.length === 0) return selected;
  for (const error of errors) process.stderr.write(`Error: ${error}\n`);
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
        ? `${toVisibleJson(JSON.stringify(toJson(libraryPath, context.copies), null, 2))}\n`
        : `${formatConflictsList(libraryPath, context.copies, { libraryAvailable: !context.libraryError })}\n`
    );
    // As `ref list` does with a library that cannot be loaded
    if (context.libraryError)
      exitWithError(messageOf(context.libraryError), ExitCode.INTERNAL_ERROR);
    else setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    exitWithError(messageOf(error), ExitCode.INTERNAL_ERROR);
  }
}

/**
 * Without arguments, the copies in a known state. Copies of another state only with `--force`, unless
 * they were merged.
 * @returns undefined after reporting why there is nothing to do
 */
async function chooseCopiesToSetAside(
  files: string[],
  force: boolean,
  context: ConflictsContext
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
  const refused = force
    ? []
    : copies.filter((copy) => copy.verdict !== "known-state" && !copy.merged);
  if (refused.length === 0) return copies;
  for (const copy of refused) {
    const reason = {
      "has-changes": "has changes that may not be in the library",
      unreadable: "cannot be read",
      "not-a-library": "is not a state of the library",
      "known-state": "",
    }[copy.verdict];
    process.stderr.write(`Error: ${nameOf(copy)} ${reason}. Use --force to set it aside anyway.\n`);
  }
  setExitCode(ExitCode.ERROR);
  return undefined;
}

/**
 * Without the library, which copies hold nothing new cannot be told: only `ref conflicts` lists them.
 * @returns whether the command must stop
 */
export function refuseWithoutLibrary(context: ConflictsContext): boolean {
  if (!context.libraryError) return false;
  exitWithError(
    `${messageOf(context.libraryError)}\nRun 'ref conflicts' to list the copies beside the library.`,
    ExitCode.INTERNAL_ERROR
  );
  return true;
}

/**
 * Move a copy out of the library's folder, and forget what was known of its name.
 * @returns where it is now
 * @throws if it is not the copy that was listed, or cannot be moved. It is kept then
 */
export async function setAside(copy: ConflictCopy, context: ConflictsContext): Promise<string> {
  const { config } = context;
  const { path } = await setAsideConflictCopy(copy, {
    libraryPath: config.library,
    backupDirectory: config.backup.directory,
    maxAgeDays: config.backup.maxAgeDays,
  });
  await forgetConflictCopy(copy, context.findOptions).catch((error: unknown) => {
    // A new copy under the name would not be told about if it was ignored
    const reason = messageOf(error);
    process.stderr.write(
      `Warning: what ref knew of ${nameOf(copy)}, such as a mark to ignore it, could not be removed: ${asSentence(reason)} Once a new copy has that name, run: ${suggestCommand("ref conflicts ignore --undo", copy.name)}\n`
    );
  });
  return path;
}

export const formatSetAside = (copy: ConflictCopy, path: string) =>
  `Set aside ${nameOf(copy)}: ${toVisibleLine(path)}`;

/** @returns whether all were set aside */
async function setAsideAll(copies: ConflictCopy[], context: ConflictsContext): Promise<boolean> {
  let isComplete = true;
  for (const copy of copies) {
    try {
      process.stdout.write(`${formatSetAside(copy, await setAside(copy, context))}\n`);
    } catch (error) {
      isComplete = false;
      const reason = messageOf(error);
      process.stderr.write(`Error: ${nameOf(copy)} was not set aside: ${reason}\n`);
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
    if (refuseWithoutLibrary(context)) return;
    const copies = await chooseCopiesToSetAside(files, options.force === true, context);
    if (!copies) return;
    const isComplete = await setAsideAll(copies, context);
    setExitCode(isComplete ? ExitCode.SUCCESS : ExitCode.ERROR);
  } catch (error) {
    exitWithError(messageOf(error));
  }
}

/**
 * A name that only a sync client gives is reused for new copies: ignored by name, they would never be
 * told about.
 * @returns whether the command must stop
 */
function refuseClientNames(copies: ConflictCopy[]): boolean {
  const refused = copies.filter((copy) => copy.clientMarked);
  for (const copy of refused) {
    process.stderr.write(
      `Error: ${nameOf(copy)} has a name that a sync client gives to conflict copies, and reuses for new ones: --by-name is for files that you named yourself. If you keep it there on purpose, give it a name of your own, or set it aside. To ignore it until it changes: ${suggestCommand("ref conflicts ignore", copy.name)}\n`
    );
  }
  if (refused.length > 0) setExitCode(ExitCode.ERROR);
  return refused.length > 0;
}

function describeIgnoring(
  copy: ConflictCopy,
  options: { undo?: boolean; byName?: boolean },
  undone: "restored" | "changed" | undefined
): string {
  const name = nameOf(copy);
  if (options.undo && (copy.mergeRecorded || undone)) {
    // Told too early, it does not cover what the library was until the restoring
    const more =
      undone === "changed"
        ? " If you are undoing the merge and have not yet restored the backup from before it, do that, and then run this command again."
        : "";
    return `${name} no longer counts as merged, and can be merged again.${more}`;
  }
  if (options.undo) return `No longer ignoring ${name}.`;
  return options.byName
    ? `Ignoring ${name} by name, whatever its content.`
    : `Ignoring ${name} until it changes.`;
}

export async function handleConflictsIgnoreAction(
  files: string[],
  options: { undo?: boolean; byName?: boolean },
  globalOpts: Record<string, unknown>
): Promise<void> {
  try {
    const context = await loadContext(globalOpts);
    if (refuseWithoutLibrary(context)) return;
    const copies = await selectCopies(files, context);
    if (!copies) {
      if (options.undo) {
        process.stderr.write(
          "To merge a copy again that was set aside after its merge, first decompress it back into the folder of the library (see 'ref conflicts merge' in the README), and then run this command again.\n"
        );
      }
      return;
    }
    if (options.byName && !options.undo && refuseClientNames(copies)) return;
    for (const copy of copies) {
      const { undone } = await ignoreConflictCopy(copy, context.findOptions, {
        undo: options.undo === true,
        byName: options.byName === true,
      });
      process.stdout.write(`${describeIgnoring(copy, options, undone)}\n`);
    }
    setExitCode(ExitCode.SUCCESS);
  } catch (error) {
    exitWithError(messageOf(error));
  }
}

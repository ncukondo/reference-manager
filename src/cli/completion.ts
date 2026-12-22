/**
 * Shell completion support using tabtab
 *
 * Provides intelligent auto-completion for Bash, Zsh, and Fish shells.
 * Completion candidates are dynamically extracted from Commander program
 * and existing type definitions to avoid duplication.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { format } from "node:util";
import type { Command, Option } from "commander";
import type { CompletionItem, TabtabEnv } from "tabtab";
import { BUILTIN_STYLES } from "../config/csl-styles.js";
import { getAllConfigKeys, getConfigSections } from "../config/key-parser.js";
import { expandTilde, loadConfig } from "../config/loader.js";
import type { LibraryAccess } from "../core/library-interface.js";
import { Library } from "../core/library.js";
import { searchSortFieldSchema, sortOrderSchema } from "../features/pagination/types.js";
import { ExitCode, readAnswer, setExitCode } from "./helpers.js";

// Extract option values from existing schemas
const SEARCH_SORT_FIELDS = searchSortFieldSchema.options;
const SORT_ORDERS = sortOrderSchema.options;

// Output format options by command
const CITATION_OUTPUT_FORMATS = ["text", "html", "rtf"] as const;
const EXPORT_OUTPUT_FORMATS = ["json", "yaml", "bibtex"] as const;
const LIST_OUTPUT_FORMATS = ["pretty", "json", "bibtex", "ids", "uuid"] as const;
const MUTATION_OUTPUT_FORMATS = ["json", "text"] as const;
const CONFIG_OUTPUT_FORMATS = ["text", "json"] as const;

// Log level options (from LogLevel type)
const LOG_LEVELS = ["silent", "info", "debug"] as const;

// Input format options for add command
const ADD_INPUT_FORMATS = [
  "json",
  "bibtex",
  "ris",
  "pmid",
  "doi",
  "isbn",
  "arxiv",
  "auto",
] as const;

// Config section names for --section option
const CONFIG_SECTIONS = getConfigSections();

// Attachment role values for --role/-r option
const ATTACHMENT_ROLES = ["fulltext", "supplement", "notes", "draft"] as const;

// Option values for specific options (command-independent)
// These map option flags to their possible values
export const OPTION_VALUES: Record<string, readonly string[]> = {
  "--sort": SEARCH_SORT_FIELDS, // search includes 'relevance'
  "--order": SORT_ORDERS,
  "--style": BUILTIN_STYLES,
  "--log-level": LOG_LEVELS,
  "--section": CONFIG_SECTIONS,
  "--input": ADD_INPUT_FORMATS,
  "-i": ADD_INPUT_FORMATS,
  "--role": ATTACHMENT_ROLES,
  "-r": ATTACHMENT_ROLES,
};

// Command-specific --output/-o values
const OUTPUT_VALUES_BY_COMMAND: Record<string, readonly string[]> = {
  cite: CITATION_OUTPUT_FORMATS,
  export: EXPORT_OUTPUT_FORMATS,
  list: LIST_OUTPUT_FORMATS,
  search: LIST_OUTPUT_FORMATS,
  add: MUTATION_OUTPUT_FORMATS,
  remove: MUTATION_OUTPUT_FORMATS,
  update: MUTATION_OUTPUT_FORMATS,
  conflicts: ["text", "json"],
  // config show uses CONFIG_OUTPUT_FORMATS, handled specially
};

const PREFER_VALUES_BY_COMMAND: Record<string, readonly string[]> = {
  conflicts: ["library", "copy"],
  fulltext: ["pdf", "markdown"],
};

/**
 * Get option values considering command context
 */
function getOptionValuesForCommand(
  option: string,
  command: string | undefined,
  subcommand: string | undefined
): readonly string[] | undefined {
  // Handle --output/-o with command context
  if (option === "--output" || option === "-o") {
    // Special case: config show
    if (command === "config" && subcommand === "show") {
      return CONFIG_OUTPUT_FORMATS;
    }
    if (command && OUTPUT_VALUES_BY_COMMAND[command]) {
      return OUTPUT_VALUES_BY_COMMAND[command];
    }
    // Fallback to citation formats if command unknown
    return CITATION_OUTPUT_FORMATS;
  }

  // The same option names a type of file in `fulltext`
  if (option === "--prefer") return PREFER_VALUES_BY_COMMAND[command ?? ""];

  // Other options use command-independent values
  return OPTION_VALUES[option];
}

// Commands that support ID completion
const ID_COMPLETION_COMMANDS = new Set(["cite", "deprecate", "remove", "update"]);
const ID_COMPLETION_FULLTEXT_SUBCOMMANDS = new Set(["attach", "get", "detach", "open"]);
const ID_COMPLETION_ATTACH_SUBCOMMANDS = new Set(["open", "add", "list", "get", "detach", "sync"]);

/**
 * Convert option values to CompletionItem array
 */
function toCompletionItems(values: readonly string[]): CompletionItem[] {
  return values.map((name) => ({ name }));
}

/**
 * Extract subcommands from Commander program, without hidden ones
 */
export function extractSubcommands(program: Command): CompletionItem[] {
  // visibleCommands() adds Commander's own `help`, which is not offered
  const visible = new Set(program.createHelp().visibleCommands(program));
  const commands = program.commands.filter((cmd) => visible.has(cmd));
  return commands.map((cmd) => ({
    name: cmd.name(),
    description: cmd.description(),
  }));
}

/**
 * Extract options from a command
 */
function extractOptions(cmd: Command): CompletionItem[] {
  const options: CompletionItem[] = [];

  for (const opt of cmd.options as Option[]) {
    const longFlag = opt.long;
    const shortFlag = opt.short;
    const description = opt.description;

    if (longFlag) {
      options.push({ name: longFlag, description });
    }
    if (shortFlag) {
      options.push({ name: shortFlag, description });
    }
  }

  return options;
}

/**
 * Extract global options from program
 */
export function extractGlobalOptions(program: Command): CompletionItem[] {
  const options = extractOptions(program);
  // Add --help and --version which are auto-added by Commander
  options.push({ name: "--help", description: "display help for command" });
  options.push({ name: "--version", description: "output the version number" });
  return options;
}

/**
 * Find a subcommand by name
 */
function findSubcommand(program: Command, name: string): Command | undefined {
  return program.commands.find((cmd) => cmd.name() === name);
}

/**
 * Parse command context from completion environment
 */
function parseCommandContext(env: TabtabEnv): {
  command: string | undefined;
  subcommand: string | undefined;
} {
  const words = env.line.trim().split(/\s+/);
  const args = words.slice(1);

  const command = args[0];
  // For nested commands like "config show", "fulltext attach"
  const subcommand = args.length >= 2 ? args[1] : undefined;

  return { command, subcommand };
}

/** The options of the command being typed, or of its subcommand */
function getCommandOptions(program: Command, args: string[]): CompletionItem[] {
  const command = findSubcommand(program, args[0] ?? "");
  const nested = command && args.length > 2 && findSubcommand(command, args[1] ?? "");
  return command ? extractOptions(nested || command) : [];
}

/**
 * Get completions based on the current completion environment
 */
export function getCompletions(env: TabtabEnv, program: Command): CompletionItem[] {
  const { line, prev, last } = env;
  const words = line.trim().split(/\s+/);

  // Skip the program name
  const args = words.slice(1);

  const subcommands = extractSubcommands(program);
  const globalOptions = extractGlobalOptions(program);

  // No arguments yet - complete subcommands
  if (args.length === 0) {
    return subcommands;
  }

  const firstArg = args[0] ?? "";

  // Check if we're completing an option value
  if (prev?.startsWith("-")) {
    const { command, subcommand } = parseCommandContext(env);
    const optionValues = getOptionValuesForCommand(prev, command, subcommand);
    if (optionValues) {
      return toCompletionItems(optionValues);
    }
  }

  // Check if current word is starting an option
  if (last.startsWith("-")) {
    return [...getCommandOptions(program, args), ...globalOptions];
  }

  // Check for subcommand completion (nested commands like fulltext, completion)
  const parentCmd = findSubcommand(program, firstArg);
  if (parentCmd && parentCmd.commands.length > 0) {
    const nestedSubcommands = extractSubcommands(parentCmd);
    // If we only have the command, complete its subcommands
    if (args.length === 1 || (args.length === 2 && !last.startsWith("-"))) {
      return nestedSubcommands;
    }
  }

  // If we're at the first arg position, complete subcommands
  if (args.length === 1) {
    return subcommands.filter((cmd) => cmd.name.startsWith(last));
  }

  // Default: return subcommands
  return subcommands;
}

/**
 * Check if the current context requires ID completion
 */
export function needsIdCompletion(env: TabtabEnv): {
  needs: boolean;
  command?: string | undefined;
  subcommand?: string | undefined;
} {
  const { line, prev } = env;
  const words = line.trim().split(/\s+/);
  const args = words.slice(1);

  if (args.length === 0) {
    return { needs: false };
  }

  const command = args[0] ?? "";

  // Don't complete IDs if we're completing an option value
  if (prev?.startsWith("-")) {
    return { needs: false };
  }

  // Check for fulltext subcommands
  if (command === "fulltext" && args.length >= 2) {
    const subcommand = args[1] ?? "";
    if (ID_COMPLETION_FULLTEXT_SUBCOMMANDS.has(subcommand)) {
      return { needs: true, command, subcommand };
    }
    return { needs: false };
  }

  // Check for attach subcommands
  if (command === "attach" && args.length >= 2) {
    const subcommand = args[1] ?? "";
    if (ID_COMPLETION_ATTACH_SUBCOMMANDS.has(subcommand)) {
      return { needs: true, command, subcommand };
    }
    return { needs: false };
  }

  // Check for ID-completing commands
  if (ID_COMPLETION_COMMANDS.has(command)) {
    return { needs: true, command };
  }

  return { needs: false };
}

// Config subcommands that need key completion
const CONFIG_KEY_SUBCOMMANDS = new Set(["get", "set", "unset"]);

/**
 * Check if the current context requires config key completion
 */
export function needsConfigKeyCompletion(env: TabtabEnv): boolean {
  const { line, prev } = env;
  const words = line.trim().split(/\s+/);
  const args = words.slice(1);

  if (args.length < 2) {
    return false;
  }

  const command = args[0] ?? "";
  const subcommand = args[1] ?? "";

  // Don't complete keys if we're completing an option value
  if (prev?.startsWith("-")) {
    return false;
  }

  // Check for config subcommands that need key completion
  if (command === "config" && CONFIG_KEY_SUBCOMMANDS.has(subcommand)) {
    // For "set", we need key completion only for the first argument after subcommand
    // "config set <key> <value>" - complete key at position 2
    if (subcommand === "set" && args.length > 3) {
      return false; // Already have key, now completing value
    }
    return true;
  }

  return false;
}

/**
 * Get config key completions
 */
export function getConfigKeyCompletions(prefix: string): CompletionItem[] {
  const keys = getAllConfigKeys();
  return keys
    .filter((key) => key.toLowerCase().startsWith(prefix.toLowerCase()))
    .map((key) => ({ name: key }));
}

/** Maximum number of ID completion candidates */
export const MAX_ID_COMPLETIONS = 100;

/**
 * Get a library instance for completion context.
 * Silently returns undefined on any error.
 */
export async function getLibraryForCompletion(): Promise<LibraryAccess | undefined> {
  try {
    return await Library.load(loadConfig().library);
  } catch {
    // Silently fail - completion should not break user workflow
    return undefined;
  }
}

/**
 * Truncate title for completion description.
 * Zsh/Fish show descriptions alongside completions.
 */
function truncateTitle(title: string | undefined, maxLength = 40): string {
  if (!title) return "";
  if (title.length <= maxLength) return title;
  return `${title.slice(0, maxLength - 3)}...`;
}

/**
 * Get ID completions from the library.
 *
 * @param library - Library to get IDs from
 * @param prefix - Prefix to filter IDs by
 * @returns Array of completion items with ID and title description
 */
export async function getIdCompletions(
  library: LibraryAccess,
  prefix: string
): Promise<CompletionItem[]> {
  try {
    const items = await library.getAll();

    const completions: CompletionItem[] = [];

    for (const item of items) {
      const id = item.id;
      if (!id) continue;

      // Filter by prefix if provided
      if (prefix && !id.toLowerCase().startsWith(prefix.toLowerCase())) {
        continue;
      }

      completions.push({
        name: id,
        description: truncateTitle(item.title),
      });

      // Limit number of completions for performance
      if (completions.length >= MAX_ID_COMPLETIONS) {
        break;
      }
    }

    return completions;
  } catch {
    // Silently fail - return empty completions
    return [];
  }
}

/** The shell configuration files that tabtab offers */
const SHELL_LOCATIONS = {
  bash: "~/.bashrc",
  zsh: "~/.zshrc",
  fish: "~/.config/fish/config.fish",
} as const;
type Shell = keyof typeof SHELL_LOCATIONS;
const SHELLS = Object.keys(SHELL_LOCATIONS) as Shell[];

/** Ask again until the answer is known. Undefined when the user cancels (Ctrl+D). */
async function askUntil<T>(
  prompt: string,
  parse: (answer: string) => T | undefined,
  retry: string
): Promise<T | undefined> {
  for (;;) {
    const answer = await readAnswer(prompt);
    if (answer === undefined) return undefined;
    const parsed = parse(answer.trim());
    if (parsed !== undefined) return parsed;
    process.stderr.write(`${retry}\n`);
  }
}

/** The shell, by number or name; the default is that of $SHELL */
async function askShell(): Promise<Shell | undefined> {
  const fromEnv = basename(process.env.SHELL ?? "") as Shell;
  const defaultShell = SHELLS.includes(fromEnv) ? fromEnv : "bash";
  process.stderr.write("Which shell do you use?\n");
  SHELLS.forEach((shell, i) => {
    const marker = shell === defaultShell ? " (default)" : "";
    process.stderr.write(`  ${i + 1}) ${shell}${marker}\n`);
  });
  return askUntil<Shell>(
    "Enter number: ",
    (answer) => {
      if (answer === "") return defaultShell;
      const byNumber = SHELLS[Number(answer) - 1];
      if (/^\d+$/.test(answer) && byNumber) return byNumber;
      return SHELLS.find((shell) => shell === answer.toLowerCase());
    },
    `Enter a number from 1 to ${SHELLS.length}, or Ctrl+D to cancel.`
  );
}

/** The shell, and the file to add completion to: that of the shell, or another one */
async function askLocation(): Promise<{ shell: Shell; location: string } | undefined> {
  const shell = await askShell();
  if (!shell) return undefined;
  const location = SHELL_LOCATIONS[shell];
  const accepted = await askUntil<boolean>(
    `Add completion to ${location}? (Y/n) `,
    (answer) => {
      const normalized = answer.toLowerCase();
      if (["", "y", "yes"].includes(normalized)) return true;
      if (["n", "no"].includes(normalized)) return false;
      return undefined;
    },
    "Answer y or n, or Ctrl+D to cancel."
  );
  if (accepted !== false) return accepted ? { shell, location } : undefined;
  const other = await askUntil<string>(
    "Which file then? (absolute path, empty to cancel) ",
    (answer) => (answer === "" || isAbsolute(expandTilde(answer)) ? answer : undefined),
    "The path must be absolute."
  );
  return other ? { shell, location: other } : undefined;
}

/** The shell that $SHELL names, such as "bash"; empty if it is not set */
function shellOfEnv(): string {
  return basename(process.env.SHELL ?? "");
}

/**
 * Run tabtab's installer for this shell. It picks the script and its file name by $SHELL, not by
 * the shell asked for (#178), so $SHELL names this shell while it runs.
 */
async function withShell<T>(shell: Shell, run: () => Promise<T>): Promise<T> {
  const original = process.env.SHELL;
  process.env.SHELL = shell;
  try {
    return await run();
  } finally {
    if (original === undefined) Reflect.deleteProperty(process.env, "SHELL");
    else process.env.SHELL = original;
  }
}

/** The completion scripts of ref that tabtab wrote, by shell */
function installedShells(): Shell[] {
  const directory = join(homedir(), ".config", "tabtab");
  return SHELLS.filter((shell) => existsSync(join(directory, `ref.${shell}`)));
}

/**
 * Install shell completion for the CLI.
 *
 * It asks which shell to install for, so it needs a terminal. It does not use tabtab's own prompt:
 * at the end of input (Ctrl+D, or a stdin that is not a terminal) that one never ends, and loops in
 * the Bun binary (#158).
 */
export async function installCompletion(commandName = "completion install"): Promise<void> {
  if (!process.stdin.isTTY) {
    process.stderr.write(
      `Error: ref ${commandName} needs a terminal, to ask which shell you use. Run it in a terminal.\n`
    );
    setExitCode(ExitCode.ERROR);
    return;
  }
  const answer = await askLocation();
  if (!answer) {
    process.stderr.write("Cancelled.\n");
    setExitCode(ExitCode.CANCELLED);
    return;
  }
  const { shell, location } = answer;
  const shellOfEnvironment = shellOfEnv();
  if (shellOfEnvironment !== "" && shellOfEnvironment !== shell) {
    process.stderr.write(
      `Installing completion for ${shell}, while $SHELL is ${shellOfEnvironment}.\n`
    );
  }
  const installer = await import("tabtab/lib/installer.js");
  await withShell(shell, () => installer.install({ name: "ref", completer: "ref", location }));
}

/**
 * Uninstall shell completion: for every shell that has it, not only that of $SHELL (#178).
 *
 * tabtab removes the line that loads it from the default file of each shell (~/.bashrc, ...); a
 * line added to another file stays, and then loads nothing.
 */
export async function uninstallCompletion(): Promise<void> {
  const shells = installedShells();
  if (shells.length === 0) {
    process.stderr.write("Shell completion for ref is not installed.\n");
    return;
  }
  const installer = await import("tabtab/lib/installer.js");
  for (const shell of shells) {
    try {
      await withShell(shell, () => namingShell(shell, () => installer.uninstall({ name: "ref" })));
    } catch (error) {
      process.stderr.write(
        `Error: could not uninstall completion for ${shell}: ${describeFileError(error)}\n`
      );
      setExitCode(ExitCode.ERROR);
    }
  }
}

/**
 * Run tabtab's uninstall with its closing line naming the shell: for several shells it printed
 * "=> Uninstalled completion for ref package" once for each, without saying which.
 */
async function namingShell<T>(shell: Shell, run: () => Promise<T>): Promise<T> {
  const log = console.log;
  console.log = (...args: unknown[]) => {
    const line = format(...args);
    log(
      /^=> Uninstalled completion for /.test(line)
        ? `=> Uninstalled completion for ref in ${shell}`
        : line
    );
  };
  try {
    return await run();
  } finally {
    console.log = log;
  }
}

/** Problems of the file system in words: Node's messages name the system call and the code */
const FILE_PROBLEMS: Record<string, string> = {
  ENOENT: "does not exist",
  ENOTDIR: "is inside something that is not a folder",
  EISDIR: "is a folder, not a file",
  EACCES: "cannot be changed: permission denied",
  EPERM: "cannot be changed: permission denied",
  EROFS: "is on a read-only drive",
};

function describeFileError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { code, path } = error as NodeJS.ErrnoException;
  if (code === undefined) return error.message;
  const problem = FILE_PROBLEMS[code] ?? `could not be used (system error ${code})`;
  return path ? `${path} ${problem}` : `a file ${problem}`;
}

/**
 * Handle completion request
 * Called when COMP_LINE environment variable is set
 */
export async function handleCompletion(program: Command): Promise<void> {
  const tabtab = await import("tabtab");
  const env = tabtab.parseEnv(process.env);

  if (!env.complete) {
    return;
  }

  // If typing an option (starts with -), use static completions
  if (env.last.startsWith("-")) {
    const completions = getCompletions(env, program);
    tabtab.log(completions);
    return;
  }

  // Check if we need config key completion
  if (needsConfigKeyCompletion(env)) {
    const keyCompletions = getConfigKeyCompletions(env.last);
    tabtab.log(keyCompletions);
    return;
  }

  // Check if we need ID completion
  const idContext = needsIdCompletion(env);
  if (idContext.needs) {
    const library = await getLibraryForCompletion();
    if (library) {
      const idCompletions = await getIdCompletions(library, env.last);
      tabtab.log(idCompletions);
      return;
    }
  }

  // Get static completions
  const completions = getCompletions(env, program);
  tabtab.log(completions);
}

/**
 * Register the completion command with Commander
 */
export function registerCompletionCommand(program: Command): void {
  program
    .command("completion")
    .description("Install or uninstall shell completion")
    .argument("[action]", "Action to perform (install or uninstall)", "install")
    .action(async (action: string, _options: unknown, command: Command) => {
      if (action === "install") {
        // `ref completion` installs too
        await installCompletion(command.args.length > 0 ? "completion install" : "completion");
      } else if (action === "uninstall") {
        await uninstallCompletion();
      } else {
        console.error(`Unknown action: ${action}`);
        console.error("Usage: ref completion [install|uninstall]");
        setExitCode(ExitCode.ERROR);
      }
    });
}

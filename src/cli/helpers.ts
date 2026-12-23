/**
 * CLI Helper Functions
 */

import { readFileSync } from "node:fs";
import { stdin, stdout } from "node:process";
import * as readline from "node:readline";
import { expandTilde, loadConfig } from "../config/loader.js";
import type { BackupConfig, Config } from "../config/schema.js";
import { AmbiguousReferenceError } from "../core/ambiguous-reference-error.js";
import { hasPendingFileOperation } from "../features/attachments/file-steps.js";
import { InputParseError } from "../utils/errors.js";

/**
 * Output format type
 */
export type OutputFormat = "pretty" | "json" | "ids-only" | "uuid" | "bibtex";

/**
 * CLI options interface
 */
export interface CliOptions {
  library?: string;
  logLevel?: "silent" | "info" | "debug";
  config?: string;
  quiet?: boolean;
  verbose?: boolean;
  backup?: boolean;
  backupDir?: string;
  json?: boolean;
  idsOnly?: boolean;
  uuid?: boolean;
  bibtex?: boolean;
  attachmentsDir?: string;
  clipboard?: boolean;
}

/**
 * Read JSON input from file or stdin
 * @param file - File path (optional, defaults to stdin)
 * @returns JSON string
 */
export async function readJsonInput(file?: string): Promise<string> {
  if (file) {
    // Read from file
    try {
      return readFileSync(file, "utf-8");
    } catch (error) {
      throw new Error(
        `I/O error: Cannot read file ${file}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  return (await readStdinBuffer()).toString("utf-8");
}

/**
 * Parse JSON input
 * @param input - JSON string
 * @returns Parsed JSON object or array
 */
export function parseJsonInput(input: string): unknown {
  if (!input || input.trim() === "") {
    throw new InputParseError("Parse error: Empty input");
  }

  try {
    // A byte order mark, as some editors on Windows write: add ignores it too
    return JSON.parse(input.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new InputParseError(
      `Parse error: Invalid JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * Get the backup settings given with --no-backup and --backup-dir
 */
export function getBackupOverrides(
  options: Pick<CliOptions, "backup" | "backupDir">
): Partial<BackupConfig> {
  return {
    // Commander sets `backup: true` when --no-backup is absent
    ...(options.backup !== undefined && { enabled: options.backup }),
    // The shell does not expand ~ in `--backup-dir=~/x`
    ...(options.backupDir && { directory: expandTilde(options.backupDir) }),
    overriddenByCli: options.backup === false || Boolean(options.backupDir),
  };
}

/**
 * Load config with CLI argument overrides
 * @param options - CLI options
 * @returns Config with overrides applied
 */
export async function loadConfigWithOverrides(options: CliOptions): Promise<Config> {
  // Load base config, passing --config path if specified
  const config = await loadConfig({
    ...(options.config && { configPath: options.config }),
  });

  // Apply CLI overrides
  const overrides: Partial<Config> = {};

  // Library path
  if (options.library) {
    overrides.library = options.library;
  }

  // Log level
  if (options.quiet) {
    overrides.logLevel = "silent";
  } else if (options.verbose) {
    overrides.logLevel = "debug";
  } else if (options.logLevel) {
    overrides.logLevel = options.logLevel;
  }

  // Backup settings
  overrides.backup = { ...config.backup, ...getBackupOverrides(options) };

  // Attachments directory
  if (options.attachmentsDir) {
    overrides.attachments = {
      ...config.attachments,
      directory: options.attachmentsDir,
    };
  }

  return { ...config, ...overrides };
}

/**
 * Get output format from options
 * @param options - CLI options
 * @returns Output format
 * @throws Error if multiple formats specified
 */
export function getOutputFormat(options: CliOptions): OutputFormat {
  const formats: OutputFormat[] = [];

  if (options.json) formats.push("json");
  if (options.idsOnly) formats.push("ids-only");
  if (options.uuid) formats.push("uuid");
  if (options.bibtex) formats.push("bibtex");

  if (formats.length > 1) {
    throw new Error(
      "Multiple output formats specified. Only one of --json, --ids-only, --uuid, --bibtex can be used."
    );
  }

  return formats[0] || "pretty";
}

/**
 * Check if running in TTY
 * @returns True if stdin and stdout are TTY, or if REF_SKIP_TTY_CHECK is set
 *
 * @remarks
 * Set REF_SKIP_TTY_CHECK=1 environment variable to skip TTY check (for testing only)
 */
export function isTTY(): boolean {
  if (process.env.REF_SKIP_TTY_CHECK === "1") {
    return true;
  }
  return Boolean(stdin.isTTY && stdout.isTTY);
}

/**
 * Read identifiers from stdin (for non-TTY/pipeline mode).
 * Reads all lines, splits by whitespace/newlines, filters empty.
 * Returns empty array if stdin has no content.
 */
export async function readIdentifiersFromStdin(): Promise<string[]> {
  const content = await readStdinContent();
  if (!content) {
    return [];
  }
  return content.split(/[\s\n]+/).filter((id) => id.length > 0);
}

/**
 * Read a single identifier from stdin (for non-TTY/pipeline mode).
 * Returns the first non-empty line, or undefined if stdin is empty.
 */
export async function readIdentifierFromStdin(): Promise<string | undefined> {
  const content = await readStdinContent();
  const firstLine = content.split("\n")[0]?.trim();
  return firstLine || undefined;
}

/**
 * Keep the event loop alive while stdin is read. A file given as stdin (with REF_SKIP_TTY_CHECK=1,
 * which pretends to have a terminal) is a stream without ref(), that keeps the loop alive anyway.
 */
function refStdin(): void {
  const input: { ref?: () => unknown } = process.stdin;
  if (typeof input.ref === "function") input.ref();
}

/**
 * Ask a question on stderr and read one line of the answer from the terminal.
 * Callers check first that there is a terminal (isTTY).
 * @param signal - Ends the question without an answer, as for a SIGINT that is no key
 * @returns The answer, or undefined when no answer will come: Ctrl+D, Ctrl+C, or a stdin that has
 *   ended (Ctrl+D at an earlier prompt, or a file given as stdin)
 */
export async function readAnswer(
  prompt: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (process.stdin.readableEnded) {
    return undefined;
  }

  // Ensure stdin is in normal mode (Ink may leave it in raw mode)
  if (process.stdin.isTTY && process.stdin.isRaw) {
    process.stdin.setRawMode(false);
  }

  // Resume stdin and ref it to keep the event loop alive
  // Ink may have unref'd stdin, causing Node.js to exit prematurely
  process.stdin.resume();
  refStdin();

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });

  const close = () => rl.close();
  signal?.addEventListener("abort", close, { once: true });

  return new Promise<string | undefined>((resolve) => {
    let resolved = false;

    rl.question(prompt, (answer) => {
      if (!resolved) {
        resolved = true;
        rl.close();
        resolve(answer);
      }
    });

    // Handle Ctrl+C, Ctrl+D or unexpected close
    rl.on("close", () => {
      signal?.removeEventListener("abort", close);
      if (!resolved) {
        resolved = true;
        resolve(undefined);
      }
    });
  });
}

/**
 * Read confirmation from user (y/N)
 * @param prompt - Confirmation prompt message
 * @returns True if user confirmed (y/yes), false otherwise
 */
export async function readConfirmation(prompt: string): Promise<boolean> {
  // If not TTY, auto-confirm
  if (!isTTY()) {
    return true;
  }
  const answer = await readAnswer(`${prompt} (y/N) `);
  const normalized = answer?.trim().toLowerCase();
  return normalized === "y" || normalized === "yes";
}

/**
 * A prompt ended without an answer (Ctrl+D, Ctrl+C, or a stdin that has ended). The command stops,
 * prints `Cancelled.` and exits with `ExitCode.CANCELLED`.
 */
export class PromptCancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "PromptCancelledError";
  }
}

/**
 * Like readConfirmation, for a command that stops when the user cancels.
 * @throws PromptCancelledError if no answer comes
 */
export async function askConfirmation(prompt: string, signal?: AbortSignal): Promise<boolean> {
  if (!isTTY()) {
    return true;
  }
  const answer = await readAnswer(`${prompt} (y/N) `, signal);
  if (answer === undefined) throw new PromptCancelledError();
  const normalized = answer.trim().toLowerCase();
  return normalized === "y" || normalized === "yes";
}

/**
 * Choice option for readChoice prompt
 */
export interface Choice {
  label: string;
  value: string;
}

/**
 * Display a numbered choice prompt and return the selected value.
 * Output is written to stderr (keeping stdout clean for piping).
 * In non-TTY mode, returns the default choice value immediately.
 *
 * @param prompt - Question text displayed before the choices
 * @param choices - Available options to choose from
 * @param defaultIndex - Index of the default choice (used on empty input or non-TTY)
 * @returns The selected choice's value
 */
export async function readChoice(
  prompt: string,
  choices: Choice[],
  defaultIndex?: number
): Promise<string> {
  return chooseOne(prompt, choices, defaultIndex, false);
}

/**
 * Like readChoice, for a command that stops when the user cancels.
 * @throws PromptCancelledError if no answer comes
 */
export async function askChoice(
  prompt: string,
  choices: Choice[],
  defaultIndex?: number
): Promise<string> {
  return chooseOne(prompt, choices, defaultIndex, true);
}

/** readChoice and askChoice: without an answer, the default, or PromptCancelledError */
async function chooseOne(
  prompt: string,
  choices: Choice[],
  defaultIndex: number | undefined,
  cancels: boolean
): Promise<string> {
  if (choices.length === 0) {
    throw new Error("readChoice requires at least one choice");
  }

  const effectiveDefault =
    defaultIndex !== undefined && defaultIndex >= 0 && defaultIndex < choices.length
      ? defaultIndex
      : 0;

  const getDefault = (): string => {
    const choice = choices[effectiveDefault];
    if (!choice) throw new Error("Invalid default index");
    return choice.value;
  };

  const parseAnswer = (answer: string): string => {
    const trimmed = answer.trim();
    if (trimmed === "") return getDefault();
    const num = Number.parseInt(trimmed, 10);
    if (Number.isNaN(num) || num < 1 || num > choices.length) return getDefault();
    const selected = choices[num - 1];
    return selected ? selected.value : getDefault();
  };

  // If not TTY, or if no answer will come (stdin has ended), return default choice
  if (!isTTY()) {
    return getDefault();
  }
  if (process.stdin.readableEnded) {
    if (cancels) throw new PromptCancelledError();
    return getDefault();
  }

  // Display prompt and choices on stderr
  process.stderr.write(`${prompt}\n`);
  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i];
    if (!choice) continue;
    const marker = i === effectiveDefault ? " (default)" : "";
    process.stderr.write(`  ${i + 1}) ${choice.label}${marker}\n`);
  }

  const answer = await readAnswer("Enter number: ");
  if (answer === undefined && cancels) throw new PromptCancelledError();
  return answer === undefined ? getDefault() : parseAnswer(answer);
}

/**
 * Read stdin content and split into inputs.
 * Used for reading identifiers from stdin.
 * @returns Array of input strings (split by whitespace)
 */
export async function readStdinInputs(): Promise<string[]> {
  const content = await readStdinContent();

  if (!content) {
    return [];
  }

  // Split by whitespace (space, tab, newline)
  return content.split(/\s+/).filter((s) => s.length > 0);
}

/**
 * Read raw stdin content without splitting.
 * Used for reading file content (JSON, BibTeX, RIS) from stdin.
 * @returns Raw stdin content as string
 */
export async function readStdinContent(): Promise<string> {
  return (await readStdinBuffer()).toString("utf-8").trim();
}

/**
 * Read raw stdin content as Buffer.
 * Used for reading binary file content (PDF) from stdin.
 * @returns Raw stdin content as Buffer
 */
export async function readStdinBuffer(): Promise<Buffer> {
  return readStream(process.stdin);
}

/**
 * Read a stream to its end with its events. Not with `for await`: in the Bun binary (1.3.10) it
 * gives nothing when stdin is a file (`ref update <id> < file`, #158).
 */
export function readStream(input: NodeJS.ReadableStream): Promise<Buffer> {
  const state = input as { readableEnded?: boolean; destroyed?: boolean };
  if (state.readableEnded || state.destroyed) {
    return Promise.resolve(Buffer.alloc(0));
  }
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const onData = (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    };
    // A stream destroyed without an error closes without end: what was read is all there is
    const onEnd = () => {
      cleanUp();
      resolve(Buffer.concat(chunks));
    };
    const onError = (error: Error) => {
      cleanUp();
      reject(error);
    };
    const cleanUp = () => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("close", onEnd);
      input.off("error", onError);
    };
    input.on("data", onData);
    input.once("end", onEnd);
    input.once("close", onEnd);
    input.once("error", onError);
  });
}

// ============================================================================
// Exit code helpers
// ============================================================================
// These helpers set process.exitCode instead of calling process.exit() directly.
// This allows the event loop to complete naturally, ensuring all output is flushed.
// Usage: setExitCode(1); return;

/**
 * Standard exit codes for CLI commands
 */
export const ExitCode = {
  /** Success */
  SUCCESS: 0,
  /** General error (e.g., not found, validation failed) */
  ERROR: 1,
  /** The user cancelled at a prompt (Ctrl+D, Ctrl+C, or no), or a merge conflict needs a decision */
  CANCELLED: 2,
  /** Internal/unexpected error */
  INTERNAL_ERROR: 4,
  /** Interrupted by SIGINT */
  SIGINT: 130,
  /** Ended by SIGTERM */
  SIGTERM: 143,
} as const;

/**
 * Set the process exit code without immediately exiting.
 * The process will exit with this code when the event loop completes.
 *
 * After an interruption, the code that tells about it stays, unless the command succeeded anyway.
 * @param code - Exit code (0 = success, non-zero = error)
 */
export function setExitCode(code: number): void {
  const { SUCCESS, SIGINT, SIGTERM } = ExitCode;
  if (code !== SUCCESS && (process.exitCode === SIGINT || process.exitCode === SIGTERM)) return;
  process.exitCode = code;
}

/**
 * Set the exit code of a command that goes on working after its change is saved, such as deleting
 * files. An interruption stops that work, so the code that tells about it stays, even on success.
 */
export function setExitCodeAfterSave(code: number): void {
  const { SIGINT, SIGTERM } = ExitCode;
  if (process.exitCode === SIGINT || process.exitCode === SIGTERM) return;
  process.exitCode = code;
}

/**
 * End the process if an attachment folder did not answer in time (ADR-018, section 4). The command
 * has reported the result as unknown, but the operation that hangs would keep the process alive
 * until the drive answers. Call when the command is done.
 */
export function endIfFilesDoNotAnswer(): void {
  if (!hasPendingFileOperation()) return;
  const code = Number(process.exitCode ?? ExitCode.ERROR);
  process.exit(code === ExitCode.SUCCESS ? ExitCode.ERROR : code);
}

/**
 * The exit code for an error that a command does not handle itself: 1 for what the user can
 * correct, such as an identifier that several references have, 4 for anything else.
 */
export function exitCodeOf(error: unknown): number {
  return error instanceof AmbiguousReferenceError ? ExitCode.ERROR : ExitCode.INTERNAL_ERROR;
}

/**
 * Write error message to stderr and set exit code.
 * @param message - Error message to display
 * @param code - Exit code (defaults to 1)
 */
export function exitWithError(message: string, code: number = ExitCode.ERROR): void {
  process.stderr.write(`Error: ${message}\n`);
  setExitCode(code);
}

/**
 * Write message to stderr and set exit code.
 * @param message - Message to display
 * @param code - Exit code
 */
export function exitWithMessage(message: string, code: number): void {
  process.stderr.write(`${message}\n`);
  setExitCode(code);
}

/**
 * Resolve whether clipboard auto-copy is enabled.
 *
 * Priority (highest to lowest):
 * 1. CLI flag (--clipboard / --no-clipboard)
 * 2. Environment variable REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY
 * 3. Config cli.tui.clipboardAutoCopy (only when isTui=true)
 * 4. Default: false
 */
export function resolveClipboardEnabled(
  options: CliOptions,
  config: Config,
  isTui: boolean
): boolean {
  if (options.clipboard !== undefined) {
    return options.clipboard;
  }
  const envVal = process.env.REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY;
  if (envVal !== undefined) {
    return envVal === "1" || envVal === "true";
  }
  if (isTui) {
    return config.cli.tui.clipboardAutoCopy;
  }
  return false;
}

/**
 * Write output to stdout with optional clipboard copy.
 * @param output - Output text
 * @param clipboardEnabled - Whether to copy to clipboard
 * @param quiet - Whether to suppress stderr notifications
 */
export async function writeOutputWithClipboard(
  output: string,
  clipboardEnabled: boolean,
  quiet: boolean
): Promise<void> {
  process.stdout.write(`${output}\n`);

  if (clipboardEnabled) {
    const { copyToClipboard } = await import("../utils/clipboard.js");
    const result = await copyToClipboard(output);
    if (!quiet) {
      if (result.success) {
        process.stderr.write("Copied to clipboard\n");
      } else {
        process.stderr.write(`Warning: Failed to copy to clipboard: ${result.error}\n`);
      }
    }
  }
}

/**
 * Write output to stdout and set success exit code.
 * @param output - Output to display
 */
export function exitWithOutput(output: string): void {
  process.stdout.write(`${output}\n`);
  setExitCode(ExitCode.SUCCESS);
}

/** In `attach add` and `fulltext attach`: a file of the name is in the folder but not recorded, for example one put there by hand. */
export function describeUnrecordedFile(filename: string | undefined, identifier: string): string {
  return `${filename} is in the folder but not recorded: \`ref attach sync ${identifier}\` records it; --force replaces it.`;
}

/** The identifier as an argument of a command, such as `ref attach sync`. */
export function asArgument(identifier: string, isUuid?: boolean): string {
  return isUuid ? `${identifier} --uuid` : identifier;
}

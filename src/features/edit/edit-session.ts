import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Edit session manager for handling temporary file creation,
 * editor invocation, and cleanup.
 */
export type EditFormat = "yaml" | "json";

export interface EditSessionOptions {
  format: EditFormat;
  editor: string;
}

/** How long a text that `ref edit` kept stays, counted from its last change */
export const KEEP_EDIT_TEXT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const EDIT_TEXT_NAME = /^ref-edit-.*\.(yaml|json)$/;

/**
 * The folder of the texts to edit, and of those kept because they were not saved: one for each
 * account, as accounts can share the temp directory. Windows gives each account a temp directory
 * of its own, and has no user ids.
 */
export function getEditTextDirectory(): string {
  const account = process.getuid ? `reference-manager-${process.getuid()}` : "reference-manager";
  return path.join(os.tmpdir(), account, "edit");
}

/** A folder of this account that no other can write to, and not a link */
function isPrivateDirectory(directory: string, uid: number): boolean {
  const stats = fs.lstatSync(directory);
  return stats.isDirectory() && stats.uid === uid && (stats.mode & 0o022) === 0;
}

/**
 * Creates the folder of the texts and its parent for this account only (0700), or checks those
 * that are there. Returns the folder.
 */
export function prepareEditTextDirectory(directory = getEditTextDirectory()): string {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const uid = process.getuid?.();
  if (uid === undefined) return directory; // Windows: no file modes, see getEditTextDirectory
  for (const folder of [path.dirname(directory), directory]) {
    if (!isPrivateDirectory(folder, uid)) {
      const rule = "it must be a folder of your own that no one else can write to";
      throw new Error(
        `Cannot keep the text to edit in ${folder}: ${rule}. Remove it, or set TMPDIR to another folder.`
      );
    }
  }
  return directory;
}

/**
 * Deletes the texts last changed more than KEEP_EDIT_TEXT_DAYS ago, before `ref edit` makes a new
 * one. A text that cannot be deleted (open in an editor on Windows) is tried again next time.
 * Returns the paths of those deleted.
 */
export function removeOldEditTexts(directory: string, now = Date.now()): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names.filter((name) => EDIT_TEXT_NAME.test(name))) {
    const filePath = path.join(directory, name);
    try {
      const stats = fs.statSync(filePath);
      if (!stats.isFile() || now - stats.mtimeMs <= KEEP_EDIT_TEXT_DAYS * DAY_MS) continue;
      fs.unlinkSync(filePath);
      removed.push(filePath);
    } catch {
      // Deleted meanwhile, or in use
    }
  }
  return removed;
}

/**
 * Creates a temporary file for editing.
 */
export function createTempFile(
  content: string,
  format: EditFormat,
  directory = prepareEditTextDirectory()
): string {
  const extension = format === "yaml" ? ".yaml" : ".json";
  // The random part keeps edits started in the same millisecond apart; "wx" never takes a file
  // that exists, which another edit may still be using
  for (;;) {
    const fileName = `ref-edit-${Date.now()}-${randomBytes(4).toString("hex")}${extension}`;
    const filePath = path.join(directory, fileName);
    try {
      fs.writeFileSync(filePath, content, { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return filePath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/**
 * Opens the editor and waits for it to exit.
 */
export function openEditor(editor: string, filePath: string): number {
  // Use shell: true with command string to avoid DEP0190 warning
  // The filePath is quoted to handle paths with spaces
  const command = `${editor} "${filePath}"`;
  const result = spawnSync(command, {
    stdio: "inherit",
    shell: true,
  });

  return result.status ?? 1;
}

/**
 * Reads content from the temporary file.
 */
export function readTempFile(filePath: string): string {
  return fs.readFileSync(filePath, "utf-8");
}

/**
 * Writes content to an existing temporary file.
 */
export function writeTempFile(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, "utf-8");
}

/**
 * Deletes the temporary file.
 */
export function deleteTempFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Ignore if file doesn't exist
  }
}

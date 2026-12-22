/**
 * Helpers for the files in the folder of a reference (ADR-018, section 4).
 *
 * Copying and checking happen without the lock of the library. Under it there are only renames in
 * the folder, limited to 5 s together, so that a drive that does not answer cannot block all writing.
 * Files that are being added get a temporary name, files that are being deleted are set aside under
 * another one; `attach sync` ignores both, and deletes those older than a day.
 */

import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

/** Longest time of the steps on files under the lock of one write */
export const FILE_STEPS_TIMEOUT_MS = 5000;

/** Left by a process that was killed */
const STALE_WORKING_FILE_MS = 24 * 60 * 60 * 1000;
/** How often a copy creates the folder again */
const MAX_FOLDER_CREATIONS = 3;

const PREFIX = ".refmgr-";
const WORKING_NAME = /^\.refmgr-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(tmp|deleted)$/;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** A name for a file that is being added. */
export function temporaryName(): string {
  return `${PREFIX}${randomUUID()}.tmp`;
}

/** A name for a file that is being deleted. */
export function asideName(): string {
  return `${PREFIX}${randomUUID()}.deleted`;
}

/** Whether the name is one of `temporaryName()` or `asideName()`. */
export function isWorkingName(name: string): boolean {
  return WORKING_NAME.test(name);
}

/**
 * Delete temporary and set-aside files older than a day. A copy can keep the date of its source, so
 * the last change of the entry counts too. Problems are ignored: the files only take space.
 */
export async function deleteStaleWorkingFiles(folder: string, now = Date.now()): Promise<void> {
  let names: string[];
  try {
    names = (await readdir(folder)).filter(isWorkingName);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const stats = await lstat(join(folder, name));
      const latest = Math.max(stats.mtimeMs, stats.ctimeMs, stats.birthtimeMs);
      if (now - latest > STALE_WORKING_FILE_MS) await unlink(join(folder, name));
    } catch {
      // Deleted by another process, or it cannot be deleted
    }
  }
}

/**
 * A folder did not answer in time. The step goes on in the background, so its result is unknown,
 * and the command must touch no more files.
 */
export class FilesNotAnsweringError extends Error {
  constructor(folder: string, timeoutMs: number) {
    super(
      `The folder ${folder} did not answer within ${timeoutMs / 1000} s. The result is unknown: look into the folder and check the attachments with \`ref attach list\``
    );
    this.name = "FilesNotAnsweringError";
  }
}

/** Steps that did not answer in time and have not ended yet. */
const pending = new Set<Promise<unknown>>();

/**
 * Whether a step on files did not answer in time and still runs. The process cannot interrupt it,
 * and would not end before it does, so the CLI ends the process itself.
 */
export function hasPendingFileOperation(): boolean {
  return pending.size > 0;
}

/**
 * Limits the time of the steps on files under the lock of one write. The time runs from the start of
 * the first step. After it, every step fails without running.
 */
export class TimeLimit {
  private deadline: number | undefined;
  private isOver = false;

  constructor(
    private readonly folder: string,
    private readonly timeoutMs = FILE_STEPS_TIMEOUT_MS
  ) {}

  /** Whether a step did not answer in time. */
  get hasTimedOut(): boolean {
    return this.isOver;
  }

  /** The error of a step that did not answer in time. */
  createError(): FilesNotAnsweringError {
    return new FilesNotAnsweringError(this.folder, this.timeoutMs);
  }

  /** @throws FilesNotAnsweringError when the time is over */
  async run<T>(step: () => Promise<T>): Promise<T> {
    if (this.isOver) throw this.createError();
    this.deadline ??= performance.now() + this.timeoutMs;
    const { deadline } = this;
    const running = step();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          this.isOver = true;
          const settled: Promise<unknown> = running.then(
            () => pending.delete(settled),
            () => pending.delete(settled)
          );
          pending.add(settled);
          reject(this.createError());
        },
        Math.max(0, deadline - performance.now())
      );
    });
    try {
      return await Promise.race([running, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Rename a file to a name that nobody uses. Under the lock, no other `ref` process can take the name
 * in between; another program could, which this cannot prevent.
 * @throws with the code EEXIST if the name is taken
 */
export async function renameIfFree(from: string, to: string): Promise<void> {
  const existing = await lstat(to).catch((error) => {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  });
  if (existing) {
    throw Object.assign(new Error(`EEXIST: file already exists, rename to '${to}'`), {
      code: "EEXIST",
    });
  }
  await rename(from, to);
}

/**
 * What tells a file apart from one put in its place: device, inode, size and modification time.
 * @returns `undefined` if there is no file
 */
export async function fileIdentity(path: string): Promise<string | undefined> {
  try {
    const s = await lstat(path, { bigint: true });
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Whether both paths lead to the same file, as with a name that differs only in case. */
export async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    const [first, second] = await Promise.all([
      stat(a, { bigint: true }),
      stat(b, { bigint: true }),
    ]);
    return first.ino > 0n && first.ino === second.ino && first.dev === second.dev;
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy a file into a folder under a temporary name. If a parallel `remove` deletes the folder, it is
 * created again.
 * @returns The path of the copy
 */
export async function copyIntoFolder(source: string, folder: string): Promise<string> {
  for (let creations = 1; ; creations++) {
    await mkdir(folder, { recursive: true });
    const copy = join(folder, temporaryName());
    try {
      await copyFile(source, copy, constants.COPYFILE_EXCL);
      return copy;
    } catch (error) {
      await unlink(copy).catch(() => {});
      const isFolderGone = codeOf(error) === "ENOENT" && !(await exists(folder));
      if (!isFolderGone || creations >= MAX_FOLDER_CREATIONS) throw error;
    }
  }
}

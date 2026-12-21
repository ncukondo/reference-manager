/** Opens the lock file with the SQLite that is built into Node or Bun. */

export interface LockDatabase {
  exec(sql: string): void;
  close(): void;
}

const SQLITE_BUSY = 5;

/** @throws if there is no built-in SQLite or the file cannot be opened */
export function openLockDatabase(path: string): LockDatabase {
  const database = openDatabase(path);
  try {
    // SQLite's own waiting would block the process
    database.exec("PRAGMA busy_timeout = 0");
    // No journal file, so that a directory that is not writable does not matter
    database.exec("PRAGMA journal_mode = MEMORY");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function openDatabase(path: string): LockDatabase {
  if (process.versions.bun) {
    const { Database } = process.getBuiltinModule("bun:sqlite") as typeof import("bun:sqlite");
    return new Database(path, { create: true, readwrite: true });
  }
  const sqlite = loadNodeSqlite();
  if (!sqlite) {
    throw new Error(
      `Node.js ${process.versions.node} has no node:sqlite module; use 22.13 or later (not 23.0-23.3)`
    );
  }
  return new sqlite.DatabaseSync(path);
}

/** Node prints an ExperimentalWarning when the module is loaded for the first time. */
function loadNodeSqlite(): typeof import("node:sqlite") | undefined {
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (rest[0] === "ExperimentalWarning") return;
    Reflect.apply(emitWarning, process, [warning, ...rest]);
  }) as typeof process.emitWarning;
  try {
    // Synchronous, so nothing else can lose a warning meanwhile
    return process.getBuiltinModule?.("node:sqlite");
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** Whether another connection has the lock. Node reports `errcode`, Bun `errno`. */
function isBusyError(error: unknown): boolean {
  const { errcode, errno } = error as { errcode?: number; errno?: number };
  // The lowest byte is the primary result code
  return ((errcode ?? errno ?? 0) & 0xff) === SQLITE_BUSY;
}

/**
 * Try to take the lock, which closing the database releases.
 * @returns false if another connection has it
 * @throws if locking does not work
 */
export function tryLock(database: LockDatabase): boolean {
  try {
    database.exec("BEGIN IMMEDIATE");
  } catch (error) {
    if (isBusyError(error)) return false;
    throw error;
  }
  // If the file can only be read, SQLite opens it for reading, and the statement above succeeds
  // without excluding anybody. Only a change shows it. It is never committed, so the file stays
  // empty
  database.exec("PRAGMA user_version = 0");
  return true;
}

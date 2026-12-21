import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LibraryLockOptions,
  LibraryLockTimeoutError,
  LibraryLockUnavailableError,
  withLibraryLock,
} from "./library-lock";
import { getLockFileName } from "./lock-place";

const isWindows = process.platform === "win32";
const NEVER = new AbortController().signal;

let directory: string;
let lockDirectory: string;
let lockFile: string;
let holderFile: string;
let library: string;
let releases: (() => Promise<void>)[];

type Options = Partial<LibraryLockOptions>;

/** Hold the lock until `release()` or the end of the test */
function acquire(libraryPath: string, options: Options = {}) {
  return new Promise<{ realPath: string; release: () => Promise<void> }>((resolve, reject) => {
    const finished = withLibraryLock(
      libraryPath,
      { signal: NEVER, ...options },
      (realPath) =>
        new Promise<void>((done) => {
          const release = async () => {
            done();
            await finished;
          };
          releases.push(release);
          resolve({ realPath, release });
        })
    );
    finished.catch(reject);
  });
}

/** Simulated time, and then a few real turns of the event loop */
async function passTime(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  const result = await promise.then(
    () => undefined,
    (error) => error
  );
  expect(result).toBeInstanceOf(Error);
  return result;
}

beforeEach(() => {
  directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "library-lock-")));
  lockDirectory = path.join(directory, "locks");
  library = path.join(directory, "library.json");
  lockFile = path.join(lockDirectory, getLockFileName(library));
  holderFile = lockFile.replace(".sqlite", ".holder.json");
  fs.writeFileSync(library, "[]");
  vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", lockDirectory);
  releases = [];
});

afterEach(async () => {
  const releaseAll = () => Promise.all(releases.map((release) => release()));
  await releaseAll();
  if (vi.isFakeTimers()) {
    // Let a waiting caller get the lock, too: Windows cannot delete a file that it still has open
    await passTime(200);
    await releaseAll();
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("withLibraryLock", () => {
  it("should create the lock directory and leave the lock file empty", async () => {
    await acquire(library);
    expect(fs.statSync(lockFile).size).toBe(0);
    expect(fs.readdirSync(lockDirectory).sort()).toEqual(
      [path.basename(holderFile), path.basename(lockFile)].sort()
    );
    if (!isWindows) expect(fs.statSync(lockDirectory).mode & 0o777).toBe(0o700);
  });

  it("should not print anything", async () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const emitWarning = vi.spyOn(process, "emitWarning");
    await acquire(library);
    expect(write).not.toHaveBeenCalled();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it("should hold the lock during the action and return its result", async () => {
    const result = await withLibraryLock(library, { signal: NEVER }, async (realPath) => {
      await expect(acquire(library, { timeoutMs: 50 })).rejects.toThrow(LibraryLockTimeoutError);
      return realPath;
    });
    expect(result).toBe(library);
    await acquire(library, { timeoutMs: 50 });
  });

  it("should release the lock if the action fails", async () => {
    const action = async () => {
      throw new Error("failed action");
    };
    await expect(withLibraryLock(library, { signal: NEVER }, action)).rejects.toThrow(
      "failed action"
    );
    await acquire(library, { timeoutMs: 50 });
  });

  it("should make a second caller wait until the lock is released", async () => {
    const first = await acquire(library);
    let acquired = false;
    const second = acquire(library).then(() => {
      acquired = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(acquired).toBe(false);
    await first.release();
    await second;
  });

  it("should let others have a turn before the same process takes the lock again", async () => {
    await (await acquire(library)).release();
    const start = performance.now();
    await acquire(library);
    expect(performance.now() - start).toBeGreaterThanOrEqual(20);
  });

  it.skipIf(isWindows)("should use one lock for a library and a symbolic link to it", async () => {
    const link = path.join(directory, "link.json");
    fs.symlinkSync(library, link);
    const lock = await acquire(link);
    expect(lock.realPath).toBe(library);
    await expect(acquire(library, { timeoutMs: 50 })).rejects.toThrow(LibraryLockTimeoutError);
  });

  it("should not block another library", async () => {
    let other = "";
    for (let i = 0; !other || getLockFileName(other) === getLockFileName(library); i++) {
      other = path.join(directory, `other-${i}.json`);
    }
    fs.writeFileSync(other, "[]");
    await acquire(library);
    await acquire(other, { timeoutMs: 50 });
  });

  it("should not touch other files in the lock directory", async () => {
    fs.mkdirSync(lockDirectory);
    const old = path.join(lockDirectory, "old-version.lock");
    fs.writeFileSync(old, "old");
    await (await acquire(library)).release();
    expect(fs.readFileSync(old, "utf-8")).toBe("old");
  });

  it("should fail for a missing library without creating it", async () => {
    fs.rmSync(library);
    await expect(acquire(library)).rejects.toMatchObject({ code: "ENOENT" });
    expect(fs.existsSync(library)).toBe(false);
  });

  // Windows does not delete an open file
  it.skipIf(isWindows)("should use the new lock file if the old one was deleted", async () => {
    const first = await acquire(library);
    const second = acquire(library);
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.unlinkSync(lockFile);
    const third = await acquire(library); // in the new file
    await first.release();
    const stillWaiting = new Promise((resolve) => setTimeout(() => resolve("waiting"), 200));
    // The second caller waited for the deleted file, which excludes nobody any more
    await expect(Promise.race([second, stillWaiting])).resolves.toBe("waiting");
    await third.release();
    await second;
  });
});

describe("waiting for the lock", () => {
  /** Wait for the held lock with simulated time */
  function waitForLock(options: Options = {}) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const messages: string[] = [];
    const state: { error?: Error; acquired?: boolean } = {};
    const onWaiting = (message: string) => messages.push(message);
    acquire(library, { onWaiting, ...options }).then(
      () => {
        state.acquired = true;
      },
      (error) => {
        state.error = error;
      }
    );
    return { messages, state };
  }

  it("should say so after 2 s, name the last known holder, and repeat it", async () => {
    await acquire(library);
    const { messages } = waitForLock();
    await vi.advanceTimersByTimeAsync(1900);
    expect(messages).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(messages).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20000);
    expect(messages).toHaveLength(3);
    expect(messages[2]).toMatch(/22 s/);
  });

  it("should write the message to stderr by default", async () => {
    await acquire(library);
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    acquire(library).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(2100);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatch(/^Waiting .*\n$/);
  });

  it("should pass on an error of onWaiting as it is", async () => {
    await acquire(library);
    const problem = new Error("broken pipe");
    const { state } = waitForLock({
      onWaiting: () => {
        throw problem;
      },
    });
    await vi.advanceTimersByTimeAsync(2100);
    expect(state.error).toBe(problem);
  });

  it("should fail after 30 s with the same holder", async () => {
    await acquire(library);
    const { state } = waitForLock();
    await vi.advanceTimersByTimeAsync(29900);
    expect(state.error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(state.error).toBeInstanceOf(LibraryLockTimeoutError);
    expect(state.error?.message).toContain(lockFile);
  }, 30000);

  it("should not blame another process if this one holds the lock itself", async () => {
    await acquire(library);
    const error = await failure(acquire(library, { timeoutMs: 50 }));
    expect(error.message).toMatch(/this process.*bug/i);
    expect(error.message).not.toMatch(/end it/);
  });

  it("should wait longer than the limit while the lock changes hands", async () => {
    const lock = await acquire(library);
    const { state } = waitForLock({ timeoutMs: 1000 });
    // The same process again and again: only the time it holds the lock at once counts
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(700);
      const holder = JSON.parse(fs.readFileSync(holderFile, "utf-8"));
      fs.writeFileSync(holderFile, JSON.stringify({ ...holder, acquisition: `next ${i}` }));
    }
    await vi.advanceTimersByTimeAsync(700);
    expect(state).toEqual({});
    lock.release();
    await passTime(100);
    expect(state.acquired).toBe(true);
  }, 30000);

  it("should mark every acquisition differently", async () => {
    await (await acquire(library)).release();
    const first = fs.readFileSync(holderFile, "utf-8");
    await acquire(library);
    expect(fs.readFileSync(holderFile, "utf-8")).not.toBe(first);
  });
});

describe("if SQLite reports that the lock file is busy", () => {
  /** Let the first statement that matches fail, as another process can cause it on Windows */
  function stubBusy(isBusy: (statement: string) => boolean): void {
    const original = process.getBuiltinModule;
    const check = (statement: string) => {
      if (!isBusy(statement)) return;
      throw Object.assign(new Error("database is locked"), { errcode: 5 });
    };
    class BusyDatabase extends original("node:sqlite").DatabaseSync {
      constructor(file: string) {
        check("open");
        super(file);
      }
      override exec(statement: string): void {
        check(statement);
        super.exec(statement);
      }
    }
    vi.spyOn(process, "getBuiltinModule").mockImplementation(((id: string) =>
      id === "node:sqlite" ? { DatabaseSync: BusyDatabase } : original(id)) as typeof original);
  }

  it.each(["open", "busy_timeout", "journal_mode", "BEGIN", "user_version"])(
    "should wait and try again at the step %s",
    async (step) => {
      let failures = 0;
      stubBusy((statement) => statement.includes(step) && failures++ < 2);
      await acquire(library);
      expect(failures).toBe(3);
      vi.mocked(process.getBuiltinModule).mockRestore();
      const error = await failure(acquire(library, { timeoutMs: 50 }));
      expect(error).toBeInstanceOf(LibraryLockTimeoutError);
    }
  );

  it("should advise another directory if every lock there is busy", async () => {
    // Some file systems without file locks behave like this
    stubBusy((statement) => statement.includes("BEGIN"));
    const error = await failure(acquire(library, { timeoutMs: 50 }));
    expect(error).toBeInstanceOf(LibraryLockUnavailableError);
    expect(error.message).toMatch(/does not support file locks.*REFERENCE_MANAGER_LOCK_DIR/);
  });
});

describe("interrupting", () => {
  it("should stop waiting and never run the action", async () => {
    const first = await acquire(library);
    const controller = new AbortController();
    const action = vi.fn();
    const waiting = failure(withLibraryLock(library, { signal: controller.signal }, action));
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    expect((await waiting).name).toBe("AbortError");
    await first.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(action).not.toHaveBeenCalled();
    await acquire(library, { timeoutMs: 50 });
  });

  it("should not run the action if it was interrupted before", async () => {
    const action = vi.fn();
    const reason = new Error("stopped by the user");
    const options = { signal: AbortSignal.abort(reason) };
    await expect(withLibraryLock(library, options, action)).rejects.toBe(reason);
    expect(action).not.toHaveBeenCalled();
    expect(fs.existsSync(lockDirectory)).toBe(false);
  });

  it("should not run the action if it is interrupted while the lock is being taken", async () => {
    // Node reports a signal that arrives during synchronous work in the next turn
    const controller = new AbortController();
    const action = vi.fn();
    setImmediate(() => controller.abort());
    const taken = withLibraryLock(library, { signal: controller.signal }, action);
    expect((await failure(taken)).name).toBe("AbortError");
    expect(action).not.toHaveBeenCalled();
    await acquire(library, { timeoutMs: 50 });
  });
});

describe("without a usable lock", () => {
  const expectUnavailable = async (reason: RegExp) => {
    const error = await failure(acquire(library, { timeoutMs: 200 }));
    expect(error).toBeInstanceOf(LibraryLockUnavailableError);
    expect(error.message).toContain("REFERENCE_MANAGER_LOCK_DIR");
    expect(error.message).toMatch(reason);
    return error;
  };
  const isRoot = process.getuid?.() === 0;

  it("should fail if the lock directory cannot be created", async () => {
    vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", path.join(library, "locks"));
    const error = await expectUnavailable(/ENOTDIR|EEXIST|ENOENT/);
    expect(error.message).toContain(path.join(library, "locks"));
  });

  it("should fail if the lock file cannot be opened", async () => {
    fs.mkdirSync(lockFile, { recursive: true });
    const error = await expectUnavailable(/unable to open/);
    expect(error.message).toContain(lockDirectory);
  });

  it("should fail if the lock file is not a database", async () => {
    fs.mkdirSync(lockDirectory);
    fs.writeFileSync(lockFile, "x".repeat(4096));
    await expectUnavailable(/not a database/);
  });

  // SQLite opens such a file for reading without an error, and excludes nobody then
  it.skipIf(isRoot)("should fail if the lock file can only be read", async () => {
    await (await acquire(library)).release();
    fs.chmodSync(lockFile, 0o444);
    try {
      await expectUnavailable(/readonly/);
    } finally {
      fs.chmodSync(lockFile, 0o644);
    }
  });

  it.skipIf(isWindows || isRoot)(
    "should fail if the lock file cannot be created in the directory",
    async () => {
      fs.mkdirSync(lockDirectory, { mode: 0o500 });
      await expectUnavailable(/unable to open/);
    }
  );

  it.skipIf(isWindows || isRoot)(
    "should still exclude others if only the directory is not writable",
    async () => {
      await (await acquire(library)).release();
      fs.chmodSync(lockDirectory, 0o500);
      try {
        const lock = await acquire(library);
        const error = await failure(acquire(library, { timeoutMs: 50 }));
        expect(error).toBeInstanceOf(LibraryLockTimeoutError);
        await lock.release();
      } finally {
        fs.chmodSync(lockDirectory, 0o700);
      }
    }
  );

  it("should fail if the lock directory is unknown", async () => {
    vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", "relative");
    await expectUnavailable(/absolute path/);
  });

  it("should fail if this Node version has no node:sqlite", async () => {
    const original = process.getBuiltinModule;
    vi.spyOn(process, "getBuiltinModule").mockImplementation(((id: string) =>
      id === "node:sqlite" ? undefined : original(id)) as typeof original);
    await expectUnavailable(/node:sqlite.*22\.13/);
  });
});

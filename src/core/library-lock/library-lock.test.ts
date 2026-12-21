import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LibraryLock,
  LibraryLockTimeoutError,
  LibraryLockUnavailableError,
  acquireLibraryLock,
  createLibraryFile,
  withLibraryLock,
} from "./library-lock";
import { getLockFileName } from "./lock-place";

let directory: string;
let lockDirectory: string;
let library: string;
let locks: LibraryLock[];

/** Take a lock that is released after the test */
async function acquire(...args: Parameters<typeof acquireLibraryLock>): Promise<LibraryLock> {
  const lock = await acquireLibraryLock(...args);
  locks.push(lock);
  return lock;
}

beforeEach(() => {
  directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "library-lock-")));
  lockDirectory = path.join(directory, "locks");
  library = path.join(directory, "library.json");
  fs.writeFileSync(library, "[]");
  vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", lockDirectory);
  locks = [];
});

afterEach(async () => {
  for (const lock of locks) lock.release();
  if (vi.isFakeTimers()) {
    // Let a waiting caller get the lock, too: Windows cannot delete a file that it still has open
    await vi.advanceTimersByTimeAsync(100);
    for (const lock of locks) lock.release();
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("acquireLibraryLock", () => {
  it("should create the lock directory and leave the lock file empty", async () => {
    await acquire(library);
    const lockFile = path.join(lockDirectory, getLockFileName(library));
    expect(fs.statSync(lockFile).size).toBe(0);
    if (process.platform !== "win32") {
      expect(fs.statSync(lockDirectory).mode & 0o777).toBe(0o700);
    }
  });

  it("should not print anything", async () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const emitWarning = vi.spyOn(process, "emitWarning");
    await acquire(library);
    expect(write).not.toHaveBeenCalled();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it("should make a second caller wait until the lock is released", async () => {
    const first = await acquire(library);
    let acquired = false;
    const second = acquire(library).then(() => {
      acquired = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(acquired).toBe(false);
    first.release();
    await second;
  });

  it("should allow releasing twice without releasing the next holder's lock", async () => {
    const first = await acquire(library);
    first.release();
    await acquire(library);
    first.release();
    await expect(acquire(library, { timeoutMs: 50 })).rejects.toThrow(LibraryLockTimeoutError);
  });

  it.skipIf(process.platform === "win32")(
    "should use one lock for a library and a symbolic link to it",
    async () => {
      const link = path.join(directory, "link.json");
      fs.symlinkSync(library, link);
      const lock = await acquire(link);
      expect(lock.realPath).toBe(library);
      await expect(acquire(library, { timeoutMs: 50 })).rejects.toThrow(LibraryLockTimeoutError);
    }
  );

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
    (await acquire(library)).release();
    expect(fs.readFileSync(old, "utf-8")).toBe("old");
  });

  it("should fail for a missing library without creating it", async () => {
    fs.rmSync(library);
    await expect(acquire(library)).rejects.toMatchObject({ code: "ENOENT" });
    expect(fs.existsSync(library)).toBe(false);
  });
});

describe("waiting for the lock", () => {
  const holderFile = () =>
    path.join(lockDirectory, getLockFileName(library).replace(".sqlite", ".holder.json"));

  /** Wait for the held lock with simulated time */
  function waitForLock() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const messages: string[] = [];
    const state: { error?: Error; acquired?: boolean } = {};
    acquire(library, { onWaiting: (message) => messages.push(message) }).then(
      () => {
        state.acquired = true;
      },
      (error) => {
        state.error = error;
      }
    );
    return { messages, state };
  }

  it("should say so once after 2 s and name the holder", async () => {
    await acquire(library);
    const { messages } = waitForLock();
    await vi.advanceTimersByTimeAsync(1900);
    expect(messages).toEqual([]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`process ${process.pid}`);
  });

  it("should write the message to stderr by default", async () => {
    await acquire(library);
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const waiting = acquire(library).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(2100);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatch(/^Waiting for .*\n$/);
    await vi.advanceTimersByTimeAsync(30000);
    await waiting;
  });

  it("should fail after 30 s with the same holder and name it", async () => {
    await acquire(library);
    const { state } = waitForLock();
    await vi.advanceTimersByTimeAsync(29900);
    expect(state.error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(state.error).toBeInstanceOf(LibraryLockTimeoutError);
    expect(state.error?.message).toContain(`process ${process.pid}`);
    expect(state.error?.message).toContain(lockDirectory);
  });

  it("should wait longer than 30 s while the holder changes", async () => {
    const lock = await acquire(library);
    const { state } = waitForLock();
    for (let pid = 1; pid <= 4; pid++) {
      await vi.advanceTimersByTimeAsync(20000);
      fs.writeFileSync(holderFile(), JSON.stringify({ pid, startedAt: 1 }));
    }
    await vi.advanceTimersByTimeAsync(20000);
    expect(state).toEqual({});
    lock.release();
    await vi.advanceTimersByTimeAsync(100);
    expect(state.acquired).toBe(true);
  });

  it.each(["", "{", "null", "[]", '{"pid":"x"}'])(
    "should treat the holder file %j as no news",
    async (content) => {
      await acquire(library);
      fs.writeFileSync(holderFile(), content);
      const { state, messages } = waitForLock();
      await vi.advanceTimersByTimeAsync(30100);
      expect(messages[0]).not.toContain("undefined");
      expect(state.error).toBeInstanceOf(LibraryLockTimeoutError);
      // Nobody is known to hold it: perhaps the directory does not support locks at all
      expect(state.error?.message).toContain("REFERENCE_MANAGER_LOCK_DIR");
    }
  );
});

describe("without a usable lock", () => {
  const expectUnavailable = async (reason: RegExp) => {
    const error = await acquire(library).catch((caught) => caught);
    expect(error).toBeInstanceOf(LibraryLockUnavailableError);
    expect(error.message).toContain("REFERENCE_MANAGER_LOCK_DIR");
    expect(error.message).toMatch(reason);
    return error as Error;
  };

  it("should fail if the lock directory cannot be created", async () => {
    vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", path.join(library, "locks"));
    const error = await expectUnavailable(/ENOTDIR|EEXIST|ENOENT/);
    expect(error.message).toContain(path.join(library, "locks"));
  });

  it("should fail if the lock file cannot be opened", async () => {
    fs.mkdirSync(path.join(lockDirectory, getLockFileName(library)), { recursive: true });
    const error = await expectUnavailable(/unable to open/);
    expect(error.message).toContain(lockDirectory);
  });

  it("should fail if the lock file is not a database", async () => {
    fs.mkdirSync(lockDirectory);
    fs.writeFileSync(path.join(lockDirectory, getLockFileName(library)), "x".repeat(4096));
    await expectUnavailable(/not a database/);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "should fail if the lock directory is not writable",
    async () => {
      fs.mkdirSync(lockDirectory, { mode: 0o500 });
      await expectUnavailable(/unable to open/);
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

describe("withLibraryLock", () => {
  it("should hold the lock during the action and return its result", async () => {
    const result = await withLibraryLock(library, async (realPath) => {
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
    await expect(withLibraryLock(library, action)).rejects.toThrow("failed action");
    await acquire(library, { timeoutMs: 50 });
  });
});

describe("createLibraryFile", () => {
  it("should create an empty library, with its directory", () => {
    const file = path.join(directory, "new", "folder", "library.json");
    expect(createLibraryFile(file)).toBe(true);
    expect(fs.readFileSync(file, "utf-8")).toBe("[]");
  });

  it("should leave an existing file alone", () => {
    fs.writeFileSync(library, "content");
    expect(createLibraryFile(library)).toBe(false);
    expect(fs.readFileSync(library, "utf-8")).toBe("content");
  });
});

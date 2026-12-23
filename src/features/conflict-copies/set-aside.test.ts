import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { link as fsLink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import type { ConflictCopy } from "./find";
import {
  ConflictCopyChangedError,
  type SetAsideFileSystem,
  setAsideConflictCopy,
} from "./set-aside";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 22, 9, 36, 12, 345);

describe("setAsideConflictCopy", () => {
  let testDir: string;
  let libraryPath: string;
  let backupDirectory: string;
  let copyPath: string;
  let copy: ConflictCopy;
  const content = '[{"id":"a","type":"book","custom":{"uuid":"uuid-a"}}]\n';

  const setAsideDir = () =>
    join(getLibraryBackupDirectory(libraryPath, backupDirectory), "conflict-copies");
  const options = (now = NOW, fs: Partial<SetAsideFileSystem> = {}) => ({
    libraryPath,
    backupDirectory,
    maxAgeDays: 365,
    now,
    fs,
  });
  const storedFiles = () =>
    existsSync(setAsideDir())
      ? readdirSync(setAsideDir()).filter((name) => name.endsWith(".gz"))
      : [];
  /** Files beside the library other than the library */
  const filesBeside = () => readdirSync(testDir).filter((name) => name.startsWith("library-"));
  const errorWithCode = (code: string) => Object.assign(new Error(code), { code });

  beforeEach(() => {
    testDir = realpathSync.native(mkdtempSync(join(tmpdir(), "set-aside-")));
    libraryPath = join(testDir, "library.json");
    backupDirectory = join(testDir, "backups");
    writeFileSync(libraryPath, "[]\n");
    copyPath = join(testDir, "library-PC.json");
    writeFileSync(copyPath, content);
    const stats = statSync(copyPath);
    copy = {
      name: "library-PC.json",
      path: copyPath,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      hash: computeHash(content),
      verdict: "has-changes",
      ignored: false,
      ignoredByName: false,
    };
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("moves the copy, compressed, into the library's backup directory", async () => {
    const result = await setAsideConflictCopy(copy, options());

    expect(result.path).toBe(join(setAsideDir(), "20261222T093612345Z-library-PC.json.gz"));
    expect(gunzipSync(readFileSync(result.path)).toString("utf-8")).toBe(content);
    expect(existsSync(copyPath)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("makes the file readable by the owner only", async () => {
    const result = await setAsideConflictCopy(copy, options());

    expect(statSync(result.path).mode & 0o777).toBe(0o600);
  });

  it("stores a copy left under its held name by its original name", async () => {
    const heldPath = join(testDir, "library-PC.set-aside-4242-1766395000000.json");
    writeFileSync(heldPath, content);
    const result = await setAsideConflictCopy(
      { ...copy, name: "library-PC.set-aside-4242-1766395000000.json", path: heldPath },
      options()
    );

    expect(result.path).toBe(join(setAsideDir(), "20261222T093612345Z-library-PC.json.gz"));
    expect(existsSync(heldPath)).toBe(false);
  });

  it("keeps a copy that changed since it was listed", async () => {
    writeFileSync(copyPath, `${content} `);

    await expect(setAsideConflictCopy(copy, options())).rejects.toThrow(ConflictCopyChangedError);
    expect(readFileSync(copyPath, "utf-8")).toBe(`${content} `);
    expect(filesBeside()).toEqual(["library-PC.json"]);
    expect(storedFiles()).toEqual([]);
  });

  it("deletes copies set aside longer ago than max_age_days, but keeps the newest 10", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    // 11 old ones: with the new one, the 10 newest are the new one and 9 old ones
    const old = Array.from({ length: 11 }, (_, i) => {
      const day = String(i + 1).padStart(2, "0");
      return `202501${day}T000000000Z-library-old${i}.json.gz`;
    });
    for (const name of [...old, "notes.txt"]) writeFileSync(join(setAsideDir(), name), "x");

    await setAsideConflictCopy(copy, options(NOW));

    const left = readdirSync(setAsideDir());
    expect(left).toContain("20261222T093612345Z-library-PC.json.gz");
    expect(left).toContain("notes.txt");
    expect(left.filter((name) => name.includes("library-old"))).toHaveLength(9);
    // The two oldest go
    expect(left).not.toContain(old[0]);
    expect(left).not.toContain(old[1]);
    expect(NOW - Date.UTC(2025, 0, 11)).toBeGreaterThan(365 * DAY);
  });

  it("keeps the newest 10 when the clock has jumped ahead and all look too old", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    const recent = Array.from(
      { length: 12 },
      (_, i) => `202612${String(i + 1).padStart(2, "0")}T000000000Z-library-${i}.json.gz`
    );
    for (const name of recent) writeFileSync(join(setAsideDir(), name), "x");

    const result = await setAsideConflictCopy(copy, options(Date.UTC(2040, 0, 1)));

    // The copy just set aside and the 9 newest before it
    expect(readdirSync(setAsideDir()).sort()).toEqual(
      [...recent.slice(3), result.path.slice(setAsideDir().length + 1)].sort()
    );
  });

  it("leaves files dated in the future alone and does not count them", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    const future = Array.from(
      { length: 12 },
      (_, i) => `2030010${(i % 9) + 1}T00000000${i % 10}Z-library-future${i}.json.gz`
    );
    for (const name of future) writeFileSync(join(setAsideDir(), name), "x");

    await setAsideConflictCopy(copy, options());

    expect(readdirSync(setAsideDir())).toEqual(expect.arrayContaining(future));
  });

  it("never replaces a stored copy of the same name", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    const taken = join(setAsideDir(), "20261222T093612345Z-library-PC.json.gz");
    writeFileSync(taken, "earlier");

    const result = await setAsideConflictCopy(copy, options());

    expect(result.path).toBe(join(setAsideDir(), "20261222T093612345Z-library-PC.json.2.gz"));
    expect(readFileSync(taken, "utf-8")).toBe("earlier");
    expect(gunzipSync(readFileSync(result.path)).toString("utf-8")).toBe(content);
  });

  it("deletes temporary files left by a process that died", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    const stale = join(setAsideDir(), "20261201T000000000Z-library-X.json.gz.123.tmp");
    const fresh = join(setAsideDir(), "20261222T000000000Z-library-Y.json.gz.456.tmp");
    writeFileSync(stale, "x");
    writeFileSync(fresh, "x");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(stale, old, old);

    await setAsideConflictCopy(copy, options());

    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it("keeps a file that a sync client puts at the copy's name while the copy is set aside", async () => {
    const result = await setAsideConflictCopy(
      copy,
      options(NOW, {
        link: async (from, to) => {
          // While the copy is stored, a new copy arrives under its name
          if (to.endsWith(".gz")) writeFileSync(copyPath, "new copy");
          await fsLink(from, to);
        },
      })
    );

    expect(readFileSync(copyPath, "utf-8")).toBe("new copy");
    expect(gunzipSync(readFileSync(result.path)).toString("utf-8")).toBe(content);
    expect(filesBeside()).toEqual(["library-PC.json"]);
  });

  it("keeps the copy if the stored file does not read back the same", async () => {
    const options_ = options(NOW, {
      readFile: async (path) =>
        path.endsWith(".gz") ? gzipSync("something else") : readFileSync(path),
    });

    await expect(setAsideConflictCopy(copy, options_)).rejects.toThrow("did not read back");
    expect(readFileSync(copyPath, "utf-8")).toBe(content);
    expect(filesBeside()).toEqual(["library-PC.json"]);
    expect(storedFiles()).toEqual([]);
  });

  it("keeps the copy under the name it was held by if a new file took its name", async () => {
    const options_ = options(NOW, {
      link: async (from, to) => {
        if (to.endsWith(".gz")) writeFileSync(copyPath, "new copy");
        await fsLink(from, to);
      },
      readFile: async (path) =>
        path.endsWith(".gz") ? gzipSync("something else") : readFileSync(path),
    });

    const error = await setAsideConflictCopy(copy, options_).catch((caught: Error) => caught);

    expect(String(error)).toMatch(/The copy is kept as library-PC\.set-aside-\d+-\d+\.json/);
    expect(readFileSync(copyPath, "utf-8")).toBe("new copy");
    const held = filesBeside().filter((name) => name.includes(".set-aside-"));
    expect(held).toHaveLength(1);
    expect(readFileSync(join(testDir, held[0] ?? ""), "utf-8")).toBe(content);
    expect(storedFiles()).toEqual([]);
  });

  it("stores the copy by a rename where there are no hard links", async () => {
    const result = await setAsideConflictCopy(
      copy,
      options(NOW, {
        link: async () => {
          throw errorWithCode("EPERM");
        },
      })
    );

    expect(gunzipSync(readFileSync(result.path)).toString("utf-8")).toBe(content);
    expect(filesBeside()).toEqual([]);
  });

  it("leaves the copy under the name it was held by where there are no hard links", async () => {
    const options_ = options(NOW, {
      link: async () => {
        throw errorWithCode("EPERM");
      },
      readFile: async (path) =>
        path.endsWith(".gz") ? gzipSync("something else") : readFileSync(path),
    });

    // A rename back could replace a file that a sync client put at the copy's name meanwhile
    await expect(setAsideConflictCopy(copy, options_)).rejects.toThrow(
      /The copy is kept as library-PC\.set-aside-\d+-\d+\.json beside the library/
    );
    const held = filesBeside();
    expect(held).toEqual([expect.stringMatching(/^library-PC\.set-aside-/)]);
    expect(readFileSync(join(testDir, held[0] ?? ""), "utf-8")).toBe(content);
  });

  it("says so in words when the copy is no longer there", async () => {
    rmSync(copyPath);

    await expect(setAsideConflictCopy(copy, options())).rejects.toThrow(
      "library-PC.json is no longer there"
    );
  });

  it("keeps the stored copy if deleting reports an error but the copy is gone", async () => {
    const result = await setAsideConflictCopy(
      copy,
      options(NOW, {
        rm: async (path) => {
          await rm(path);
          throw errorWithCode("EIO");
        },
      })
    );

    expect(gunzipSync(readFileSync(result.path)).toString("utf-8")).toBe(content);
    expect(filesBeside()).toEqual([]);
  });

  it("gives the copy its name back and removes the stored file if it cannot be deleted", async () => {
    let isLocked = true;
    const options_ = options(NOW, {
      rm: async (path) => {
        if (!isLocked) return rm(path);
        isLocked = false;
        throw errorWithCode("EACCES");
      },
    });

    await expect(setAsideConflictCopy(copy, options_)).rejects.toThrow(/EACCES[^.]*$/);
    expect(readFileSync(copyPath, "utf-8")).toBe(content);
    expect(filesBeside()).toEqual(["library-PC.json"]);
    expect(storedFiles()).toEqual([]);
  });

  it("names both files if the copy still cannot be deleted under the name it was held by", async () => {
    const options_ = options(NOW, {
      rm: async () => {
        throw errorWithCode("EBUSY");
      },
    });

    const error = await setAsideConflictCopy(copy, options_).catch((caught: Error) => caught);

    const [name, held] = filesBeside().sort();
    expect([name, held]).toEqual(["library-PC.json", expect.stringContaining(".set-aside-")]);
    expect((error as Error).message).toMatch(/EBUSY\. The copy is now beside the library under/);
    expect((error as Error).message).toContain(`two names, ${name} and ${held};`);
    expect(storedFiles()).toEqual([]);
  });

  it("keeps the copy if it cannot be stored", async () => {
    mkdirSync(getLibraryBackupDirectory(libraryPath, backupDirectory), { recursive: true });
    // A file where the folder must be
    writeFileSync(setAsideDir(), "x");

    await expect(setAsideConflictCopy(copy, options())).rejects.toThrow();
    expect(readFileSync(copyPath, "utf-8")).toBe(content);
  });
});

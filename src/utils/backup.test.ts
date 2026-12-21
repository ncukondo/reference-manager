import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type BackupSettings,
  backupLibraryFile,
  getLibraryBackupDirectory,
  listBackups,
  selectBackupsToDelete,
} from "./backup";
import { computeHash } from "./hash";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

const lib = (id: string) => JSON.stringify([{ id, type: "book" }]);

describe("backup", () => {
  let testDir: string;
  let libraryPath: string;
  let settings: BackupSettings;

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), "backup-test-"));
    libraryPath = join(testDir, "library.json");
    settings = { directory: join(testDir, "backups"), maxGenerations: 50, maxAgeDays: 365 };
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  const backups = () => listBackups(getLibraryBackupDirectory(libraryPath, settings.directory));
  const contents = () => backups().map((b) => gunzipSync(readFileSync(b.path)).toString("utf-8"));

  describe("getLibraryBackupDirectory", () => {
    it("is a readable subdirectory of the configured directory", () => {
      writeFileSync(libraryPath, "[]");
      const dir = getLibraryBackupDirectory(libraryPath, settings.directory);
      expect(dirname(dir)).toBe(settings.directory);
      expect(basename(dir)).toMatch(/^library-[0-9a-f]{8}$/);
    });

    it("separates libraries with the same file name in different places", () => {
      mkdirSync(join(testDir, "a"));
      mkdirSync(join(testDir, "b"));
      const a = join(testDir, "a", "library.json");
      const b = join(testDir, "b", "library.json");
      writeFileSync(a, "[]");
      writeFileSync(b, "[]");
      expect(getLibraryBackupDirectory(a, settings.directory)).not.toBe(
        getLibraryBackupDirectory(b, settings.directory)
      );
    });

    it.skipIf(process.platform === "win32")("treats a symlink as the library it points to", () => {
      writeFileSync(libraryPath, "[]");
      const link = join(testDir, "link.json");
      symlinkSync(libraryPath, link);
      expect(getLibraryBackupDirectory(link, settings.directory)).toBe(
        getLibraryBackupDirectory(libraryPath, settings.directory)
      );
    });
  });

  describe("backupLibraryFile", () => {
    it("stores the exact current content", () => {
      const content = JSON.stringify([{ id: "a", type: "book", title: "日本語" }], null, 2);
      writeFileSync(libraryPath, content);

      const result = backupLibraryFile(libraryPath, settings);

      expect(result.status).toBe("created");
      expect(contents()).toEqual([content]);
    });

    it("records which library the directory belongs to", () => {
      writeFileSync(libraryPath, lib("a"));
      backupLibraryFile(libraryPath, settings);
      const dir = getLibraryBackupDirectory(libraryPath, settings.directory);
      expect(readFileSync(join(dir, "library-path.txt"), "utf-8")).toContain("library.json");
    });

    it("lists newest first, even within one millisecond", () => {
      for (const id of ["a", "b", "c"]) {
        writeFileSync(libraryPath, lib(id));
        backupLibraryFile(libraryPath, settings, { now: NOW });
      }
      expect(contents()).toEqual([lib("c"), lib("b"), lib("a")]);
    });

    it("skips content identical to the newest backup", () => {
      writeFileSync(libraryPath, lib("a"));
      backupLibraryFile(libraryPath, settings, { now: NOW });
      const result = backupLibraryFile(libraryPath, settings, { now: NOW + MINUTE });
      expect(result.status).toBe("skipped");
      expect(backups()).toHaveLength(1);
    });

    it("does nothing when the library does not exist yet", () => {
      expect(backupLibraryFile(libraryPath, settings).status).toBe("skipped");
      expect(existsSync(settings.directory)).toBe(false);
    });

    it.each([
      ["an empty file", ""],
      ["whitespace", " \n"],
      ["an empty library", "[]"],
      ["an empty library with whitespace", "[\n]\n"],
      ["invalid JSON", '[{"id": "a"'],
      ["non-array JSON", "{}"],
    ])("does not make a generation of, or prune for, %s", (_name, bad) => {
      const tight = { ...settings, maxGenerations: 1, maxAgeDays: 1 };
      writeFileSync(libraryPath, lib("good"));
      backupLibraryFile(libraryPath, tight, { now: NOW });

      writeFileSync(libraryPath, bad);
      // Trusted hash or not, and even when the good generation has expired
      backupLibraryFile(libraryPath, tight, { now: NOW + 9 * DAY });

      expect(contents()).toEqual([lib("good")]);
    });

    it("does not make a generation of an empty library that was loaded from disk", () => {
      writeFileSync(libraryPath, "[]");
      const result = backupLibraryFile(libraryPath, settings, { trustedHash: computeHash("[]") });
      expect(result.status).toBe("skipped");
    });

    it("keeps one copy of invalid content outside the rotation", () => {
      for (const bad of ["[{ first", "[{ second"]) {
        writeFileSync(libraryPath, bad);
        const result = backupLibraryFile(libraryPath, settings);
        expect(result.status).toBe("invalid");
        if (result.status !== "invalid") throw new Error("unreachable");
        expect(readFileSync(result.path, "utf-8")).toBe(bad);
      }
      const dir = getLibraryBackupDirectory(libraryPath, settings.directory);
      expect(readdirSync(dir).filter((f) => f.includes("invalid"))).toHaveLength(1);
      expect(backups()).toHaveLength(0);
    });

    it("applies max generations", () => {
      for (let i = 0; i < 5; i++) {
        writeFileSync(libraryPath, lib(`v${i}`));
        backupLibraryFile(
          libraryPath,
          { ...settings, maxGenerations: 3 },
          { now: NOW + i * 2 * HOUR }
        );
      }
      expect(contents()).toEqual([lib("v4"), lib("v3"), lib("v2")]);
    });

    it("leaves unrelated files in the directory alone", () => {
      writeFileSync(libraryPath, lib("a"));
      backupLibraryFile(libraryPath, { ...settings, maxGenerations: 1 }, { now: NOW });
      const other = join(
        getLibraryBackupDirectory(libraryPath, settings.directory),
        "mine.json.gz"
      );
      writeFileSync(other, "x");
      writeFileSync(libraryPath, lib("b"));
      backupLibraryFile(libraryPath, { ...settings, maxGenerations: 1 }, { now: NOW + 9 * DAY });
      expect(existsSync(other)).toBe(true);
      expect(contents()).toEqual([lib("b")]);
    });

    it("throws when the backup directory cannot be created", () => {
      writeFileSync(libraryPath, lib("a"));
      writeFileSync(join(testDir, "file"), "");
      expect(() =>
        backupLibraryFile(libraryPath, { ...settings, directory: join(testDir, "file") })
      ).toThrow();
    });
  });

  describe("selectBackupsToDelete", () => {
    const at = (time: number) => ({ path: String(time), time, hash: "" });
    const kept = (times: number[], limits = { maxGenerations: 50, maxAgeDays: 365 }, now = NOW) => {
      const all = [...times].sort((a, b) => b - a).map(at);
      const deleted = new Set(selectBackupsToDelete(all, limits, now));
      return all.filter((b) => !deleted.has(b)).map((b) => b.time);
    };

    it("deletes backups beyond the age limit", () => {
      expect(kept([NOW, NOW - 2 * DAY], { maxGenerations: 50, maxAgeDays: 1 })).toEqual([NOW]);
    });

    it("keeps the newest 10 of a burst and the state before the burst", () => {
      const burst = Array.from({ length: 100 }, (_, i) => NOW - i * 1000);
      const result = kept(burst);
      expect(result.slice(0, 10)).toEqual(burst.slice(0, 10));
      expect(result).toEqual([...burst.slice(0, 10), burst[99]]);
    });

    it("does not let a burst push out older generations", () => {
      const daily = Array.from({ length: 30 }, (_, i) => NOW - (i + 1) * DAY);
      const burst = Array.from({ length: 200 }, (_, i) => NOW - i * 1000);
      expect(kept([...daily, ...burst])).toEqual(expect.arrayContaining(daily));
    });

    it("keeps history when thinning runs after every write", () => {
      const start = NOW - 5 * HOUR;
      let times: number[] = [];
      for (let t = start; t <= NOW; t += MINUTE) {
        times = kept([t, ...times], undefined, t);
      }
      expect(times).toContain(start);
      // 10 newest plus about one per hour
      expect(times.length).toBeGreaterThanOrEqual(14);
      expect(times.length).toBeLessThanOrEqual(16);
    });

    it("leaves room for older generations when max generations is small", () => {
      const burst = Array.from({ length: 10 }, (_, i) => NOW - i * 1000);
      expect(kept(burst, { maxGenerations: 4, maxAgeDays: 365 })).toEqual([
        NOW,
        NOW - 1000,
        NOW - 9000,
      ]);
    });
  });
});

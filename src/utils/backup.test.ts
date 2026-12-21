import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

    it("stays the same after the library behind a linked folder has disappeared", () => {
      writeFileSync(libraryPath, "[]");
      const link = join(testDir, "linked-folder");
      symlinkSync(testDir, link, "junction");
      const path = join(link, basename(libraryPath));
      const dir = getLibraryBackupDirectory(path, settings.directory);
      rmSync(libraryPath);
      expect(getLibraryBackupDirectory(path, settings.directory)).toBe(dir);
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
        if (result.status !== "invalid") throw new Error("unreachable");
        expect(readFileSync(result.path, "utf-8")).toBe(bad);
      }
      const dir = getLibraryBackupDirectory(libraryPath, settings.directory);
      expect(readdirSync(dir).filter((f) => f.includes("invalid"))).toHaveLength(1);
      expect(backups()).toHaveLength(0);
    });

    it("asks the caller whether content is a readable library", () => {
      writeFileSync(libraryPath, "[1,2,3]");
      const isReadable = vi.fn(() => false);
      const result = backupLibraryFile(libraryPath, settings, { isReadable });
      expect(result.status).toBe("invalid");
      expect(isReadable).toHaveBeenCalledWith("[1,2,3]");
      expect(backups()).toHaveLength(0);
    });

    it("keeps old good generations after the library was emptied and refilled", () => {
      const limits = { ...settings, maxAgeDays: 30 };
      const steps: [string, number][] = [
        [lib("good1"), NOW - 60 * DAY],
        [lib("good2"), NOW - 50 * DAY],
        [lib("good3"), NOW - 40 * DAY],
        ["[]", NOW],
        [lib("new"), NOW + MINUTE],
      ];
      for (const [content, now] of steps) {
        writeFileSync(libraryPath, content);
        backupLibraryFile(libraryPath, limits, { now });
      }
      expect(contents()).toEqual([lib("new"), lib("good3"), lib("good2"), lib("good1")]);
    });

    it("keeps real timestamps after a backup was dated in the future", () => {
      writeFileSync(libraryPath, lib("future"));
      backupLibraryFile(libraryPath, settings, { now: NOW + 365 * DAY });
      for (let i = 0; i < 72; i++) {
        writeFileSync(libraryPath, lib(`v${i}`));
        backupLibraryFile(libraryPath, settings, { now: NOW + i * HOUR });
      }
      const times = backups().map((b) => b.time);
      expect(times).toHaveLength(51);
      expect(times[1]).toBe(NOW + 71 * HOUR);
    });

    it("reports a deletion error apart from the backup, and still deletes the others", () => {
      const limits = { ...settings, maxGenerations: 1 };
      // The directory name depends on the real path, which only an existing file has
      writeFileSync(libraryPath, lib("a"));
      const dir = getLibraryBackupDirectory(libraryPath, settings.directory);
      // A directory cannot be deleted like a file; stands in for a locked file
      mkdirSync(join(dir, "20200101T000000000Z-0123456789ab.json.gz"), { recursive: true });
      for (const [i, id] of ["a", "b"].entries()) {
        writeFileSync(libraryPath, lib(id));
        const result = backupLibraryFile(libraryPath, limits, { now: NOW + i });
        expect(result).toMatchObject({ status: "created", deletionError: expect.any(Error) });
      }
      const names = readdirSync(dir).filter((f) => f.endsWith(".json.gz"));
      expect(names).toHaveLength(2);
    });

    it("removes temporary files left by a killed process, but not recent ones", () => {
      writeFileSync(libraryPath, lib("a"));
      const dir = getLibraryBackupDirectory(libraryPath, settings.directory);
      mkdirSync(dir, { recursive: true });
      const stale = join(dir, "20260101T000000000Z-0123456789ab.json.gz.123.tmp");
      const staleInvalid = join(dir, "last-invalid.json.123.tmp");
      const recent = join(dir, "20260101T000000001Z-0123456789ab.json.gz.456.tmp");
      const other = join(dir, "mine.tmp");
      const old = new Date(Date.now() - 2 * HOUR);
      for (const file of [stale, staleInvalid, recent, other]) writeFileSync(file, "x");
      for (const file of [stale, staleInvalid, other]) utimesSync(file, old, old);

      backupLibraryFile(libraryPath, settings);

      expect([stale, staleInvalid, recent, other].map((f) => existsSync(f))).toEqual([
        false,
        false,
        true,
        true,
      ]);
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

    it("deletes backups beyond the age limit, but never the newest 10", () => {
      const daily = Array.from({ length: 15 }, (_, i) => NOW - i * DAY);
      expect(kept(daily, { maxGenerations: 50, maxAgeDays: 1 })).toEqual(daily.slice(0, 10));
      expect(kept(daily, { maxGenerations: 50, maxAgeDays: 12 })).toEqual(daily.slice(0, 13));
    });

    it("keeps expired backups when there are no newer ones", () => {
      const old = [NOW - 400 * DAY, NOW - 401 * DAY, NOW - 402 * DAY];
      expect(kept([NOW, ...old])).toEqual([NOW, ...old]);
    });

    it("does not let future-dated backups take the place of others", () => {
      const future = [NOW + 30 * DAY, NOW + 29 * DAY];
      const daily = Array.from({ length: 60 }, (_, i) => NOW - i * DAY);
      expect(kept([...future, ...daily])).toEqual([...future, ...daily.slice(0, 50)]);
    });

    it("keeps the newest 10 of a burst and its oldest state", () => {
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

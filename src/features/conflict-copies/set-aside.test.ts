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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import type { ConflictCopy } from "./find";
import { ConflictCopyChangedError, setAsideConflictCopy } from "./set-aside";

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
  const options = (now = NOW) => ({ libraryPath, backupDirectory, maxAgeDays: 365, now });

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

  it("keeps a copy that changed since it was listed", async () => {
    writeFileSync(copyPath, `${content} `);

    await expect(setAsideConflictCopy(copy, options())).rejects.toThrow(ConflictCopyChangedError);
    expect(existsSync(copyPath)).toBe(true);
    expect(existsSync(setAsideDir())).toBe(false);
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

  it("deletes nothing when the clock has jumped ahead", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    const recent = Array.from(
      { length: 5 },
      (_, i) => `2026120${i + 1}T000000000Z-library-${i}.json.gz`
    );
    for (const name of recent) writeFileSync(join(setAsideDir(), name), "x");

    await setAsideConflictCopy(copy, options(Date.UTC(2040, 0, 1)));

    expect(readdirSync(setAsideDir())).toEqual(expect.arrayContaining(recent));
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

  it("keeps the copy if it cannot be stored", async () => {
    mkdirSync(getLibraryBackupDirectory(libraryPath, backupDirectory), { recursive: true });
    // A file where the folder must be
    writeFileSync(setAsideDir(), "x");

    await expect(setAsideConflictCopy(copy, options())).rejects.toThrow();
    expect(readFileSync(copyPath, "utf-8")).toBe(content);
  });
});

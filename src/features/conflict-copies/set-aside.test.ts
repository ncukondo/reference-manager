import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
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

  it("deletes copies set aside longer ago than max_age_days, and nothing else", async () => {
    mkdirSync(setAsideDir(), { recursive: true });
    const old = join(setAsideDir(), "20251201T000000000Z-library-old.json.gz");
    const recent = join(setAsideDir(), "20261201T000000000Z-library-recent.json.gz");
    const other = join(setAsideDir(), "notes.txt");
    for (const path of [old, recent, other]) writeFileSync(path, "x");

    await setAsideConflictCopy(copy, options(NOW));

    expect(readdirSync(setAsideDir()).sort()).toEqual([
      "20261201T000000000Z-library-recent.json.gz",
      "20261222T093612345Z-library-PC.json.gz",
      "notes.txt",
    ]);
    expect(NOW - Date.UTC(2025, 11, 1)).toBeGreaterThan(365 * DAY);
  });

  it("keeps the copy if it cannot be stored", async () => {
    mkdirSync(getLibraryBackupDirectory(libraryPath, backupDirectory), { recursive: true });
    // A file where the folder must be
    writeFileSync(setAsideDir(), "x");

    await expect(setAsideConflictCopy(copy, options())).rejects.toThrow();
    expect(readFileSync(copyPath, "utf-8")).toBe(content);
  });
});

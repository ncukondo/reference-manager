import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLibraryBackupDirectory, listBackups } from "../utils/backup";
import { Library } from "./library";

describe("Library backup on save", () => {
  let testDir: string;
  let libraryPath: string;
  let original: string;
  let backup: { directory: string; maxGenerations: number; maxAgeDays: number };

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), "library-backup-test-"));
    libraryPath = join(testDir, "library.json");
    original = JSON.stringify([{ id: "a", type: "book", title: "Original" }]);
    writeFileSync(libraryPath, original);
    backup = { directory: join(testDir, "backups"), maxGenerations: 50, maxAgeDays: 365 };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(testDir, { recursive: true, force: true });
  });

  const contents = () =>
    listBackups(getLibraryBackupDirectory(libraryPath, backup.directory)).map((b) =>
      gunzipSync(readFileSync(b.path)).toString("utf-8")
    );

  it("backs up the content that is about to be overwritten", async () => {
    const library = await Library.load(libraryPath, { backup });
    await library.update("a", { title: "First" });
    await library.save();
    const first = readFileSync(libraryPath, "utf-8");
    await library.update("a", { title: "Second" });
    await library.save();

    expect(contents()).toEqual([first, original]);
  });

  it("backs up external changes made after loading", async () => {
    const library = await Library.load(libraryPath, { backup });
    const external = JSON.stringify([{ id: "b", type: "book", title: "External" }]);
    writeFileSync(libraryPath, external);
    await library.update("a", { title: "Mine" });
    await library.save();

    expect(contents()).toEqual([external]);
  });

  it("does not back up when disabled or not configured", async () => {
    for (const options of [undefined, {}, { backup: { ...backup, enabled: false } }]) {
      const library = await Library.load(libraryPath, options);
      await library.update("a", { title: `T${Math.random()}` });
      await library.save();
    }
    expect(contents()).toEqual([]);
  });

  it("warns once and still saves when the backup fails", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const blocked = join(testDir, "file");
    writeFileSync(blocked, "");
    const library = await Library.load(libraryPath, { backup: { ...backup, directory: blocked } });

    await library.update("a", { title: "First" });
    await library.save();
    await library.update("a", { title: "Second" });
    await library.save();

    expect(readFileSync(libraryPath, "utf-8")).toContain("Second");
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(String(stderr.mock.calls[0]?.[0])).toMatch(/^Warning: .*backup/i);
  });

  it("reports where invalid on-disk content was kept", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const library = await Library.load(libraryPath, { backup });
    writeFileSync(libraryPath, "[{ broken");
    await library.update("a", { title: "Mine" });
    await library.save();

    expect(contents()).toEqual([]);
    expect(String(stderr.mock.calls[0]?.[0])).toContain("last-invalid.json");
  });
});

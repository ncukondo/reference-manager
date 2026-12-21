import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLibraryBackupDirectory, listBackups } from "../utils/backup";
import * as fileUtils from "../utils/file";
import { collectWarnings } from "../utils/warnings";
import * as validator from "./csl-json/validator";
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

  it("backs up every state that overlapping saves overwrite", async () => {
    const library = await Library.load(libraryPath, { backup });
    const saves: Promise<void>[] = [];
    for (let i = 1; i <= 6; i++) {
      await library.update("a", { title: `Version ${i}` });
      saves.push(library.save());
    }
    await Promise.all(saves);

    const titles = contents().map((content) => JSON.parse(content)[0].title);
    const overwritten = ["Version 5", "Version 4", "Version 3", "Version 2", "Version 1"];
    expect(titles).toEqual([...overwritten, "Original"]);
  });

  it("leaves the backups alone when validation refuses the save", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const strict = { ...backup, maxGenerations: 1 };
    const library = await Library.load(libraryPath, { backup: strict });
    await library.update("a", { title: "First" });
    await library.save();
    const before = contents();

    vi.spyOn(validator, "validateCslJson").mockImplementation(() => {
      throw new Error("refused");
    });
    await library.update("a", { title: "Second" });
    await expect(library.save()).rejects.toThrow("refused");
    writeFileSync(libraryPath, "[{ broken");
    await expect(library.save()).rejects.toThrow("refused");

    expect(contents()).toEqual(before);
    const dir = getLibraryBackupDirectory(libraryPath, backup.directory);
    expect(readdirSync(dir)).not.toContain("last-invalid.json");
    expect(stderr).not.toHaveBeenCalled();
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

  it.each(["[1,2,3]", "[null]", '[{"id":null}]', '[{"id":"a","type":"book","page":null}]'])(
    "does not make a generation of %s, which could not be loaded",
    async (unreadable) => {
      vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const library = await Library.load(libraryPath, { backup });
      writeFileSync(libraryPath, unreadable);
      await library.update("a", { title: "Mine" });
      await library.save();

      expect(contents()).toEqual([]);
      const dir = getLibraryBackupDirectory(libraryPath, backup.directory);
      expect(readFileSync(join(dir, "last-invalid.json"), "utf-8")).toBe(unreadable);
    }
  );

  it("does not trust content that was not the content it parsed", async () => {
    // The file changes between parsing and any later read during load()
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const parse = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementationOnce((text) => {
      writeFileSync(libraryPath, "[1,2,3]");
      return parse(text);
    });
    const library = await Library.load(libraryPath, { backup });
    vi.mocked(JSON.parse).mockRestore();
    await library.update("a", { title: "Mine" });
    await library.save();

    expect(contents()).toEqual([]);
  });

  it("does not claim that the change was saved when the write fails too", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const blocked = join(testDir, "file");
    writeFileSync(blocked, "");
    const library = await Library.load(libraryPath, { backup: { ...backup, directory: blocked } });
    vi.spyOn(fileUtils, "writeFileAtomic").mockRejectedValue(new Error("EACCES"));

    await library.update("a", { title: "Mine" });
    await expect(library.save()).rejects.toThrow("EACCES");

    const text = String(stderr.mock.calls[0]?.[0]);
    expect(text).toMatch(/Continuing without a backup\n$/);
    expect(text).not.toMatch(/saved/i);
  });

  it("passes a warning to the operation that caused it, every time", async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const blocked = join(testDir, "file");
    writeFileSync(blocked, "");
    const library = await Library.load(libraryPath, { backup: { ...backup, directory: blocked } });

    const [first, second] = await Promise.all(
      ["First", "Second"].map((title) =>
        collectWarnings(async () => {
          await library.update("a", { title });
          await library.save();
        })
      )
    );

    expect(first?.warnings).toHaveLength(1);
    expect(first?.warnings[0]).toMatch(/^Failed to back up .*library\.json/);
    expect(second?.warnings).toEqual(first?.warnings);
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

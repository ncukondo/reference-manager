import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library";
import type { CslItem } from "../../core/csl-json/types";
import { Library } from "../../core/library";
import { getLibraryBackupDirectory } from "../../utils/backup";
import {
  handleConflictsIgnoreAction,
  handleConflictsListAction,
  handleConflictsSetAsideAction,
} from "./conflicts";
import { type ConflictsMergeOptions, handleConflictsMergeAction } from "./conflicts-merge";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";
const reference = (name: string, fields: Partial<CslItem> = {}, timestamp = T0) => ({
  id: name,
  type: "book",
  title: `Title ${name}`,
  ...fields,
  custom: { uuid: uuidOf(name), created_at: T0, timestamp },
});

describe("ref conflicts merge", () => {
  let testDir: string;
  let libraryPath: string;
  let backupDir: string;
  let stdout: MockInstance<typeof process.stdout.write>;
  let stderr: MockInstance<typeof process.stderr.write>;

  const globalOpts = () => ({ library: libraryPath, backupDir });
  const written = (spy: typeof stdout) => spy.mock.calls.map((call) => String(call[0])).join("");
  const out = () => written(stdout);
  const err = () => written(stderr);
  const run = async (options: ConflictsMergeOptions = {}, files: string[] = []) => {
    stdout.mockClear();
    stderr.mockClear();
    process.exitCode = undefined;
    await handleConflictsMergeAction(files, options, globalOpts());
  };
  const runJson = async (options: ConflictsMergeOptions = {}, files: string[] = []) => {
    await run({ ...options, output: "json" }, files);
    return JSON.parse(out());
  };
  const library = (): CslItem[] => JSON.parse(readFileSync(libraryPath, "utf-8"));
  const titles = () => library().map(({ title }) => title);
  const writeCopy = (name: string, items: unknown[]) =>
    writeFileSync(join(testDir, name), JSON.stringify(items));
  const update = async (id: string, fields: Partial<CslItem>) => {
    const backup = { directory: backupDir, maxGenerations: 50, maxAgeDays: 365 };
    const opened = await Library.load(libraryPath, { backup });
    await opened.write((draft) => draft.update(id, fields));
  };

  beforeEach(async () => {
    testDir = realpathSync.native(mkdtempSync(join(tmpdir(), "conflicts-merge-")));
    libraryPath = join(testDir, "library.json");
    backupDir = join(testDir, "backups");
    writeFileSync(libraryPath, JSON.stringify([reference("a"), reference("b"), reference("c")]));
    stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await update("a", { title: "From A" });
  });

  afterEach(() => {
    stdout.mockRestore();
    stderr.mockRestore();
    process.exitCode = undefined;
    rmSync(testDir, { recursive: true, force: true });
  });

  /** Changes b, adds d and removes c */
  const cleanCopy = () => [
    reference("a"),
    reference("b", { note: "From B" }, T1),
    reference("d", {}, T1),
  ];
  const conflictingCopy = () => [
    reference("a", { title: "From B", keyword: "x; y" as never }, T1),
    reference("b", { note: "From B" }, T1),
    reference("c"),
  ];

  it("says that there is nothing to merge", async () => {
    await run();
    expect(out()).toBe("No conflict copy with changes to merge.\n");
    expect(process.exitCode).toBe(0);
    expect((await runJson()).copies).toEqual([]);
  });

  it("prints the plan and merges, without a question", async () => {
    writeCopy("library-PC.json", cleanCopy());

    await run();

    expect(process.exitCode).toBe(0);
    expect(err()).toBe("");
    expect(out()).toMatch(
      /^library-PC\.json:\n {2}Common ancestor: backup of .*; the copy differs from it in 3 reference/
    );
    expect(out()).toContain("  Changed: 1\n    b: note\n");
    expect(out()).toContain("  Added: 1\n    d\n");
    expect(out()).toContain("in the library: 1\n    c\n");
    expect(out()).toContain(
      "Merged library-PC.json into the library: 1 changed, 1 added, 1 removed."
    );
    expect(out()).toContain("ref conflicts set-aside library-PC.json");
    expect(titles()).toEqual(["From A", "Title b", "Title d"]);
    expect(library()[1]).toMatchObject({ note: "From B", custom: { timestamp: T1 } });
  });

  it("makes one backup for the merge, of the library before it", async () => {
    writeCopy("library-PC.json", cleanCopy());
    const before = readFileSync(libraryPath, "utf-8");
    const backups = () =>
      readdirSync(getLibraryBackupDirectory(libraryPath, backupDir)).filter((name) =>
        name.endsWith(".json.gz")
      );
    expect(backups()).toHaveLength(1);
    await run();
    expect(backups()).toHaveLength(2);
    expect(readFileSync(libraryPath, "utf-8")).not.toBe(before);
  });

  it("does not name or merge a merged copy again, and lets it be set aside", async () => {
    writeCopy("library-PC.json", cleanCopy());
    await run();
    await update("b", { note: undefined });

    await run();
    expect(out()).toBe("No conflict copy with changes to merge.\n");
    await run({}, ["library-PC.json"]);
    expect(err()).toContain("Nothing to merge from library-PC.json: it was merged already.");
    expect(process.exitCode).toBe(0);
    expect(library()[1]?.note).toBeUndefined();

    stdout.mockClear();
    await handleConflictsListAction({}, globalOpts());
    expect(out()).toMatch(/library-PC\.json +has changes, merged/);
    expect(out()).not.toContain("ref conflicts merge");

    await handleConflictsSetAsideAction(["library-PC.json"], {}, globalOpts());
    expect(existsSync(join(testDir, "library-PC.json"))).toBe(false);
  });

  it("merges a copy again after ignore --undo, as after restoring a backup", async () => {
    const before = readFileSync(libraryPath);
    writeCopy("library-PC.json", cleanCopy());
    await run();
    writeFileSync(libraryPath, before);
    await handleConflictsIgnoreAction(["library-PC.json"], { undo: true }, globalOpts());
    await run();
    expect(titles()).toEqual(["From A", "Title b", "Title d"]);
  });

  it.each([{}, { dryRun: true }])(
    "writes nothing with a conflict and exits with 2 (%o)",
    async (options) => {
      writeCopy("library-PC.json", conflictingCopy());
      writeCopy("library-PC2.json", cleanCopy());
      const before = readFileSync(libraryPath, "utf-8");

      await run(options);

      expect(process.exitCode).toBe(2);
      expect(readFileSync(libraryPath, "utf-8")).toBe(before);
      expect(out()).toContain("  Conflicts: 1\n    a title\n");
      expect(out()).toContain('      library: "From A" (reference changed later)\n');
      expect(out()).toContain('      copy:    "From B"\n');
      expect(err()).toContain("Nothing was changed: 1 conflict(s) need a decision.");
      expect(err()).toContain("--prefer library or --prefer copy");
    }
  );

  it("gives the plan, the conflicts and what was done as JSON", async () => {
    writeCopy("library-PC.json", conflictingCopy());

    const open = await runJson();
    expect(process.exitCode).toBe(2);
    expect(open).toMatchObject({ library: libraryPath, dryRun: false });
    expect(open.copies).toEqual([
      {
        name: "library-PC.json",
        path: join(testDir, "library-PC.json"),
        status: "conflicts",
        base: {
          path: expect.stringMatching(/\.json\.gz$/),
          time: expect.any(String),
          differences: 2,
        },
        updated: [
          { uuid: uuidOf("a"), id: "a", fields: ["keyword"] },
          { uuid: uuidOf("b"), id: "b", fields: ["note"] },
        ],
        added: [],
        needsAllowRemovals: false,
        removed: [],
        omitted: [],
        kept: [],
        renamed: [],
        onlyInLibrary: [],
        duplicates: [],
        attachmentDifferences: [],
        keptAttachments: [],
        successorProblems: [],
        keptElements: [],
        conflicts: [
          {
            uuid: uuidOf("a"),
            id: "a",
            field: "title",
            base: "Title a",
            library: "From A",
            copy: "From B",
            later: "library",
          },
        ],
      },
    ]);

    const merged = await runJson({ prefer: "copy" });
    expect(process.exitCode).toBe(0);
    expect(merged.copies).toMatchObject([
      { status: "merged", conflicts: [{ field: "title", resolution: "copy" }] },
    ]);
    expect(titles()[0]).toBe("From B");
  });

  it("gives keywords in a conflict as the CSL-JSON string", async () => {
    await update("a", { keyword: ["k"] });
    writeCopy("library-PC.json", conflictingCopy());
    const { copies } = await runJson();
    const conflicts = copies[0].conflicts.map(
      ({ field, library, copy }: Record<string, string>) => [field, library, copy]
    );
    expect(conflicts).toEqual(expect.arrayContaining([["keyword", "k", "x; y"]]));
  });

  it("keeps the library's values with --prefer library, and the other changes of the copy", async () => {
    writeCopy("library-PC.json", conflictingCopy());
    await run({ prefer: "library" });
    expect(process.exitCode).toBe(0);
    expect(out()).toMatch(/library: "From A" \(.*taken\)/);
    expect(library()[0]?.title).toBe("From A");
    expect(library()[1]?.note).toBe("From B");
  });

  it("shows the same plan with --dry-run, and changes nothing", async () => {
    writeCopy("library-PC.json", cleanCopy());
    const before = readFileSync(libraryPath, "utf-8");

    await run({ dryRun: true });
    const plan = out().replace("Dry run: nothing was changed.\n", "");
    expect(plan).not.toBe(out());
    expect(process.exitCode).toBe(0);
    expect(readFileSync(libraryPath, "utf-8")).toBe(before);

    await run();
    expect(out().startsWith(plan)).toBe(true);
  });

  describe("when many references would go", () => {
    const names = Array.from({ length: 100 }, (_, i) => `r${i}`);
    const all = names.map((name) => reference(name));

    beforeEach(async () => {
      rmSync(backupDir, { recursive: true });
      writeFileSync(libraryPath, JSON.stringify(all));
      await update("r0", { title: "From A" });
    });

    it.each([
      ["a library made from 60 of the references", "library-thesis.json", all.slice(0, 60), 40],
      ["a library made from 10 of the references", "library-thesis.json", all.slice(0, 10), 90],
      ["a copy that lacks 11 references", "library-PC.json", all.slice(0, 89), 11],
      [
        "a small library with one reference in common",
        "library 2.json",
        [all[5], reference("x", {}, T1), reference("y", {}, T1)],
        98,
      ],
    ])("stops for %s", async (_name, file, items, count) => {
      writeCopy(file, items);
      const before = readFileSync(libraryPath, "utf-8");

      for (const options of [{}, { dryRun: true }]) {
        await run(options);
        expect(process.exitCode).toBe(2);
        expect(err()).toContain(`would remove ${count} reference(s) from the library (`);
        expect(err()).toContain("--allow-removals");
        expect(out()).toContain(`in the library: ${count}\n    r`);
      }
      const { copies } = await runJson();
      expect(process.exitCode).toBe(2);
      expect(copies[0]).toMatchObject({
        status: "removals",
        needsAllowRemovals: true,
        refusedRemovals: { fromLibrary: count, fromCopy: 0 },
      });
      expect(copies[0].removed).toHaveLength(count);
      expect(readFileSync(libraryPath, "utf-8")).toBe(before);
    });

    it("removes them with --allow-removals", async () => {
      writeCopy("library-PC.json", all.slice(0, 60));
      const { copies } = await runJson({ allowRemovals: true });
      expect(process.exitCode).toBe(0);
      expect(copies[0]).toMatchObject({ status: "merged", needsAllowRemovals: false });
      expect(library()).toHaveLength(60);
    });

    it("removes up to a tenth without a question", async () => {
      writeCopy("library-PC.json", all.slice(0, 90));
      await run();
      expect(process.exitCode).toBe(0);
      expect(library()).toHaveLength(90);
    });

    it.each([
      ["empty", []],
      ["with one other reference", [reference("other", {}, T1)]],
      [
        "of a computer that did not have the library yet",
        [reference("n1", {}, T1), reference("n2", {}, T1), reference("r7a", {}, T1)],
      ],
    ])("has no common ancestor with a file that is %s, and keeps all", async (_name, items) => {
      writeCopy("library 2.json", items);
      const { copies } = await runJson();
      expect(copies[0]).toMatchObject({ base: null, removed: [], status: "merged" });
      expect(library()).toHaveLength(100 + items.length);
    });

    it.each([
      [10, 5, 2],
      [8, 4, 2],
      [4, 2, 2],
      [3, 2, 2],
      [10, 4, 0],
      [2, 1, 0],
    ])("of a library of %i, asks before %i go: exit code %i", async (size, count, exitCode) => {
      const items = all.slice(0, size);
      writeFileSync(libraryPath, JSON.stringify(items));
      await update("r0", { note: "From A" });
      // One that is changed there keeps it from being a state that the library has had
      const [first, ...rest] = items.slice(0, size - count);
      writeCopy("library-PC.json", [{ ...first, title: "From B" }, ...rest]);
      await run({ prefer: "library" });
      expect(process.exitCode).toBe(exitCode);
      expect(library()).toHaveLength(exitCode === 0 ? size - count : size);
    });

    it("also stops if the library is the one that lacks them", async () => {
      // Another computer's small library took the place of this one's, which became the copy
      writeCopy("library-PCA.json", [...all.slice(0, 99), reference("r99", { note: "n" }, T1)]);
      writeFileSync(libraryPath, JSON.stringify(all.slice(0, 20)));
      const { copies } = await runJson();
      expect(process.exitCode).toBe(2);
      expect(copies[0].refusedRemovals).toEqual({ reason: "unlike", fromLibrary: 0, fromCopy: 79 });
      expect(copies[0].omitted).toHaveLength(79);
      expect(library()).toHaveLength(20);
    });
  });

  it("lists references of which only the time is later, and does not count them", async () => {
    writeCopy("library-PC.json", [reference("a"), reference("b", {}, T1), reference("c")]);
    await run();
    expect(out()).toContain("  Only the time of the last change, which is later in the copy: 1\n");
    expect(out()).toContain("0 changed, 0 added, 0 removed.");
  });

  it("refuses --base together with --no-base", async () => {
    await run({ base: false, isBaseContradictory: true });
    expect(process.exitCode).toBe(1);
    expect(err()).toContain("--base and --no-base cannot be used together.");
  });

  it("merges two-way with --no-base", async () => {
    writeCopy("library-PC.json", cleanCopy());
    const { copies } = await runJson({ base: false, dryRun: true });
    expect(copies[0]).toMatchObject({
      base: null,
      removed: [],
      onlyInLibrary: [{ id: "c" }],
      conflicts: [{ field: "title" }, { field: "note" }],
    });
    expect(process.exitCode).toBe(2);
  });

  it("takes the base given by its name among the backups, or by path", async () => {
    writeCopy("library-PC.json", cleanCopy());
    const folder = getLibraryBackupDirectory(libraryPath, backupDir);
    const name = readdirSync(folder).find((file) => file.endsWith(".json.gz")) ?? "";
    for (const base of [name, join(folder, name)]) {
      const { copies } = await runJson({ base, dryRun: true });
      expect(copies[0].base).toEqual({ path: join(folder, name), differences: 3 });
    }
    await run({ base: "missing.json.gz" });
    expect(err()).toContain("Error: The file given with --base does not exist");
    expect(process.exitCode).toBe(1);
  });

  it("merges only the files named; an ignored one only then", async () => {
    writeCopy("library-PC.json", [
      reference("a"),
      reference("b", { note: "1" }, T1),
      reference("c"),
    ]);
    writeCopy("library-PC2.json", [
      reference("a"),
      reference("b"),
      reference("c", { note: "2" }, T1),
    ]);
    await handleConflictsIgnoreAction(["library-PC.json"], {}, globalOpts());
    expect((await runJson({ dryRun: true })).copies).toMatchObject([{ name: "library-PC2.json" }]);
    await run({}, ["library-PC.json"]);
    expect(library().map(({ note }) => note)).toEqual([undefined, "1", undefined]);
  });

  it("refuses files that are no version of the library, or cannot be read", async () => {
    writeCopy("library-thesis.json", [reference("x")]);
    writeFileSync(join(testDir, "library-broken.json"), "[{");
    await run({ prefer: "copy" }, ["library-thesis.json", "library-broken.json"]);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain("Error: library-thesis.json is not a version of the library");
    expect(err()).toContain("Error: library-broken.json cannot be read.");
    expect(library()).toHaveLength(3);

    // JSON, but not a library that can be loaded
    writeCopy("library-PC.json", [reference("a"), reference("b", { title: 5 as never })]);
    await run({}, ["library-PC.json"]);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain("library-PC.json");
    expect(library()).toHaveLength(3);
  });

  it("advises to restore a backup if the library is empty", async () => {
    writeCopy("library-PC.json", cleanCopy());
    writeFileSync(libraryPath, "[]");
    await run({}, ["library-PC.json"]);
    expect(process.exitCode).toBe(1);
    expect(err()).toContain("the library is empty");
    expect(err()).toContain("restore it from a backup first");
    expect(library()).toEqual([]);
  });

  it("has nothing to merge from a copy in a known state", async () => {
    writeFileSync(join(testDir, "library-PC.json"), readFileSync(libraryPath));
    await run({}, ["library-PC.json"]);
    expect(err()).toContain("Nothing to merge from library-PC.json: the library has had this");
    expect(process.exitCode).toBe(0);
  });

  it("refuses unknown values, and a library that cannot be loaded", async () => {
    await run({ output: "yaml" });
    expect(process.exitCode).toBe(1);
    await run({ prefer: "newer" });
    expect(err()).toContain("Use library or copy.");
    expect(process.exitCode).toBe(1);
    writeFileSync(libraryPath, "[{ damaged");
    await run();
    expect(process.exitCode).toBe(4);
  });
});

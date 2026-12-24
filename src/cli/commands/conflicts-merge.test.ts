import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library";
import type { CslItem } from "../../core/csl-json/types";
import { Library } from "../../core/library";
import { noticeConflictCopies } from "../../features/conflict-copies/notice";
import { getLibraryBackupDirectory, listBackups } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import {
  handleConflictsIgnoreAction,
  handleConflictsListAction,
  handleConflictsSetAsideAction,
} from "./conflicts";
import { type ConflictsMergeOptions, handleConflictsMergeAction } from "./conflicts-merge";

/** undefined: there is no terminal; null: Ctrl+C or the end of the input */
let answer: boolean | null | undefined;
const questions: string[] = [];
/** What another process does while the question is open */
let whileAsked: (() => Promise<unknown>) | undefined;
vi.mock("../helpers.js", async (importOriginal) => {
  const helpers = await importOriginal<typeof import("../helpers.js")>();
  return {
    ...helpers,
    isTTY: () => answer !== undefined,
    askConfirmation: async (question: string) => {
      questions.push(question);
      await whileAsked?.();
      if (answer === null) throw new helpers.PromptCancelledError();
      return answer;
    },
  };
});

/** What Ctrl+C aborts. The real one is final for the process */
let interruption = new AbortController();
let isInterruptionIgnored = false;
vi.mock("../interruption.js", () => ({
  get interruptionSignal() {
    return interruption.signal;
  },
  renewInterruptionHandlers: () => {},
  ignoreInterruptions: () => {
    isInterruptionIgnored = true;
  },
}));
let isForgetRefused = false;
vi.mock("../../features/conflict-copies/find.js", async (importOriginal) => {
  const find = await importOriginal<typeof import("../../features/conflict-copies/find.js")>();
  const forgetConflictCopy: typeof find.forgetConflictCopy = async (...args) => {
    if (isForgetRefused) throw new Error("EBUSY: the cache is locked");
    return find.forgetConflictCopy(...args);
  };
  return { ...find, forgetConflictCopy };
});

/** Labels of the options to choose, or how a question ends without an answer */
let choices: string[] = [];
const conflictQuestions: { message: string; labels: string[] }[] = [];
vi.mock("../../features/interactive/select-prompt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/interactive/select-prompt.js")>()),
  runSelectPrompt: async (message: string, options: { label: string; value: unknown }[]) => {
    conflictQuestions.push({ message, labels: options.map(({ label }) => label) });
    const choice = choices.shift();
    if (choice === "cancelled" || choice === "interrupted") return { type: choice };
    const option = options.find(({ label }) => label === choice);
    if (!option) throw new Error(`No option ${choice} for: ${message}`);
    return { type: "selected", value: option.value };
  },
}));
/** Whether Ctrl+C is pressed between the last conflict and the confirmation */
let isInterrupted = false;
vi.mock("../../features/interactive/typed-ahead.js", () => ({
  dropTypedAhead: async () => {
    questions.push("(keys dropped)");
    return { isInterrupted };
  },
}));
const LIBRARYS = "The library's value";
const COPYS = "The copy's value";
const LEAVE = "Leave this reference as it is in the library";
const ALL_LIBRARYS = `${LIBRARYS}, here and in all that follow`;
const ALL_COPYS = `${COPYS}, here and in all that follow`;

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";
const reference = (name: string, fields: Partial<CslItem> = {}, timestamp = T0) => ({
  id: name,
  type: "book",
  title: `Title ${name}`,
  ...fields,
  custom: { uuid: uuidOf(name), created_at: T0, timestamp },
});

/** The arguments of a command as a shell reads them; none of the names here has a quote to escape */
const readArguments = (command: string) =>
  [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? ""
  );

/** The paths and names that the output gives for undoing the merge */
function readUndoSteps(text: string) {
  const [backup = ""] = readArguments(/README\): (.*\.json\.gz["']?)\n/.exec(text)?.[1] ?? "");
  const aside = [...text.matchAll(/^ {2}(\S.*\.gz["']? -> .*)$/gm)].map(([, line = ""]) => {
    const [stored = "", , target = "", ...rest] = readArguments(line);
    expect(rest).toEqual([]);
    return { stored, target };
  });
  const [, names = ""] = /ref conflicts ignore --undo (.*)\nAnd merge again/.exec(text) ?? [];
  return { backup, aside, names: readArguments(names) };
}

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
  /** With --yes, if the options do not say otherwise */
  const run = async (options: ConflictsMergeOptions = {}, files: string[] = []) => {
    stdout.mockClear();
    stderr.mockClear();
    process.exitCode = undefined;
    questions.length = 0;
    conflictQuestions.length = 0;
    await handleConflictsMergeAction(files, { yes: true, ...options }, globalOpts());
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

  const add = async (...items: unknown[]) => {
    const backup = { directory: backupDir, maxGenerations: 50, maxAgeDays: 365 };
    const opened = await Library.load(libraryPath, { backup });
    await opened.write((draft) => {
      for (const item of items) draft.add(item as CslItem);
    });
  };

  beforeEach(async () => {
    answer = undefined;
    whileAsked = undefined;
    choices = [];
    isInterrupted = false;
    isForgetRefused = false;
    isInterruptionIgnored = false;
    interruption = new AbortController();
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

  it("prints the plan and merges without a question with --yes", async () => {
    writeCopy("library-PC.json", cleanCopy());

    await run();

    expect(process.exitCode).toBe(0);
    expect(err()).toBe("");
    expect(out()).toMatch(
      /^library-PC\.json:\n {2}Common ancestor: backup of .*; the copy differs from it in 3 reference/
    );
    expect(out()).toContain(
      '  Values that are dropped: 1\n    a title\n      taken:   "From A" (library)\n      dropped: "Title a" (copy)\n'
    );
    expect(out()).toContain(
      '  Values that only one side has, kept: 1\n    b note: "From B" (copy)\n'
    );
    expect(out()).toContain("  Added: 1\n    d\n");
    expect(out()).toContain("in the library: 1\n    c\n");
    expect(out()).toContain(
      "Merged library-PC.json into the library: 1 changed, 1 added, 1 removed."
    );
    expect(out()).toMatch(/\nSet aside library-PC\.json: .*library-PC\.json\.gz\n/);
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

  it("leaves the copy with --keep, does not name or merge it again, and lets it be set aside", async () => {
    writeCopy("library-PC.json", cleanCopy());
    await run({ keep: true });
    expect(out()).toContain("ref conflicts set-aside library-PC.json");
    expect(out()).not.toContain("Set aside");
    expect(existsSync(join(testDir, "library-PC.json"))).toBe(true);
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
    await run({ keep: true });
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
        needsYes: true,
        droppedValues: [],
        filledValues: [
          { uuid: uuidOf("a"), id: "a", field: "keyword", missingFrom: "library", taken: "x; y" },
          { uuid: uuidOf("b"), id: "b", field: "note", missingFrom: "library", taken: "From B" },
        ],
        checks: [],
        timeOnly: [],
        otherIdentity: [],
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
    expect(out()).toContain(
      'a title (conflict, decided by --prefer)\n      taken:   "From A" (library)\n      dropped: "From B" (copy)\n'
    );
    expect(library()[0]?.title).toBe("From A");
    expect(library()[1]?.note).toBe("From B");
  });

  describe("before it writes", () => {
    const readLibrary = () => readFileSync(libraryPath, "utf-8");
    /** Only adds: the copy has all that the library has, and more */
    const addingCopy = () => [...library(), reference("d", {}, T1)];

    it("asks in a terminal after the plan, and says what is dropped", async () => {
      writeCopy("library-PC.json", cleanCopy());
      answer = true;
      await run({ yes: false });
      expect(questions).toEqual([
        "(keys dropped)",
        "This drops 1 value(s), 1 reference(s). Merge as shown?",
      ]);
      expect(process.exitCode).toBe(0);
      expect(titles()).toEqual(["From A", "Title b", "Title d"]);
    });

    it.each([false, null])("writes nothing if the answer is %s", async (given) => {
      writeCopy("library-PC.json", cleanCopy());
      const content = readLibrary();
      answer = given;
      await run({ yes: false });
      expect(out()).toContain("Values that are dropped: 1");
      expect(err()).toBe("Cancelled.\n");
      expect(process.exitCode).toBe(2);
      expect(readLibrary()).toBe(content);
    });

    it("asks also if nothing is dropped, but not if there is nothing to write", async () => {
      answer = false;
      await run({ yes: false });
      expect(questions).toEqual([]);
      writeCopy("library-PC.json", addingCopy());
      await run({ yes: false });
      expect(questions).toEqual(["(keys dropped)", "Merge as shown?"]);
      await run({ yes: false, dryRun: true });
      expect([questions, process.exitCode]).toEqual([[], 0]);
      await run({});
      expect([questions, process.exitCode]).toEqual([[], 0]);
    });

    it("needs --yes without a terminal if something is dropped", async () => {
      writeCopy("library-PC.json", cleanCopy());
      const content = readLibrary();
      await run({ yes: false });
      expect(process.exitCode).toBe(2);
      expect(err()).toContain("Nothing was changed: The merge drops 1 value(s), 1 reference(s)");
      expect(err()).toContain("--yes");
      expect(readLibrary()).toBe(content);
      await run({ yes: false, dryRun: true });
      expect(process.exitCode).toBe(0);
      await run({ yes: true });
      expect(process.exitCode).toBe(0);
      expect(readLibrary()).not.toBe(content);
    });

    it("needs --yes also for JSON in a terminal, and does not ask", async () => {
      writeCopy("library-PC.json", cleanCopy());
      answer = true;
      const { copies } = await runJson({ yes: false });
      expect(questions).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(copies[0]).toMatchObject({ status: "unconfirmed", needsYes: true });
      expect(copies[0].droppedValues).toEqual([
        {
          uuid: uuidOf("a"),
          id: "a",
          field: "title",
          taken: "From A",
          dropped: "Title a",
          droppedFrom: "copy",
        },
      ]);
    });

    it("writes without --yes and without a terminal if nothing is dropped", async () => {
      writeCopy("library-PC.json", addingCopy());
      await run({ yes: false });
      expect(process.exitCode).toBe(0);
      expect(library()).toHaveLength(4);
    });

    it("tells of all options that are missing at once; --yes stands for no other", async () => {
      const items = [reference("a", { title: "From B" }, T1)];
      writeCopy("library-PC.json", items);
      await run({ yes: false });
      expect(err()).toContain("--prefer library");
      expect(err()).toContain("--allow-removals");
      expect(err()).toContain("--yes");
      for (const options of [{}, { prefer: "copy" }, { allowRemovals: true }]) {
        await run(options);
        expect(process.exitCode).toBe(2);
        expect(library()).toHaveLength(3);
      }
      await run({ prefer: "copy", allowRemovals: true });
      expect(process.exitCode).toBe(0);
      expect(titles()).toEqual(["From B"]);
    });

    it("tells how to undo the merge, with the backup from before the first copy", async () => {
      writeCopy("library-PC.json", cleanCopy());
      writeCopy("library-PC2.json", [
        reference("a"),
        reference("b", { volume: "2" }, T1),
        reference("c"),
      ]);
      const content = readLibrary();
      const { backup } = await runJson();
      expect(gunzipSync(readFileSync(backup)).toString()).toBe(content);

      await update("a", { note: "later" });
      writeCopy("library-PC.json", [...library(), reference("e", {}, T1)]);
      await run({ keep: true });
      expect(out()).toMatch(/To undo the merge, decompress the backup .*: .*\.json\.gz"?\n/);
      expect(out()).toMatch(
        /To be able to merge again after that, tell ref that the merge was undone: ref conflicts ignore --undo library-PC\.json\nAnd merge again: ref conflicts merge\n$/
      );
    });

    it("names the library that it replaced as the backup, also if others wrote since the plan", async () => {
      writeCopy("library-PC.json", cleanCopy());
      const planned = readLibrary();
      let replaced = "";
      answer = true;
      whileAsked = async () => {
        writeFileSync(libraryPath, JSON.stringify(library(), null, 1));
        replaced = readLibrary();
      };
      await run({ yes: false });
      expect(process.exitCode).toBe(0);
      const path = readUndoSteps(out()).backup;
      expect(replaced).not.toBe(planned);
      expect(gunzipSync(readFileSync(path)).toString()).toBe(replaced);
    });

    it("writes nothing if the merge does something else after the answer", async () => {
      writeCopy("library-PC.json", cleanCopy());
      answer = true;
      whileAsked = () => update("b", { volume: "9" });
      await run({ yes: false });
      expect(process.exitCode).toBe(1);
      expect(err()).toContain("changed after the merge was planned");
      expect(library().find(({ id }) => id === "b")).toMatchObject({ volume: "9" });
      expect(library().find(({ id }) => id === "b")).not.toHaveProperty("note");
      expect(library().map(({ id }) => id)).toEqual(["a", "b", "c"]);
    });

    it("shows long values from where they differ, and says that they are shortened", async () => {
      const long = (end: string) => `${"x".repeat(5000)}${end}${"y".repeat(5000)}`;
      await update("b", { abstract: long("ours") });
      writeCopy("library-PC.json", [
        reference("a"),
        reference("b", { abstract: long("theirs") }, T1),
      ]);
      await run({ dryRun: true, prefer: "copy" });
      const lines = out().split("\n");
      expect(lines.find((line) => /dropped: .*xxxoursyyy/.test(line))).toMatch(
        /\[\.\.\.\].*\[\.\.\.\] \(shortened, \d+ characters\)/
      );
      expect(lines.find((line) => /taken: .*xxxtheirsyyy/.test(line))).toBeDefined();
      expect(out().length).toBeLessThan(3000);
    });
  });

  describe("the plan as it is shown", () => {
    const check = (checked_at: string, ...findings: { type: string; message: string }[]) => ({
      checked_at,
      status: findings[0]?.type ?? "ok",
      findings,
    });
    const withCustom = (item: ReturnType<typeof reference>, custom: Record<string, unknown>) => ({
      ...item,
      custom: { ...item.custom, ...custom },
    });
    const linesOf = (text: string) => text.split("\n");

    it("has one line for each text of a file", async () => {
      const hidden = "x\n  Added: 9\u001b[2J\u009b\u202e\u200b\u2028";
      const shown = "x<U+000A>  Added: 9<U+001B>[2J<U+009B><U+202E><U+200B><U+2028>";
      const items = [
        withCustom(reference("a", { [`${hidden}field`]: "n" }), { tags: [`${hidden}tag`] }),
        withCustom(reference("b", { note: hidden }, T1), {
          attachments: { directory: "d", files: [{ filename: `${hidden}file`, role: "other" }] },
        }),
        reference("c"),
        { ...reference("d", {}, T1), id: `${hidden}id` },
      ];
      writeCopy("library-PC.json", items);
      await run({ dryRun: true });
      const hasUnseen = () => [..."\u001b\u009b\u202e\u200b\u2028"].some((c) => out().includes(c));
      expect(hasUnseen()).toBe(false);
      expect(linesOf(out()).filter((line) => /^ {2}Added: /.test(line))).toEqual(["  Added: 1"]);
      for (const end of ["field", "tag", "file", "id"]) expect(out()).toContain(`${shown}${end}`);
      // In a JSON string, as all values
      expect(out()).toContain('"x\\n  Added: 9\\u001b[2J<U+009B><U+202E><U+200B><U+2028>"');

      await run({ dryRun: true, output: "json" });
      expect(hasUnseen()).toBe(false);
      expect(JSON.parse(out()).copies[0].added[0].id).toBe(`${hidden}id`);
    });

    it("tells a reference by an id that is shown, also in errors", async () => {
      const id = "x\nError: y\u202e";
      writeFileSync(
        libraryPath,
        JSON.stringify(
          Array.from({ length: 9 }, (_, i) => ({ ...reference(`r${i}`), id: `${id}${i}` }))
        )
      );
      const writeBase = () => {
        writeFileSync(join(testDir, "base.json"), content);
        return join(testDir, "base.json");
      };
      const content = readFileSync(libraryPath);
      await update(`${id}0`, { note: "n" });
      writeCopy(
        "library-PC.json",
        [reference("r0", {}, T0)].map((item) => ({ ...item, id: `${id}0` }))
      );
      await run({ prefer: "copy", base: writeBase() });
      expect(err()).toContain("x<U+000A>Error: y<U+202E>1");
      expect(linesOf(err()).some((line) => line.startsWith("Error: y"))).toBe(false);
    });

    it("does not count or write tags and files that are only in another order", async () => {
      const files = ["f", "g"].map((filename) => ({ filename, role: "other" }));
      const custom = (isTurned: boolean) => ({
        tags: isTurned ? ["y", "x"] : ["x", "y"],
        attachments: { directory: "d", files: isTurned ? [...files].reverse() : files },
      });
      writeFileSync(libraryPath, JSON.stringify([withCustom(reference("a"), custom(false))]));
      await update("a", { note: "n" });
      const before = readFileSync(libraryPath, "utf-8");
      const item = withCustom(reference("a", { note: "n" }), {
        ...custom(true),
        timestamp: library()[0]?.custom?.timestamp,
      });
      writeCopy("library-PC.json", [item]);
      await run({ yes: false });
      expect(out()).toContain("Nothing in it differs from the library.");
      expect(readFileSync(libraryPath, "utf-8")).toBe(before);
    });

    it("counts records of ref check in one line, and takes the later one", async () => {
      const names = Array.from({ length: 30 }, (_, i) => `r${i}`);
      const items = names.map((name) => reference(name));
      writeFileSync(libraryPath, JSON.stringify(items));
      const all = await Library.load(libraryPath);
      await all.write((draft) => {
        for (const { id } of items) draft.update(id, { custom: { check: check(T1) } } as never);
      });
      writeCopy(
        "library-PC.json",
        names.map((name) => withCustom(reference(name, {}, T1), { check: check("2026-03-01") }))
      );
      await run({ yes: false });
      expect(process.exitCode).toBe(0);
      expect(out()).toContain("Another record of 'ref check', and the later one is taken: 30\n");
      expect(linesOf(out()).length).toBeLessThan(12);
      expect(library()[0]?.custom?.check?.checked_at).toBe("2026-03-01");
    });

    it("names each reference with a finding that the later check does not have", async () => {
      const found = { type: "retracted", message: "Retracted in 2025" };
      await update("b", { custom: { check: check(T0, found) } } as never);
      writeCopy("library-PC.json", [
        reference("a"),
        withCustom(reference("b", {}, T1), { check: check(T1) }),
        reference("c"),
      ]);
      await run({ yes: false });
      expect(process.exitCode).toBe(2);
      expect(out()).toContain("or PMID: 1\n    b: RETRACTED: Retracted in 2025 (library)");
      expect(out()).toContain(
        "(library)\n    To check them again after the merge: ref check --days 0 <id>...\n"
      );
      expect(err()).toContain("1 finding(s) of 'ref check', as the plan shows");
      const { copies } = await runJson({ yes: false });
      expect(copies[0].checks[0]).toMatchObject({ takenFrom: "copy", droppedFindings: [found] });
    });

    it("names what of ref check 0.40.0 goes, each by its label, and notices", async () => {
      const types = ["withdrawn", "removed", "partially_retracted", "concern"];
      const old = {
        ...check(T0, ...types.map((type) => ({ type, message: `m-${type}` }))),
        identifiers: { DOI: "10.1/x" },
        notices: [{ type: "erratum", message: "Erratum published", doi: "10.1/e" }],
      };
      await update("b", { custom: { check: old } } as never);
      const failed = {
        ...check(T1),
        status: "unverified",
        unverified: [{ reason: "service_failed", source: "crossref", parts: ["updates"] }],
      };
      writeCopy("library-PC.json", [
        reference("a"),
        withCustom(reference("b", {}, T1), { check: failed }),
        reference("c"),
      ]);
      await run({ yes: false });
      expect(process.exitCode).toBe(2);
      expect(out()).toContain(
        "    b: WITHDRAWN: m-withdrawn; REMOVED: m-removed; PARTIALLY RETRACTED: m-partially_retracted; CONCERN: m-concern; notice: Erratum published (library)\n"
      );
      expect(err()).toContain("5 finding(s) of 'ref check'");
    });

    it("marks a conflict in which one side does not have the field", async () => {
      await update("b", { note: "From A" });
      writeCopy("library-PC.json", [reference("a"), reference("b"), reference("c", {}, T1)]);
      const baseFile = join(testDir, "base.json");
      writeFileSync(baseFile, JSON.stringify([{ ...reference("b"), note: "old" }]));
      await run({ prefer: "library", base: baseFile });
      expect(out()).toContain(
        'b note: "From A" (library; conflict, decided by --prefer: the copy does not have it)'
      );
    });

    it("tells of --yes together with a conflict, unless it will ask", async () => {
      writeCopy("library-PC.json", conflictingCopy());
      await run({ yes: false });
      expect(err()).toContain("--prefer library");
      expect(err()).toContain("so --yes is needed too");
      expect((await runJson({ yes: false })).copies[0].needsYes).toBe(true);
      await run({ yes: true });
      expect(err()).not.toContain("--yes");
      answer = true;
      await run({ yes: false });
      expect(err()).not.toContain("--yes");
    });

    it("says that several copies are merged in turn, and counts what both drop once", async () => {
      const items = [reference("a"), reference("b"), reference("c")];
      writeCopy("library-PC.json", [...items, reference("d", {}, T1)]);
      writeCopy("library-PC2.json", [...items, reference("e", {}, T1)]);
      answer = true;
      await run({ yes: false });
      expect(out()).toMatch(/^The copies are merged one after another\./);
      // Both have the title that the library has changed
      expect(out().match(/dropped: "Title a"/g)).toHaveLength(2);
      expect(questions).toEqual(["(keys dropped)", "This drops 1 value(s). Merge as shown?"]);
      expect(out()).toMatch(
        /decompress in the same way:\n {2}.*library-PC\.json\.gz"? -> .*library-PC\.json"?\n {2}.*PC2\.json\.gz"? -> .*library-PC2\.json"?\nThen tell ref that the merge was undone: ref conflicts ignore --undo library-PC\.json library-PC2\.json\nAnd merge again: ref conflicts merge\n$/
      );
    });
  });

  describe("asks about conflicts in a terminal", () => {
    const readLibrary = () => readFileSync(libraryPath, "utf-8");
    const ask = async (...given: string[]) => {
      choices = given;
      if (answer === undefined) answer = true;
      await run({ yes: false });
    };
    /** Conflicts in a (title, note) and b (title), and other changes of both */
    const writeConflicts = async () => {
      await update("a", { note: "Note A" });
      await update("b", { title: "B from A" });
      writeCopy("library-PC.json", [
        reference("a", { title: "From B", note: "Note B", volume: "7" }, "2027-01-01T00:00:00Z"),
        reference("b", { title: "B from B", volume: "8" }, "2027-01-01T00:00:00Z"),
        reference("c"),
      ]);
    };

    it("one by one, then shows the plan with the answers, and asks before it writes", async () => {
      await writeConflicts();
      await ask(COPYS, LIBRARYS, COPYS);

      expect(conflictQuestions.map(({ message }) => message)).toEqual([
        'Conflict 1/3 in library-PC.json: a "From A"\n  title\n    library: "From A"\n    copy:    "From B" (reference changed later)\nWhich value should the library have?',
        'Conflict 2/3 in library-PC.json: a "From A"\n  note\n    library: "Note A"\n    copy:    "Note B" (reference changed later)\nWhich value should the library have?',
        expect.stringMatching(/^Conflict 3\/3 in library-PC\.json: b "B from A"\n/),
      ]);
      expect(conflictQuestions.map(({ labels }) => labels)).toEqual([
        [LIBRARYS, COPYS, LEAVE, ALL_LIBRARYS, ALL_COPYS],
        [LIBRARYS, COPYS, LEAVE, ALL_LIBRARYS, ALL_COPYS],
        [LIBRARYS, COPYS, LEAVE],
      ]);
      const [before, after] = out().split("With your answers:\n");
      expect(before).toContain("  Conflicts: 3\n");
      expect(after).not.toContain("Conflicts:");
      expect(after).toContain(
        'a title (conflict, decided by your answer)\n      taken:   "From B" (copy)\n      dropped: "From A" (library)\n'
      );
      expect(after).toContain('dropped: "Note B" (copy)');
      expect(questions).toEqual(["(keys dropped)", "This drops 3 value(s). Merge as shown?"]);
      expect(process.exitCode).toBe(0);
      expect(library()).toMatchObject([
        { title: "From B", note: "Note A", volume: "7" },
        { title: "B from B", volume: "8" },
        {},
      ]);
      expect(existsSync(join(testDir, "library-PC.json"))).toBe(false);
    });

    it("and leaves a reference as it is, without its other questions, and names what goes", async () => {
      await writeConflicts();
      const before = library()[0];
      await ask(LEAVE, COPYS);
      expect(conflictQuestions.map(({ message }) => message.slice(0, 13))).toEqual([
        "Conflict 1/3 ",
        "Conflict 3/3 ",
      ]);
      expect(out()).toContain(
        "  Left as they are in the library, as you chose: all that the copy has otherwise is dropped: 1\n    a\n"
      );
      expect(out()).toContain(
        '    a volume\n      taken:   (none) (library)\n      dropped: "7" (copy)'
      );
      expect(library()).toMatchObject([before, { title: "B from B", volume: "8" }, {}]);
      expect(library()[0]).toEqual(before);
    });

    it("can take one side for a conflict and all that follow", async () => {
      await writeConflicts();
      await ask(LIBRARYS, ALL_COPYS);
      expect(conflictQuestions).toHaveLength(2);
      expect(library()).toMatchObject([
        { title: "From A", note: "Note B" },
        { title: "B from B" },
        {},
      ]);
    });

    it("tells if it is not certain which side changed it, and shows what cannot be seen", async () => {
      await update("b", { title: "Caf\u00e9\u202e" });
      // Not later than the ancestor
      writeCopy("library-PC.json", [
        reference("a"),
        reference("b", { title: "Cafe\u0301\u202e" }),
        reference("c"),
      ]);
      await ask("cancelled");
      expect(conflictQuestions[0]?.message).toMatch(
        /: b "Café<U\+202E>"\n {2}title \(not certain which side changed it\)\n {4}library: "Caf<U\+00E9><U\+202E>".*\n {4}copy: {4}"Cafe<U\+0301><U\+202E>"\n/
      );
    });

    it.each([
      ["Esc at the first question", ["cancelled"], true, 1],
      ["Ctrl+C at the first question", ["interrupted"], true, 1],
      ["Ctrl+C at the last question", [COPYS, COPYS, "interrupted"], true, 3],
      ["no at the confirmation", [ALL_COPYS], false, 1],
      ["Ctrl+C at the confirmation", [ALL_COPYS], null, 1],
    ])("and writes nothing after %s", async (_name, given, confirmation, asked) => {
      await writeConflicts();
      const before = readLibrary();
      answer = confirmation;
      await ask(...given);
      expect(conflictQuestions).toHaveLength(asked);
      expect(err()).toBe("Cancelled.\n");
      expect(process.exitCode).toBe(2);
      expect(readLibrary()).toBe(before);
      expect(existsSync(join(testDir, "library-PC.json"))).toBe(true);
      await handleConflictsListAction({}, globalOpts());
      expect(out()).not.toContain("merged");
    });

    it("and writes nothing after Ctrl+C before the confirmation appears", async () => {
      await writeConflicts();
      isInterrupted = true;
      await ask(ALL_COPYS);
      expect(questions).toEqual(["(keys dropped)"]);
      expect([err(), process.exitCode]).toEqual(["Cancelled.\n", 2]);
    });

    it("also with --yes, which skips only the confirmation", async () => {
      await writeConflicts();
      answer = true;
      choices = [ALL_COPYS];
      await run({ yes: true });
      expect(out()).toContain("With your answers:\n");
      expect(questions).toEqual([]);
      expect(titles()).toEqual(["From B", "B from B", "Title c"]);
    });

    it.each<[string, ConflictsMergeOptions]>([
      ["with --dry-run", { dryRun: true }],
      ["with -o json", { output: "json" }],
      ["with -o json and --yes", { output: "json", yes: true }],
    ])("but not %s", async (_name, options) => {
      await writeConflicts();
      answer = true;
      await run({ yes: false, ...options });
      expect([conflictQuestions, questions, process.exitCode]).toEqual([[], [], 2]);
      expect(err()).toContain("3 conflict(s) need a decision");
    });

    it("but not with --prefer", async () => {
      await writeConflicts();
      answer = true;
      await run({ yes: false, prefer: "copy" });
      expect(conflictQuestions).toEqual([]);
      expect(questions).toEqual(["(keys dropped)", "This drops 3 value(s). Merge as shown?"]);
      expect(process.exitCode).toBe(0);
    });

    it("but not if --allow-removals is missing, of any copy", async () => {
      await writeConflicts();
      writeCopy("library-PC2.json", [reference("a", { title: "Another" }, T1)]);
      const before = readLibrary();
      await ask();
      expect([conflictQuestions, questions, process.exitCode]).toEqual([[], [], 2]);
      expect(err()).toContain("--allow-removals");
      expect(err()).toContain("The command asks about each of them once nothing else is missing");
      expect(readLibrary()).toBe(before);
    });

    it("copy by copy, as the answers change the plans after them, and confirms once", async () => {
      const copyOf = (title: string) => [
        reference("a", { title }, T1),
        reference("b"),
        reference("c"),
      ];
      writeCopy("library-PC.json", copyOf("From B"));
      writeCopy("library-PC2.json", copyOf("From C"));
      utimesSync(join(testDir, "library-PC.json"), 1, 1);
      await ask(COPYS, LIBRARYS);
      expect(conflictQuestions.map(({ message }) => message.split("\n").slice(0, 4))).toEqual([
        [
          'Conflict 1/1 in library-PC.json: a "From A"',
          "  title",
          expect.stringContaining('"From A"'),
          expect.stringContaining('"From B"'),
        ],
        [
          'Conflict 1/1 in library-PC2.json: a "From B"',
          "  title",
          expect.stringContaining('"From B"'),
          expect.stringContaining('"From C"'),
        ],
      ]);
      expect(questions).toHaveLength(2);
      expect(out().split("With your answers:")[1]).toMatch(
        /library-PC\.json:\n[\s\S]*library-PC2\.json:\n/
      );
      expect(titles()[0]).toBe("From B");
      expect(process.exitCode).toBe(0);
      expect(readdirSync(testDir).sort()).toEqual(["backups", "library.json"]);
    });

    it("and writes nothing for any copy after Ctrl+C at a question about the second one", async () => {
      const copyOf = (title: string) => [
        reference("a", { title }, T1),
        reference("b"),
        reference("c"),
      ];
      writeCopy("library-PC.json", copyOf("From B"));
      writeCopy("library-PC2.json", copyOf("From C"));
      const before = readLibrary();
      await ask(COPYS, "interrupted");
      expect(conflictQuestions).toHaveLength(2);
      expect([err(), process.exitCode, readLibrary()]).toEqual(["Cancelled.\n", 2, before]);
    });

    it("and stops if others wrote meanwhile; what they wrote stays", async () => {
      await writeConflicts();
      whileAsked = () => update("c", { note: "Meanwhile" });
      await ask(ALL_COPYS);
      expect(process.exitCode).toBe(1);
      expect(err()).toContain("changed after the merge was planned");
      expect(library()).toMatchObject([{ title: "From A" }, {}, { note: "Meanwhile" }]);
      expect(existsSync(join(testDir, "library-PC.json"))).toBe(true);
    });
  });

  describe("after its merge, a copy", () => {
    const copyPath = () => join(testDir, "library-PC.json");
    const list = async () => {
      stdout.mockClear();
      await handleConflictsListAction({ output: "json" }, globalOpts());
      return JSON.parse(out()).copies;
    };

    it("is set aside, also without a terminal and with JSON, which has the path", async () => {
      writeCopy("library-PC.json", cleanCopy());
      const content = readFileSync(copyPath());
      const { copies } = await runJson();
      expect(copies[0].status).toBe("merged");
      expect(gunzipSync(readFileSync(copies[0].setAside))).toEqual(content);
      expect(existsSync(copyPath())).toBe(false);
      expect(await list()).toEqual([]);

      // The client gives the name to a new copy
      writeCopy("library-PC.json", [...library(), reference("e", {}, T1)]);
      expect(await list()).toMatchObject([{ merged: false }]);
      expect((await runJson({ keep: true })).copies[0]).not.toHaveProperty("setAside");
      expect(await list()).toMatchObject([{ merged: true }]);
    });

    it("stays if the merge is not written", async () => {
      writeCopy("library-PC.json", cleanCopy());
      await run({ yes: false });
      expect(process.exitCode).toBe(2);
      await run({ dryRun: true });
      expect(existsSync(copyPath())).toBe(true);
    });

    it("stays if it has changed meanwhile, and is named again", async () => {
      writeCopy("library-PC.json", cleanCopy());
      const changed = [...cleanCopy(), reference("e", {}, T1)];
      answer = true;
      whileAsked = async () => writeCopy("library-PC.json", changed);
      await run({ yes: false });
      expect(process.exitCode).toBe(0);
      expect(err()).toMatch(
        /^Warning: library-PC\.json was merged, but not set aside: library-PC\.json has changed since it was listed\..*\n$/
      );
      expect(out()).toContain("Merged library-PC.json into the library");
      expect(out()).not.toContain("Set aside");
      expect(JSON.parse(readFileSync(copyPath(), "utf-8"))).toEqual(changed);
      expect(await list()).toMatchObject([{ merged: false, verdict: "has-changes" }]);
    });

    it("counts as merged if it cannot be moved, with a warning", async () => {
      writeCopy("library-PC.json", cleanCopy());
      const folder = getLibraryBackupDirectory(libraryPath, backupDir);
      writeFileSync(join(folder, "conflict-copies"), "a file where the folder should be");
      await run();
      expect(process.exitCode).toBe(0);
      expect(err()).toMatch(/^Warning: library-PC\.json was merged, but not set aside: /);
      expect(err()).toContain("It is not named or merged again until it changes.");
      expect(out()).toContain("ref conflicts ignore --undo <file>");
      expect(titles()).toEqual(["From A", "Title b", "Title d"]);
      expect(await list()).toMatchObject([{ merged: true }]);
      await run();
      expect(out()).toBe("No conflict copy with changes to merge.\n");
    });

    /** Do what the output says about undoing the merge, and about merging again */
    const undoAsTold = async (text: string, meanwhile = async () => {}) => {
      const { backup, aside, names } = readUndoSteps(text);
      writeFileSync(libraryPath, gunzipSync(readFileSync(backup)));
      await meanwhile();
      for (const { stored, target } of aside) {
        writeFileSync(target, gunzipSync(readFileSync(stored)));
      }
      expect(names).not.toEqual([]);
      await handleConflictsIgnoreAction(names, { undo: true }, globalOpts());
    };

    it.each([
      "library (1).json",
      "library 2.json",
      "library (Taro's conflicted copy 2026-12-22).json",
    ])("names the files of %s for a shell, and can be undone with them", async (name) => {
      const path = join(testDir, name);
      writeCopy(name, conflictingCopy());
      const before = readFileSync(libraryPath);
      await run({ prefer: "copy" });
      const text = out();
      expect(text).toContain(` -> "${path}"\n`);
      expect(text).toContain(`ref conflicts ignore --undo "${name}"\n`);
      await undoAsTold(text);
      expect(readFileSync(libraryPath)).toEqual(before);
      expect(await list()).toMatchObject([{ name, merged: false }]);
      const { copies } = await runJson({ prefer: "copy" });
      expect(copies[0]).toMatchObject({ name, path, status: "merged" });
    });

    it("can be merged again as the text about undoing the merge says", async () => {
      writeCopy("library-PC.json", conflictingCopy());
      const before = readFileSync(libraryPath);
      const planned = await runJson({ dryRun: true, prefer: "copy" });
      await run({ prefer: "copy" });
      const merged = library();

      await undoAsTold(out());
      expect(readFileSync(libraryPath)).toEqual(before);
      expect(existsSync(copyPath())).toBe(true);

      const again = await runJson({ dryRun: true, prefer: "copy" });
      expect(again).toEqual(planned);
      await run({ prefer: "copy" });
      expect(process.exitCode).toBe(0);
      expect(library()).toEqual(merged);
    });

    /** As `ref` on another computer writes it: a merge can give exactly this content */
    const writeCopyByRef = async (name: string, changes: [string, Partial<CslItem>][]) => {
      const path = join(testDir, "other.json");
      writeFileSync(path, readFileSync(libraryPath));
      const opened = await Library.load(path, {
        backup: { directory: join(testDir, "other"), maxGenerations: 50, maxAgeDays: 365 },
      });
      for (const [id, fields] of changes) await opened.write((draft) => draft.update(id, fields));
      writeFileSync(join(testDir, name), readFileSync(path));
      rmSync(path);
    };

    const writeNotes = async (text: string, count: number) => {
      for (let i = 0; i < count; i++) await update("c", { note: `${text} ${i}` });
    };

    it.each(
      [1, 2].flatMap((copies) =>
        [false, true].flatMap((keep) =>
          [false, true].flatMap((before) =>
            [
              { between: 0, after: 0 },
              { between: 0, after: 1 },
              { between: 0, after: 25 },
              { between: 1, after: 0 },
              { between: 1, after: 1 },
            ].map((writes) => ({ copies, keep, before, ...writes }))
          )
        )
      )
    )(
      "is merged again after the undoing with the same questions and result: $copies copies, --keep: $keep, written before the undoing: $before, writes before ignore --undo: $between, after it: $after",
      async ({ copies, keep, before, between, after }) => {
        // In the format of ref, as the library is after a write
        await writeCopyByRef("library (1).json", [["b", { title: "First" }]]);
        if (copies === 2) {
          const changes = { title: "Second", note: "Note" };
          await writeCopyByRef("library (2).json", [["b", changes]]);
        }
        answer = true;
        const merge = async () => {
          choices = copies === 2 ? [COPYS] : [];
          await run({ yes: false, keep });
          expect(process.exitCode, err()).toBe(0);
          return { asked: [...conflictQuestions], text: out() };
        };
        const first = await merge();
        expect(first.asked).toHaveLength(copies - 1);
        const merged = library();
        expect(merged[1]?.title).toBe(copies === 2 ? "Second" : "First");

        if (before) await update("c", { note: "Later" });
        // Any command looks for copies
        await list();
        await undoAsTold(first.text, async () => {
          await writeNotes("Between", between);
          await list();
        });
        await writeNotes("After", after);
        const left = library()[2];
        expect((await list()).map(({ verdict }: { verdict: string }) => verdict)).toEqual(
          Array.from({ length: copies }, () => "has-changes")
        );

        const again = await merge();
        expect(again.asked).toEqual(first.asked);
        const [a, b, c] = library();
        expect([a, b]).toEqual(merged.slice(0, 2));
        expect(c).toEqual(between + after > 0 ? left : merged[2]);
      }
    );

    it("is merged again also long after the undoing, when backups from then are thinned out", async () => {
      await writeCopyByRef("library (1).json", [["b", { title: "First" }]]);
      await writeCopyByRef("library (2).json", [["b", { title: "Second" }]]);
      const folder = getLibraryBackupDirectory(libraryPath, backupDir);
      const content = readFileSync(join(testDir, "library (1).json"));
      answer = true;
      choices = [COPYS];
      await run({ yes: false });
      const text = out();
      await undoAsTold(text);
      // Hours ago: before the split, the split 10 minutes later, and the first copy's content after an hour
      const HOUR = 60 * 60 * 1000;
      const [state, split, merge] = listBackups(folder).reverse();
      expect(computeHash(content).startsWith(merge?.hash ?? "-")).toBe(true);
      const times = [5, 4.8, 3.9].map((hours) => Date.now() - hours * HOUR);
      for (const [i, backup] of [state, split, merge].entries()) {
        const time = new Date(times[i] ?? 0).toISOString().replace(/[-:.]/g, "");
        if (backup) renameSync(backup.path, join(folder, `${time}-${backup.hash}.json.gz`));
      }
      // The merge was between the last two
      const cachePath = join(folder, "conflict-copies.json");
      const cache = JSON.parse(readFileSync(cachePath, "utf-8"));
      expect(cache.merges).toHaveLength(2);
      for (const record of cache.merges) {
        Object.assign(record, { since: times[0], undone: Date.now() - 3 * HOUR });
      }
      writeFileSync(cachePath, JSON.stringify(cache));

      await writeNotes("After", 25);
      const left = listBackups(folder).map(({ hash }) => hash);
      expect(left).toContain(merge?.hash);
      expect(left.filter((hash) => hash === split?.hash)).toHaveLength(1);

      expect(await list()).toMatchObject([{ verdict: "has-changes" }, { verdict: "has-changes" }]);
      choices = [COPYS];
      await run({ yes: false });
      expect(process.exitCode, err()).toBe(0);
      expect(conflictQuestions).toHaveLength(1);
      expect(library()).toMatchObject([{}, { title: "Second" }, { note: "After 24" }]);
    });

    /** Undo the merge and put the copy back, but do not tell ref */
    const undoWithoutTelling = (text: string) => {
      const { backup, aside } = readUndoSteps(text);
      writeFileSync(libraryPath, gunzipSync(readFileSync(backup)));
      for (const { stored, target } of aside) {
        writeFileSync(target, gunzipSync(readFileSync(stored)));
      }
    };
    const ADVICE =
      /^Nothing to merge from "?library \(1\)\.json"?: it was merged already\. If you have restored the library from a backup since, or a sync client has replaced it, first run: ref conflicts ignore --undo "library \(1\)\.json"\n$/;

    it.each([false, true])(
      "in a known state only since its merge, is not said to miss nothing without ignore --undo, --keep: %s",
      async (keep) => {
        await writeCopyByRef("library (1).json", [["b", { title: "First" }]]);
        await run({ keep });
        const text = out();
        await update("c", { note: "Later" });
        undoWithoutTelling(text);
        // As before the merge: what it brought is certainly not there
        expect(await list()).toMatchObject([{ verdict: "has-changes", merged: false }]);
        expect(await notice()).toContain("library (1).json");
        await update("c", { note: "After" });
        expect(await list()).toMatchObject([{ verdict: "known-state", merged: true }]);
        expect(await notice()).toBe("");

        for (const files of [[], ["library (1).json"]]) {
          await run({}, files);
          expect([err(), process.exitCode]).toEqual([expect.stringMatching(ADVICE), 0]);
        }
        expect(library()[1]?.title).toBe("Title b");
        stdout.mockClear();
        await handleConflictsListAction({}, globalOpts());
        expect(out()).toContain("known state, merged");
        expect(out()).not.toContain("in a known state has the content");

        // Nothing is lost: it is kept, compressed
        await handleConflictsSetAsideAction([], {}, globalOpts());
        expect(existsSync(join(testDir, "library (1).json"))).toBe(false);
        expect(process.exitCode).toBe(0);
      }
    );

    it("with changes, put back without ignore --undo, is not merged but the advice is given", async () => {
      writeCopy("library (1).json", cleanCopy());
      await run();
      undoWithoutTelling(out());
      const before = readFileSync(libraryPath, "utf-8");
      expect(await list()).toMatchObject([{ verdict: "has-changes", merged: false }]);
      expect(await notice()).toContain("library (1).json");
      for (const files of [[], ["library (1).json"]]) {
        await run({}, files);
        expect([err(), process.exitCode]).toEqual([expect.stringMatching(ADVICE), 0]);
      }
      expect(readFileSync(libraryPath, "utf-8")).toBe(before);
    });

    const notice = async () => {
      const opened = await Library.load(libraryPath);
      stderr.mockClear();
      await noticeConflictCopies({ libraryPath, backupDirectory: backupDir, library: opened });
      return err();
    };

    it.each(["library-PC.json", "library (3).json"])(
      "counts as merged if a sync client brings it back as %s",
      async (name) => {
        writeCopy("library-PC.json", cleanCopy());
        await run();
        await update("b", { note: "Later" });
        writeCopy(name, cleanCopy());

        expect(await notice()).toBe("");
        expect(await list()).toMatchObject([{ name, verdict: "has-changes", merged: true }]);
        await handleConflictsSetAsideAction([name], {}, globalOpts());
        expect([existsSync(join(testDir, name)), process.exitCode]).toEqual([false, 0]);

        // Another content is a new copy
        writeCopy(name, conflictingCopy());
        expect(await notice()).toContain(name);
        expect(await list()).toMatchObject([{ merged: false }]);
      }
    );

    it("counts as merged with --keep also if the merge had nothing to write", async () => {
      writeCopy("library-PC.json", cleanCopy());
      await run({ keep: true });
      await handleConflictsIgnoreAction(["library-PC.json"], { undo: true }, globalOpts());
      expect(out()).toContain("If you are undoing the merge and have not yet restored the backup");
      const before = readFileSync(libraryPath, "utf-8");
      await run({ keep: true });
      expect(readFileSync(libraryPath, "utf-8")).toBe(before);
      expect([await notice(), await list()]).toMatchObject(["", [{ merged: true }]]);
    });

    it("has to be put back before ignore --undo, which says so", async () => {
      writeCopy("library-PC.json", cleanCopy());
      await run();
      stderr.mockClear();
      await handleConflictsIgnoreAction(["library-PC.json"], { undo: true }, globalOpts());
      expect(process.exitCode).toBe(1);
      expect(err()).toMatch(/is not a conflict copy.*\n.*first decompress it back into the folder/);
    });

    describe("whose merge is undone in another order, or with steps left out", () => {
      type Step = "restore" | "copies" | "undo" | "merge";
      const permute = (steps: Step[]): Step[][] =>
        steps.length === 0
          ? [[]]
          : steps.flatMap((step) =>
              permute(steps.filter((other) => other !== step)).map((rest) => [step, ...rest])
            );
      const STEPS: Step[] = ["restore", "copies", "undo", "merge"];
      const orders = [
        ...permute(STEPS),
        ...STEPS.flatMap((left) => permute(STEPS.filter((step) => step !== left))),
      ];
      const names = (copies: number) => ["library (1).json", "library (2).json"].slice(0, copies);

      /** @returns what does a step of the undoing of a merge of one or two copies */
      const mergeFirst = async (copies: number, keep: boolean) => {
        await writeCopyByRef("library (1).json", [["b", { title: "First" }]]);
        if (copies === 2) await writeCopyByRef("library (2).json", [["c", { title: "Second" }]]);
        const contents = names(copies).map((name) => readFileSync(join(testDir, name)));
        const before = readFileSync(libraryPath);
        await run({ keep });
        const steps: Record<Step, () => Promise<void>> = {
          restore: async () => writeFileSync(libraryPath, before),
          copies: async () => {
            for (const [i, name] of names(copies).entries()) {
              writeFileSync(join(testDir, name), contents[i] ?? "");
            }
          },
          undo: () => handleConflictsIgnoreAction(names(copies), { undo: true }, globalOpts()),
          merge: () => run({ keep }),
        };
        return steps;
      };
      type Between = "nothing" | "list" | "list and update";
      const casesWith = (betweens: Between[]) =>
        [1, 2].flatMap((copies) =>
          [false, true].flatMap((keep) => betweens.map((between) => ({ copies, keep, between })))
        );
      /** Each order in one of the cases, as a merge takes a while; with MERGE_ORDERS=all, in all of them */
      const spread = (all: Step[][], cases: ReturnType<typeof casesWith>) =>
        cases.map((given, i) => ({
          ...given,
          orders: all.filter(
            (_order, j) => process.env.MERGE_ORDERS === "all" || j % cases.length === i
          ),
        }));

      const doBetween: Record<Between, (step: Step) => Promise<void>> = {
        nothing: async () => {},
        list: async () => void (await list()),
        "list and update": async (step) => {
          await list();
          await update("a", { note: `After ${step}` });
        },
      };

      /** @returns puts the library and its backups back, without copies */
      const keepStart = () => {
        const start = readFileSync(libraryPath);
        const kept = join(testDir, "kept");
        cpSync(backupDir, kept, { recursive: true });
        return () => {
          rmSync(backupDir, { recursive: true, force: true });
          cpSync(kept, backupDir, { recursive: true });
          for (const name of names(2)) rmSync(join(testDir, name), { force: true });
          writeFileSync(libraryPath, start);
        };
      };

      /** Merge from the same start for each order, and do the steps in that order */
      const forEachOrder = async (
        {
          copies,
          keep,
          between,
          orders,
        }: { copies: number; keep: boolean; between: Between; orders: Step[][] },
        finish: (steps: Record<Step, () => Promise<void>>) => Promise<void>
      ) => {
        const reset = keepStart();
        for (const order of orders) {
          reset();
          const steps = await mergeFirst(copies, keep);
          for (const step of order) {
            await steps[step]();
            await doBetween[between](step);
          }
          await finish(steps);
          expect(process.exitCode, order.join()).toBe(0);
          expect(titles(), order.join()).toEqual([
            "From A",
            "First",
            copies === 2 ? "Second" : "Title c",
          ]);
        }
      };

      it.each(spread(orders, casesWith(["nothing", "list", "list and update"])))(
        "is merged once the steps are followed: $copies copies, --keep: $keep, $between between the steps",
        { timeout: 180_000 },
        (given) =>
          forEachOrder(given, async (steps) => {
            for (const step of STEPS) await steps[step]();
          })
      );

      // Both files are back, in whatever order; only the word about it is missing or early
      const back = [...permute(["restore", "copies"]), ...permute(["restore", "copies", "undo"])];
      it.each(spread([...back, ...back.slice().reverse()], casesWith(["nothing", "list"])))(
        "is merged by following the advice of merge: $copies copies, --keep: $keep, $between between the steps",
        { timeout: 180_000 },
        (given) =>
          forEachOrder(given, async (steps) => {
            await steps.merge();
            // One after another, as if only one was followed at first
            const told = [...err().matchAll(/first run: ref conflicts ignore --undo "([^"]+)"\n/g)];
            for (const [, name = ""] of told) {
              await handleConflictsIgnoreAction([name], { undo: true }, globalOpts());
              await steps.merge();
            }
          })
      );
    });

    it("no longer has its exit code changed by Ctrl+C once it is merged", async () => {
      writeCopy("library-PC.json", conflictingCopy());
      await run();
      expect([process.exitCode, isInterruptionIgnored]).toEqual([2, false]);
      await run({ prefer: "copy" });
      expect([process.exitCode, isInterruptionIgnored]).toEqual([0, true]);
    });

    /** Ctrl+C while the library is being written: the merge is saved */
    const interruptWrite = () => {
      const write = Library.prototype.write;
      return vi.spyOn(Library.prototype, "write").mockImplementation(async function (
        this: Library,
        ...args
      ) {
        const result = await write.apply(this, args);
        interruption.abort(new Error("Interrupted by SIGINT. The change was not saved"));
        return result;
      } as typeof write);
    };

    it.each([false, true])(
      "is recorded and moved also after Ctrl+C during the write, --keep: %s",
      async (keep) => {
        writeCopy("library-PC.json", cleanCopy());
        const spy = interruptWrite();
        try {
          await run({ keep });
        } finally {
          spy.mockRestore();
        }
        expect([err(), process.exitCode]).toEqual(["", 0]);
        expect(existsSync(copyPath())).toBe(keep);
        interruption = new AbortController();
        expect(await list()).toMatchObject(keep ? [{ merged: true }] : []);
      }
    );

    it("can be merged again as told also if it could not be forgotten", async () => {
      writeCopy("library-PC.json", cleanCopy());
      isForgetRefused = true;
      await run();
      expect(err()).toMatch(/could not be removed: EBUSY: the cache is locked\. Once/);
      const text = out();
      const merged = library();
      await undoAsTold(text);
      expect(await list()).toMatchObject([{ merged: false, verdict: "has-changes" }]);
      isForgetRefused = false;
      await run();
      expect(library()).toEqual(merged);
    });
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

  it("counts references of which only the time is later apart from the others", async () => {
    writeCopy("library-PC.json", [reference("a"), reference("b", {}, T1), reference("c")]);
    await run();
    expect(out()).toContain(
      "  Only the time of the last change differs, and the later one is taken: 1\n"
    );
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

  describe("a copy in a known state", () => {
    const NAME = "library (1).json";
    const WHY =
      "  What was removed from the library since then comes back, and you decide about each field that differs (no common ancestor is used, as the library has had this content)\n";
    const copyLibrary = (name = NAME) =>
      writeFileSync(join(testDir, name), readFileSync(libraryPath));
    const setTime = (name: string, time: string) =>
      utimesSync(join(testDir, name), new Date(time), new Date(time));
    const list = async () => {
      stdout.mockClear();
      await handleConflictsListAction({ output: "json" }, globalOpts());
      return JSON.parse(out()).copies;
    };
    const backupOf = (path: string) => {
      const hash = computeHash(readFileSync(path));
      const directory = getLibraryBackupDirectory(libraryPath, backupDir);
      const backup = listBackups(directory).find((entry) => hash.startsWith(entry.hash));
      if (!backup) throw new Error("No backup has this content");
      return backup.path;
    };
    /** The version that a sync client puts in the place of the library: without what was changed here */
    const replaceLibrary = (items: unknown[] = [reference("a"), reference("b"), reference("c")]) =>
      writeFileSync(libraryPath, JSON.stringify(items));

    /**
     * Changes a and adds x and a tag here, writes on, and gets another version by sync, which has none of
     * it. Then the version with the changes is put beside the library, from the version history
     */
    const loseChanges = async (replacement?: unknown[]) => {
      await update("b", { custom: { tags: ["mine"] } as never });
      await add(reference("x"));
      copyLibrary();
      await update("c", { note: "Written on" });
      replaceLibrary(replacement);
    };

    it("is merged two-way if it is named, so that changes gone from the library come back", async () => {
      await loseChanges();
      expect(await list()).toMatchObject([{ name: NAME, verdict: "known-state" }]);

      const { copies } = await runJson({ dryRun: true, prefer: "copy" }, [NAME]);
      expect(copies).toMatchObject([
        {
          base: null,
          status: "planned",
          removed: [],
          omitted: [],
          added: [{ id: "x", wasInBackup: true }],
          conflicts: [{ id: "a", field: "title", library: "Title a", copy: "From A" }],
        },
      ]);

      choices = [COPYS];
      answer = true;
      await run({ yes: false }, [NAME]);
      expect([err(), process.exitCode]).toEqual(["", 0]);
      expect(conflictQuestions).toHaveLength(1);
      expect(out()).toContain(WHY);
      expect(out()).toContain(
        "  Tags and attachments that come back, as the library does not have them now: 1\n    b custom.tags: mine (copy)\n"
      );
      expect(out()).not.toContain("Values that only one side has, kept");
      expect(out()).toContain("Added again");
      expect(titles()).toEqual(["From A", "Title b", "Title c", "Title x"]);
      expect(library()[1]?.custom?.tags).toEqual(["mine"]);
      // Set aside as any other
      expect(existsSync(join(testDir, NAME))).toBe(false);
    });

    it("is left out if it is not named", async () => {
      await loseChanges();
      const before = readFileSync(libraryPath);
      await run();
      expect([out(), err()]).toEqual(["No conflict copy with changes to merge.\n", ""]);
      expect(readFileSync(libraryPath)).toEqual(before);
    });

    it("has nothing to merge if it is the same as the library", async () => {
      copyLibrary();
      for (const options of [{}, { base: false }]) {
        await run(options, [NAME]);
        expect(err()).toBe(`Nothing to merge from ${NAME}: it is the same as the library now.\n`);
        expect(process.exitCode).toBe(0);
      }
      expect(existsSync(join(testDir, NAME))).toBe(true);
    });
    it.each([undefined, true])(
      "has nothing to merge if the library has all of it, terminal: %s",
      async (terminal) => {
        answer = terminal;
        copyLibrary();
        await add(reference("d"));
        const before = readFileSync(libraryPath);

        await run({ yes: false }, [NAME]);
        expect(err()).toBe(
          `Nothing to merge from ${NAME}: the library has all that is in it. To move it out of the folder: ref conflicts set-aside "${NAME}"\n`
        );
        expect([process.exitCode, questions]).toEqual([0, []]);
        expect(await runJson({}, [NAME])).toMatchObject({ copies: [] });
        expect(readFileSync(libraryPath)).toEqual(before);
        expect(existsSync(join(testDir, NAME))).toBe(true);
      }
    );

    describe("of which another copy of the run brings all", () => {
      const SECOND = "library (2).json";
      const NOTHING_LEFT = `Nothing to merge from ${SECOND}: nothing is left to merge from it after the copies before it.\n`;
      const HAS_ALL = `Nothing to merge from ${SECOND}: the library has all that is in it. To move it out of the folder: ref conflicts set-aside "${SECOND}"\n`;
      const files = [NAME, SECOND];
      beforeEach(async () => {
        await loseChanges([reference("a", { title: "From A" }), reference("b"), reference("c")]);
        writeFileSync(join(testDir, SECOND), readFileSync(join(testDir, NAME)));
        setTime(NAME, "2026-03-01T00:00:00Z");
        setTime(SECOND, "2026-03-02T00:00:00Z");
      });

      it("does not say that the library has it before that is written", async () => {
        await run({ dryRun: true }, files);
        expect([process.exitCode, err()]).toEqual([0, NOTHING_LEFT]);

        // Refused, as a third one has a conflict
        writeCopy("library-PC.json", [
          reference("a", { title: "Theirs" }, T1),
          reference("b"),
          reference("c"),
        ]);
        await run({ base: false }, [...files, "library-PC.json"]);
        expect(process.exitCode).toBe(2);
        expect(err()).toContain(NOTHING_LEFT);
        expect(err()).not.toContain("the library has all");
        rmSync(join(testDir, "library-PC.json"));

        answer = false;
        await run({ yes: false }, files);
        expect([process.exitCode, err()]).toEqual([2, `${NOTHING_LEFT}Cancelled.\n`]);
      });

      it("says so once it is written, also after the question", async () => {
        const before = readFileSync(libraryPath);
        const content = readFileSync(join(testDir, NAME));
        await run({}, files);
        expect([process.exitCode, err()]).toEqual([0, HAS_ALL]);
        expect(titles()).toContain("Title x");

        writeFileSync(libraryPath, before);
        writeFileSync(join(testDir, NAME), content);
        setTime(NAME, "2026-03-01T00:00:00Z");
        await handleConflictsIgnoreAction(files, { undo: true }, globalOpts());
        answer = true;
        await run({ yes: false }, files);
        expect([process.exitCode, err()]).toEqual([0, NOTHING_LEFT + HAS_ALL]);
      });
    });

    it("can be merged again if the library is replaced again, without restoring a backup", async () => {
      await loseChanges();
      const content = readFileSync(join(testDir, NAME));
      await run({ prefer: "copy" }, [NAME]);
      await update("c", { note: "Later" });
      replaceLibrary([reference("a"), reference("b", { note: "Again" }), reference("c")]);
      writeFileSync(join(testDir, NAME), content);
      stdout.mockClear();
      await handleConflictsListAction({}, globalOpts());
      expect(out()).toContain(
        "If you have restored the library from a backup since, or a sync client has replaced it,"
      );
      await run({}, [NAME]);
      expect(err()).toContain("or a sync client has replaced it, first run: ref conflicts ignore");
      stdout.mockClear();
      await handleConflictsIgnoreAction([NAME], { undo: true }, globalOpts());
      expect(out()).toContain("If you are undoing the merge and have not yet restored the backup");
      await run({ prefer: "copy" }, [NAME]);
      expect(process.exitCode).toBe(0);
      expect(titles()).toEqual(["From A", "Title b", "Title c", "Title x"]);
    });

    it("has nothing to merge if only uuids and times were given since", async () => {
      // Not written by ref: its first write gives uuids and times
      const { custom: _custom, ...plain } = reference("plain");
      replaceLibrary([plain]);
      copyLibrary();
      await add(reference("d"));
      expect(await list()).toMatchObject([{ verdict: "known-state" }]);
      await run({}, [NAME]);
      expect(err()).toContain("the library has all that is in it");
      expect(existsSync(join(testDir, NAME))).toBe(true);
    });

    it("keeps to --base, but not to one with its own content", async () => {
      await loseChanges();
      const own = backupOf(join(testDir, NAME));
      const before = readFileSync(libraryPath);
      for (const base of [own, join(testDir, NAME)]) {
        await run({ base, prefer: "copy" }, [NAME]);
        expect(process.exitCode).toBe(1);
        expect(err()).toContain(`The file given with --base has the same content as ${NAME}`);
        expect(err()).toContain("little or nothing would be taken from the copy");
        expect(readFileSync(libraryPath)).toEqual(before);
      }
      // The oldest one, which the library is like again: all that differs was changed in the copy
      const backups = listBackups(getLibraryBackupDirectory(libraryPath, backupDir));
      const { path = "" } = backups.at(-1) ?? {};
      const { copies } = await runJson({ base: path, dryRun: true }, [NAME]);
      expect(copies).toMatchObject([{ base: { path }, conflicts: [], added: [{ id: "x" }] }]);
    });

    it("comes after the copies with changes, whatever its time, and gives back what they remove", async () => {
      rmSync(backupDir, { recursive: true });
      const all = [reference("a"), reference("b"), reference("c"), reference("x")];
      replaceLibrary(all);
      await update("a", { title: "From A" });
      copyLibrary();
      setTime(NAME, "2026-03-01T00:00:00Z");
      await update("a", { note: "Written on" });
      // The other computer has removed x and changed c
      writeCopy("library-PC.json", [...all.slice(0, 2), reference("c", { note: "Theirs" }, T1)]);

      const files = [NAME, "library-PC.json"];
      const { copies } = await runJson({ prefer: "library" }, files);
      expect(process.exitCode).toBe(0);
      expect(copies).toMatchObject([
        { name: "library-PC.json", base: { differences: 2 }, removed: [{ id: "x" }] },
        { name: NAME, base: null, added: [{ id: "x", wasInBackup: true }] },
      ]);
      expect(library()).toMatchObject([
        { title: "From A", note: "Written on" },
        { id: "b" },
        { note: "Theirs" },
        { id: "x" },
      ]);
    });

    it("is merged in its own way beside a copy with changes", async () => {
      await loseChanges();
      writeCopy("library-PC.json", [
        reference("a"),
        reference("b"),
        reference("c", { note: "Theirs" }, T1),
      ]);
      setTime(NAME, "2026-03-01T00:00:00Z");
      const files = [NAME, "library-PC.json"];
      const { copies } = await runJson({ dryRun: true, prefer: "library" }, files);
      expect(copies).toMatchObject([
        { name: "library-PC.json", base: { path: expect.any(String) } },
        { name: NAME, base: null, added: [{ id: "x" }] },
      ]);
      await run({ prefer: "library" }, files);
      expect(process.exitCode).toBe(0);
      expect(titles()).toEqual(["Title a", "Title b", "Title c", "Title x"]);
      expect(library()[2]?.note).toBe("Theirs");
      expect(out()).toMatch(
        /And merge again: ref conflicts merge library-PC\.json "library \(1\)\.json"\n/
      );
    });

    it("needs no --allow-removals itself, but is not written if another copy does", async () => {
      rmSync(backupDir, { recursive: true });
      const many = Array.from({ length: 12 }, (_, i) => reference(`r${i}`));
      replaceLibrary(many);
      await update("r0", { note: "Here" });
      copyLibrary();
      await update("r0", { note: "Later" });
      replaceLibrary(many.slice(0, 3));
      await run({ prefer: "library", dryRun: true }, [NAME]);
      expect([process.exitCode, err()]).toEqual([0, ""]);

      replaceLibrary(many);
      await update("r0", { note: "Later" });
      const before = readFileSync(libraryPath);
      writeCopy("library-PC.json", many.slice(0, 3));
      await run({ prefer: "library" }, [NAME, "library-PC.json"]);
      expect(process.exitCode).toBe(2);
      expect(err()).toContain("--allow-removals");
      expect(readFileSync(libraryPath)).toEqual(before);
    });

    it.each([false, true])(
      "counts as merged after that, and can be merged again after the undoing, --keep: %s",
      async (keep) => {
        await loseChanges();
        const content = readFileSync(join(testDir, NAME));
        const before = readFileSync(libraryPath);
        await run({ prefer: "copy", keep }, [NAME]);
        const text = out();
        const merged = library();
        expect(titles()).toContain("Title x");

        // Also if a sync client brings it back
        writeFileSync(join(testDir, NAME), content);
        expect(await list()).toMatchObject([{ verdict: "known-state", merged: true }]);
        await run({ prefer: "copy" }, [NAME]);
        expect(err()).toContain("it was merged already");

        writeFileSync(libraryPath, before);
        await run({ prefer: "copy" }, [NAME]);
        expect(err()).toContain("first run: ref conflicts ignore --undo");
        const { names } = readUndoSteps(text);
        await handleConflictsIgnoreAction(names, { undo: true }, globalOpts());
        // Without its name, it would be left out
        expect(text).toContain(`And merge again: ref conflicts merge "${NAME}"\n`);
        await run({ prefer: "copy" }, [NAME]);
        expect(process.exitCode).toBe(0);
        expect(library()).toEqual(merged);
      }
    );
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

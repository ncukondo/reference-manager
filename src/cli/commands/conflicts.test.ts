import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withLibraryLock } from "../../core/library-lock";
import type { ConflictCopy } from "../../features/conflict-copies/find";
import { formatConflictCopyNotice } from "../../features/conflict-copies/notice";
import { getLibraryBackupDirectory } from "../../utils/backup";
import { displayWidth } from "../../utils/display-width";
import {
  formatConflictsList,
  formatFileArgument,
  handleConflictsIgnoreAction,
  handleConflictsListAction,
  handleConflictsSetAsideAction,
  suggestCommand,
} from "./conflicts";

/** Hold the library's lock, as another command would, until the function returned is called */
async function holdLock(libraryPath: string): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    const held = withLibraryLock(
      libraryPath,
      { signal: new AbortController().signal },
      () =>
        new Promise<void>((done) => {
          resolve(async () => {
            done();
            await held;
          });
        })
    );
    held.catch(reject);
  });
}

const reference = (title: string) => ({
  id: "a",
  type: "book",
  title,
  custom: {
    uuid: "0a1b2c3d-1111-4222-8333-444455556666",
    created_at: "2026-01-01T00:00:00.000Z",
    timestamp: "2026-01-01T00:00:00.000Z",
  },
});

describe("ref conflicts", () => {
  let testDir: string;
  let libraryPath: string;
  let backupDir: string;
  let stdout: MockInstance<typeof process.stdout.write>;
  let stderr: MockInstance<typeof process.stderr.write>;
  const globalOpts = () => ({ library: libraryPath, backupDir });
  const out = () => stdout.mock.calls.map((call) => String(call[0])).join("");
  const err = () => stderr.mock.calls.map((call) => String(call[0])).join("");
  const setAsideDir = () =>
    join(getLibraryBackupDirectory(libraryPath, backupDir), "conflict-copies");

  const writeCopy = (name: string, content: string, day: number) => {
    const path = join(testDir, name);
    writeFileSync(path, content);
    const time = new Date(2026, 11, day, 10, 31);
    utimesSync(path, time, time);
    return path;
  };

  beforeEach(() => {
    testDir = realpathSync.native(mkdtempSync(join(tmpdir(), "conflicts-command-")));
    libraryPath = join(testDir, "library.json");
    backupDir = join(testDir, "backups");
    writeFileSync(libraryPath, JSON.stringify([reference("Library")]));
    stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    process.exitCode = undefined;
  });

  afterEach(() => {
    stdout.mockRestore();
    stderr.mockRestore();
    process.exitCode = undefined;
    rmSync(testDir, { recursive: true, force: true });
  });

  describe("list", () => {
    it("says that there are none", async () => {
      await handleConflictsListAction({}, globalOpts());

      expect(out()).toBe(`No conflict copies beside ${libraryPath}.\n`);
      expect(process.exitCode).toBe(0);
    });

    it("lists copies with their verdicts and what to do", async () => {
      writeCopy("library-DESKTOP-1AB2C3D.json", JSON.stringify([reference("Changed")]), 20);
      writeCopy("library 2.json", readFileSync(libraryPath, "utf-8"), 21);
      writeCopy("library-2024.json", JSON.stringify([{ id: "x", type: "book" }]), 22);

      await handleConflictsListAction({}, globalOpts());

      const text = out();
      expect(text).toContain(`Files beside ${libraryPath} that may be sync conflict copies:`);
      expect(text).toMatch(/library-DESKTOP-1AB2C3D\.json +has changes +2026-12-20 10:31/);
      expect(text).toMatch(/library 2\.json +known state +2026-12-21 10:31/);
      expect(text).toMatch(/library-2024\.json +not a library +2026-12-22 10:31/);
      expect(text).toContain("ref conflicts merge --dry-run <file>");
      expect(text).toContain("the content that the library has, or had before, on this computer");
      expect(text).toContain("If the library now lacks a change that is in one");
      expect(text).not.toContain("nothing in it is missing");
      expect(text).toContain("ref conflicts set-aside --force <file>");
      expect(text).toContain("Do not merge or set aside a file that you named yourself");
      expect(text).toContain("ref conflicts ignore --by-name <file>");
      expect(text.indexOf("DESKTOP")).toBeLessThan(text.indexOf("library 2.json"));
      expect(err()).toBe("");
      expect(process.exitCode).toBe(0);
    });

    it("gives JSON with -o json", async () => {
      const path = writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsListAction({ output: "json" }, globalOpts());

      expect(JSON.parse(out())).toEqual({
        library: libraryPath,
        copies: [
          {
            name: "library-PC.json",
            path,
            verdict: "has-changes",
            ignored: false,
            ignoredByName: false,
            nameMarkLapsed: false,
            merged: false,
            size: expect.any(Number),
            modified: new Date(2026, 11, 20, 10, 31).toISOString(),
          },
        ],
      });
    });

    it("lists an unreadable copy", async () => {
      writeCopy("library-PC.json", '[{"id": "a", "ti', 20);

      await handleConflictsListAction({}, globalOpts());

      expect(out()).toMatch(/library-PC\.json +unreadable/);
      expect(out()).toContain("may still be writing");
    });

    it("lists the copies of a library that cannot be loaded, and exits like ref list", async () => {
      writeFileSync(libraryPath, "[{ damaged");
      writeCopy("library-PC.json", JSON.stringify([reference("Good version")]), 20);

      await handleConflictsListAction({}, globalOpts());

      expect(out()).toMatch(/library-PC\.json +has changes/);
      // Neither can be done until the library can be loaded
      expect(out()).toContain("The library cannot be loaded");
      expect(out()).not.toContain("set-aside --force");
      expect(out()).not.toContain("ref conflicts ignore");
      expect(err()).toContain("Error: ");
      expect(process.exitCode).toBe(4);
    });

    it("lines up names with wide characters", async () => {
      writeCopy("library-山田のノートPC.json", JSON.stringify([reference("Changed")]), 20);
      writeCopy("library-DESKTOP.json", JSON.stringify([reference("Changed 2")]), 21);

      await handleConflictsListAction({}, globalOpts());

      const rows = out()
        .split("\n")
        .filter((line) => line.startsWith("  library-"));
      const columnOfVerdict = (row: string) =>
        displayWidth(row.slice(0, row.indexOf("has changes")));
      expect(rows).toHaveLength(2);
      expect(columnOfVerdict(rows[0] ?? "")).toBe(columnOfVerdict(rows[1] ?? ""));
    });

    it("advises no ignoring by name for a copy that a sync client named", async () => {
      writeCopy("library (1).json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsListAction({}, globalOpts());

      expect(out()).toContain("give\nit a name of your own, or set it aside");
      expect(out()).not.toContain("--by-name");
      expect(out()).not.toContain("ignore it by name");
    });

    it("rejects an unknown output format", async () => {
      await handleConflictsListAction({ output: "yaml" }, globalOpts());

      expect(err()).toContain("Error: Unknown output format 'yaml'");
      expect(process.exitCode).toBe(1);
    });
  });

  describe("set-aside", () => {
    it("sets aside all copies in a known state without arguments", async () => {
      const known = writeCopy("library 2.json", readFileSync(libraryPath, "utf-8"), 21);
      const changed = writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsSetAsideAction([], {}, globalOpts());

      expect(existsSync(known)).toBe(false);
      expect(existsSync(changed)).toBe(true);
      expect(readdirSync(setAsideDir())).toEqual([expect.stringMatching(/-library 2\.json\.gz$/)]);
      expect(out()).toMatch(/^Set aside library 2\.json: .+library 2\.json\.gz\n$/);
      expect(process.exitCode).toBe(0);
    });

    it("sets aside only copies in a known state with --force and without files", async () => {
      const known = writeCopy("library 2.json", readFileSync(libraryPath, "utf-8"), 20);
      const changed = writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 21);

      await handleConflictsSetAsideAction([], { force: true }, globalOpts());

      expect(existsSync(known)).toBe(false);
      expect(existsSync(changed)).toBe(true);
      expect(process.exitCode).toBe(0);
    });

    it("says when there is nothing to set aside", async () => {
      writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsSetAsideAction([], {}, globalOpts());

      expect(out()).toBe("");
      expect(err()).toContain("No copy in a known state to set aside.");
      expect(process.exitCode).toBe(0);
    });

    it("refuses a copy with changes without --force, and changes nothing", async () => {
      const known = writeCopy("library 2.json", readFileSync(libraryPath, "utf-8"), 21);
      const changed = writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsSetAsideAction(["library 2.json", "library-PC.json"], {}, globalOpts());

      expect(existsSync(known)).toBe(true);
      expect(existsSync(changed)).toBe(true);
      expect(err()).toContain("library-PC.json has changes that may not be in the library");
      expect(err()).toContain("--force");
      expect(process.exitCode).toBe(1);
    });

    it("sets aside a copy with changes with --force, named by path", async () => {
      const changed = writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsSetAsideAction([changed], { force: true }, globalOpts());

      expect(existsSync(changed)).toBe(false);
      expect(process.exitCode).toBe(0);
    });

    it("refuses a file that is not a copy beside the library", async () => {
      const elsewhere = join(testDir, "sub");
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, "library-PC.json"), "[]");

      await handleConflictsSetAsideAction(
        [join(elsewhere, "library-PC.json"), "notes.txt"],
        { force: true },
        globalOpts()
      );

      expect(err()).toContain(
        `${join(elsewhere, "library-PC.json")} is not a conflict copy beside`
      );
      expect(err()).toContain("notes.txt is not a conflict copy beside");
      expect(existsSync(join(elsewhere, "library-PC.json"))).toBe(true);
      expect(process.exitCode).toBe(1);
    });
  });

  it("finds a copy named in another case", async () => {
    const changed = writeCopy("library-PC.json", JSON.stringify([reference("Changed")]), 20);

    await handleConflictsSetAsideAction(["LIBRARY-pc.json"], { force: true }, globalOpts());

    expect(existsSync(changed)).toBe(false);
    expect(process.exitCode).toBe(0);
  });

  it("does not guess between copies that differ only in case", async () => {
    writeCopy("library-PC.json", JSON.stringify([reference("A")]), 20);
    writeCopy("library-pc.json", JSON.stringify([reference("B")]), 21);
    // Case-insensitive file systems cannot hold both
    if (readdirSync(testDir).filter((name) => name.startsWith("library-")).length < 2) return;

    await handleConflictsSetAsideAction(["LIBRARY-PC.json"], { force: true }, globalOpts());

    expect(err()).toContain(
      "LIBRARY-PC.json can mean more than one copy: library-PC.json, library-pc.json."
    );
    expect(process.exitCode).toBe(1);
  });

  it("refuses to set aside or ignore while the library cannot be loaded", async () => {
    writeFileSync(libraryPath, "[{ damaged");
    const known = writeCopy("library 2.json", JSON.stringify([reference("Library")]), 21);

    await handleConflictsSetAsideAction([], { force: true }, globalOpts());

    expect(existsSync(known)).toBe(true);
    expect(err()).toContain("Run 'ref conflicts' to list the copies");
    expect(process.exitCode).toBe(4);
  });

  describe("ignore", () => {
    it("silences the notice for a copy until it changes, and --undo takes that back", async () => {
      writeCopy("library-old.json", JSON.stringify([reference("Old")]), 20);

      await handleConflictsIgnoreAction(["library-old.json"], {}, globalOpts());
      expect(out()).toBe("Ignoring library-old.json until it changes.\n");
      stdout.mockClear();
      await handleConflictsListAction({ output: "json" }, globalOpts());
      expect(JSON.parse(out()).copies[0].ignored).toBe(true);

      stdout.mockClear();
      await handleConflictsIgnoreAction(["library-old.json"], { undo: true }, globalOpts());
      expect(out()).toBe("No longer ignoring library-old.json.\n");
      stdout.mockClear();
      await handleConflictsListAction({ output: "json" }, globalOpts());
      expect(JSON.parse(out()).copies[0].ignored).toBe(false);
      expect(process.exitCode).toBe(0);
    });

    it("ignores a file by name whatever its content with --by-name", async () => {
      const path = writeCopy("library-thesis.json", JSON.stringify([reference("Thesis")]), 20);

      await handleConflictsIgnoreAction(["library-thesis.json"], { byName: true }, globalOpts());
      expect(out()).toBe("Ignoring library-thesis.json by name, whatever its content.\n");
      writeFileSync(path, JSON.stringify([reference("Thesis, changed")]));
      stdout.mockClear();
      await handleConflictsListAction({}, globalOpts());

      expect(out()).toMatch(/library-thesis\.json +has changes, ignored by name/);
      expect(out()).not.toContain("set-aside --force");
      expect(process.exitCode).toBe(0);
    });

    it("takes both marks back with --by-name --undo, also for a name that a sync client gives", async () => {
      writeCopy("library-thesis.json", JSON.stringify([reference("Thesis")]), 20);
      writeCopy("library (1).json", JSON.stringify([reference("Changed")]), 21);
      await handleConflictsIgnoreAction(["library-thesis.json"], { byName: true }, globalOpts());
      await handleConflictsIgnoreAction(["library (1).json"], {}, globalOpts());
      stdout.mockClear();

      await handleConflictsIgnoreAction(
        ["library-thesis.json", "library (1).json"],
        { byName: true, undo: true },
        globalOpts()
      );

      expect(out()).toBe(
        "No longer ignoring library-thesis.json.\nNo longer ignoring library (1).json.\n"
      );
      expect(err()).toBe("");
      expect(process.exitCode).toBe(0);
      stdout.mockClear();
      await handleConflictsListAction({ output: "json" }, globalOpts());
      expect(JSON.parse(out()).copies).toMatchObject([
        { name: "library-thesis.json", ignored: false, ignoredByName: false },
        { name: "library (1).json", ignored: false, ignoredByName: false },
      ]);
    });

    it("takes a mark by name back with --undo alone", async () => {
      writeCopy("library-thesis.json", JSON.stringify([reference("Thesis")]), 20);
      await handleConflictsIgnoreAction(["library-thesis.json"], { byName: true }, globalOpts());

      await handleConflictsIgnoreAction(["library-thesis.json"], { undo: true }, globalOpts());

      stdout.mockClear();
      await handleConflictsListAction({ output: "json" }, globalOpts());
      expect(JSON.parse(out()).copies[0]).toMatchObject({ ignored: false, ignoredByName: false });
    });

    it("quotes a name in a suggested command so that the shell takes it as it is", async () => {
      const name = "library (Taro's conflicted copy 2026-12-22).json";
      writeCopy(name, JSON.stringify([reference("Changed")]), 20);

      await handleConflictsIgnoreAction([name], { byName: true }, globalOpts());

      // Double quotes: cmd.exe, PowerShell and POSIX shells all take them so
      expect(err()).toContain(
        'ref conflicts ignore "library (Taro\'s conflicted copy 2026-12-22).json"'
      );
    });

    it("refuses --by-name for a set-aside copy held under a client's name", async () => {
      writeCopy(
        "library (1).set-aside-4242-1766395000000.json",
        JSON.stringify([reference("C")]),
        20
      );

      await handleConflictsIgnoreAction(
        ["library (1).set-aside-4242-1766395000000.json"],
        { byName: true },
        globalOpts()
      );

      expect(process.exitCode).toBe(1);
    });

    it("refuses --by-name for a name that a sync client gives", async () => {
      writeCopy("library (1).json", JSON.stringify([reference("Changed")]), 20);

      await handleConflictsIgnoreAction(["library (1).json"], { byName: true }, globalOpts());

      expect(err()).toContain("--by-name is for files that you named yourself");
      expect(process.exitCode).toBe(1);
      stdout.mockClear();
      await handleConflictsListAction({}, globalOpts());
      expect(out()).toMatch(/library \(1\)\.json +has changes +2026/);
    });

    it("forgets a mark to ignore by name once the file is set aside", async () => {
      // OneDrive reuses library-<computer>.json for the next conflict copy
      writeCopy("library-PC.json", JSON.stringify([reference("Old")]), 20);
      await handleConflictsIgnoreAction(["library-PC.json"], { byName: true }, globalOpts());
      await handleConflictsSetAsideAction(["library-PC.json"], { force: true }, globalOpts());
      expect(process.exitCode).toBe(0);

      writeCopy("library-PC.json", JSON.stringify([reference("New")]), 21);
      stdout.mockClear();
      await handleConflictsListAction({}, globalOpts());

      expect(out()).toMatch(/library-PC\.json +has changes +2026/);
    });

    it("tells while it waits long for the library's lock", async () => {
      writeCopy("library-PC.json", JSON.stringify([reference("Old")]), 20);
      await handleConflictsListAction({}, globalOpts());
      const release = await holdLock(libraryPath);

      const ignoring = handleConflictsIgnoreAction(["library-PC.json"], {}, globalOpts());
      await new Promise((resolve) => setTimeout(resolve, 2300));
      await release();
      await ignoring;

      expect(err()).toContain("Waiting for other writes to the library to finish");
      expect(process.exitCode).toBe(0);
    });

    it("shows ignored copies in the list", async () => {
      writeCopy("library-old.json", JSON.stringify([reference("Old")]), 20);
      await handleConflictsIgnoreAction(["library-old.json"], {}, globalOpts());
      stdout.mockClear();

      await handleConflictsListAction({}, globalOpts());

      expect(out()).toMatch(/library-old\.json +has changes, ignored/);
    });
  });
});

describe("names of files with characters that are not seen", () => {
  it("are shown with them, and not suggested as they are", () => {
    const name = "library-x\n\u202ey.json";
    const shown = "library-x<U+000A><U+202E>y.json";
    expect(formatFileArgument(name)).toBeUndefined();
    expect(suggestCommand("ref x", name)).toBe(
      `ref x <file> (<file>: ${shown}, quoted for your shell)`
    );
    const copy = { name, verdict: "has-changes", mtimeMs: 0, size: 1 } as ConflictCopy;
    expect(formatConflictsList("/library.json", [copy])).toContain(`  ${shown}  has changes`);
    expect(formatConflictCopyNotice(copy)).toMatch(/^library-x<U\+000A><U\+202E>y\.json beside/);
  });
});

describe("formatFileArgument", () => {
  it.each([
    ["a plain name, as it is", "library-PC.json", "library-PC.json"],
    ["spaces and parentheses, in double quotes", "library (1).json", '"library (1).json"'],
    [
      "an apostrophe, in double quotes",
      "library (Taro's copy).json",
      '"library (Taro\'s copy).json"',
    ],
    ["a comma, which PowerShell splits, in double quotes", "library,1.json", '"library,1.json"'],
    ["non-ASCII, in double quotes", "library-山田.json", '"library-山田.json"'],
  ])("gives %s", (_case, name, argument) => {
    expect(formatFileArgument(name)).toBe(argument);
  });

  it("takes a path as a name", () => {
    expect(formatFileArgument("/home/taro/library.json", "linux")).toBe("/home/taro/library.json");
    expect(formatFileArgument("/home/taro/My Library/a.json", "linux")).toBe(
      '"/home/taro/My Library/a.json"'
    );
    expect(formatFileArgument("C:\\Users\\taro\\a.json", "win32")).toBe(
      '"C:\\Users\\taro\\a.json"'
    );
  });

  // zsh replaces =name by the path of a command
  it("quotes a name that begins with =", () => {
    expect(formatFileArgument("=ls.json")).toBe('"=ls.json"');
  });

  const EXPANDED = [
    "library $HOME.json",
    "library `x`.json",
    "library $(echo x).json",
    "library!!.json",
    'a"b.json',
    "a\\b.json",
    "a\\\\b $x & y.json",
  ];
  const OTHERS = [
    "library-PC.json",
    "library (1).json",
    "library 2.json",
    "library (Taro's conflicted copy 2026-12-22).json",
    "library 100%.json",
    "library ~*?[a]{b,c};&|<>#.json",
    "=ls.json",
    "library-山田 ’.json",
  ];

  it.each(EXPANDED)("gives %s in single quotes on POSIX", (name) => {
    expect(formatFileArgument(name, "linux")).toBe(`'${name}'`);
  });

  it.each([
    ["library $HOME.json", "'library $HOME.json'"],
    ["library (Taro's $5).json", "'library (Taro''s $5).json'"],
    ["library ’$5.json", "'library ’’$5.json'"],
    ["\\\\server\\share\\a.json", "'\\\\server\\share\\a.json'"],
    ["library 100% & more.json", '"library 100% & more.json"'],
  ])("gives %s in quotes that PowerShell takes, on Windows", (name, argument) => {
    expect(formatFileArgument(name, "win32")).toBe(argument);
  });

  it.each<[NodeJS.Platform, string]>([
    ...["'", "‘", "’", "‚", "‛"].map((quote): [NodeJS.Platform, string] => [
      "linux",
      `library ${quote}$5.json`,
    ]),
    ...["&", "|", "<", ">", "^", "%"].map((character): [NodeJS.Platform, string] => [
      "win32",
      `library $5 ${character}.json`,
    ]),
    ...["“", "”", "„"].flatMap((quote): [NodeJS.Platform, string][] => [
      ["linux", `library ${quote}.json`],
      ["win32", `library ${quote}.json`],
      ["win32", `library ${quote}$5.json`],
    ]),
  ])("gives none on %s for %s", (platform, name) => {
    expect(formatFileArgument(name, platform)).toBeUndefined();
  });

  const shells = ["bash", "zsh"].filter(
    (shell) => process.platform !== "win32" && spawnSync(shell, ["-c", "true"]).status === 0
  );
  it.runIf(shells.length > 0).each([...EXPANDED, ...OTHERS])("is read as %s by a shell", (name) => {
    for (const shell of shells) {
      const command = `printf %s ${formatFileArgument(name)}`;
      expect(spawnSync(shell, ["-c", command], { encoding: "utf-8" }).stdout, shell).toBe(name);
    }
  });
});

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types";
import { backupLibraryFile, getLibraryBackupDirectory } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import {
  type ConflictCopyFileSystem,
  type FindConflictCopiesOptions,
  findConflictCopies,
  ignoreConflictCopy,
} from "./find";

const item = (id: string, uuid: string, title = id): CslItem =>
  ({ id, type: "book", title, custom: { uuid } }) as CslItem;

const serialize = (items: CslItem[]) => `${JSON.stringify(items, null, 2)}\n`;

/** Counts what the search does on the file system */
function countingFileSystem() {
  const calls = { readdir: [] as string[], lstat: [] as string[], readFile: [] as string[] };
  const fs: ConflictCopyFileSystem = {
    readdir: async (path) => {
      calls.readdir.push(path);
      return fsPromises.readdir(path);
    },
    lstat: async (path) => {
      calls.lstat.push(path);
      return fsPromises.lstat(path);
    },
    readFile: async (path) => {
      calls.readFile.push(path);
      return fsPromises.readFile(path);
    },
  };
  return { fs, calls };
}

describe("findConflictCopies", () => {
  let testDir: string;
  let folder: string;
  let libraryPath: string;
  let backupDirectory: string;
  let libraryItems: CslItem[];

  const writeLibrary = (items: CslItem[]) => {
    libraryItems = items;
    writeFileSync(libraryPath, serialize(items));
  };

  const options = (
    overrides: Partial<FindConflictCopiesOptions> = {}
  ): FindConflictCopiesOptions => ({
    libraryPath,
    backupDirectory,
    library: {
      getCurrentHash: () => computeHash(readFileSync(libraryPath)),
      getAll: async () => libraryItems,
    },
    ...overrides,
  });

  const cachePath = () =>
    join(getLibraryBackupDirectory(libraryPath, backupDirectory), "conflict-copies.json");

  beforeEach(() => {
    // The real path: copies are looked for beside the library's real file (macOS: /var -> /private/var)
    testDir = realpathSync.native(mkdtempSync(join(tmpdir(), "conflict-copies-")));
    folder = join(testDir, "OneDrive", "refs");
    mkdirSync(folder, { recursive: true });
    libraryPath = join(folder, "library.json");
    backupDirectory = join(testDir, "cache", "backups");
    writeLibrary([item("a", "uuid-a"), item("b", "uuid-b")]);
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("finds nothing in a folder without candidates, with one readdir and nothing else", async () => {
    writeFileSync(join(folder, "notes.txt"), "x");
    const { fs, calls } = countingFileSystem();

    expect(await findConflictCopies(options({ fs }))).toEqual([]);
    expect(calls.readdir).toEqual([folder]);
    expect(calls.lstat).toEqual([]);
    expect(calls.readFile).toEqual([]);
  });

  it("calls a copy with a changed reference has-changes", async () => {
    const copyPath = join(folder, "library-DESKTOP-1AB2C3D.json");
    writeFileSync(copyPath, serialize([item("a", "uuid-a", "Changed"), item("b", "uuid-b")]));

    const copies = await findConflictCopies(options());

    expect(copies).toMatchObject([
      {
        name: "library-DESKTOP-1AB2C3D.json",
        path: copyPath,
        verdict: "has-changes",
        ignored: false,
      },
    ]);
    expect(copies[0]?.hash).toBe(computeHash(readFileSync(copyPath)));
  });

  it("calls a copy with the library's content known-state", async () => {
    writeFileSync(join(folder, "library 2.json"), readFileSync(libraryPath));

    expect(await findConflictCopies(options())).toMatchObject([
      { name: "library 2.json", verdict: "known-state" },
    ]);
  });

  it("calls a copy with the content of a backup known-state", async () => {
    const earlier = readFileSync(libraryPath);
    backupLibraryFile(libraryPath, {
      directory: backupDirectory,
      maxGenerations: 50,
      maxAgeDays: 365,
    });
    writeLibrary([item("a", "uuid-a", "Later"), item("b", "uuid-b")]);
    writeFileSync(join(folder, "library (1).json"), earlier);

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "known-state" }]);
  });

  it.each([
    ["damaged", "{ not json"],
    ["cut off while it was written", `${serialize([item("a", "uuid-a", "Changed")]).slice(0, 40)}`],
    ["empty", ""],
  ])("calls a file that is %s unreadable", async (_case, content) => {
    writeFileSync(join(folder, "library-PC.json"), content);

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "unreadable" }]);
  });

  it.each([
    ["not an array", '{"id": "a"}'],
    ["no reference in common", serialize([item("x", "uuid-x")])],
  ])("calls a file that is %s not-a-library", async (_case, content) => {
    writeFileSync(join(folder, "library-2024.json"), content);

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "not-a-library" }]);
  });

  it("finds a shared reference by id when the two computers gave it different uuids", async () => {
    // Both wrote uuids for a library that had none: each its own
    writeLibrary([item("a", "0a1b2c3d-1111-4222-8333-444455556666")]);
    writeFileSync(
      join(folder, "library-PC.json"),
      serialize([item("a", "99999999-1111-4222-8333-444455556666", "Changed")])
    );

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  it("calls a copy has-changes if the library cannot be loaded, and keeps no such verdict", async () => {
    writeFileSync(join(folder, "library-PC.json"), serialize([item("x", "uuid-x")]));
    const withoutLibrary = options({ library: undefined });

    expect(await findConflictCopies(withoutLibrary)).toMatchObject([{ verdict: "has-changes" }]);
    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "not-a-library" }]);
  });

  it("calls a copy with changes known-state once the library has its content", async () => {
    const copyPath = join(folder, "library-PC.json");
    writeFileSync(copyPath, serialize([item("a", "uuid-a", "Changed")]));
    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
    // The user takes the copy over as the library
    writeLibrary(JSON.parse(readFileSync(copyPath, "utf-8")));
    const { fs, calls } = countingFileSystem();

    expect(await findConflictCopies(options({ fs }))).toMatchObject([{ verdict: "known-state" }]);
    expect(calls.readFile).toEqual([cachePath()]);
  });

  it("does not take another library that shares a reference with this one for a copy", async () => {
    writeLibrary(["a", "b", "c", "d", "e", "f"].map((id) => item(id, `uuid-${id}`)));
    // Such as library-thesis.json beside library.json, with one reference copied from it
    writeFileSync(
      join(folder, "library-thesis.json"),
      serialize([item("a", "uuid-a"), item("x", "uuid-x"), item("y", "uuid-y")])
    );

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "not-a-library" }]);
  });

  it("takes a file for a copy if at least half of the smaller one is shared", async () => {
    writeLibrary(["a", "b", "c", "d", "e", "f"].map((id) => item(id, `uuid-${id}`)));
    // The other computer deleted most references and added some: 2 of its 4 are shared
    writeFileSync(
      join(folder, "library-PC.json"),
      serialize([
        item("a", "uuid-a"),
        item("b", "uuid-b"),
        item("x", "uuid-x"),
        item("y", "uuid-y"),
      ])
    );
    writeFileSync(
      join(folder, "library-PC2.json"),
      serialize([
        item("a", "uuid-a"),
        item("x", "uuid-x"),
        item("y", "uuid-y"),
        item("z", "uuid-z"),
      ])
    );

    const copies = await findConflictCopies(options());
    expect(copies.find((copy) => copy.name === "library-PC.json")?.verdict).toBe("has-changes");
    expect(copies.find((copy) => copy.name === "library-PC2.json")?.verdict).toBe("not-a-library");
  });

  it("takes a file for a copy when the other computer added more references than there were", async () => {
    writeLibrary([item("a", "uuid-a"), item("b", "uuid-b")]);
    writeFileSync(
      join(folder, "library-PC.json"),
      serialize(["a", "b", "c", "d", "e", "f", "g"].map((id) => item(id, `uuid-${id}`)))
    );

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  it("matches references without a uuid by id", async () => {
    writeFileSync(
      join(folder, "library-PC.json"),
      JSON.stringify([{ id: "a", type: "book", title: "Changed" }])
    );

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  it("lists copies oldest first", async () => {
    writeFileSync(join(folder, "library-B.json"), serialize([item("a", "uuid-a", "B")]));
    writeFileSync(join(folder, "library-A.json"), serialize([item("a", "uuid-a", "A")]));
    utimesSync(join(folder, "library-B.json"), new Date(2026, 0, 1), new Date(2026, 0, 1));
    utimesSync(join(folder, "library-A.json"), new Date(2026, 0, 2), new Date(2026, 0, 2));

    const copies = await findConflictCopies(options());

    expect(copies.map((copy) => copy.name)).toEqual(["library-B.json", "library-A.json"]);
  });

  // Symbolic links need extra rights on Windows
  it.skipIf(process.platform === "win32")("skips directories and symbolic links", async () => {
    mkdirSync(join(folder, "library-folder.json"));
    const target = join(testDir, "elsewhere.json");
    writeFileSync(target, serialize([item("a", "uuid-a", "Changed")]));
    symlinkSync(target, join(folder, "library-link.json"));

    expect(await findConflictCopies(options())).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "looks beside the real file of a library reached through a symbolic link",
    async () => {
      const linkPath = join(testDir, "library.json");
      symlinkSync(libraryPath, linkPath);
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));
      const { fs, calls } = countingFileSystem();

      const copies = await findConflictCopies(options({ libraryPath: linkPath, fs }));

      expect(copies).toMatchObject([{ name: "library-PC.json" }]);
      expect(calls.readdir).toEqual([folder]);
    }
  );

  it("reads no copy again on a second run", async () => {
    writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));
    writeFileSync(join(folder, "library-2024.json"), serialize([item("x", "uuid-x")]));
    await findConflictCopies(options());
    const { fs, calls } = countingFileSystem();

    const copies = await findConflictCopies(options({ fs }));

    expect(copies.map((copy) => copy.verdict).sort()).toEqual(["has-changes", "not-a-library"]);
    expect(calls.readFile).toEqual([cachePath()]);
  });

  it("reads a copy again when its size or time changed", async () => {
    const copyPath = join(folder, "library-PC.json");
    writeFileSync(copyPath, readFileSync(libraryPath));
    await findConflictCopies(options());
    writeFileSync(copyPath, serialize([item("a", "uuid-a", "Changed")]));

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  it("does not keep a verdict made while the library is empty", async () => {
    writeLibrary([]);
    writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));
    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "not-a-library" }]);

    writeLibrary([item("a", "uuid-a")]);
    utimesSync(libraryPath, new Date(), new Date());

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  it("works without a library file", async () => {
    rmSync(libraryPath);
    libraryItems = [];
    writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a")]));

    expect(
      await findConflictCopies(
        options({ library: { getCurrentHash: () => null, getAll: async () => [] } })
      )
    ).toMatchObject([{ verdict: "not-a-library" }]);
  });

  it("forgets the verdicts of copies that are gone", async () => {
    const copyPath = join(folder, "library-PC.json");
    writeFileSync(copyPath, serialize([item("a", "uuid-a", "Changed")]));
    writeFileSync(join(folder, "library-other.json"), serialize([item("b", "uuid-b", "Other")]));
    await findConflictCopies(options());
    rmSync(copyPath);

    await findConflictCopies(options());

    expect(Object.keys(JSON.parse(readFileSync(cachePath(), "utf-8")).copies)).toEqual([
      "library-other.json",
    ]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "still gives verdicts if the cache cannot be written",
    async () => {
      const backupDir = getLibraryBackupDirectory(libraryPath, backupDirectory);
      mkdirSync(backupDir, { recursive: true });
      chmodSync(backupDir, 0o500);
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));
      try {
        expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
      } finally {
        chmodSync(backupDir, 0o700);
      }
    }
  );

  it("deletes temporary files of the cache left by a process that died", async () => {
    const backupDir = getLibraryBackupDirectory(libraryPath, backupDirectory);
    mkdirSync(backupDir, { recursive: true });
    const stale = join(backupDir, "conflict-copies.json.123.1700000000000.tmp");
    const recent = join(backupDir, "conflict-copies.json.456.1800000000000.tmp");
    writeFileSync(stale, "{");
    writeFileSync(recent, "{");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(stale, old, old);
    writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));

    await findConflictCopies(options());

    expect(existsSync(stale)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });

  it("ignores a damaged cache", async () => {
    const backupDir = getLibraryBackupDirectory(libraryPath, backupDirectory);
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(cachePath(), "{ damaged");
    writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  describe("ignoreConflictCopy", () => {
    it("marks a copy as ignored until its content changes", async () => {
      const copyPath = join(folder, "library-old.json");
      writeFileSync(copyPath, serialize([item("a", "uuid-a", "Old")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");

      await ignoreConflictCopy(copy, options());
      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);

      writeFileSync(copyPath, serialize([item("a", "uuid-a", "Changed again")]));
      expect(await findConflictCopies(options())).toMatchObject([{ ignored: false }]);
    });

    it("keeps the mark while the file is touched without a change", async () => {
      const copyPath = join(folder, "library-old.json");
      writeFileSync(copyPath, serialize([item("a", "uuid-a", "Old")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options());

      utimesSync(copyPath, new Date(2027, 0, 1), new Date(2027, 0, 1));

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);
    });

    it("keeps the mark while the file is away", async () => {
      const copyPath = join(folder, "library-old.json");
      const content = serialize([item("a", "uuid-a", "Old")]);
      writeFileSync(copyPath, content);
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options());
      rmSync(copyPath);
      await findConflictCopies(options());

      writeFileSync(copyPath, content);

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);
    });

    it("does not bring back a mark taken back while another command was searching", async () => {
      writeFileSync(join(folder, "library-old.json"), serialize([item("a", "uuid-a", "Old")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options());
      // A new copy makes the search write the cache; `--undo` runs after it has read the cache
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "New")]));
      const { fs } = countingFileSystem();
      const racing: ConflictCopyFileSystem = {
        ...fs,
        readFile: async (path) => {
          const content = await fs.readFile(path);
          if (path === cachePath()) await ignoreConflictCopy(copy, options(), { undo: true });
          return content;
        },
      };

      await findConflictCopies(options({ fs: racing }));

      const copies = await findConflictCopies(options());
      expect(copies.find((found) => found.name === "library-old.json")?.ignored).toBe(false);
    });

    it("ignores a file by name whatever its content, until undo", async () => {
      const path = join(folder, "library-thesis.json");
      writeFileSync(path, serialize([item("a", "uuid-a", "Thesis")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");

      await ignoreConflictCopy(copy, options(), { byName: true });
      writeFileSync(path, serialize([item("a", "uuid-a", "Thesis, changed")]));
      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: true, ignoredByName: true },
      ]);
      rmSync(path);
      await findConflictCopies(options());
      writeFileSync(path, serialize([item("a", "uuid-a", "Back")]));
      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);

      const [changed] = await findConflictCopies(options());
      if (!changed) throw new Error("no copy");
      await ignoreConflictCopy(changed, options(), { undo: true });
      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: false, ignoredByName: false },
      ]);
    });

    it("keeps no verdict that must be found again when it marks a copy", async () => {
      // Not a library while the library is empty: found again once the library has references
      writeLibrary([]);
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Changed")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options());

      writeLibrary([item("a", "uuid-a")]);

      expect(await findConflictCopies(options())).toMatchObject([
        { verdict: "has-changes", ignored: true },
      ]);
    });

    it("loses no mark when marks are saved at the same time", async () => {
      writeFileSync(join(folder, "library-old.json"), serialize([item("a", "uuid-a", "Old")]));
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "New")]));
      const copies = await findConflictCopies(options());

      await Promise.all(copies.map((copy) => ignoreConflictCopy(copy, options())));

      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: true },
        { ignored: true },
      ]);
    });

    it("takes the mark back with undo", async () => {
      writeFileSync(join(folder, "library-old.json"), serialize([item("a", "uuid-a", "Old")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options());

      await ignoreConflictCopy(copy, options(), { undo: true });

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: false }]);
    });
  });
});

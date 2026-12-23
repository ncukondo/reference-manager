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
import { withLibraryLock } from "../../core/library-lock";
import { backupLibraryFile, getLibraryBackupDirectory, listBackups } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import {
  type ConflictCopyFileSystem,
  type FindConflictCopiesOptions,
  findConflictCopies,
  forgetConflictCopy,
  ignoreConflictCopy,
} from "./find";

const item = (id: string, uuid: string, title = id): CslItem =>
  ({ id, type: "book", title, custom: { uuid } }) as CslItem;

const serialize = (items: CslItem[]) => `${JSON.stringify(items, null, 2)}\n`;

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

  it("finds nothing in a folder without candidates, with one readdir there and one local read", async () => {
    writeFileSync(join(folder, "notes.txt"), "x");
    const { fs, calls } = countingFileSystem();

    expect(await findConflictCopies(options({ fs }))).toEqual([]);
    expect(calls.readdir).toEqual([folder]);
    expect(calls.lstat).toEqual([]);
    // The cache, in the backup directory on this computer
    expect(calls.readFile).toEqual([cachePath()]);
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

  describe("after the library was taken back to a backup", () => {
    const [first, second] = [item("a", "u1", "First"), item("a", "u1", "Second")].map((changed) =>
      serialize([changed, item("b", "u2")])
    ) as [string, string];
    const settings = { maxGenerations: 50, maxAgeDays: 90 };
    const replace = (content: string) => {
      backupLibraryFile(libraryPath, { directory: backupDirectory, ...settings });
      writeFileSync(libraryPath, content);
    };
    const verdicts = async () => {
      const library = { getCurrentHash: () => computeHash(readFileSync(libraryPath)), getAll };
      return (await findConflictCopies(options({ library }))).map(({ verdict }) => verdict);
    };
    const getAll = async () => JSON.parse(readFileSync(libraryPath, "utf-8"));

    beforeEach(() => {
      writeFileSync(libraryPath, first);
      writeFileSync(join(folder, "library-PC.json"), second);
      replace(second);
      replace(serialize([item("a", "u1", "Third"), item("b", "u2")]));
    });

    it("calls a state from after the backup no known state, also after more writes", async () => {
      expect(await verdicts()).toEqual(["known-state"]);
      writeFileSync(libraryPath, first);
      expect(await verdicts()).toEqual(["has-changes"]);
      replace(serialize([item("a", "u1", "First"), item("b", "u2", "Other")]));
      expect(await verdicts()).toEqual(["has-changes"]);
    });

    it("calls it one again once the library has it again", async () => {
      writeFileSync(libraryPath, first);
      expect(await verdicts()).toEqual(["has-changes"]);
      replace(second);
      expect(await verdicts()).toEqual(["known-state"]);
      replace(serialize([item("a", "u1", "Fourth"), item("b", "u2")]));
      expect(await verdicts()).toEqual(["known-state"]);
    });

    describe("remembers what was given up", () => {
      const hash = computeHash(Buffer.from(second)).slice(0, 12);
      const cache = () => JSON.parse(readFileSync(cachePath(), "utf-8"));
      const search = (overrides: Partial<FindConflictCopiesOptions> = {}) => {
        const library = { getCurrentHash: () => computeHash(readFileSync(libraryPath)), getAll };
        return findConflictCopies(options({ library, ...overrides }));
      };
      /** Thinning has deleted the first backup of the state that was restored */
      const deleteFirstBackup = () => {
        const backups = listBackups(getLibraryBackupDirectory(libraryPath, backupDirectory));
        rmSync(backups.at(-1)?.path ?? "");
      };
      const restoreAndWrite = async () => {
        writeFileSync(libraryPath, first);
        await search();
        replace(serialize([item("a", "u1", "First"), item("b", "u2", "Other")]));
      };
      beforeEach(() => rmSync(join(folder, "library-PC.json")));

      it("at the first search, also without copies", async () => {
        await search();
        expect(existsSync(cachePath())).toBe(false);
        await restoreAndWrite();
        expect(Object.keys(cache().givenUp)).toEqual([hash]);
        deleteFirstBackup();
        writeFileSync(join(folder, "library-PC.json"), second);
        expect(await verdicts()).toEqual(["has-changes"]);
        // Other changes of the cache keep it
        const [copy] = await search();
        if (copy) await ignoreConflictCopy(copy, options());
        expect(Object.keys(cache().givenUp)).toEqual([hash]);
      });

      it("until the library has it again", async () => {
        await restoreAndWrite();
        deleteFirstBackup();
        replace(second);
        await search();
        expect(cache().givenUp ?? {}).not.toHaveProperty(hash);
        replace(serialize([item("a", "u1", "Fourth"), item("b", "u2")]));
        writeFileSync(join(folder, "library-PC.json"), second);
        expect(await verdicts()).toEqual(["known-state"]);
      });

      it.each([
        ["damaged", { [hash]: "yesterday", x: 1 }],
        ["not an object", 7],
        ["missing", undefined],
      ])("and goes by the backups alone if that is %s", async (_name, givenUp) => {
        await restoreAndWrite();
        writeFileSync(cachePath(), JSON.stringify({ ...cache(), givenUp }));
        writeFileSync(join(folder, "library-PC.json"), second);
        expect(await verdicts()).toEqual(["has-changes"]);
        writeFileSync(cachePath(), JSON.stringify({ version: 1, copies: {}, givenUp }));
        deleteFirstBackup();
        expect(await verdicts()).toEqual(["known-state"]);
      });

      it("without waiting for the lock in a notice; a later command does it", async () => {
        writeFileSync(libraryPath, first);
        const release = await holdLock(libraryPath);
        try {
          const start = performance.now();
          expect(await search({ lockTimeoutMs: 20_000 })).toEqual([]);
          expect(performance.now() - start).toBeLessThan(5000);
          expect(existsSync(cachePath())).toBe(false);
        } finally {
          await release();
        }
        await search({ lockTimeoutMs: 20_000 });
        expect(Object.keys(cache().givenUp)).toEqual([hash]);
      });

      it("not if only a write of another process made it look so", async () => {
        const stale = computeHash(Buffer.from(first));
        await search({ library: { getCurrentHash: () => stale, getAll } });
        expect(cache().givenUp).toBeUndefined();
      });

      it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
        "if it can: a read-only backup directory changes nothing else",
        async () => {
          writeFileSync(libraryPath, first);
          writeFileSync(join(folder, "library-PC.json"), second);
          const directory = getLibraryBackupDirectory(libraryPath, backupDirectory);
          chmodSync(directory, 0o500);
          try {
            expect(await verdicts()).toEqual(["has-changes"]);
            expect(existsSync(cachePath())).toBe(false);
          } finally {
            chmodSync(directory, 0o700);
          }
        }
      );
    });

    it("keeps the verdict of a known state whose backup was deleted for its age", async () => {
      expect(await verdicts()).toEqual(["known-state"]);
      const directory = getLibraryBackupDirectory(libraryPath, backupDirectory);
      for (const { path } of listBackups(directory)) rmSync(path);
      expect(await verdicts()).toEqual(["known-state"]);
    });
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

  const items = (...ids: string[]) => ids.map((id) => item(id, `uuid-${id}`));
  const letters = (count: number, from = 0) =>
    Array.from({ length: count }, (_, i) => `r${from + i}`);

  it("does not take another library that shares few references with this one for a copy", async () => {
    writeLibrary(items(...letters(12)));
    // Such as library-thesis.json beside library.json, with 2 of its 6 references from it
    writeFileSync(
      join(folder, "library-thesis.json"),
      serialize(items("r0", "r1", "x", "y", "z", "w"))
    );

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "not-a-library" }]);
  });

  it("takes a file for a copy if at least half of the smaller one is shared", async () => {
    writeLibrary(items(...letters(12)));
    // The other computer deleted most references and added some: 3 of its 6 are shared
    writeFileSync(
      join(folder, "library-PC.json"),
      serialize(items("r0", "r1", "r2", "x", "y", "z"))
    );

    expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
  });

  // The other computer deleted and added references in a small library (review of #191)
  it.each([
    ["2 references, 1 deleted and 1 added", ["r0", "r1"], ["r0", "x"]],
    ["3 references, 2 deleted and 1 added", ["r0", "r1", "r2"], ["r0", "x"]],
    ["4 references, 3 replaced", ["r0", "r1", "r2", "r3"], ["r0", "x", "y", "z"]],
  ])(
    "takes a file sharing one reference for a copy of a small library: %s",
    async (_case, library, copy) => {
      writeLibrary(items(...library));
      writeFileSync(join(folder, "library-PC.json"), serialize(items(...copy)));

      expect(await findConflictCopies(options())).toMatchObject([{ verdict: "has-changes" }]);
    }
  );

  it("takes any library in a file whose name a sync client marked for a copy", async () => {
    writeLibrary(items("r0"));
    // Its only reference replaced: nothing is shared, but only a client names a file so
    writeFileSync(join(folder, "library (1).json"), serialize(items("x")));
    writeFileSync(join(folder, "library-PC.json"), serialize(items("x")));

    const copies = await findConflictCopies(options());
    expect(copies.find((copy) => copy.name === "library (1).json")).toMatchObject({
      verdict: "has-changes",
      clientMarked: true,
    });
    // OneDrive's names are like a user's: such a copy is missed (README, ADR-019)
    expect(copies.find((copy) => copy.name === "library-PC.json")).toMatchObject({
      verdict: "not-a-library",
      clientMarked: false,
    });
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
      const [changed] = await findConflictCopies(options());
      expect(changed).toMatchObject({ ignored: true, ignoredByName: true });

      if (!changed) throw new Error("no copy");
      await ignoreConflictCopy(changed, options(), { undo: true });
      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: false, ignoredByName: false },
      ]);
    });

    it("takes both marks back with undo, also given byName", async () => {
      writeFileSync(join(folder, "library-thesis.json"), serialize([item("a", "uuid-a", "T")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options(), { byName: true });
      await ignoreConflictCopy(copy, options());

      await ignoreConflictCopy(copy, options(), { byName: true, undo: true });

      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: false, ignoredByName: false },
      ]);
    });

    it("forgets a mark to ignore by name once the file is gone, but not one by content", async () => {
      const thesis = join(folder, "library-thesis.json");
      const old = join(folder, "library-old.json");
      writeFileSync(thesis, serialize([item("a", "uuid-a", "Thesis")]));
      writeFileSync(old, serialize([item("a", "uuid-a", "Old")]));
      const copies = await findConflictCopies(options());
      for (const copy of copies) {
        await ignoreConflictCopy(copy, options(), { byName: copy.name === "library-thesis.json" });
      }
      const contents = [readFileSync(thesis), readFileSync(old)];
      rmSync(thesis);
      rmSync(old);
      await findConflictCopies(options());

      // A sync client may give the name to a new copy
      writeFileSync(thesis, contents[0] ?? "");
      writeFileSync(old, contents[1] ?? "");
      const found = await findConflictCopies(options());
      expect(found.find((copy) => copy.name === "library-thesis.json")?.ignored).toBe(false);
      expect(found.find((copy) => copy.name === "library-old.json")?.ignored).toBe(true);
    });

    it("forgets the name mark of a file gone that was also ignored by content", async () => {
      const thesis = join(folder, "library-thesis.json");
      writeFileSync(thesis, serialize([item("a", "uuid-a", "Thesis")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options());
      await ignoreConflictCopy(copy, options(), { byName: true });
      const content = readFileSync(thesis);
      rmSync(thesis);
      await findConflictCopies(options());

      writeFileSync(thesis, serialize([item("a", "uuid-a", "Another thesis")]));
      expect(await findConflictCopies(options())).toMatchObject([
        { verdict: "has-changes", ignored: false, ignoredByName: false },
      ]);
      // The mark of the content stays
      writeFileSync(thesis, content);
      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: true, ignoredByName: false },
      ]);
    });

    it("keeps the marks of a file whose details cannot be had at the moment", async () => {
      const path = join(folder, "library-thesis.json");
      writeFileSync(path, serialize([item("a", "uuid-a", "Thesis")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options(), { byName: true });
      const { fs } = countingFileSystem();
      const failing: ConflictCopyFileSystem = {
        ...fs,
        lstat: async (file) => {
          if (file === path) throw Object.assign(new Error("EIO"), { code: "EIO" });
          return fs.lstat(file);
        },
      };
      expect(await findConflictCopies(options({ fs: failing }))).toEqual([]);

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);
    });

    it("keeps a name mark set for a file that appeared while another command searched", async () => {
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "New")]));
      await findConflictCopies(options());
      // Changed, so that the search below saves the cache
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Newer")]));
      const thesis = join(folder, "library-thesis.json");
      const { fs } = countingFileSystem();
      let raced = false;
      const racing: ConflictCopyFileSystem = {
        ...fs,
        readFile: async (path) => {
          const content = await fs.readFile(path);
          if (path === cachePath() && !raced) {
            raced = true;
            // After this search listed the folder: a new file, ignored by name at once
            writeFileSync(thesis, serialize([item("a", "uuid-a", "Thesis")]));
            const found = await findConflictCopies(options());
            const copy = found.find((candidate) => candidate.name === "library-thesis.json");
            if (!copy) throw new Error("no copy");
            await ignoreConflictCopy(copy, options(), { byName: true });
          }
          return content;
        },
      };

      await findConflictCopies(options({ fs: racing }));

      const copies = await findConflictCopies(options());
      expect(copies.find((copy) => copy.name === "library-thesis.json")?.ignored).toBe(true);
    });

    it("keeps a name mark set during a search for a file that the search knew but did not see", async () => {
      const thesis = join(folder, "library-thesis.json");
      const content = serialize([item("a", "uuid-a", "Thesis")]);
      writeFileSync(thesis, content);
      await findConflictCopies(options());
      // Gone for a moment, such as while a sync client replaces it
      rmSync(thesis);
      const { fs } = countingFileSystem();
      let raced = false;
      const racing: ConflictCopyFileSystem = {
        ...fs,
        readFile: async (path) => {
          const read = await fs.readFile(path);
          if (path === cachePath() && !raced) {
            raced = true;
            // After this search listed the folder: back, and ignored by name at once
            writeFileSync(thesis, content);
            const found = await findConflictCopies(options());
            const copy = found.find((candidate) => candidate.name === "library-thesis.json");
            if (!copy) throw new Error("no copy");
            await ignoreConflictCopy(copy, options(), { byName: true });
          }
          return read;
        },
      };

      await findConflictCopies(options({ fs: racing }));

      const copies = await findConflictCopies(options());
      expect(copies.find((copy) => copy.name === "library-thesis.json")?.ignored).toBe(true);
    });

    it("keeps the marks of a file that cannot be read at the moment", async () => {
      const path = join(folder, "library-thesis.json");
      writeFileSync(path, serialize([item("a", "uuid-a", "Thesis")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options(), { byName: true });
      // Changed, and being replaced by the sync client while it is read
      writeFileSync(path, serialize([item("a", "uuid-a", "Thesis, changed")]));
      const { fs } = countingFileSystem();
      const busy: ConflictCopyFileSystem = {
        ...fs,
        readFile: async (file) => {
          if (file === path) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
          return fs.readFile(file);
        },
      };
      expect(await findConflictCopies(options({ fs: busy }))).toEqual([]);

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);
    });

    it("tells again about a file ignored by name once it holds most of the library", async () => {
      writeLibrary(items(...letters(10)));
      const path = join(folder, "library-thesis.json");
      writeFileSync(path, serialize(items("r0", "x")));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options(), { byName: true });
      // Less than half of the library: still another library
      writeFileSync(path, serialize(items("r0", "r1", "x")));
      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);

      // A sync client reused the name for a copy of the library, from which the other computer had
      // deleted 5 of its 10 references and added 6: half of the library's references are there
      writeFileSync(path, serialize(items(...letters(5), "x1", "x2", "x3", "x4", "x5", "x6")));
      const [lapsed] = await findConflictCopies(options());
      expect(lapsed).toMatchObject({
        verdict: "has-changes",
        ignored: false,
        ignoredByName: false,
        nameMarkLapsed: true,
      });

      // Ignored by name again, it stays ignored
      if (!lapsed) throw new Error("no copy");
      await ignoreConflictCopy(lapsed, options(), { byName: true });
      writeFileSync(path, serialize(items(...letters(10), "y")));
      expect(await findConflictCopies(options())).toMatchObject([
        { ignored: true, nameMarkLapsed: false },
      ]);
    });

    it("keeps a name mark while less than half of the library's references are in the file", async () => {
      writeLibrary(items(...letters(10)));
      const path = join(folder, "library-thesis.json");
      writeFileSync(path, serialize(items("r0")));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options(), { byName: true });

      // Such as a copy from which the other computer deleted most references (ADR-019)
      writeFileSync(path, serialize(items("r0", "r1", "r2", "r3")));

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);
    });

    it("keeps the name mark of a file that held most of the library when it was ignored", async () => {
      writeLibrary(items(...letters(4)));
      const path = join(folder, "library-2024.json");
      writeFileSync(path, serialize(items(...letters(4), "x")));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");

      await ignoreConflictCopy(copy, options(), { byName: true });
      writeFileSync(path, serialize(items(...letters(4), "y")));

      expect(await findConflictCopies(options())).toMatchObject([{ ignored: true }]);
    });

    it("forgets a file and its marks", async () => {
      const path = join(folder, "library-PC.json");
      writeFileSync(path, serialize([item("a", "uuid-a", "Old")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      await ignoreConflictCopy(copy, options(), { byName: true });

      await forgetConflictCopy(copy, options());

      // A new copy under the reused name
      writeFileSync(path, serialize([item("a", "uuid-a", "New")]));
      expect(await findConflictCopies(options())).toMatchObject([{ ignored: false }]);
    });

    it("tells while it waits long for the library's lock", async () => {
      writeFileSync(join(folder, "library-PC.json"), serialize([item("a", "uuid-a", "Old")]));
      const [copy] = await findConflictCopies(options());
      if (!copy) throw new Error("no copy");
      const release = await holdLock(libraryPath);
      const messages: string[] = [];

      const ignoring = ignoreConflictCopy(copy, {
        ...options(),
        onLockWaiting: (message) => messages.push(message),
      });
      await new Promise((resolve) => setTimeout(resolve, 2300));
      await release();
      await ignoring;

      expect(messages[0]).toMatch(/^Waiting for other writes to the library to finish/);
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

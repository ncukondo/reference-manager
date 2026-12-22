import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as backupUtils from "../utils/backup";
import type { CslItem } from "./csl-json/types";
import * as validator from "./csl-json/validator";
import { CslValidationError } from "./csl-json/validator";
import { Library } from "./library";
import type { LibraryDraft } from "./library-interface";
import { withLibraryLock } from "./library-lock";

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    fsyncSync: vi.fn(original.fsyncSync),
    renameSync: vi.fn(original.renameSync),
  };
});

const isWindows = process.platform === "win32";

const book = (id: string, title = id): CslItem => ({ id, type: "book", title });
const addBook = (id: string) => (draft: LibraryDraft) => draft.add(book(id));

let directory: string;
let file: string;
let backup: { directory: string; maxGenerations: number; maxAgeDays: number };
let stderr: string;

const write = (items: unknown) => fs.writeFileSync(file, JSON.stringify(items));
const read = () => JSON.parse(fs.readFileSync(file, "utf-8")) as CslItem[];
const idsInFile = () => read().map(({ id }) => id);
const idsIn = async (library: Library) => (await library.getAll()).map(({ id }) => id);
const backups = () =>
  backupUtils
    .listBackups(backupUtils.getLibraryBackupDirectory(file, backup.directory))
    .map((entry) => gunzipSync(fs.readFileSync(entry.path)).toString("utf-8"));
/** Without the lock directory and the backups */
const filesBesideLibrary = () =>
  fs.readdirSync(path.dirname(file)).filter((name) => !["locks", "backups"].includes(name));

/** Fail or do something at the rename of the library, not of a backup */
function onRename(action: (from: fs.PathLike, to: fs.PathLike) => void, times = 1) {
  const { renameSync } = original;
  let left = times;
  vi.mocked(fs.renameSync).mockImplementation((from, to) => {
    if (path.basename(String(to)) === path.basename(file) && left > 0) {
      left--;
      return action(from, to);
    }
    renameSync(from, to);
  });
}

let original: typeof fs;

beforeEach(async () => {
  original = await vi.importActual<typeof fs>("node:fs");
  directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "library-write-")));
  file = path.join(directory, "library.json");
  backup = { directory: path.join(directory, "backups"), maxGenerations: 50, maxAgeDays: 365 };
  vi.stubEnv("REFERENCE_MANAGER_LOCK_DIR", path.join(directory, "locks"));
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  write([book("a"), book("b"), book("c")]);
});

afterEach(() => {
  vi.mocked(fs.fsyncSync).mockRestore();
  vi.mocked(fs.renameSync).mockRestore();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("Library.write", () => {
  it("should save the change, return its result, and show it in memory", async () => {
    const library = await Library.load(file);
    const result = await library.write((draft) => {
      draft.add(book("d"));
      draft.remove("b");
      return draft.update("a", { title: "changed" });
    });

    expect(result).toMatchObject({ updated: true, item: { title: "changed" } });
    expect(idsInFile()).toEqual(["a", "c", "d"]);
    expect(await idsIn(library)).toEqual(["a", "c", "d"]);
    expect((await library.find("a"))?.title).toBe("changed");
    expect(await library.find("b")).toBeUndefined();
  });

  it("should start from the current file, and load it", async () => {
    const library = await Library.load(file);
    write([book("a", "changed elsewhere"), book("new")]);
    await library.write((draft) => {
      expect(draft.getAll().map(({ id }) => id)).toEqual(["a", "new"]);
      draft.add(book("ours"));
    });
    expect(idsInFile()).toEqual(["a", "new", "ours"]);
    expect((await library.find("a"))?.title).toBe("changed elsewhere");
  });

  it("should notice other content of the same size and time", async () => {
    const library = await Library.load(file);
    const { atime, mtime, size } = fs.statSync(file);
    write([book("x"), book("y"), book("z")]);
    fs.utimesSync(file, atime, mtime);
    expect(fs.statSync(file).size).toBe(size);
    await library.write(addBook("d"));
    expect(idsInFile()).toEqual(["x", "y", "z", "d"]);
  });

  it("should keep all changes of several writes and several instances", async () => {
    const libraries = await Promise.all(Array.from({ length: 4 }, () => Library.load(file)));
    const ids = Array.from({ length: 12 }, (_, i) => `new-${i}`);
    await Promise.all(ids.map((id, i) => libraries[i % 4]?.write(addBook(id))));
    expect(idsInFile().sort()).toEqual(["a", "b", "c", ...ids].sort());
  });

  it("should run the writes of one instance in the order of their calls", async () => {
    const library = await Library.load(file);
    await Promise.all(["1", "2", "3"].map((id) => library.write(addBook(id))));
    expect(idsInFile()).toEqual(["a", "b", "c", "1", "2", "3"]);
  });

  it("should write nothing if nothing changed", async () => {
    const library = await Library.load(file, { backup });
    const before = fs.statSync(file, { bigint: true });
    const result = await library.write((draft) => draft.update("a", { title: "a" }).updated);
    expect(result).toBe(false);
    expect(fs.statSync(file, { bigint: true })).toMatchObject({
      ino: before.ino,
      mtimeNs: before.mtimeNs,
    });
    expect(backups()).toEqual([]);
    expect(stderr).toBe("");
  });

  // On Windows, creating a link needs a privilege
  it.skipIf(isWindows)(
    "should write to the target of a symbolic link and keep its mode",
    async () => {
      const link = path.join(directory, "link.json");
      fs.symlinkSync(file, link);
      fs.chmodSync(file, 0o640);
      const library = await Library.load(link);
      await library.write(addBook("d"));
      expect(fs.readlinkSync(link)).toBe(file);
      expect(idsInFile()).toEqual(["a", "b", "c", "d"]);
      expect(fs.statSync(file).mode & 0o777).toBe(0o640);
    }
  );

  it("should take the steps in the specified order, all of them under the lock", async () => {
    const library = await Library.load(file, { backup });
    const steps: string[] = [];
    const isLocked = async () => {
      const options = { signal: new AbortController().signal, timeoutMs: 0 };
      await expect(withLibraryLock(file, options, () => undefined)).rejects.toThrow("lock");
    };
    const checks: Promise<void>[] = [];
    const step = (name: string) => {
      steps.push(name);
      checks.push(isLocked());
    };
    const { validateCslJson } = validator;
    vi.spyOn(validator, "validateCslJson").mockImplementation((...args) => {
      if (args[1]?.heading?.startsWith("Refusing")) step("validate");
      return validateCslJson(...args);
    });
    const { backupLibraryFile } = backupUtils;
    vi.spyOn(backupUtils, "backupLibraryFile").mockImplementation((...args) => {
      step("back up");
      return backupLibraryFile(...args);
    });
    vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
      step("write temporary file");
      original.fsyncSync(fd);
    });
    onRename((from, to) => {
      step("rename");
      expect(fs.readFileSync(from, "utf-8")).toContain('"d"');
      original.renameSync(from, to);
    });

    const result = library.write((draft) => {
      step("change");
      draft.add(book("d"));
    });
    await result;
    // These attempts were made during the write, before their first pause
    await Promise.all(checks);
    expect(steps).toEqual(["change", "validate", "back up", "write temporary file", "rename"]);
  });

  describe("when the change is refused", () => {
    it("should leave file, backups and memory alone if it throws", async () => {
      const library = await Library.load(file, { backup });
      const content = fs.readFileSync(file, "utf-8");
      const failing = library.write((draft) => {
        draft.remove("a");
        draft.add({ id: "x", title: 1 } as unknown as CslItem);
      });
      await expect(failing).rejects.toThrow(CslValidationError);
      expect(fs.readFileSync(file, "utf-8")).toBe(content);
      expect(await idsIn(library)).toEqual(["a", "b", "c"]);
      expect(backups()).toEqual([]);
    });

    it("should refuse content that could not be read back, before the backup", async () => {
      const library = await Library.load(file, { backup });
      const failing = library.write((draft) => {
        // add() and update() refuse invalid values, so put one in behind their back
        Object.assign(draft.add(book("invalid")), { title: 42 });
      });
      await expect(failing).rejects.toThrow(/Refusing to save/);
      expect(idsInFile()).toEqual(["a", "b", "c"]);
      expect(await idsIn(library)).toEqual(["a", "b", "c"]);
      expect(backups()).toEqual([]);
    });

    it("should refuse a value that would be read back as something else (#142)", async () => {
      const library = await Library.load(file, { backup });
      const before = fs.readFileSync(file, "utf-8");
      // A Date passes the schema in memory, but is written as a text that reading rejects
      const issued = new Date("2021-01-02") as unknown as CslItem["issued"];
      const error = await library
        .write((draft) => draft.update("a", { issued }))
        .catch((caught) => caught);
      expect(error).toBeInstanceOf(CslValidationError);
      expect(error.message).toContain("Refusing to save a library that could not be read back");
      expect(error.message).toContain("[a] issued");
      expect(fs.readFileSync(file, "utf-8")).toBe(before);
      expect(backups()).toEqual([]);
    });

    it("should refuse an asynchronous change", async () => {
      const library = await Library.load(file);
      const failing = library.write(async (draft) => {
        draft.remove("a");
      });
      await expect(failing).rejects.toThrow("must be synchronous");
      expect(idsInFile()).toEqual(["a", "b", "c"]);
    });
  });

  // #133
  describe("when saving fails", () => {
    const failOnce = () =>
      vi.mocked(fs.fsyncSync).mockImplementationOnce(() => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      });

    it("should say so, keep the old content in memory, and allow another try", async () => {
      const library = await Library.load(file);
      failOnce();
      await expect(library.write((draft) => draft.remove("a"))).rejects.toThrow(
        /^Cannot save the library .*library\.json: ENOSPC.* The library was not changed\.$/
      );
      expect(idsInFile()).toEqual(["a", "b", "c"]);
      expect(await idsIn(library)).toEqual(["a", "b", "c"]);
      expect(filesBesideLibrary()).toEqual(["library.json"]);

      expect(await library.write((draft) => draft.remove("a"))).toMatchObject({ removed: true });
      expect(idsInFile()).toEqual(["b", "c"]);
    });

    it("should not save the failed change with a later one", async () => {
      const library = await Library.load(file);
      failOnce();
      const [failed] = await Promise.allSettled([
        library.write((draft) => draft.remove("a")),
        library.write((draft) => draft.remove("b")),
      ]);
      expect(failed.status).toBe("rejected");
      expect(idsInFile()).toEqual(["a", "c"]);
      expect(await idsIn(library)).toEqual(["a", "c"]);
    });
  });

  describe("when another program changes the file during the write", () => {
    it("should start again from the new content", async () => {
      const library = await Library.load(file, { backup });
      const seen: string[][] = [];
      // After the new content was written, before the last look at the library
      vi.mocked(fs.fsyncSync).mockImplementationOnce(() => write([book("external")]));
      await library.write((draft) => {
        seen.push(draft.getAll().map(({ id }) => id));
        draft.add(book("ours"));
      });
      expect(seen).toEqual([["a", "b", "c"], ["external"]]);
      expect(idsInFile()).toEqual(["external", "ours"]);
      expect(filesBesideLibrary()).toEqual(["library.json"]);
      expect(backups()[0]).toBe(JSON.stringify([book("external")]));
    });

    it("should keep 20 of 20 changes that come just before the library is replaced", async () => {
      const library = await Library.load(file);
      for (let i = 0; i < 20; i++) {
        vi.mocked(fs.fsyncSync).mockImplementationOnce(() => {
          const changed = JSON.stringify([...read(), book(`external-${i}`)]);
          // Editors overwrite the file, sync clients replace it
          const target = i % 2 ? file : `${file}.synced`;
          fs.writeFileSync(target, changed);
          if (target !== file) original.renameSync(target, file);
        });
        await library.write(addBook(`ours-${i}`));
      }
      const expected = Array.from({ length: 20 }, (_, i) => [`external-${i}`, `ours-${i}`]);
      expect(idsInFile()).toEqual(["a", "b", "c", ...expected.flat()]);
    });

    it("should start again after a refused rename, too", async () => {
      const library = await Library.load(file);
      onRename(() => {
        write([book("external")]);
        throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      });
      await library.write(addBook("ours"));
      expect(idsInFile()).toEqual(["external", "ours"]);
    });

    it("should fail after 5 more attempts", async () => {
      const library = await Library.load(file);
      let count = 0;
      vi.mocked(fs.fsyncSync).mockImplementation(() => write([book(`external-${++count}`)]));
      await expect(library.write(addBook("ours"))).rejects.toThrow(/again and again/);
      expect(count).toBe(6);
      expect(idsInFile()).toEqual(["external-6"]);
      expect(filesBesideLibrary()).toEqual(["library.json"]);
    });
  });

  describe("when the file cannot be read", () => {
    const later = (action: () => void) => setTimeout(action, 300);

    it("should wait for it, without the lock", async () => {
      const library = await Library.load(file);
      fs.writeFileSync(file, '[{"id": "a", "ty');
      const written = library.write(addBook("d"));
      later(async () => {
        // Another process can write meanwhile
        const options = { signal: new AbortController().signal, timeoutMs: 100 };
        await withLibraryLock(file, options, () => write([book("synced")]));
      });
      await written;
      expect(idsInFile()).toEqual(["synced", "d"]);
    });

    it.each(["", '[{"id":"a","type":"book","page":null}]'])(
      "should fail after 2 s, name the backup, and not touch %j",
      async (content) => {
        const library = await Library.load(file, { backup });
        await library.write(addBook("d"));
        fs.writeFileSync(file, content);
        const start = performance.now();
        const error = await library.write(addBook("e")).catch((caught) => caught);
        expect(performance.now() - start).toBeGreaterThan(1900);
        expect(error.message).toContain("cannot be read");
        expect(error.message).toContain("Nothing was changed");
        expect(error.message).toMatch(/backup.*\.json\.gz/);
        expect(fs.readFileSync(file, "utf-8")).toBe(content);
      }
    );

    it("should wait for a loaded file that has disappeared, and not create it", async () => {
      const library = await Library.load(file);
      fs.rmSync(file);
      const written = library.write(addBook("d"));
      later(() => write([book("back")]));
      await written;
      expect(idsInFile()).toEqual(["back", "d"]);

      fs.rmSync(file);
      await expect(library.write(addBook("e"))).rejects.toThrow(/cannot be read.*ENOENT/);
      expect(fs.existsSync(file)).toBe(false);
    });

    it("should not create a missing file that has backups, also if none are made now", async () => {
      await (await Library.load(file, { backup })).write(addBook("d"));
      fs.rmSync(file);
      const library = await Library.load(file, { backup: { ...backup, enabled: false } });
      expect(await library.getAll()).toEqual([]);
      const error = await library.write(addBook("e")).catch((caught) => caught);
      // Together with the warning, only once
      expect(`${stderr}${error.message}`.match(/\.json\.gz/g)).toHaveLength(1);
      expect(error.message).toContain("create this file with the content []");
      expect(fs.existsSync(file)).toBe(false);
    });
  });

  describe("when it is already damaged or missing at the start", () => {
    beforeEach(async () => {
      await (await Library.load(file, { backup })).write(addBook("d"));
      stderr = "";
    });

    it.each(["", '[{"id": "a", "ty', '[{"id":"a","type":"book","page":null}]'])(
      "should name the backup if the content is %j",
      async (content) => {
        fs.writeFileSync(file, content);
        const reason = await Library.load(file).catch((caught) => caught);
        const error = await Library.load(file, { backup }).catch((caught) => caught);
        expect(error.message).toContain(reason.message);
        expect(error.message).toMatch(/newest backup.*\.json\.gz/);
        // Commands choose their exit code by it
        expect(error.constructor).toBe(reason.constructor);
      }
    );

    it("should warn if the file is missing, and still load an empty library", async () => {
      fs.rmSync(file);
      const library = await Library.load(file, { backup: { ...backup, enabled: false } });
      expect(await library.getAll()).toEqual([]);
      expect(stderr).toMatch(/^Warning: .*does not exist/);
      expect(stderr).toContain(file);
      expect(stderr).toMatch(/newest backup.*\.json\.gz/);
    });

    it("should not warn without backups, or if the caller does not name their directory", async () => {
      fs.rmSync(file);
      await Library.load(file);
      await Library.load(path.join(directory, "new.json"), { backup });
      expect(stderr).toBe("");
    });
  });

  describe("with a new library", () => {
    beforeEach(() => {
      file = path.join(directory, "new", "folder", "library.json");
    });

    it("should create the file with its folder", async () => {
      const library = await Library.load(file, { backup });
      await library.write(addBook("a"));
      expect(idsInFile()).toEqual(["a"]);
      expect(filesBesideLibrary()).toEqual(["library.json"]);
    });

    it("should not replace a file that was created meanwhile", async () => {
      const library = await Library.load(file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      write([book("other")]);
      await library.write(addBook("a"));
      expect(idsInFile()).toEqual(["other", "a"]);
    });

    it.skipIf(isWindows)("should refuse a symbolic link to a missing file", async () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(path.join(directory, "missing.json"), file);
      const library = await Library.load(file);
      await expect(library.write(addBook("a"))).rejects.toThrow(/symbolic link/);
      expect(fs.readdirSync(directory)).not.toContain("missing.json");
    });
  });

  describe("signal", () => {
    it("should end the waiting for the lock without making the change", async () => {
      const controller = new AbortController();
      const library = await Library.load(file, { signal: controller.signal });
      const change = vi.fn(addBook("d"));
      const { signal } = new AbortController();
      await withLibraryLock(file, { signal }, async () => {
        const waiting = library.write(change);
        setTimeout(() => controller.abort(new Error("interrupted")), 100);
        await expect(waiting).rejects.toThrow("interrupted");
      });
      await expect(library.write(change)).rejects.toThrow("interrupted");
      expect(change).not.toHaveBeenCalled();
      expect(idsInFile()).toEqual(["a", "b", "c"]);
    });

    it("should not interrupt a write that has begun", async () => {
      const controller = new AbortController();
      const library = await Library.load(file, { signal: controller.signal });
      await library.write((draft) => {
        controller.abort();
        draft.add(book("d"));
      });
      expect(idsInFile()).toEqual(["a", "b", "c", "d"]);
    });
  });

  describe("backup", () => {
    it("should keep each content that is overwritten, also external ones", async () => {
      const library = await Library.load(file, { backup });
      const first = fs.readFileSync(file, "utf-8");
      await library.write(addBook("d"));
      const second = fs.readFileSync(file, "utf-8");
      await library.write(addBook("e"));
      const external = JSON.stringify([book("external")]);
      fs.writeFileSync(file, external);
      await library.write(addBook("f"));
      expect(backups()).toEqual([external, second, first]);
    });

    it("should warn once and still save if it fails", async () => {
      const blocked = path.join(directory, "file");
      fs.writeFileSync(blocked, "");
      const library = await Library.load(file, { backup: { ...backup, directory: blocked } });
      await library.write(addBook("d"));
      await library.write(addBook("e"));
      expect(idsInFile()).toEqual(["a", "b", "c", "d", "e"]);
      expect(stderr.match(/Failed to back up/g)).toHaveLength(1);
    });
  });

  // Each time such a file is read, other uuids are made up
  it("should find a reference without uuid again after another process has saved it", async () => {
    const library = await Library.load(file);
    const other = await Library.load(file);
    const a = (await library.find("a")) as CslItem;
    const b = (await library.find("b")) as CslItem;
    await other.write((draft) => draft.update("c", { title: "other" }));

    await library.write((draft) => draft.update(a, { title: "ours" }));
    await library.write((draft) => draft.remove(b.custom?.uuid ?? "", { idType: "uuid" }));
    expect(read().map(({ title }) => title)).toEqual(["ours", "other"]);
    expect(read()[0]?.custom?.uuid).toBe((await other.find("a"))?.custom?.uuid);
  });

  // Otherwise, after the other one is removed, a change for it would go to this one
  it("should refuse a reference whose uuid two references had when it was read", async () => {
    const uuid = "11111111-1111-4111-8111-111111111111";
    const withUuid = (id: string) => ({ ...book(id), custom: { uuid } });
    write([withUuid("a"), withUuid("b")]);
    const library = await Library.load(file);
    const b = (await library.find("b")) as CslItem;
    write([withUuid("a")]);

    const result = await library.write((draft) => draft.update(b, { title: "ours" }));

    expect(result).toEqual({ updated: false, errorType: "ambiguous" });
    expect(read().map(({ title }) => title)).toEqual(["a"]);
  });

  // ADR-018, section 4: renames of attachment files happen under the lock, around the save
  describe("with steps on files", () => {
    const isLocked = async () => {
      const options = { signal: new AbortController().signal, timeoutMs: 0 };
      await expect(withLibraryLock(file, options, () => undefined)).rejects.toThrow("lock");
    };

    it("should run them under the lock: beforeSave before the save, afterSave after it", async () => {
      const library = await Library.load(file);
      const steps: string[] = [];
      const result = await library.write(
        (draft) => {
          steps.push("change");
          draft.add(book("d"));
          return "result";
        },
        {
          beforeSave: async (result) => {
            await isLocked();
            steps.push(`beforeSave ${result} ${idsInFile().join("")}`);
          },
          afterSave: async (result) => {
            await isLocked();
            steps.push(`afterSave ${result} ${idsInFile().join("")}`);
          },
          undo: async () => {
            steps.push("undo");
          },
        }
      );
      expect(result).toBe("result");
      expect(steps).toEqual(["change", "beforeSave result abc", "afterSave result abcd"]);
    });

    it("should run them also if nothing is to be saved", async () => {
      const library = await Library.load(file);
      const steps: string[] = [];
      await library.write(() => "unchanged", {
        beforeSave: async (result) => {
          steps.push(`beforeSave ${result}`);
        },
        afterSave: async (result) => {
          steps.push(`afterSave ${result}`);
        },
      });
      expect(steps).toEqual(["beforeSave unchanged", "afterSave unchanged"]);
    });

    it("should run beforeSave once when the write starts again; afterSave gets the last result", async () => {
      const library = await Library.load(file);
      const steps: string[] = [];
      vi.mocked(fs.fsyncSync).mockImplementationOnce(() => write([book("external")]));
      let run = 0;
      await library.write(
        (draft) => {
          draft.add(book("ours"));
          return ++run;
        },
        {
          beforeSave: async (result) => {
            steps.push(`beforeSave ${result}`);
          },
          afterSave: async (result) => {
            steps.push(`afterSave ${result}`);
          },
        }
      );
      expect(steps).toEqual(["beforeSave 1", "afterSave 2"]);
      expect(idsInFile()).toEqual(["external", "ours"]);
    });

    it("should undo beforeSave if the change is not saved, and then fail", async () => {
      const library = await Library.load(file);
      const steps: string[] = [];
      vi.mocked(fs.fsyncSync).mockImplementationOnce(() => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      });
      const written = library.write((draft) => draft.remove("a"), {
        beforeSave: async () => {
          steps.push("beforeSave");
        },
        undo: async () => {
          await isLocked();
          steps.push("undo");
        },
        afterSave: async () => {
          steps.push("afterSave");
        },
      });
      await expect(written).rejects.toThrow("ENOSPC");
      expect(steps).toEqual(["beforeSave", "undo"]);
      expect(idsInFile()).toEqual(["a", "b", "c"]);
    });

    it("should save nothing and undo nothing if beforeSave fails", async () => {
      const library = await Library.load(file);
      const undo = vi.fn(async () => {});
      const written = library.write((draft) => draft.remove("a"), {
        beforeSave: async () => {
          throw new Error("rename failed");
        },
        undo,
      });
      await expect(written).rejects.toThrow("rename failed");
      expect(undo).not.toHaveBeenCalled();
      expect(idsInFile()).toEqual(["a", "b", "c"]);
      expect(await idsIn(library)).toEqual(["a", "b", "c"]);
    });

    it("should keep the saved change if afterSave fails, and throw its error", async () => {
      const library = await Library.load(file);
      const written = library.write((draft) => draft.remove("a"), {
        afterSave: async () => {
          throw new Error("rename failed");
        },
      });
      await expect(written).rejects.toThrow("rename failed");
      expect(idsInFile()).toEqual(["b", "c"]);
      expect(await idsIn(library)).toEqual(["b", "c"]);
    });
  });

  it("should tell in the draft the version of the content it starts from", async () => {
    const library = await Library.load(file);
    const versionOf = () => library.write((draft) => draft.version);
    const first = await versionOf();
    expect(await versionOf()).toBe(first);
    write([book("external")]);
    const second = await versionOf();
    expect(second).not.toBe(first);
    await library.write((draft) => draft.add(book("ours")));
    expect(await versionOf()).not.toBe(second);
  });

  describe("notice about old versions", () => {
    it("should appear after the first change that is saved, only once", async () => {
      const library = await Library.load(file);
      await library.write(() => undefined);
      expect(stderr).toBe("");
      await library.write(addBook("d"));
      expect(stderr).toContain("older version");
      stderr = "";
      await library.write(addBook("e"));
      await (await Library.load(file)).write(addBook("f"));
      expect(stderr).toBe("");
    });

    it("should not appear for a library that was just created", async () => {
      const oldLibrary = file;
      file = path.join(directory, "new.json");
      const library = await Library.load(file);
      await library.write(addBook("a"));
      await library.write(addBook("b"));
      expect(stderr).toBe("");
      // ... but then for the first one that existed before
      await (await Library.load(oldLibrary)).write(addBook("d"));
      expect(stderr).toContain("older version");
    });
  });
});

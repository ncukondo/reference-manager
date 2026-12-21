import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReferencesRoute } from "../server/routes/references";
import * as fileUtils from "../utils/file";
import * as parser from "./csl-json/parser";
import type { CslItem } from "./csl-json/types";
import { CslValidationError } from "./csl-json/validator";
import { Library } from "./library";

// writeFileAtomic() creates the directory before it queues the write, so the time mkdir takes
// decides the order of the writes. Controlling mkdir makes the race reproducible (#125).
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, mkdir: vi.fn(actual.mkdir) };
});

vi.mock("../utils/file", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/file")>();
  return { ...actual, writeFileAtomic: vi.fn(actual.writeFileAtomic) };
});

vi.mock("./csl-json/parser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./csl-json/parser")>();
  return { ...actual, parseCslJson: vi.fn(actual.parseCslJson) };
});

const sleep = (ms: number) => new Promise<undefined>((resolve) => setTimeout(resolve, ms));

function createGate() {
  let open = () => {};
  const opened = new Promise<undefined>((resolve) => {
    open = () => resolve(undefined);
  });
  return { open, opened };
}

/** Give work that is not blocked by a gate time to finish. */
const settleOrTimeout = (promise: Promise<unknown>) =>
  Promise.race([promise.catch(() => {}), sleep(200)]);

const book = (id: string): CslItem => ({ id, type: "book", title: id });

describe("Library concurrent saves", () => {
  let testDir: string;
  let filePath: string;
  let library: Library;

  const idsInFile = async () =>
    (JSON.parse(await readFile(filePath, "utf-8")) as CslItem[]).map((item) => item.id);
  const idsInMemory = async () => (await library.getAll()).map((item) => item.id);
  const writeExternally = (id: string) => writeFile(filePath, JSON.stringify([book(id)]));

  /** Hold the next write after it has replaced the file, before save() learns about it. */
  function holdNextWriteAfterRename() {
    const written = createGate();
    const release = createGate();
    vi.mocked(fileUtils.writeFileAtomic).mockImplementationOnce(async (path, content) => {
      const actual = await vi.importActual<typeof import("../utils/file")>("../utils/file");
      await actual.writeFileAtomic(path, content);
      written.open();
      await release.opened;
    });
    return { written: written.opened, release: release.open };
  }

  /** Hold the next reload after it has read the file, before it replaces memory. */
  function holdNextReloadAfterRead() {
    const read = createGate();
    const release = createGate();
    vi.mocked(parser.parseCslJson).mockImplementationOnce(async (path) => {
      const actual = await vi.importActual<typeof parser>("./csl-json/parser");
      const items = await actual.parseCslJson(path);
      read.open();
      await release.opened;
      return items;
    });
    return { read: read.opened, release: release.open };
  }

  beforeEach(async () => {
    testDir = await mkdtemp(join(tmpdir(), "library-concurrent-save-"));
    filePath = join(testDir, "library.json");
    await writeFile(filePath, "[]");
    library = await Library.load(filePath);
    vi.mocked(mkdir).mockClear();
    vi.mocked(fileUtils.writeFileAtomic).mockClear();
  });

  afterEach(async () => {
    await rm(testDir, { recursive: true, force: true });
  });

  it("does not let an earlier, slower save overwrite a later one", async () => {
    const gate = createGate();
    vi.mocked(mkdir).mockImplementationOnce(() => gate.opened);

    await library.add(book("first"));
    const firstSave = library.save();
    await library.add(book("second"));
    const secondSave = library.save();

    await settleOrTimeout(secondSave);
    gate.open();
    await Promise.all([firstSave, secondSave]);

    expect(await idsInFile()).toEqual(["first", "second"]);
    expect(library.isDirty()).toBe(false);
  });

  it("writes the state at each call, so that no intermediate state is skipped", async () => {
    const saves: Promise<void>[] = [];
    for (const id of ["a", "b", "c"]) {
      await library.add(book(id));
      saves.push(library.save());
    }
    await Promise.all(saves);

    const written = vi
      .mocked(fileUtils.writeFileAtomic)
      .mock.calls.map(([, content]) => (JSON.parse(content) as CslItem[]).map((item) => item.id));
    expect(written).toEqual([["a"], ["a", "b"], ["a", "b", "c"]]);
  });

  it("has every successful HTTP update in the file when it responds", async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `ref-${i}`);
    for (const id of ids) await library.add(book(id));
    await library.save();
    const app = createReferencesRoute(library);

    // The earlier the request, the slower its directory creation
    for (const i of ids.keys()) {
      vi.mocked(mkdir).mockImplementationOnce(() => sleep((ids.length - i) * 20));
    }

    const missingOnResponse: string[] = [];
    await Promise.all(
      ids.map(async (id, i) => {
        // Sent in lockstep, all requests would change memory before the first save, and every
        // save would contain every change
        await sleep(i * 5);
        const response = await app.request(`/id/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ updates: { title: `updated ${id}` } }),
        });
        expect(response.status).toBe(200);
        const saved = JSON.parse(await readFile(filePath, "utf-8")) as CslItem[];
        if (saved.find((item) => item.id === id)?.title !== `updated ${id}`) {
          missingOnResponse.push(id);
        }
      })
    );

    expect(missingOnResponse).toEqual([]);
    const saved = JSON.parse(await readFile(filePath, "utf-8")) as CslItem[];
    expect(saved.map((item) => item.title)).toEqual(ids.map((id) => `updated ${id}`));
  });

  describe("when a save fails", () => {
    it("rejects only that save and carries on with the ones behind it", async () => {
      vi.mocked(mkdir).mockImplementationOnce(async () => {
        await sleep(20);
        throw new Error("disk unavailable");
      });

      await library.add(book("first"));
      const firstSave = library.save();
      await library.add(book("second"));
      const secondSave = library.save();

      const [first, second] = await Promise.allSettled([firstSave, secondSave]);
      expect(first).toMatchObject({
        status: "rejected",
        reason: expect.objectContaining({ message: "disk unavailable" }),
      });
      expect(second.status).toBe("fulfilled");
      expect(await idsInFile()).toEqual(["first", "second"]);
      expect(library.isDirty()).toBe(false);

      await library.add(book("third"));
      await library.save();
      expect(await idsInFile()).toEqual(["first", "second", "third"]);
    });

    it("carries on after a save that was refused by validation", async () => {
      await library.add(book("good"));
      const invalid = await library.add(book("invalid"));
      // add() and update() refuse invalid values, so put one in behind their back
      Object.assign(invalid, { title: 42 });
      const refusedSave = library.save();
      await library.remove("invalid");
      const nextSave = library.save();

      const [refused, next] = await Promise.allSettled([refusedSave, nextSave]);
      expect(refused).toMatchObject({
        status: "rejected",
        reason: expect.any(CslValidationError),
      });
      expect(next.status).toBe("fulfilled");
      expect(fileUtils.writeFileAtomic).toHaveBeenCalledTimes(1);
      expect(await idsInFile()).toEqual(["good"]);
      expect(library.isDirty()).toBe(false);

      await library.add(book("later"));
      await library.save();
      expect(await idsInFile()).toEqual(["good", "later"]);
    });

    it("stays dirty when the failed save was the last one", async () => {
      const gate = createGate();
      vi.mocked(mkdir)
        .mockImplementationOnce(() => gate.opened)
        .mockImplementationOnce(() => Promise.reject(new Error("disk unavailable")));

      await library.add(book("first"));
      const firstSave = library.save();
      await library.add(book("second"));
      const secondSave = library.save();
      const secondOutcome = expect(secondSave).rejects.toThrow("disk unavailable");

      await settleOrTimeout(secondSave);
      gate.open();
      await firstSave;
      await secondOutcome;

      expect(await idsInFile()).toEqual(["first"]);
      expect(library.isDirty()).toBe(true);
    });
  });

  it("stays dirty when something changes while a save is being written", async () => {
    const gate = createGate();
    vi.mocked(mkdir).mockImplementationOnce(() => gate.opened);

    await library.add(book("saved"));
    const save = library.save();
    await library.add(book("unsaved"));
    gate.open();
    await save;

    expect(await idsInFile()).toEqual(["saved"]);
    expect(library.isDirty()).toBe(true);
  });

  describe("reload() while saving", () => {
    it("does not take the library's own write for an external change", async () => {
      const write = holdNextWriteAfterRename();
      await library.add(book("first"));
      const firstSave = library.save();
      await write.written;

      await library.add(book("second"));
      const reload = library.reload();
      await settleOrTimeout(reload);
      const secondSave = library.save();
      write.release();

      expect(await reload).toBe(false);
      await Promise.all([firstSave, secondSave]);
      expect(await idsInFile()).toEqual(["first", "second"]);
      expect(await idsInMemory()).toEqual(["first", "second"]);
    });

    it("does not undo changes saved one at a time, each after the previous save finished", async () => {
      for (const id of ["a", "b", "c", "d"]) await library.add(book(id));
      await library.save();

      // The reload starts during the first save. Unless it waits for it, it reads the file here
      // and replaces memory only after the second removal has been saved.
      const write = holdNextWriteAfterRename();
      const held = holdNextReloadAfterRead();
      await library.remove("a");
      const firstSave = library.save();
      await write.written;
      const reload = library.reload();
      await settleOrTimeout(held.read);
      write.release();
      await firstSave;

      await library.remove("b");
      await library.save();
      held.release();
      const reloaded = await reload;

      await library.remove("c");
      await library.save();

      expect(await idsInFile()).toEqual(["d"]);
      expect(await idsInMemory()).toEqual(["d"]);
      expect(reloaded).toBe(false);
    });

    it("does not discard a change whose save is waiting", async () => {
      await writeExternally("external");
      const reload = library.reload();
      await library.add(book("ours"));
      const save = library.save();

      await Promise.all([reload, save]);
      expect(await idsInFile()).toEqual(["ours"]);
      expect(await idsInMemory()).toEqual(["ours"]);
    });

    it("picks up the external change if the waiting save fails", async () => {
      vi.mocked(mkdir).mockImplementationOnce(() => Promise.reject(new Error("disk unavailable")));
      await writeExternally("external");
      const reload = library.reload();
      await library.add(book("ours"));

      await expect(library.save()).rejects.toThrow("disk unavailable");
      await reload;
      expect(await idsInMemory()).toEqual(["external"]);
      expect(library.isDirty()).toBe(false);
    });

    // Operations may do slow work between changing the library and saving it
    describe("with a change made while the file is being read and saved only later", () => {
      beforeEach(async () => {
        await writeExternally("external");
        const held = holdNextReloadAfterRead();
        const reload = library.reload();
        await held.read;
        await library.add(book("ours"));
        held.release();
        expect(await reload).toBe(false);
      });

      it("keeps the change", async () => {
        expect(await idsInMemory()).toEqual(["ours"]);
        await library.save();
        expect(await idsInFile()).toEqual(["ours"]);
        expect(await idsInMemory()).toEqual(["ours"]);
      });

      it("loads the external change if that save fails", async () => {
        vi.mocked(mkdir).mockImplementationOnce(() =>
          Promise.reject(new Error("disk unavailable"))
        );
        await expect(library.save()).rejects.toThrow("disk unavailable");
        expect(await idsInMemory()).toEqual(["external"]);
      });

      it("loads the next external change after the save", async () => {
        await library.save();
        await writeExternally("synced later");
        expect(await library.reload()).toBe(true);
        expect(await idsInMemory()).toEqual(["synced later"]);
      });
    });

    it("loads a second external change that arrives during a reload", async () => {
      await writeExternally("external 1");
      const held = holdNextReloadAfterRead();
      const firstReload = library.reload();
      await held.read;
      await writeExternally("external 2");
      const secondReload = library.reload();
      held.release();

      expect(await Promise.all([firstReload, secondReload])).toEqual([true, true]);
      expect(await idsInMemory()).toEqual(["external 2"]);
    });

    it("still saves after a reload that failed", async () => {
      await writeFile(filePath, "not json");
      const reload = library.reload();
      await expect(reload).rejects.toThrow();

      await library.add(book("ours"));
      await library.save();
      expect(await idsInFile()).toEqual(["ours"]);
    });
  });
});

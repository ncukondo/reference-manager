import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReferencesRoute } from "../server/routes/references";
import * as fileUtils from "../utils/file";
import type { CslItem } from "./csl-json/types";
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
      expect(await reload).toBe(true);
      expect(await idsInMemory()).toEqual(["external"]);
      expect(library.isDirty()).toBe(false);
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

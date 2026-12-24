import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library";
import type { CslItem } from "../../core/csl-json/types";
import { Library } from "../../core/library";
import {
  type ConflictCopy,
  findConflictCopies,
  forgetConflictCopy,
  ignoreConflictCopy,
  markConflictCopyMerged,
} from "./find";
import { MergeOutdatedError, planMerges, saveMerge } from "./merge";
import { ConflictCopyChangedError } from "./set-aside";

const TIME = "2026-01-01T00:00:00.000Z";
const reference = (name: string, fields: Partial<CslItem> = {}): CslItem => ({
  id: name,
  type: "book",
  title: `Title ${name}`,
  ...fields,
  custom: { uuid: uuidOf(name), created_at: TIME, timestamp: TIME },
});

/** Two computers with their own backups, in temporary folders. A conflict copy is a file moved over */
describe("merging a conflict copy", () => {
  let directory: string;
  let libraryPath: string;
  let pcB: string;

  const settings = (pc: "A" | "B") => ({
    directory: join(directory, `backups${pc}`),
    maxGenerations: 50,
    maxAgeDays: 365,
  });
  const openA = () => Library.load(libraryPath, { backup: settings("A") });
  const update = async (pc: "A" | "B", id: string, fields: Partial<CslItem>) => {
    const library = await Library.load(pc === "A" ? libraryPath : pcB, { backup: settings(pc) });
    await library.write((draft) => draft.update(id, fields));
  };
  const options = () => ({ libraryPath, backup: settings("A") });
  const read = (path: string): CslItem[] => JSON.parse(readFileSync(path, "utf-8"));
  const titles = () => Object.fromEntries(read(libraryPath).map(({ id, title }) => [id, title]));

  const findOptions = async () => ({
    libraryPath,
    backupDirectory: settings("A").directory,
    library: await openA(),
  });
  const findCopies = async () => findConflictCopies(await findOptions());
  /** What a sync client does: B's version becomes a copy beside A's library */
  const conflict = async (name = "library-PCB.json"): Promise<ConflictCopy> => {
    renameSync(pcB, join(directory, "cloud", name));
    const copy = (await findCopies()).find((found) => found.name === name);
    if (!copy) throw new Error("no copy");
    return copy;
  };

  beforeEach(() => {
    directory = realpathSync.native(mkdtempSync(join(tmpdir(), "merge-copies-")));
    mkdirSync(join(directory, "cloud"));
    mkdirSync(join(directory, "b"));
    libraryPath = join(directory, "cloud", "library.json");
    pcB = join(directory, "b", "library.json");
    const initial = JSON.stringify([reference("a"), reference("b"), reference("c")]);
    writeFileSync(libraryPath, initial);
    writeFileSync(pcB, initial);
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("keeps the changes of both computers, whichever wrote first", async () => {
    await update("B", "b", { title: "From B" });
    await update("A", "a", { title: "From A" });
    await update("B", "c", { title: "From B" });
    const copy = await conflict();
    const library = await openA();

    const [plan] = await planMerges(library, [copy], options());
    if (!plan) throw new Error("no plan");
    expect(plan.base?.differences).toBe(2);
    expect(titles()).toEqual({ a: "From A", b: "Title b", c: "Title c" });

    const result = await saveMerge(library, plan);

    expect(result).toEqual(plan.result);
    expect(titles()).toEqual({ a: "From A", b: "From B", c: "From B" });
    expect(read(libraryPath)[1]?.custom?.timestamp).toBe(read(copy.path)[1]?.custom?.timestamp);
  });

  it.each([
    ["changes the same field", { id: "b", fields: { title: "Meanwhile" } }],
    ["changes another field of a reference in the plan", { id: "b", fields: { note: "x" } }],
    ["changes a reference that is not in the plan", { id: "c", fields: { title: "Meanwhile" } }],
  ])("is not saved if another command %s meanwhile", async (_name, { id, fields }) => {
    await update("A", "a", { title: "From A" });
    await update("B", "b", { title: "From B" });
    const copy = await conflict();
    const library = await openA();
    const decide = () => "copy" as const;
    const [plan] = await planMerges(library, [copy], { ...options(), decide });
    if (!plan) throw new Error("no plan");

    await update("A", id, fields);
    const before = readFileSync(libraryPath, "utf-8");

    await expect(saveMerge(library, plan)).rejects.toThrow(MergeOutdatedError);
    expect(readFileSync(libraryPath, "utf-8")).toBe(before);

    const [again] = await planMerges(await openA(), [copy], { ...options(), decide });
    if (!again) throw new Error("no plan");
    await saveMerge(library, again);
    expect(titles()).toMatchObject({ a: "From A", b: "From B" });
  });

  it("is not saved if references that it would keep have gone meanwhile", async () => {
    await update("A", "a", { title: "From A" });
    await update("B", "b", { title: "From B" });
    const library = await openA();
    const [plan] = await planMerges(library, [await conflict()], options());
    if (!plan) throw new Error("no plan");
    await (await openA()).write((draft) => {
      for (const id of ["a", "c"]) draft.remove(id);
    });
    await expect(saveMerge(library, plan)).rejects.toThrow(MergeOutdatedError);
    expect(titles()).toEqual({ b: "Title b" });
  });

  it("is not saved with an open conflict", async () => {
    await update("A", "a", { title: "From A" });
    await update("B", "a", { title: "From B" });
    const library = await openA();
    const [plan] = await planMerges(library, [await conflict()], options());
    if (!plan) throw new Error("no plan");
    await expect(saveMerge(library, plan)).rejects.toThrow("not decided");
  });

  describe("a value that the choice of the ancestor gets wrong", () => {
    const plan = async (library: string, copy: string, prefer?: "library" | "copy") => {
      const found = await conflictOf(copy, "library-PCX.json");
      const pc = library === libraryPath ? "A" : "B";
      const opened = await Library.load(library, { backup: settings(pc) });
      // It was compared with the library of A, which can be the copy here
      const [made] = await planMerges(opened, [{ ...found, verdict: "has-changes" }], {
        libraryPath: library,
        backup: settings(pc),
        ...(prefer && { decide: () => prefer }),
      });
      if (!made) throw new Error("no plan");
      return made.result;
    };
    const conflictOf = async (path: string, name: string) => {
      writeFileSync(join(directory, "cloud", name), readFileSync(path));
      const copy = (await findCopies()).find((found) => found.name === name);
      if (!copy) throw new Error("no copy");
      return copy;
    };

    it("is in the plan if a side has set it back, whichever side that is", async () => {
      const first = JSON.stringify([reference("a", { volume: "1" }), reference("b")]);
      writeFileSync(libraryPath, first);
      writeFileSync(pcB, first);
      await update("A", "a", { volume: "2" });
      // Synced, and a write there, so that B has a backup from before the change too
      const B = await Library.load(pcB, { backup: settings("B") });
      await B.write((draft) => draft.replace(read(libraryPath)[0] as CslItem));
      await update("B", "a", { volume: "3" });
      await update("A", "a", { note: "n" });
      await update("A", "a", { volume: "1" });

      const place = { id: "a", field: "volume", taken: "3", dropped: "1" };
      expect((await plan(libraryPath, pcB)).droppedValues).toContainEqual(
        expect.objectContaining({ ...place, droppedFrom: "library" })
      );
      expect((await plan(pcB, libraryPath)).droppedValues).toContainEqual(
        expect.objectContaining({ ...place, droppedFrom: "copy" })
      );
    });

    it("is a conflict if both changed it and one never had the other's, after a merge", async () => {
      const changed = reference("c", { title: "From C" });
      changed.custom = { ...changed.custom, timestamp: "2026-01-02T00:00:00.000Z" } as never;
      const third = join(directory, "third.json");
      writeFileSync(third, JSON.stringify([reference("a"), reference("b"), changed]));
      const shared = await conflictOf(third, "library-PCC.json");
      const mergeOn = async (pc: "A" | "B", path: string) => {
        const library = await Library.load(path, { backup: settings(pc) });
        const [made] = await planMerges(library, [shared], {
          libraryPath: path,
          backup: settings(pc),
        });
        if (made) await saveMerge(library, made);
      };
      await update("A", "a", { volume: "A" });
      await update("B", "b", { note: "B" });
      await mergeOn("A", libraryPath);
      await mergeOn("B", pcB);
      await update("A", "b", { volume: "x" });
      await update("B", "a", { volume: "B" });

      expect((await plan(libraryPath, pcB)).conflicts).toMatchObject([
        { id: "a", field: "volume", library: "A", copy: "B", isUncertain: true },
      ]);
      const value = { id: "a", field: "volume", isConflict: true };
      expect((await plan(libraryPath, pcB, "library")).droppedValues).toContainEqual(
        expect.objectContaining({ ...value, taken: "A", dropped: "B", droppedFrom: "copy" })
      );
      expect((await plan(libraryPath, pcB, "copy")).droppedValues).toContainEqual(
        expect.objectContaining({ ...value, taken: "B", dropped: "A", droppedFrom: "library" })
      );
      expect((await plan(pcB, libraryPath)).conflicts).toContainEqual(
        expect.objectContaining({ id: "a", field: "volume", library: "B", copy: "A" })
      );
    });
  });

  describe("after another merge", () => {
    /** Merges all copies, or those given, on a computer, as the command does */
    const mergeOn = async (pc: "A" | "B", copies: ConflictCopy[]) => {
      const path = pc === "A" ? libraryPath : pcB;
      const library = await Library.load(path, { backup: settings(pc) });
      const plans = await planMerges(library, copies, {
        libraryPath: path,
        backup: settings(pc),
        decide: () => "library",
      });
      const results = [];
      for (const plan of plans) results.push(await saveMerge(library, plan));
      return results;
    };
    const copyOf = async (path: string, name: string) => {
      writeFileSync(join(directory, "cloud", name), readFileSync(path));
      const copy = (await findCopies()).find((found) => found.name === name);
      if (!copy) throw new Error("no copy");
      return copy;
    };
    const read1 = (id: string) => read(libraryPath).find((item) => item.id === id);

    it("keeps references that a computer has not received yet when it caused the next conflict", async () => {
      const library = await openA();
      await library.write((draft) => draft.add(reference("new")));
      await update("A", "a", { title: "From A" });
      await update("B", "b", { title: "From B" });
      // B syncs first, so A's version is renamed, and merged into B's
      const versionOfA = join(directory, "a.json");
      renameSync(libraryPath, versionOfA);
      writeFileSync(libraryPath, readFileSync(pcB));
      const own = await copyOf(versionOfA, "library-PCA.json");
      await mergeOn("A", [own]);
      expect(Object.keys(titles()).sort()).toEqual(["a", "b", "c", "new"]);

      await update("B", "c", { title: "From B" });
      const [result] = await mergeOn("A", [await copyOf(pcB, "library-PCB.json")]);

      expect(titles()).toMatchObject({ a: "From A", b: "From B", c: "From B", new: "Title new" });
      expect(result).toMatchObject({ removed: [], conflicts: [] });
    });

    it("keeps a change that the other computer did not have when both merged the same copy", async () => {
      const third = join(directory, "third.json");
      const changed = reference("c", { title: "From C" });
      changed.custom = { ...changed.custom, timestamp: "2026-01-02T00:00:00.000Z" } as never;
      writeFileSync(third, JSON.stringify([reference("a"), reference("b"), changed]));
      const shared = await copyOf(third, "library-PCC.json");
      await update("A", "b", { volume: "from A" });
      await update("B", "a", { title: "From B" });
      await mergeOn("A", [shared]);
      // So that a backup has the changes of both: it looks like the version of B
      await update("A", "a", { note: "from A" });
      await mergeOn("B", [shared]);

      await update("B", "b", { note: "from B" });
      const [result] = await mergeOn("A", [await copyOf(pcB, "library-PCB.json")]);

      // B never had it: no backup can tell, so it is left to the user
      expect(result?.conflicts).toMatchObject([
        { field: "volume", library: "from A", isUncertain: true },
      ]);
      expect(read1("b")).toMatchObject({ volume: "from A", note: "from B" });
    });
  });

  it("counts the removals of all copies of a run together", async () => {
    const names = Array.from({ length: 60 }, (_, i) => `r${i}`);
    const all = names.map((name) => reference(name));
    writeFileSync(libraryPath, JSON.stringify(all));
    await update("A", "r59", { title: "From A" });
    const write = (name: string, items: CslItem[]) =>
      writeFileSync(join(directory, "cloud", name), JSON.stringify(items));
    write("library-PCB.json", all.slice(4));
    write("library-PCC.json", [...all.slice(0, 4), ...all.slice(8)]);
    const library = await openA();
    const plans = await planMerges(library, await findCopies(), options());

    // Of 60, 6 may go: 4 and 4 are too many. The second copy has the 4 that the first one lacks
    expect(plans.map(({ refusedRemovals }) => refusedRemovals)).toEqual([
      undefined,
      { reason: "many", fromLibrary: 4, fromCopy: 4, before: 4 },
    ]);
    const [, second] = plans;
    if (!second) throw new Error("no plan");
    await expect(saveMerge(library, second)).rejects.toThrow("not decided");
    expect(read(libraryPath)).toHaveLength(60);

    const allowed = { ...options(), allowRemovals: true };
    const [plan] = await planMerges(library, [second.copy], allowed);
    expect(plan?.refusedRemovals).toBeUndefined();
  });

  it("plans each copy into the library as the ones before leave it", async () => {
    const start = readFileSync(pcB);
    await update("A", "a", { title: "From A" });
    await update("B", "b", { title: "First" });
    const first = await conflict("library-PCB.json");
    writeFileSync(pcB, start);
    await update("B", "b", { title: "Second" });
    const second = await conflict("library-PCC.json");

    const plans = await planMerges(await openA(), [first, second], options());

    expect(plans.map(({ result }) => result.conflicts.map(({ library }) => library))).toEqual([
      [],
      ["First"],
    ]);
  });

  it("is two-way on request, and without backups", async () => {
    await update("A", "a", { title: "From A" });
    await update("B", "b", { title: "From B" });
    const copy = await conflict();
    const library = await openA();
    const fields = async (more: object) => {
      const [plan] = await planMerges(library, [copy], { ...options(), ...more });
      expect(plan?.base).toBeUndefined();
      return plan?.result.conflicts.map(({ id, field }) => `${id} ${field}`);
    };
    expect(await fields({ base: "none" })).toEqual(["a title", "b title"]);
    const backup = { ...settings("A"), directory: join(directory, "none") };
    expect(await fields({ backup })).toEqual(["a title", "b title"]);
  });

  it("refuses a copy that has changed or gone since it was listed", async () => {
    await update("B", "b", { title: "From B" });
    const copy = await conflict();
    const library = await openA();
    writeFileSync(copy.path, "[]");
    await expect(planMerges(library, [copy], options())).rejects.toThrow(ConflictCopyChangedError);
    rmSync(copy.path);
    await expect(planMerges(library, [copy], options())).rejects.toThrow(/no longer there/);
  });

  it("is remembered until the copy changes, or on request", async () => {
    await update("B", "b", { title: "From B" });
    const copy = await conflict();
    expect(copy.merged).toBe(false);
    const find = await findOptions();

    await markConflictCopyMerged(copy, find, { library: "before", since: 0, result: "after" });
    expect(await findCopies()).toMatchObject([{ merged: true, ignored: false }]);
    await ignoreConflictCopy(copy, find);
    expect(await findCopies()).toMatchObject([{ merged: true, ignored: true }]);

    // Away and back, as a sync client may do
    renameSync(copy.path, pcB);
    expect(await findCopies()).toEqual([]);
    renameSync(pcB, copy.path);
    expect(await findCopies()).toMatchObject([{ merged: true }]);

    await ignoreConflictCopy(copy, find, { undo: true });
    expect(await findCopies()).toMatchObject([{ merged: false, ignored: false }]);

    await markConflictCopyMerged(copy, find, { library: "before", since: 0, result: "after" });
    writeFileSync(copy.path, JSON.stringify([reference("a", { title: "New copy" })]));
    expect(await findCopies()).toMatchObject([{ merged: false }]);
  });

  it("is remembered also under the name by which a set-aside that stopped has left the copy", async () => {
    await update("B", "b", { title: "From B" });
    const copy = await conflict();
    const find = await findOptions();
    await markConflictCopyMerged(copy, find, { library: "before", since: 0, result: "after" });
    const heldPath = join(directory, "cloud", "library-PCB.set-aside-4242-1766395000000.json");
    renameSync(copy.path, heldPath);
    const [held] = await findCopies();
    if (!held) throw new Error("no copy");
    expect(held).toMatchObject({ path: heldPath, merged: true });

    await ignoreConflictCopy(held, find, { undo: true });
    expect(await findCopies()).toMatchObject([{ merged: false }]);

    // Set aside, and brought back under its own name
    await markConflictCopyMerged(copy, find, { library: "before", since: 0, result: "after" });
    renameSync(heldPath, copy.path);
    await forgetConflictCopy(held, find);
    // By the record of the merge
    const [back] = await findCopies();
    if (!back) throw new Error("no copy");
    expect(back).toMatchObject({ path: copy.path, merged: true });
    await ignoreConflictCopy(back, find, { undo: true });
    expect(await findCopies()).toMatchObject([{ merged: false }]);
  });

  it("asks about each plan in turn, and plans the next copy with the decisions", async () => {
    await update("A", "a", { title: "From A" });
    await update("A", "b", { title: "From A" });
    const items = read(pcB).map((item) => ({ ...item, title: "From B" }));
    writeFileSync(pcB, JSON.stringify([items[0], items[1], reference("c")]));
    const first = await conflict("library-1.json");
    writeFileSync(
      pcB,
      JSON.stringify([{ ...items[0], title: "From C" }, reference("b"), reference("c")])
    );
    const second = await conflict("library-2.json");
    const library = await openA();
    const seen: unknown[][] = [];
    const plans = await planMerges(library, [first, second], {
      ...options(),
      review: async ({ copy, result }) => {
        seen.push([copy.name, ...result.conflicts.map((c) => [c.id, c.library, c.copy])]);
        return ({ id }) => (id === "a" ? "copy" : "leave");
      },
    });
    expect(seen).toEqual([
      ["library-1.json", ["a", "From A", "From B"], ["b", "From A", "From B"]],
      ["library-2.json", ["a", "From B", "From C"]],
    ]);

    for (const plan of plans) expect(await saveMerge(library, plan)).toEqual(plan.result);
    expect(titles()).toEqual({ a: "From C", b: "From A", c: "Title c" });
  });
});

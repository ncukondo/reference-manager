import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library";
import { parseLibraryFile } from "../../core/csl-json/parser";
import type { CslItem } from "../../core/csl-json/types";
import type { BackupEntry } from "../../utils/backup";
import { computeHash } from "../../utils/hash";
import { mergeLibraries } from "../merge/index";
import { chooseBase, readChosenBase } from "./base";

const START = Date.parse("2026-12-01T00:00:00.000Z");
const MINUTE = 60_000;
/** The time of a change, in minutes */
const at = (minute: number) => new Date(START + minute * MINUTE).toISOString();

const reference = (name: string, minute = 0, fields: Partial<CslItem> = {}): CslItem => ({
  id: name,
  type: "book",
  title: `Title ${name}`,
  ...fields,
  custom: { uuid: uuidOf(name), created_at: at(0), timestamp: at(minute) },
});

const read = (items: unknown[]) => parseLibraryFile(Buffer.from(JSON.stringify(items)), "test");

describe("chooseBase", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "merge-base-"));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** Back up states of the library, oldest first, each with the minute in which it was replaced */
  function backUp(states: [minute: number, items: unknown[]][]): BackupEntry[] {
    return states
      .map(([minute, items]) => {
        const content = JSON.stringify(items);
        const hash = computeHash(content).slice(0, 12);
        const time = START + minute * MINUTE;
        const path = join(directory, `${time}-${hash}.json.gz`);
        writeFileSync(path, gzipSync(content));
        return { path, time, hash };
      })
      .reverse();
  }

  const choose = (
    backups: BackupEntry[],
    library: unknown[],
    copy: unknown[],
    copyMinute = 1000,
    maxGenerations = 50
  ) =>
    chooseBase({
      backups,
      library: read(library),
      copy: read(copy),
      copyTime: START + copyMinute * MINUTE,
      maxGenerations,
    });

  const [a, b, c] = [reference("a"), reference("b"), reference("c")];
  const changed = (name: string, minute: number, title = `From minute ${minute}`) =>
    reference(name, minute, { title });

  it("chooses the split, not a state before or after it", async () => {
    const split = [changed("a", 10), b, c];
    const backups = backUp([
      [10, [a, b, c]],
      [20, split],
      [30, [changed("a", 10), changed("b", 20), c]],
    ]);
    const library = [changed("a", 10), changed("b", 20), changed("c", 30)];
    const copy = [changed("a", 10), b, reference("c", 25, { note: "from B" })];

    const base = await choose(backups, library, copy);

    expect(base?.version.items).toEqual(split);
    expect(base).toMatchObject({ path: backups[1]?.path, differences: 1 });
  });

  it("chooses the split although both sides then changed the same reference", async () => {
    // Counted from both sides, as ADR-019 describes it, the state of minute 30 has fewer
    // differences (3) than the split (4): the change of a would be undone, and that of c.title
    const split = [a, b, c];
    const afterA = [changed("a", 10), b, c];
    const afterC = [changed("a", 10), b, changed("c", 20)];
    const library = [changed("a", 10), changed("b", 30), changed("c", 20)];
    const copy = [a, b, reference("c", 15, { note: "from B" })];
    const backups = backUp([
      [10, split],
      [20, afterA],
      [30, afterC],
    ]);

    const base = await choose(backups, library, copy);

    expect(base?.version.items).toEqual(split);
    const { items, conflicts } = mergeLibraries({
      base: base?.version,
      library: read(library),
      copy: read(copy),
    });
    expect(conflicts).toEqual([]);
    expect(items.map(({ title }) => title)).toEqual([
      "From minute 10",
      "From minute 30",
      "From minute 20",
    ]);
    expect(items[2]?.note).toBe("from B");
  });

  it("chooses the split when both sides removed the same reference", async () => {
    const backups = backUp([
      [10, [a, b, c]],
      [20, [changed("a", 10), b, c]],
      [30, [changed("a", 10), b]],
    ]);
    const base = await choose(backups, [changed("a", 10), changed("b", 30)], [a, b]);
    expect(base?.path).toBe(backups[2]?.path);
  });

  it("takes no change just before the split, which both have, for one of a side", async () => {
    const twice = (minute: number, title: string, fields = {}) => {
      const item = reference("a", minute, { title, ...fields });
      return { ...item, custom: { ...item.custom, created_at: at(10) } };
    };
    const backups = backUp([
      [10, [b]],
      [20, [twice(10, "Added"), b]],
      [40, [twice(20, "At the split"), b]],
    ]);
    const library = [twice(40, "At the split", { volume: "from A" }), b];
    const copy = [twice(30, "At the split", { note: "from B" }), b];

    const base = await choose(backups, library, copy);

    const result = mergeLibraries({
      base: base?.version,
      library: read(library),
      copy: read(copy),
    });
    // Whether one of them removed what the other one has cannot be told if the base is older than it
    expect(result.items[0]?.title).toBe("At the split");
    expect(result.conflicts.map(({ field }) => field)).not.toContain("title");
  });

  it("finds the split in a backup made after the copy: its time is when it was replaced", async () => {
    const backups = backUp([
      [50, [a, b]],
      [60, [changed("a", 50), b]],
    ]);
    const library = [changed("a", 50), changed("b", 60)];
    const base = await choose(backups, library, [a, changed("b", 40)], 40);
    expect(base?.path).toBe(backups[1]?.path);
  });

  it("does not take a state that is newer than the copy", async () => {
    const backups = backUp([[60, [changed("a", 50), b]]]);
    const library = [changed("a", 50), changed("b", 60)];
    expect(await choose(backups, library, [a, changed("b", 40)], 40)).toBeUndefined();
  });

  it("looks at older backups if this computer has written more than 10 times since", async () => {
    const names = Array.from({ length: 15 }, (_, i) => `new${i}`);
    const states = names.map((_, i): [number, CslItem[]] => [
      i + 1,
      [a, ...names.slice(0, i).map((name, j) => reference(name, j + 1))],
    ]);
    const backups = backUp(states);
    const library = [a, ...names.map((name, j) => reference(name, j + 1))];
    const copy = [changed("a", 500)];

    const base = await choose(backups, library, copy);

    expect(base?.path).toBe(backups.at(-1)?.path);
    const merged = mergeLibraries({
      base: base?.version,
      library: read(library),
      copy: read(copy),
    });
    expect(merged.removed).toEqual([]);
  });

  it("chooses the split if the copy is this computer's own version", async () => {
    // The sync client gave the library's name to the other computer's version
    const split = [a, b, c];
    const afterA = [changed("a", 10), b, c];
    const own = [changed("a", 10), changed("b", 20), c];
    const theirs = [a, b, changed("c", 15)];
    const backups = backUp([
      [10, split],
      [20, afterA],
      // Written on here since
      [40, theirs],
    ]);
    const library = [changed("a", 40, "Later"), b, changed("c", 15)];

    const base = await choose(backups, library, own, 20);

    expect(base?.path).toBe(backups[2]?.path);
    const merged = mergeLibraries({
      base: base?.version,
      library: read(library),
      copy: read(own),
    });
    expect(merged.conflicts.map(({ id }) => id)).toEqual(["a"]);
    expect(merged.items[1]?.title).toBe("From minute 20");
  });

  it("does not take a later state although a version that came by sync left no backup", async () => {
    // The split, then a's title from a third computer, then b here; the copy has only c
    const backups = backUp([[20, [changed("a", 10), b, c]]]);
    const library = [changed("a", 10), changed("b", 20), c];
    const copy = [a, b, changed("c", 15)];
    const base = await choose(backups, library, copy);
    const { items } = mergeLibraries({
      base: base?.version,
      library: read(library),
      copy: read(copy),
    });
    expect(items[0]?.title).toBe("From minute 10");
  });

  it("has none if the copy shares few references with the backup", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `r${i}`);
    const split = names.map((name) => reference(name));
    const library = [changed("r0", 20), ...split.slice(1)];
    const backups = backUp([[20, split]]);
    expect(await choose(backups, library, [])).toBeUndefined();
    expect(await choose(backups, library, [reference("new", 5)])).toBeUndefined();
    // Nor if the library is the small one
    expect(await choose(backups, [reference("new", 5)], split.slice(0, 19))).toBeUndefined();
    expect(await choose(backups, library, split.slice(0, 10))).toBeDefined();
  });

  describe("when the backup of the split is gone", () => {
    it("chooses an older one, not a later one that fits as well", async () => {
      const [p, q, r] = [reference("p"), reference("q"), reference("r")];
      const before = [p, q, r, a, b];
      const pqr = [changed("p", 10), changed("q", 10), changed("r", 10)];
      const later = [...pqr, changed("a", 30), b];
      const backups = backUp([
        [10, before],
        [40, later],
        [41, [...later, c]],
      ]);
      const copy = [...pqr, a, reference("b", 35, { note: "from B" })];

      const base = await choose(
        backups,
        [...pqr, changed("a", 30), changed("b", 41), c],
        copy,
        1000,
        4
      );

      expect(base?.path).toBe(backups[2]?.path);
    });

    it("does not take additions of this computer for removals in the copy", async () => {
      const [p, q] = [reference("p"), reference("q")];
      const pq = [changed("p", 10), changed("q", 10)];
      const backups = backUp([
        [10, [p, q, a]],
        [40, [...pq, a, reference("new", 30)]],
        [41, [...pq, changed("a", 40), reference("new", 30)]],
      ]);
      const library = [...pq, changed("a", 41), reference("new", 30)];
      const base = await choose(backups, library, [...pq, a], 1000, 4);
      expect(base?.path).toBe(backups[2]?.path);
    });

    it("does not take a change that all backups have for one that the copy undid", async () => {
      // The split, with a and b as in the copy, is gone; both sides then removed c
      const backups = backUp([
        [40, [changed("a", 30), b, c]],
        [50, [changed("a", 30), b]],
      ]);
      const library = [changed("a", 30), changed("b", 50)];
      const copy = [reference("a", 60, { note: "from B" }), b];
      const base = await choose(backups, library, copy);
      const { items, conflicts } = mergeLibraries({
        base: base?.version,
        library: read(library),
        copy: read(copy),
      });
      expect(items[0]?.title === "From minute 30" || conflicts.length > 0).toBe(true);
      const isOpen = conflicts.some(({ field }) => field === "note");
      expect(items[0]?.note === "from B" || isOpen).toBe(true);
    });

    it("has none if all are later", async () => {
      const backups = backUp([[40, [changed("a", 30), b]]]);
      const library = [changed("a", 30), changed("b", 40)];
      expect(await choose(backups, library, [a, changed("b", 35)])).toBeUndefined();
    });
  });

  it("has none without backups, and passes over one that cannot be read", async () => {
    expect(await choose([], [a], [b])).toBeUndefined();
    const backups = backUp([
      [10, [a, b]],
      [20, [a, changed("b", 10)]],
    ]);
    writeFileSync(backups[1]?.path ?? "", "damaged");
    const copy = [changed("a", 15), changed("b", 10)];
    const base = await choose(backups, [a, changed("b", 10)], copy);
    expect(base?.path).toBe(backups[0]?.path);
  });

  it("finds a base without uuids, to which each computer gave its own", async () => {
    const plain = (name: string) => ({ id: name, type: "book", title: `Title ${name}` });
    const written = (pc: string, name: string, minute = 0) => ({
      ...reference(name, minute, minute ? { title: `From ${pc}` } : {}),
      custom: { uuid: uuidOf(pc + name), created_at: at(1), timestamp: at(minute || 1) },
    });
    const backups = backUp([
      [10, [plain("a"), plain("b")]],
      [20, [written("A", "a", 10), written("A", "b")]],
    ]);
    const library = [written("A", "a", 10), written("A", "b", 20)];
    const base = await choose(backups, library, [written("B", "a"), written("B", "b", 15)]);
    expect(base?.path).toBe(backups[1]?.path);
    expect(base?.differences).toBe(1);
  });

  it("reads a file that the user chose, compressed or not", async () => {
    const sides = { library: read([a]), copy: read([changed("a", 10)]) };
    const [backup] = backUp([[10, [a]]]);
    const copy = { name: "library-PC.json", hash: "of another content" };
    const plain = join(directory, "plain.json");
    writeFileSync(plain, JSON.stringify([a]));
    for (const path of [backup?.path ?? "", plain]) {
      expect(await readChosenBase(path, sides, copy)).toMatchObject({ path, differences: 1 });
    }
    writeFileSync(plain, "{}");
    await expect(readChosenBase(plain, sides, copy)).rejects.toThrow(/plain\.json/);
  });
});

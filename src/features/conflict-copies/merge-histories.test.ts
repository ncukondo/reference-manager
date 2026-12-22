/**
 * Property test of the merge (ADR-019): two computers change a library at random from a common state.
 * No change of either is lost without being reported, whether the common state is given or must be
 * found among the backups.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library";
import type { CslItem } from "../../core/csl-json/types";
import type { BackupEntry } from "../../utils/backup";
import { differingFields, fieldsOf } from "../merge/fields";
import { type MergeResult, mergeLibraries } from "../merge/index";
import { chooseBase } from "./base";

/** mulberry32: the same numbers in each run */
function createRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]) => list[below(list.length)] as T };
}
type Random = ReturnType<typeof createRandom>;

const START = Date.parse("2026-12-01T00:00:00.000Z");
const FIELDS = ["title", "note", "volume", "custom.rating", "custom.arxiv_id"];

const valuesOf = (item: CslItem, field: "tags" | "files"): string[] =>
  field === "tags"
    ? (item.custom?.tags ?? [])
    : (item.custom?.attachments?.files ?? []).map(({ filename }) => filename);

/** Two computers with one clock; every value is new, so that it tells which change it is from */
class Simulation {
  private count = 0;
  constructor(private readonly random: Random) {}

  now(): number {
    return START + this.count * 1000;
  }

  private fresh(prefix: string): string {
    return `${prefix}${this.count}`;
  }

  /** The library after one random command */
  change(items: CslItem[]): CslItem[] {
    this.count++;
    const { below, pick } = this.random;
    const action = below(10);
    if (action < 1 || items.length === 0) return [...items, this.create()];
    const target = pick(items);
    if (action === 1) return items.filter((item) => item !== target);
    const changed: CslItem = structuredClone(target);
    const custom = { ...changed.custom, timestamp: new Date(this.now()).toISOString() };
    changed.custom = custom;
    if (action < 7) this.changeField(changed);
    else if (action < 9) this.changeTags(changed);
    else this.changeFiles(changed);
    return items.map((item) => (item === target ? changed : item));
  }

  private create(): CslItem {
    const time = new Date(this.now()).toISOString();
    // Few ids, so that both computers give the same
    return {
      id: `id${this.random.below(5)}-${this.count}`.slice(0, 5),
      type: "book",
      title: this.fresh("title"),
      custom: { uuid: uuidOf(this.fresh("uuid")), created_at: time, timestamp: time },
    };
  }

  private changeField(item: CslItem): void {
    const field = this.random.pick(FIELDS);
    const isRemoval = this.random.below(5) === 0;
    const [owner, key] = field.startsWith("custom.")
      ? [item.custom as Record<string, unknown>, field.slice("custom.".length)]
      : [item as Record<string, unknown>, field];
    if (isRemoval) delete owner[key];
    else owner[key] = this.fresh(key);
  }

  private changeTags(item: CslItem): void {
    const tags = item.custom?.tags ?? [];
    const next =
      tags.length > 0 && this.random.below(3) === 0
        ? tags.filter((tag) => tag !== tags[0])
        : [...tags, this.fresh("tag")];
    item.custom = { ...item.custom, tags: next };
  }

  private changeFiles(item: CslItem): void {
    const files = item.custom?.attachments?.files ?? [];
    const next =
      files.length > 0 && this.random.below(3) === 0
        ? files.slice(1)
        : [...files, { filename: this.fresh("file"), role: "supplement" }];
    const directory = `folder-${item.custom?.uuid}`;
    item.custom = { ...item.custom, attachments: { directory, files: next } };
  }
}

/** Ids are unique in a library, as `ref` keeps them */
const hasUniqueIds = (items: CslItem[]) => new Set(items.map(({ id }) => id)).size === items.length;

function simulate(seed: number) {
  const random = createRandom(seed);
  const simulation = new Simulation(random);
  const step = (items: CslItem[]) => {
    const next = simulation.change(items);
    return hasUniqueIds(next) ? next : items;
  };
  let library: CslItem[] = [];
  for (let i = 6 + random.below(24); i > 0; i--) library = step(library);

  /** The states that this computer replaced, with the times */
  const replaced: { items: CslItem[]; time: number }[] = [];
  const write = () => {
    const next = step(library);
    if (next === library) return;
    replaced.push({ items: library, time: simulation.now() });
    library = next;
  };
  for (let i = random.below(6); i > 0; i--) write();
  const split = library;
  let copy = split;
  let copyTime = simulation.now();
  for (let i = 2 + random.below(24); i > 0; i--) {
    if (random.below(2) === 0) {
      write();
    } else {
      copy = step(copy);
      copyTime = simulation.now();
    }
  }
  return { split, library, copy, copyTime, replaced };
}

const byUuid = (items: CslItem[]) => new Map(items.map((item) => [item.custom?.uuid ?? "", item]));

/** One reference: at the split, as a side changed it, in the result, and in the base of the merge */
interface Versions {
  before: CslItem | undefined;
  after: CslItem;
  merged: CslItem;
  base: CslItem | undefined;
}

/** What an older base does not have looks like an addition of the other side, so a removal is not seen */
function findLostFields({ before, after, merged, base }: Versions, conflicts: string[]): string[] {
  const [ofAfter, ofMerged, ofBase] = [fieldsOf(after), fieldsOf(merged), fieldsOf(base)];
  const changed = before ? differingFields(before, after) : [...ofAfter.keys()];
  return changed.filter(
    (field) =>
      FIELDS.includes(field) &&
      ofMerged.get(field) !== ofAfter.get(field) &&
      !conflicts.includes(field) &&
      (ofAfter.has(field) || ofBase.has(field))
  );
}

function findLostElements({ before, after, merged, base }: Versions): string[] {
  return (["tags", "files"] as const).filter((list) => {
    const [was, is, will] = [before, after, merged].map((item) =>
      item ? valuesOf(item, list) : []
    ) as [string[], string[], string[]];
    const known = valuesOf(base ?? after, list);
    const isAdditionLost = is.some((value) => !was.includes(value) && !will.includes(value));
    const isRemovalLost = was.some(
      (value) => !is.includes(value) && will.includes(value) && known.includes(value)
    );
    return isAdditionLost || isRemovalLost;
  });
}

/**
 * The changes of one side since the split that are neither in the result nor reported.
 * @param base - The common ancestor that the merge used
 */
function findLostChanges(
  changed: CslItem[],
  split: CslItem[],
  base: CslItem[],
  result: MergeResult
): string[] {
  const [before, after] = [byUuid(split), byUuid(changed)];
  const [merged, ofBase] = [byUuid(result.items), byUuid(base)];
  const reported = new Set(
    [...result.kept, ...result.onlyInLibrary, ...result.added].map(({ uuid }) => uuid)
  );
  const lost = [...before.keys()].filter(
    (uuid) => !after.has(uuid) && merged.has(uuid) && !reported.has(uuid)
  );
  for (const [uuid, item] of after) {
    const old = before.get(uuid);
    if (old && differingFields(old, item).length === 0) continue;
    const now = merged.get(uuid);
    if (!now) {
      lost.push(uuid);
      continue;
    }
    const versions = { before: old, after: item, merged: now, base: ofBase.get(uuid) };
    const conflicts = result.conflicts.flatMap((c) => (c.uuid === uuid ? [c.field] : []));
    const details = [...findLostFields(versions, conflicts), ...findLostElements(versions)];
    lost.push(...details.map((detail) => `${uuid} ${detail}`));
  }
  return lost;
}

/** The fields of references on both sides that are not what the preferred side's changes over the other's give */
function findWrongFields(
  { split, preferred, other }: Record<"split" | "preferred" | "other", CslItem[]>,
  result: MergeResult
): string[] {
  const [before, ofOther, merged] = [byUuid(split), byUuid(other), byUuid(result.items)];
  return [...byUuid(preferred)].flatMap(([uuid, item]) => {
    const [old, theirs] = [before.get(uuid), ofOther.get(uuid)];
    if (!old || !theirs) return [];
    const changed = differingFields(old, item);
    return FIELDS.filter((field) => {
      const expected = fieldsOf(changed.includes(field) ? item : theirs).get(field);
      return fieldsOf(merged.get(uuid)).get(field) !== expected;
    }).map((field) => `${uuid} ${field}`);
  });
}

/** A run takes long on a slow computer; checked once with 4,000 seeds */
const TIMEOUT_MS = 60_000;
const SEEDS = Array.from({ length: 150 }, (_, i) => i + 1);

describe("a merge of random histories", { timeout: TIMEOUT_MS }, () => {
  it("loses no change of either side without reporting it", () => {
    let conflicts = 0;
    for (const seed of SEEDS) {
      const { split, library, copy } = simulate(seed);
      const result = mergeLibraries({
        base: { items: split },
        library: { items: library },
        copy: { items: copy },
      });
      expect(findLostChanges(library, split, split, result), `seed ${seed}`).toEqual([]);
      expect(findLostChanges(copy, split, split, result), `seed ${seed}`).toEqual([]);
      expect(result.items.length).toBe(byUuid(result.items).size);
      expect(hasUniqueIds(result.items)).toBe(true);
      conflicts += result.conflicts.length;
    }
    // Otherwise the histories test nothing
    expect(conflicts).toBeGreaterThan(20);
  });

  it.each(["library", "copy"] as const)(
    "with every conflict decided for the %s, applies its changes over the other side's",
    (preferred) => {
      for (const seed of SEEDS) {
        const { split, library, copy } = simulate(seed);
        const result = mergeLibraries(
          { base: { items: split }, library: { items: library }, copy: { items: copy } },
          { decide: () => preferred }
        );
        const sides = preferred === "copy" ? [copy, library] : [library, copy];
        const [first = [], second = []] = sides;
        const wrong = findWrongFields({ split, preferred: first, other: second }, result);
        expect(wrong, `seed ${seed}`).toEqual([]);
      }
    }
  );

  it("is the same from both sides, except for ids and order", () => {
    for (const seed of SEEDS) {
      const { split, library, copy } = simulate(seed);
      const base = { items: split };
      const ours = mergeLibraries({ base, library: { items: library }, copy: { items: copy } });
      const theirs = mergeLibraries({ base, library: { items: copy }, copy: { items: library } });
      expect([...byUuid(ours.items).keys()].sort()).toEqual(
        [...byUuid(theirs.items).keys()].sort()
      );
      expect(ours.conflicts.length).toBe(theirs.conflicts.length);
    }
  });

  describe("with the base chosen among the backups", () => {
    const FEWER_SEEDS = SEEDS.slice(0, 80);
    let directory: string;
    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), "merge-histories-"));
    });
    afterAll(() => {
      rmSync(directory, { recursive: true, force: true });
    });

    /** @param isGone - The backup of the split is not there any more */
    async function mergeFromBackups(seed: number, isGone: boolean) {
      const { split, library, copy, copyTime, replaced } = simulate(seed);
      const kept = isGone ? replaced.filter(({ items }) => items !== split) : replaced;
      const backups: BackupEntry[] = kept
        .map(({ items, time }, i) => {
          const path = join(directory, `${seed}-${isGone}-${i}.json`);
          writeFileSync(path, JSON.stringify(items));
          return { path, time, hash: "" };
        })
        .reverse();
      const sides = { library: { items: library }, copy: { items: copy } };
      // As if there had been more
      const maxGenerations = isGone ? 1 : 50;
      const base = await chooseBase({ ...sides, backups, copyTime, maxGenerations });
      const result = mergeLibraries({ base: base?.version, ...sides });
      const items = base?.version.items ?? [];
      const lost = [
        ...findLostChanges(library, split, items, result),
        ...findLostChanges(copy, split, items, result),
      ];
      const chosen = kept.findIndex((_, i) => backups[kept.length - 1 - i]?.path === base?.path);
      const position = replaced.findIndex(({ items }) => items === split);
      return { lost, chosen, position };
    }

    it("loses nothing", async () => {
      let exact = 0;
      for (const seed of FEWER_SEEDS) {
        const { lost, chosen, position } = await mergeFromBackups(seed, false);
        expect(lost, `seed ${seed}`).toEqual([]);
        // -1: this computer has not changed the library since the split
        if (position !== -1 && chosen === position) exact++;
      }
      // Others can serve as well, such as a later one if the reference changed since is gone on both sides
      expect(exact).toBeGreaterThan(FEWER_SEEDS.length * 0.15);
    });

    it("loses nothing if the backup of the split is gone", async () => {
      const lost: string[] = [];
      for (const seed of FEWER_SEEDS) {
        for (const change of (await mergeFromBackups(seed, true)).lost)
          lost.push(`${seed}: ${change}`);
      }
      expect(lost).toEqual([]);
    });
  });
});

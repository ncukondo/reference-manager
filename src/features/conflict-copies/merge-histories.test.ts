/**
 * Property test of the merge (ADR-019): two computers change a library at random from a common state.
 * No value, tag, attachment or reference of either is lost without being reported, whether the common
 * state is given or must be found among the backups.
 *
 * Not covered, if the common ancestor that was found is older than the split: something that a side
 * removed can be back without a word (`isBack`), and a field to which a side gave the value of that
 * ancestor again looks unchanged (`isUndone`). Both are counted, but no failure. Nor is it one if the other
 * side had made the same change itself and then replaced it (`isKnown`). The plan names all of these: every
 * value of either side that is not in the result (`unshown`).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library";
import {
  FIELDS,
  type HistoryOptions,
  byUuid,
  createRandom,
  findLostChanges,
  findUnshown,
  hasUniqueIds,
  simulateHistory,
  wasReplacedKnowingly,
} from "../../../test-fixtures/merge-histories";
import type { CslItem } from "../../core/csl-json/types";
import { computeHash } from "../../utils/hash";
import { isEqual } from "../../utils/object";
import { differingFields, fieldsOf } from "../merge/fields";
import { type MergeDecision, type MergeResult, mergeLibraries } from "../merge/index";
import { chooseBase } from "./base";
import { withoutUndoneMerges } from "./merge-records";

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
      // Then a side may have undone the change of the other one, so its value is taken as a whole
      const isUncertain = result.conflicts.some(
        (conflict) => conflict.uuid === uuid && conflict.field === field && conflict.isUncertain
      );
      const isPreferred = isUncertain || changed.includes(field);
      const expected = fieldsOf(isPreferred ? item : theirs).get(field);
      return fieldsOf(merged.get(uuid)).get(field) !== expected;
    }).map((field) => `${uuid} ${field}`);
  });
}

/** A run takes long on a slow computer */
const TIMEOUT_MS = 60_000;
/** `MERGE_HISTORIES=1000`: that many histories for each test, and a line of counts for each condition */
const HISTORIES = Number(process.env.MERGE_HISTORIES ?? 0);
const SEEDS = Array.from({ length: HISTORIES || 100 }, (_, i) => i + 1);
/** Fewer where the base is looked for among many files: with all conditions that takes longest */
const SEEDS_WITH_BACKUPS = HISTORIES ? SEEDS : SEEDS.slice(0, 12);

/** Histories for which something is so, and the numbers of conflicts and of changes that are noted */
function sumUp(outcomes: Record<string, boolean | number | unknown[]>[]): Record<string, number> {
  const keys = Object.keys(outcomes[0] ?? {});
  const toNumber = (value: unknown) =>
    Array.isArray(value) ? Number(value.length > 0) : Number(value);
  return Object.fromEntries(
    keys.map((key) => [key, outcomes.reduce((sum, outcome) => sum + toNumber(outcome[key]), 0)])
  );
}

describe("a merge of random histories", { timeout: TIMEOUT_MS + HISTORIES * 200 }, () => {
  it("loses no change of either side without reporting it, if the split is known", () => {
    let conflicts = 0;
    for (const seed of SEEDS) {
      const { split, library, copy } = simulateHistory(seed);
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
    expect(conflicts).toBeGreaterThan(10);
  });

  it.each(["library", "copy"] as const)(
    "with every conflict decided for the %s, applies its changes over the other side's",
    (preferred) => {
      for (const seed of SEEDS) {
        const { split, library, copy } = simulateHistory(seed);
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

  it("with random decisions, takes what was decided, and names all that is dropped", () => {
    let left = 0;
    for (const seed of SEEDS) {
      const { split, library, copy } = simulateHistory(seed, { checks: seed % 2 === 0 });
      const { pick } = createRandom(seed);
      // With an ancestor, and without one: then there are more conflicts for each reference
      for (const base of [{ items: split }, undefined]) {
        const decisions = new Map<string, MergeDecision>();
        const result = mergeLibraries(
          { base, library: { items: library }, copy: { items: copy } },
          {
            decide: ({ uuid, field }) => {
              const decision = pick(["library", "copy", "copy", "leave"] as const);
              decisions.set(`${uuid} ${field}`, decision);
              return decision;
            },
          }
        );
        const isLeft = (uuid: string) => decisionsOf(uuid).includes("leave");
        const decisionsOf = (uuid: string) =>
          [...decisions].flatMap(([key, decision]) => (key.startsWith(uuid) ? [decision] : []));
        const sides = { library: byUuid(library), copy: byUuid(copy) };
        const merged = byUuid(result.items);
        const wrong = result.conflicts.filter(({ uuid, field, resolution }) => {
          const decision = isLeft(uuid) ? "library" : decisions.get(`${uuid} ${field}`);
          const taken = fieldsOf(merged.get(uuid)).get(field);
          const wanted = fieldsOf(sides[resolution ?? "library"].get(uuid)).get(field);
          return resolution !== decision || !isEqual(taken, wanted);
        });
        expect(wrong, `seed ${seed}`).toEqual([]);
        for (const { uuid } of result.leftReferences) {
          expect(merged.get(uuid), `seed ${seed}`).toEqual(sides.library.get(uuid));
        }
        expect(result.leftReferences.map(({ uuid }) => uuid).sort()).toEqual(
          [...new Set(result.conflicts.map(({ uuid }) => uuid).filter(isLeft))].sort()
        );
        expect(findUnshown({ library, copy }, result), `seed ${seed}`).toEqual([]);
        left += result.leftReferences.length;
      }
    }
    expect(left).toBeGreaterThan(10);
  });

  it("is the same from both sides, except for ids and order", () => {
    for (const seed of SEEDS) {
      const { split, library, copy } = simulateHistory(seed);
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
    const HOURS = 60 * 60 * 1000;
    const all: [string, HistoryOptions][] = [
      ["all there", {}],
      ["all there, the other clock 2 h ahead", { clockAheadMs: 2 * HOURS }],
      ["all there, the other clock 2 h behind", { clockAheadMs: -2 * HOURS }],
      ["all there, both often make the same change", { sameChanges: true }],
      ["all there, many changes undone", { undoes: true }],
      ["all there, both often run ref check", { checks: true }],
      ["none from before the split", { backups: "since-split" }],
    ];
    const missing: [string, HistoryOptions][] = [
      ["thinned to 10", { backups: "thinned" }],
      ["30% missing", { backups: "some-missing" }],
      ["that of the split missing", { backups: "split-missing" }],
    ];
    const ofBothSides = (conditions: [string, HistoryOptions][]) =>
      conditions.flatMap(([name, options]) =>
        (["other", "own"] as const).map(
          (copy) => [name, copy, { ...options, copy }] as [string, string, HistoryOptions]
        )
      );
    let directory: string;
    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), "merge-histories-"));
    });
    afterAll(() => {
      rmSync(directory, { recursive: true, force: true });
    });

    async function mergeFromBackups(seed: number, options: HistoryOptions) {
      const history = simulateHistory(seed, options);
      const { split, library, copy, copyTime, maxGenerations } = history;
      const backups = history.backups.map(({ items, ...backup }) => {
        const path = join(
          directory,
          `${JSON.stringify(options).replace(/\W/g, "")}-${backup.path}`
        );
        writeFileSync(path, JSON.stringify(items));
        return { ...backup, path };
      });
      const sides = { library: { items: library }, copy: { items: copy } };
      const base = await chooseBase({ ...sides, backups, copyTime, maxGenerations });
      const otherStates = base?.otherStates;
      const result = mergeLibraries(
        { base: base?.version, ...sides },
        otherStates ? { otherStates } : {}
      );
      const items = base?.version.items ?? [];
      const lost = (["library", "copy"] as const).flatMap((side) => {
        const [changed, other] = [history[side], side === "copy" ? "library" : "copy"] as const;
        return findLostChanges(changed, split, items, result).map((change) => ({
          ...change,
          isKnown: wasReplacedKnowingly(change, changed, history.states[other]),
        }));
      });
      const chosen = backups.findIndex(({ path }) => path === base?.path);
      return {
        lost: lost.filter(({ isKnown, isBack, isUndone }) => !isKnown && !isBack && !isUndone),
        back: lost.some(({ isBack }) => isBack),
        undone: lost.some(({ isUndone, isKnown }) => isUndone && !isKnown),
        replaced: lost.some(({ isKnown }) => isKnown),
        conflicts: result.conflicts.length,
        withSplit: mergeLibraries({ base: { items: split }, ...sides }).conflicts.length,
        kept: result.kept.length,
        unshown: findUnshown({ library, copy }, result),
        isTwoWay: !base,
        isSplit: history.backups[chosen]?.items === split,
      };
    }

    /**
     * @param undone - What the library was between the merge and its undoing, newest first
     * @param isChanged - Another reference is added after the undoing
     */
    async function mergeAfterRestore(
      seed: number,
      options: HistoryOptions,
      undone: "copy" | "copy and more",
      isChanged: boolean
    ) {
      const history = simulateHistory(seed, options);
      const { library, copy, copyTime, maxGenerations } = history;
      const stamp = new Date(history.copyTime + 1000).toISOString();
      const added = {
        id: "added-later",
        type: "book",
        custom: { uuid: uuidOf("added-later"), created_at: stamp, timestamp: stamp },
      } as CslItem;
      const hashOf = (items: CslItem[]) => computeHash(JSON.stringify(items));
      const latest = Math.max(copyTime, history.backups[0]?.time ?? 0) + HOURS;
      const toBackup = (items: CslItem[], i: number) => {
        const path = join(directory, `restore-${seed}-${options.copy}-${hashOf(items)}`);
        writeFileSync(path, JSON.stringify(items));
        return { items, time: latest + i * 1000, hash: hashOf(items).slice(0, 12), path };
      };
      const before = history.backups.map((backup) => ({
        ...toBackup(backup.items, 0),
        time: backup.time,
      }));
      const current = isChanged ? [...library, added] : library;
      const others = undone === "copy" ? [copy] : [[...copy, added], copy];
      const detour = [...others, library].reverse().map(toBackup).reverse();
      const asFirst = isChanged ? [toBackup(library, 9)] : [];

      const undoneMerge = {
        copy: hashOf(copy),
        library: hashOf(library),
        result: "",
        since: before[0]?.time ?? 0,
        undone: latest + 5000,
      };

      const merge = async (
        backups: (typeof before)[number][],
        time: number,
        records = [undoneMerge]
      ) => {
        const sides = { library: { items: current }, copy: { items: copy } };
        const usable = withoutUndoneMerges(backups, records, hashOf(copy), hashOf(current));
        const base = await chooseBase({
          ...sides,
          backups: usable,
          copyTime: time,
          maxGenerations: maxGenerations - (backups.length - usable.length),
        });
        const otherStates = base?.otherStates;
        return mergeLibraries(
          { base: base?.version, ...sides },
          otherStates ? { otherStates } : {}
        );
      };
      // The copy is written again when it is put back
      const first = await merge([...asFirst, ...before], copyTime, []);
      return {
        first,
        again: await merge([...asFirst, ...detour, ...before], copyTime),
        putBack: await merge([...asFirst, ...detour, ...before], latest + 10_000),
      };
    }

    it.each(
      ofBothSides([
        ["all there", {}],
        ["30% missing", { backups: "some-missing" }],
      ]).flatMap(([name, copy, options]) =>
        (["copy", "copy and more"] as const).flatMap((undone) =>
          [false, true].map((isChanged) => ({ name, copy, options, undone, isChanged }))
        )
      )
    )(
      "is the same after it was undone: backups $name, copy: $copy, undone: $undone, changed after: $isChanged",
      async ({ options, undone, isChanged }) => {
        for (const seed of SEEDS_WITH_BACKUPS) {
          const { first, again, putBack } = await mergeAfterRestore(
            seed,
            options,
            undone,
            isChanged
          );
          expect(again, `seed ${seed}`).toEqual(first);
          expect(putBack, `seed ${seed}`).toEqual(first);
        }
      }
    );

    async function mergeAll(options: HistoryOptions) {
      const outcomes: Awaited<ReturnType<typeof mergeFromBackups>>[] = [];
      for (const seed of SEEDS_WITH_BACKUPS) {
        outcomes.push(await mergeFromBackups(seed, options));
      }
      if (HISTORIES) console.log("HISTORIES", JSON.stringify({ options, ...sumUp(outcomes) }));
      return outcomes.flatMap(({ lost, unshown }, i) =>
        lost.length + unshown.length > 0
          ? [`seed ${i + 1}: ${JSON.stringify({ lost, unshown })}`]
          : []
      );
    }

    it.each(ofBothSides([...all, ...missing]))(
      "loses no change, though a removal or an undone change may come back: backups %s, copy: %s",
      async (_name, _copy, options) => {
        expect(await mergeAll(options)).toEqual([]);
      }
    );
  });
});

/**
 * Property test of the merge (ADR-019) over several conflicts: two or three computers change a library in
 * a synced folder, conflict copies come up, are merged on one or several of them, and the next conflict
 * comes from what is there then. All writes leave a backup; versions that arrive by sync leave none.
 *
 * Counted, but no failure: what a merge brings back although it was removed (`returned`), a field that one
 * side removed and the other changed (`decided`), and a value chosen in an earlier conflict that gives way to
 * another one (`undecided-again`).
 *
 * Whatever a merge does, the plan names every value of either side that is not in the result (`unshown`).
 *
 * A merge can still take the wrong value where a side set one back; it is in the plan then. See "What is not
 * promised" in `spec/features/conflict-copies.md`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type MergeCopy,
  type SyncHistoryOptions,
  simulateSync,
} from "../../../test-fixtures/sync-histories";
import type { CslItem } from "../../core/csl-json/types";
import { mergeLibraries } from "../merge/index";
import { chooseBase } from "./base";

/** `MERGE_HISTORIES=1000`: that many histories for each condition, and a line of counts */
const HISTORIES = Number(process.env.MERGE_HISTORIES ?? 0);
/** By default few with 100 references, which take longest */
const seedsFor = ({ references }: SyncHistoryOptions) =>
  Array.from({ length: HISTORIES || (references > 20 ? 4 : 15) }, (_, i) => i + 1);

const CONDITIONS: [string, SyncHistoryOptions][] = [
  ["2 computers, 1 conflict, 100 references", { computers: 2, conflicts: 1, references: 100 }],
  ["2 computers, 1 conflict, 8 references", { computers: 2, conflicts: 1, references: 8 }],
  ["2 computers, 3 conflicts, 100 references", { computers: 2, conflicts: 3, references: 100 }],
  ["2 computers, 3 conflicts, 8 references", { computers: 2, conflicts: 3, references: 8 }],
  ["3 computers, 3 conflicts, 100 references", { computers: 3, conflicts: 3, references: 100 }],
  ["3 computers, 3 conflicts, 8 references", { computers: 3, conflicts: 3, references: 8 }],
  [
    "3 computers, 3 conflicts, several copies in a run, 100 references",
    { computers: 3, conflicts: 3, references: 100, severalCopies: true },
  ],
  [
    "3 computers, 3 conflicts, several copies in a run, 8 references",
    { computers: 3, conflicts: 3, references: 8, severalCopies: true },
  ],
  [
    "2 computers, 3 conflicts, merges undone and made again, 8 references",
    { computers: 2, conflicts: 3, references: 8, restores: true },
  ],
  [
    "3 computers, 3 conflicts, several copies in a run, merges undone and made again, 8 references",
    { computers: 3, conflicts: 3, references: 8, severalCopies: true, restores: true },
  ],
];

describe("merges in a synced folder", { timeout: 60_000 + HISTORIES * 1000 }, () => {
  let directory: string;
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "sync-histories-"));
  });
  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** Backups are written once: the same states are looked at by several merges */
  function createMerge(prefix: string): MergeCopy {
    const paths = new Map<CslItem[], string>();
    const pathOf = (items: CslItem[]) => {
      const path = paths.get(items) ?? join(directory, `${prefix}-${paths.size}`);
      if (!paths.has(items)) writeFileSync(path, JSON.stringify(items));
      paths.set(items, path);
      return path;
    };
    return async ({ library, copy }, { backups, ...history }, options) => {
      const sides = { library: { items: library }, copy: { items: copy } };
      const base = await chooseBase({
        ...sides,
        ...history,
        backups: backups.map(({ items, time, hash }) => ({ path: pathOf(items), time, hash })),
      });
      return mergeLibraries(
        { base: base?.version, ...sides },
        { ...options, ...(base?.otherStates && { otherStates: base.otherStates }) }
      );
    };
  }

  it.each(CONDITIONS)("lose nothing without a word: %s", async (name, options) => {
    const counts: Record<string, number> &
      Record<"merges" | "drops" | "unshown" | "conflicts" | "kept", number> = {
      merges: 0,
      drops: 0,
      unshown: 0,
      conflicts: 0,
      kept: 0,
    };
    const lost: string[] = [];
    for (const seed of seedsFor(options)) {
      const merges = await simulateSync(
        seed,
        options,
        createMerge(`${CONDITIONS.findIndex(([other]) => other === name)}-${seed}`)
      );
      merges.forEach(({ outcomes, unshown, drops, conflicts, kept }, i) => {
        counts.merges++;
        for (const type of new Set(outcomes.map((outcome) => outcome.type))) {
          counts[type] = (counts[type] ?? 0) + 1;
        }
        expect(unshown, `seed ${seed}, merge ${i}`).toEqual([]);
        counts.drops += Number(drops);
        counts.unshown += Number(unshown.length > 0);
        counts.conflicts += conflicts;
        counts.kept += kept;
        const ofMerge = outcomes.filter(({ type }) => type === "lost");
        if (ofMerge.length > 0) lost.push(`seed ${seed}, merge ${i}: ${JSON.stringify(ofMerge)}`);
      });
    }
    if (HISTORIES) console.log("HISTORIES", JSON.stringify({ name, ...counts }));
    expect(counts.merges).toBeGreaterThan(0);
    expect(lost).toEqual([]);
  });
});

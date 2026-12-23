import { describe, expect, it } from "vitest";
import { createRandom } from "../../../test-fixtures/merge-histories";
import { type BackupEntry, selectBackupsToDelete } from "../../utils/backup";
import { MAX_GIVEN_UP, findCurrentLine } from "./current-line";

/** Backups of these states, oldest first, one a minute */
const backupsOf = (...hashes: string[]): BackupEntry[] =>
  hashes.map((hash, i) => ({ hash, time: (i + 1) * 60_000, path: `${i}-${hash}` })).reverse();
const find = (hashes: string[], library: string, remembered?: Map<string, number>) => {
  const line = findCurrentLine(backupsOf(...hashes), library, remembered);
  return [
    line.backups.map(({ path }) => path).reverse(),
    [...line.givenUp.keys()],
    line.isRestored,
  ];
};

describe("findCurrentLine", () => {
  it("has all backups of a library that was never taken back", () => {
    expect(find(["a", "b", "c"], "d")).toEqual([["0-a", "1-b", "2-c"], [], false]);
  });

  it("leaves out what came after a backup that was restored, now or before", () => {
    expect(find(["a", "b", "c"], "a")).toEqual([[], ["c", "b"], true]);
    expect(find(["o", "a", "b", "c", "a", "d"], "e")).toEqual([
      ["0-o", "4-a", "5-d"],
      ["c", "b"],
      false,
    ]);
  });

  it("counts a state again that the library was taken forward to, and not what came between", () => {
    expect(find(["a", "b", "a", "c"], "b")).toEqual([["0-a"], ["c"], true]);
    expect(find(["a", "b", "a", "c", "b", "d"], "e")).toEqual([
      ["0-a", "4-b", "5-d"],
      ["c"],
      false,
    ]);
  });

  describe("with states that were given up before", () => {
    const remembered = new Map([["b", 2 * 60_000]]);

    it("leaves them out also if the backups do not show it any more", () => {
      expect(find(["x", "b", "c"], "d", remembered)).toEqual([["0-x", "2-c"], ["b"], false]);
    });

    it("forgets one that the library has again, or has had since", () => {
      expect(find(["x", "b", "c"], "b", remembered)[1]).toEqual(["c"]);
      expect(find(["x", "b", "c", "b"], "d", remembered)).toEqual([["0-x", "3-b"], ["c"], false]);
    });

    it("keeps the latest of too many", () => {
      const many = new Map(Array.from({ length: MAX_GIVEN_UP + 5 }, (_, i) => [`h${i}`, i]));
      const { givenUp } = findCurrentLine([], "d", many);
      expect(givenUp.size).toBe(MAX_GIVEN_UP);
      expect([...givenUp.keys()].at(-1)).toBe("h5");
    });
  });

  it("never has a state that was given up, whatever thinning deletes later", () => {
    let hidden = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const { below } = createRandom(seed);
      let [now, backups, remembered] = [
        1e12,
        [] as BackupEntry[],
        new Map() as ReadonlyMap<string, number>,
      ];
      const write = (replaced: string) => {
        now += (1 + below(below(4) === 0 ? 600 : 15)) * 60_000;
        backups.unshift({ hash: replaced, time: now, path: `${now}` });
        const old = selectBackupsToDelete(backups, { maxGenerations: 50, maxAgeDays: 90 }, now);
        backups = backups.filter((backup) => !old.includes(backup));
      };
      const has = (library: string, known?: typeof remembered) =>
        findCurrentLine(backups, library, known).backups.some(({ hash }) => hash === "given-up");
      for (let i = 0; i < 20; i++) write(`before-${i}`);
      for (const state of ["split", "given-up"]) write(state);
      // Restored, and noticed by the next command
      remembered = findCurrentLine(backups, "split").givenUp;
      write("split");
      let isHidden = false;
      for (let i = 0; i < 100; i++) {
        write(`after-${i}`);
        remembered = findCurrentLine(backups, "now", remembered).givenUp;
        expect(has("now", remembered), `seed ${seed}, write ${i}`).toBe(false);
        isHidden ||= has("now");
      }
      hidden += Number(isHidden);
    }
    // Otherwise this tests nothing
    expect(hidden).toBeGreaterThan(50);
  });
});

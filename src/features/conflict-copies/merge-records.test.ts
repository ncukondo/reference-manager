import { describe, expect, it } from "vitest";
import type { BackupEntry } from "../../utils/backup";
import {
  MAX_MERGE_RECORDS,
  type MergeRecord,
  addMergeRecord,
  findOrigin,
  isBeforeMerge,
  isMergeRecorded,
  parseMergeRecords,
  undoMergeRecords,
  withoutUndoneMerges,
} from "./merge-records";

/** Newest first, given oldest first as `<content>@<time>` */
const backups = (...states: string[]): BackupEntry[] =>
  states
    .map((state) => {
      const [hash = "", time] = state.split("@");
      return { path: state, hash, time: Number(time) };
    })
    .reverse();

describe("the records of merges", () => {
  const record: MergeRecord = {
    copy: "copy",
    library: "origin",
    since: 10,
    result: "merged",
    undone: 30,
  };
  const left = (states: string[], library?: string, records = [record], copy = "copy") =>
    withoutUndoneMerges(backups(...states), records, copy, library)
      .map(({ path }) => path)
      .reverse();

  it("leave out the states from the merge until it was undone, for that copy only", () => {
    const states = ["old@5", "last@10", "merged@20", "more@30", "new@31"];
    expect(left(states)).toEqual(["old@5", "last@10", "new@31"]);
    expect(left(states, undefined, [record], "other")).toEqual(states);
    const { undone: _undone, ...open } = record;
    expect(left(states, undefined, [open])).toEqual(states);
  });

  it("count the state before the merge as an earlier one once the library has changed again, once", () => {
    const states = ["old@5", "origin@20", "merged@21", "origin@29"];
    expect(left(states, "origin")).toEqual(["old@5"]);
    expect(left(states, "changed")).toEqual(["old@5", "origin@29"]);
    expect(left([...states, "merged@40"], "origin")).toEqual(["old@5"]);
    expect(left(["origin@10", "merged@20"], "origin")).toEqual(["origin@10"]);
  });

  it("start at the latest backup, but not at one made while the clock was wrong", () => {
    const wrong = 10_000_000;
    expect(findOrigin("origin", backups("a@5", `b@${wrong}`), 20)).toEqual({
      library: "origin",
      since: 5,
    });
    expect(findOrigin(null, [], 20)).toEqual({ library: "", since: 0 });
    const { undone: _undone, ...open } = record;
    expect(undoMergeRecords([open], "copy", backups("a@25", `b@${wrong}`), 20)).toEqual([
      { ...record, undone: 25 },
    ]);
  });

  it("can be undone again, for what the library was until then", () => {
    expect(undoMergeRecords([record], "copy", [], 50)).toEqual([{ ...record, undone: 50 }]);
    expect(undoMergeRecords([record], "other", [], 50)).toEqual([record]);
  });

  it("tell if the library is as before a merge that changed it, by the hash alone", () => {
    expect(isBeforeMerge([record], "copy", "origin")).toBe(true);
    expect(isBeforeMerge([record], "copy", "merged")).toBe(false);
    expect(isBeforeMerge([record], "other", "origin")).toBe(false);
    expect(isBeforeMerge([{ ...record, result: "origin" }], "copy", "origin")).toBe(false);
  });

  it("are limited, and damaged ones are left out", () => {
    let records: MergeRecord[] = [];
    for (let i = 0; i <= MAX_MERGE_RECORDS; i++) {
      records = addMergeRecord(records, { copy: `copy ${i}`, library: "l", since: i, result: "r" });
    }
    expect(records).toHaveLength(MAX_MERGE_RECORDS);
    expect(isMergeRecorded(records, `copy ${MAX_MERGE_RECORDS}`)).toBe(true);
    expect(isMergeRecorded(records, "copy 0")).toBe(false);
    expect(parseMergeRecords([record, null, {}, { ...record, undone: "x" }])).toEqual([record]);
    expect(parseMergeRecords("x")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { detectDuplicate } from "./detector.js";
import { DuplicateIndex } from "./duplicate-index.js";

/** Always the same numbers, so that a failure can be repeated */
function createRandom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state * 48271) % 2147483647;
    return state % limit;
  };
}

/** Few different values, so that there are many matches of every kind */
function createItems(count: number, seed: number): CslItem[] {
  const random = createRandom(seed);
  const pick = <T>(...values: T[]) => values[random(values.length)] as T;
  return Array.from({ length: count }, (_, i) => {
    const n = random(12);
    const optional = <T extends object>(fields: T) => (random(4) === 0 ? fields : {});
    return {
      id: `ref-${seed}-${i}`,
      type: pick("article-journal", "book", "chapter", "webpage"),
      ...optional({
        DOI: pick(
          `10.1/${n}`,
          `https://doi.org/10.1/${n}`,
          `doi:10.1/${n}`,
          `10.1/a${n}`,
          `10.1/A${n}`,
          "doi:",
          ""
        ),
      }),
      ...optional({ PMID: String(n) }),
      ...optional({ ISBN: pick(`978-0-00-00000${n}-x`, `9780000000${n}X`, "-") }),
      ...(random(2) && {
        title: pick(`Title ${n % 3}`, `TITLE  ${n % 3}!`, "", "…"),
        author: pick([{ family: "Smith", given: "John" }], [{ literal: "Smith J" }], []),
        issued: { "date-parts": pick([[2020]], [[2020, 1]], [[]]) },
      }),
      custom: {
        uuid: pick(`uuid-${random(count)}`, ""),
        created_at: "",
        timestamp: "",
        ...optional({ arxiv_id: pick(`2301.0000${n}`, `2301.0000${n}v2`) }),
        ...optional({ eric_id: `EJ${n}` }),
        ...optional({ scopus_id: `2-s2.0-${n}` }),
      },
    } as CslItem;
  });
}

describe("DuplicateIndex", () => {
  it.each([1, 2, 3])("should find the same first match as a search through all (%i)", (seed) => {
    const existing = createItems(400, seed);
    const index = new DuplicateIndex(existing);
    const found: Record<string, number> = {};
    for (const item of createItems(1000, seed + 100)) {
      const expected = detectDuplicate(item, existing).matches[0];
      expect(index.findFirst(item)).toEqual(expected);
      const type = expected?.type ?? "none";
      found[type] = (found[type] ?? 0) + 1;
    }
    // Every rule was used
    expect(Object.keys(found).sort()).toEqual(
      [
        "arxiv",
        "doi",
        "eric",
        "isbn",
        "isbn-title",
        "none",
        "pmid",
        "scopus",
        "title-author-year",
      ].sort()
    );
  });

  it("should find an item that was added to it, after those it was made with", () => {
    const existing = { id: "old", type: "book", title: "Old", DOI: "10.1/a" } as CslItem;
    const added = { id: "new", type: "book", title: "New", DOI: "10.1/b", PMID: "1" } as CslItem;
    const index = new DuplicateIndex([existing]);
    expect(index.findFirst({ id: "x", type: "book", DOI: "10.1/b" })).toBeUndefined();

    index.add(added);

    expect(index.findFirst({ id: "x", type: "book", DOI: "10.1/b" })?.existing.id).toBe("new");
    // As if it were the last item of the list
    expect(index.findFirst({ id: "x", type: "book", DOI: "10.1/a", PMID: "1" })?.existing.id).toBe(
      "old"
    );
  });
});

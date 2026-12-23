import { describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { findDuplicates, markGroupDuplicates } from "./duplicates.js";

function item(id: string, overrides: Partial<CslItem> = {}): CslItem {
  const { custom, ...rest } = overrides;
  return {
    id,
    type: "article-journal",
    title: id,
    custom: { uuid: uuidOf(id), created_at: "2026-01-01T00:00:00.000Z", ...custom },
    ...rest,
  };
}

describe("findDuplicates", () => {
  const libraryWith = (items: CslItem[]) => new InMemoryLibrary(items);

  it("reports groups and how many references were examined", async () => {
    const result = await findDuplicates(
      libraryWith([item("A", { DOI: "10.1/x" }), item("B", { DOI: "10.1/x" }), item("C")])
    );

    expect(result.scanned).toBe(3);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.items.map((i) => i.id).sort()).toEqual(["A", "B"]);
  });

  it("reports nothing for a clean library", async () => {
    const result = await findDuplicates(libraryWith([item("A", { DOI: "10.1/x" }), item("B")]));

    expect(result.groups).toEqual([]);
    expect(result.scanned).toBe(2);
  });

  it("passes the key selection through", async () => {
    const library = libraryWith([
      item("A", { DOI: "10.1/x", PMID: "5" }),
      item("B", { PMID: "5" }),
    ]);

    expect((await findDuplicates(library, { by: ["doi"] })).groups).toEqual([]);
    expect((await findDuplicates(library, { by: ["pmid"] })).groups).toHaveLength(1);
  });
});

describe("markGroupDuplicates", () => {
  let library: InMemoryLibrary;

  function useLibrary(items: CslItem[]): void {
    library = new InMemoryLibrary(items);
  }

  /** The reference with this position, as it is now. */
  const at = (index: number) => library.items[index] as CslItem;

  it("points every other member at the keeper", async () => {
    const keeper = item("Keep");
    useLibrary([keeper, item("Old1"), item("Old2")]);

    const result = await markGroupDuplicates(library, keeper, [at(1), at(2)]);

    expect(result.marked).toEqual(["Old1", "Old2"]);
    expect(result.failed).toEqual([]);
    expect(at(1).custom?.superseded_by).toBe(uuidOf("Keep"));
    expect(at(2).custom?.superseded_by).toBe(uuidOf("Keep"));
  });

  it("defaults the reason to duplicate", async () => {
    const keeper = item("Keep");
    useLibrary([keeper, item("Old")]);

    await markGroupDuplicates(library, keeper, [at(1)]);

    expect(at(1).custom?.superseded_reason).toBe("duplicate");
  });

  it("records the given reason", async () => {
    const keeper = item("Keep");
    useLibrary([keeper, item("Old")]);

    await markGroupDuplicates(library, keeper, [at(1)], "published_version");

    expect(at(1).custom?.superseded_reason).toBe("published_version");
  });

  // The caller may pass the whole group rather than the group minus the keeper.
  it("skips the keeper when it appears among the others", async () => {
    const keeper = item("Keep");
    useLibrary([keeper, item("Old")]);

    const result = await markGroupDuplicates(library, keeper, [keeper, at(1)]);

    expect(result.marked).toEqual(["Old"]);
    expect(at(0).custom?.superseded_by).toBeUndefined();
  });

  // The group came from a scan of a snapshot; the library may have moved on since.
  it("reports a member that could not be marked instead of throwing", async () => {
    const keeper = item("Keep");
    useLibrary([keeper]);

    const result = await markGroupDuplicates(library, keeper, [item("Gone")]);

    expect(result.marked).toEqual([]);
    expect(result.failed).toEqual([{ id: "Gone", error: "Reference not found: Gone" }]);
  });

  // deprecateReference's cycle check still applies — a stale group cannot write a pointer that
  // `ref deprecate` would have refused.
  it("reports a member whose marking would create a cycle", async () => {
    const keeper = item("Keep", { custom: { uuid: uuidOf("Keep"), superseded_by: uuidOf("Old") } });
    const old = item("Old");
    useLibrary([keeper, old]);

    const result = await markGroupDuplicates(library, keeper, [old]);

    expect(result.marked).toEqual([]);
    expect(result.failed).toEqual([
      { id: "Old", error: "Cannot supersede Old by Keep: Keep already leads back to Old" },
    ]);
  });
});

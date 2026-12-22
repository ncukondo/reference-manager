import { describe, expect, it } from "vitest";
import { uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { ReferenceCollection } from "../../core/reference-collection.js";
import { applyUserChanges } from "./user-changes.js";

const shown: CslItem = {
  id: "a",
  type: "book",
  title: "Shown",
  note: "First",
  custom: { uuid: uuidOf("a"), tags: ["x", "y"], rating: 1 },
};

/** The library after another command has changed the reference since it was shown */
function libraryWith(changes: Partial<CslItem> = {}): ReferenceCollection {
  const draft = new ReferenceCollection([shown]);
  draft.update("a", changes);
  return draft;
}

const reference = (draft: ReferenceCollection) => draft.getAll()[0] as CslItem;

describe("applyUserChanges", () => {
  it("writes the changed fields and keeps those another command has changed", () => {
    const draft = libraryWith({ volume: "2", custom: { rating: 5 } } as Partial<CslItem>);

    const result = applyUserChanges(draft, shown, { title: "Ours" });

    expect(result).toMatchObject({ updated: true, item: { title: "Ours" } });
    expect(reference(draft)).toMatchObject({ title: "Ours", volume: "2", custom: { rating: 5 } });
  });

  it.each<[string, Partial<CslItem>, Partial<CslItem>, string[]]>([
    ["a field", { title: "Theirs" }, { title: "Ours" }, ["title"]],
    ["a removed field", { title: undefined } as Partial<CslItem>, { title: "Ours" }, ["title"]],
    [
      "a field under custom",
      { custom: { rating: 5 } } as Partial<CslItem>,
      { custom: { rating: 2 } } as Partial<CslItem>,
      ["custom.rating"],
    ],
    ["the id", { id: "theirs" }, { id: "ours" }, ["id"]],
    ["the note, if ours is not an addition", { note: "Theirs" }, { note: "Ours" }, ["note"]],
  ])(
    "refuses to write %s that no longer has the value that was shown",
    (_, theirs, ours, fields) => {
      const draft = libraryWith(theirs);
      const before = reference(draft);

      const result = applyUserChanges(draft, shown, { ...ours, volume: "9" });

      expect(result).toEqual({
        updated: false,
        errorType: "conflict",
        conflicts: fields,
        item: before,
      });
      expect(reference(draft)).toEqual(before);
    }
  );

  it("writes a field whose new value another command has set too", () => {
    const draft = libraryWith({ title: "Same" });

    expect(applyUserChanges(draft, shown, { title: "Same" })).toMatchObject({ updated: false });
    expect(draft.isChanged()).toBe(true); // only by libraryWith()
  });

  it.each<[string, string[], string[], string[]]>([
    [
      "adds a tag to the current ones",
      ["x", "y", "theirs"],
      ["x", "y", "ours"],
      ["x", "y", "theirs", "ours"],
    ],
    ["removes a tag from the current ones", ["x", "y", "theirs"], ["y"], ["y", "theirs"]],
    [
      "keeps a tag that another command has removed removed",
      ["y"],
      ["x", "y", "ours"],
      ["y", "ours"],
    ],
  ])("%s", (_, theirs, ours, expected) => {
    const draft = libraryWith({ custom: { tags: theirs } } as Partial<CslItem>);

    applyUserChanges(draft, shown, { custom: { tags: ours } } as Partial<CslItem>);

    expect(reference(draft).custom?.tags).toEqual(expected);
  });

  it.each<[string, string | undefined, string, string, string]>([
    [
      "adds to the current note",
      "First",
      "First\n\nTheirs",
      "First\n\nOurs",
      "First\n\nTheirs\n\nOurs",
    ],
    ["adds to a note that was empty when shown", undefined, "Theirs", "Ours", "Theirs\n\nOurs"],
    ["writes the note if it was not changed", "First", "First", "Changed", "Changed"],
    [
      "starts the addition on a new line if the current note does not end with one",
      "First\nsecond\n",
      "First\nsecond\n\nTheirs",
      "First\nsecond\nthird\n",
      "First\nsecond\n\nTheirs\nthird\n",
    ],
  ])("%s", (_, note, theirs, ours, expected) => {
    const original = { ...shown, note };
    const draft = new ReferenceCollection([original]);
    draft.update("a", { note: theirs });

    expect(applyUserChanges(draft, original, { note: ours })).toMatchObject({ updated: true });

    expect(reference(draft).note).toBe(expected);
  });

  it.each([
    ["removed", "not_found"],
    ["ambiguous", "ambiguous"],
  ])("tells that the reference is %s", (problem, errorType) => {
    // A library that has the uuid twice, as `ref add` of an export did before
    const draft =
      problem === "removed"
        ? libraryWith()
        : new ReferenceCollection([shown, { ...shown, id: "copy" }]);
    if (problem === "removed") draft.remove("a");

    const ambiguity = { key: "uuid", value: shown.custom?.uuid, ids: ["a", "copy"] };
    expect(applyUserChanges(draft, shown, { title: "Ours" })).toEqual({
      updated: false,
      errorType,
      ...(problem === "ambiguous" && { ambiguity }),
    });
  });

  // #157: `edit` removes a field whose line was deleted
  it("removes a field, and removes the tags that were shown but keeps those added meanwhile", () => {
    const draft = libraryWith({ custom: { tags: ["x", "y", "z"] } } as Partial<CslItem>);

    const changes = { title: undefined, custom: { tags: undefined } } as Partial<CslItem>;
    const result = applyUserChanges(draft, shown, changes);

    expect(result.updated).toBe(true);
    expect(reference(draft)).not.toHaveProperty("title");
    expect(reference(draft).custom?.tags).toEqual(["z"]);
  });

  it("removes the tags field if no tag is left", () => {
    const draft = libraryWith();

    applyUserChanges(draft, shown, { custom: { tags: undefined } } as Partial<CslItem>);

    expect(reference(draft).custom).not.toHaveProperty("tags");
  });

  it("passes the options on", () => {
    const draft = new ReferenceCollection([shown, { id: "b", type: "book" }]);

    const result = applyUserChanges(draft, shown, { id: "b" }, { onIdCollision: "suffix" });

    expect(result).toMatchObject({ updated: true, idChanged: true, newId: "ba" });
  });
});

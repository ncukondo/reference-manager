import { beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { updateReference } from "./update.js";

describe("updateReference", () => {
  let library: InMemoryLibrary;

  beforeEach(() => {
    library = new InMemoryLibrary([
      { id: "smith-2023", type: "article-journal", title: "Title", custom: { uuid: uuidOf("1") } },
      { id: "existing-id", type: "book", title: "Other", custom: { uuid: uuidOf("2") } },
    ]);
  });

  it.each([
    { identifier: "smith-2023", idType: "id" },
    { identifier: uuidOf("1"), idType: "uuid" },
    { identifier: "smith-2023" },
  ] as const)("should update and save %o", async (target) => {
    const result = await updateReference(library, { ...target, updates: { title: "New" } });

    expect(result).toMatchObject({
      updated: true,
      item: { id: "smith-2023", title: "New" },
      oldItem: { id: "smith-2023", title: "Title" },
    });
    expect(library.items.map((item) => item.title)).toEqual(["New", "Other"]);
    expect(library.saves).toBe(1);
  });

  it("should return updated=false when nothing matches", async () => {
    const result = await updateReference(library, { identifier: "none", updates: { title: "N" } });

    expect(result).toEqual({ updated: false });
    expect(library.saves).toBe(0);
  });

  it("should return the item without saving when nothing changes", async () => {
    const result = await updateReference(library, {
      identifier: "smith-2023",
      updates: { title: "Title" },
    });

    expect(result).toMatchObject({ updated: false, item: { id: "smith-2023" } });
    expect(library.saves).toBe(0);
  });

  it("should keep what another process has changed in the same reference", async () => {
    library.changeExternally((draft) => draft.update("smith-2023", { note: "from elsewhere" }));

    await updateReference(library, { identifier: "smith-2023", updates: { title: "New" } });

    expect(library.items[0]).toMatchObject({ title: "New", note: "from elsewhere" });
  });

  it.each([
    ["tags+=", { custom: { tags: { $add: "x" } } }, { custom: { tags: ["a", "x"] } }],
    ["keyword+=", { keyword: { $add: "k" } }, { keyword: ["k"] }],
  ])("should apply %s to the current reference", async (_, updates, expected) => {
    library.changeExternally((draft) =>
      draft.update("smith-2023", { custom: { tags: ["a"] } } as Partial<CslItem>)
    );

    const result = await updateReference(library, {
      identifier: "smith-2023",
      updates: updates as unknown as Partial<CslItem>,
    });

    expect(result.updated).toBe(true);
    expect(library.items[0]).toMatchObject(expected);
  });

  it("should remove the tags field when tags-= leaves no tag", async () => {
    library.changeExternally((draft) =>
      draft.update("smith-2023", { custom: { tags: ["a"] } } as Partial<CslItem>)
    );
    const updates = { custom: { tags: { $remove: "a" } } } as unknown as Partial<CslItem>;

    await updateReference(library, { identifier: "smith-2023", updates });

    expect(library.items[0]?.custom).not.toHaveProperty("tags");
  });

  // #176: the steps are applied to the list as it is under the lock
  it("should apply several steps to the current list in order", async () => {
    library.changeExternally((draft) =>
      draft.update("smith-2023", { custom: { tags: ["a", "b"] } } as Partial<CslItem>)
    );
    const updates = {
      custom: { tags: { $steps: [{ $remove: "a" }, { $add: "z" }] } },
    } as unknown as Partial<CslItem>;

    const result = await updateReference(library, { identifier: "smith-2023", updates });

    expect(result.updated).toBe(true);
    expect(library.items[0]?.custom?.tags).toEqual(["b", "z"]);
  });

  it("should not find a missing reference for an operation on a list", async () => {
    const updates = { custom: { tags: { $add: "x" } } } as unknown as Partial<CslItem>;
    expect(await updateReference(library, { identifier: "none", updates })).toEqual({
      updated: false,
    });
  });

  describe("ID collision handling", () => {
    const rename = { identifier: "smith-2023", updates: { id: "existing-id" } };

    it.each([{}, { onIdCollision: "fail" } as const])(
      "should return errorType with %o",
      async (options) => {
        const result = await updateReference(library, { ...rename, ...options });

        expect(result).toEqual({ updated: false, errorType: "id_collision" });
        expect(library.saves).toBe(0);
      }
    );

    it("should add a suffix with the suffix option", async () => {
      const result = await updateReference(library, { ...rename, onIdCollision: "suffix" });

      expect(result).toMatchObject({ updated: true, idChanged: true, newId: "existing-ida" });
      expect(library.items.map((item) => item.id)).toEqual(["existing-ida", "existing-id"]);
    });
  });
});

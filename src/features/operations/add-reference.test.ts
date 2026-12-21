import { describe, expect, it } from "vitest";
import { InMemoryLibrary } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import { addReference } from "./add-reference.js";

describe("addReference", () => {
  const input: CslItem = { id: "new2025", type: "article-journal", title: "New Article" };

  it("should add the item, save the library and return the item with its uuid", async () => {
    const library = new InMemoryLibrary();

    const { item } = await addReference(library, { item: input });

    expect(item).toMatchObject({ ...input, custom: { uuid: expect.any(String) } });
    expect(library.items).toEqual([item]);
    expect(library.saves).toBe(1);
  });

  it("should save nothing if the item is invalid", async () => {
    const library = new InMemoryLibrary();

    await expect(
      addReference(library, { item: { ...input, volume: 12 } as unknown as CslItem })
    ).rejects.toThrow(CslValidationError);

    expect(library.saves).toBe(0);
  });

  it("should add nothing if saving fails", async () => {
    const library = new InMemoryLibrary();
    library.saveError = new Error("disk full");

    await expect(addReference(library, { item: input })).rejects.toThrow("disk full");

    expect(library.items).toEqual([]);
  });
});

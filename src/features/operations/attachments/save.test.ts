import { beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import { saveAttachments } from "./save.js";

describe("saveAttachments", () => {
  const attachments = { directory: "a-1", files: [{ filename: "notes.md", role: "notes" }] };
  let library: InMemoryLibrary;
  let item: CslItem;

  beforeEach(() => {
    library = new InMemoryLibrary([
      { id: "a", type: "book", title: "A", custom: { uuid: uuidOf("a"), tags: ["old"] } },
    ]);
    item = library.items[0] as CslItem;
  });

  it("keeps everything else that another process has changed since the item was read", async () => {
    library.changeExternally((draft) =>
      draft.update("a", { id: "b", title: "B", custom: { tags: ["new"] } } as Partial<CslItem>)
    );

    expect(await saveAttachments(library, item, attachments)).toBe(true);

    expect(library.items).toMatchObject([
      { id: "b", title: "B", custom: { tags: ["new"], attachments } },
    ]);
  });

  it("removes the entry with undefined", async () => {
    await saveAttachments(library, item, attachments);

    expect(await saveAttachments(library, item, undefined)).toBe(true);

    expect(library.items[0]?.custom).not.toHaveProperty("attachments");
  });

  it("tells that the reference has been removed", async () => {
    library.changeExternally((draft) => draft.remove("a"));

    expect(await saveAttachments(library, item, attachments)).toBe(false);
    expect(library.items).toEqual([]);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { Attachments } from "../../attachments/types.js";
import { type AttachmentsProblem, describeAttachmentsProblem, updateAttachments } from "./save.js";

describe("updateAttachments", () => {
  const attachments = { directory: "a-1", files: [{ filename: "notes.md", role: "notes" }] };
  const setTo = (value: Attachments | undefined) => () => ({ attachments: value, result: "done" });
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

    expect(await updateAttachments(library, item, setTo(attachments))).toEqual({ result: "done" });

    expect(library.items).toMatchObject([
      { id: "b", title: "B", custom: { tags: ["new"], attachments } },
    ]);
  });

  it("gives the current list to the change", async () => {
    library.changeExternally((draft) =>
      draft.update("a", { custom: { attachments } } as Partial<CslItem>)
    );

    const { result } = await updateAttachments(library, item, (current) => ({
      attachments: current,
      result: current,
    }));

    expect(result).toEqual(attachments);
    expect(library.saves).toBe(0);
  });

  it("removes the entry with undefined", async () => {
    await updateAttachments(library, item, setTo(attachments));

    expect(await updateAttachments(library, item, setTo(undefined))).toEqual({ result: "done" });

    expect(library.items[0]?.custom).not.toHaveProperty("attachments");
  });

  it.each([
    ["removed", () => library.changeExternally((draft) => draft.remove("a"))],
    [
      "ambiguous",
      // A library that has the uuid twice, as `ref add` of an export did before
      () => {
        library = new InMemoryLibrary([item, { ...item, id: "copy" }]);
      },
    ],
  ])("tells that the reference is %s", async (problem, elsewhere) => {
    elsewhere();
    const before = library.items;

    const result = await updateAttachments(library, item, setTo(attachments));
    expect(result.problem).toBe(problem);
    expect(describeAttachmentsProblem("a", result as AttachmentsProblem)).toContain(
      problem === "removed" ? "removed meanwhile" : "References a, copy have the same uuid"
    );
    expect(library.items).toEqual(before);
  });
});

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import type { AttachmentLocations } from "../attachments/cleanup.js";
import {
  AmbiguousReferenceError,
  type RemoveOperationOptions,
  getFulltextAttachmentTypes,
  removeReference,
} from "./remove.js";

describe("getFulltextAttachmentTypes", () => {
  it("should return empty array when no fulltext", () => {
    const item: CslItem = {
      id: "test",
      type: "article-journal",
      custom: { uuid: "uuid-1", created_at: "", timestamp: "" },
    };
    expect(getFulltextAttachmentTypes(item)).toEqual([]);
  });

  it("should return empty array for a malformed reply of a server", () => {
    const custom = { uuid: "uuid-1", attachments: { directory: "a", files: {} } };
    expect(
      getFulltextAttachmentTypes({ id: "test", type: "book", custom } as unknown as CslItem)
    ).toEqual([]);
  });

  it("should return ['pdf'] when using attachments format", () => {
    const item: CslItem = {
      id: "test",
      type: "article-journal",
      custom: {
        uuid: "uuid-1",
        created_at: "",
        timestamp: "",
        attachments: {
          directory: "test-uuid-1",
          files: [{ filename: "fulltext.pdf", role: "fulltext" }],
        },
      },
    };
    expect(getFulltextAttachmentTypes(item)).toEqual(["pdf"]);
  });

  it("should return ['markdown'] when using attachments format with markdown", () => {
    const item: CslItem = {
      id: "test",
      type: "article-journal",
      custom: {
        uuid: "uuid-1",
        created_at: "",
        timestamp: "",
        attachments: {
          directory: "test-uuid-1",
          files: [{ filename: "fulltext.md", role: "fulltext" }],
        },
      },
    };
    expect(getFulltextAttachmentTypes(item)).toEqual(["markdown"]);
  });

  it("should return both types when using attachments format with both pdf and markdown", () => {
    const item: CslItem = {
      id: "test",
      type: "article-journal",
      custom: {
        uuid: "uuid-1",
        created_at: "",
        timestamp: "",
        attachments: {
          directory: "test-uuid-1",
          files: [
            { filename: "fulltext.pdf", role: "fulltext" },
            { filename: "fulltext.md", role: "fulltext" },
          ],
        },
      },
    };
    expect(getFulltextAttachmentTypes(item)).toEqual(["pdf", "markdown"]);
  });

  it("should ignore non-fulltext attachments", () => {
    const item: CslItem = {
      id: "test",
      type: "article-journal",
      custom: {
        uuid: "uuid-1",
        created_at: "",
        timestamp: "",
        attachments: {
          directory: "test-uuid-1",
          files: [
            { filename: "fulltext.pdf", role: "fulltext" },
            { filename: "supplement.xlsx", role: "supplement" },
          ],
        },
      },
    };
    expect(getFulltextAttachmentTypes(item)).toEqual(["pdf"]);
  });
});

describe("removeReference", () => {
  let library: InMemoryLibrary;
  const item: CslItem = {
    id: "smith-2023",
    type: "article-journal",
    title: "Test Article",
    author: [{ family: "Smith", given: "John" }],
    issued: { "date-parts": [[2023]] },
    custom: { uuid: uuidOf("1") },
  };

  beforeEach(() => {
    library = new InMemoryLibrary([item, { id: "other", type: "book" }]);
  });

  it.each<RemoveOperationOptions>([
    { identifier: "smith-2023", idType: "id" },
    { identifier: uuidOf("1"), idType: "uuid" },
    { identifier: "smith-2023" },
  ])("should remove and save %o", async (options) => {
    const result = await removeReference(library, options);

    expect(result.removed).toBe(true);
    expect(result.removedItem).toMatchObject({ id: "smith-2023", title: "Test Article" });
    expect(library.items.map((left) => left.id)).toEqual(["other"]);
    expect(library.saves).toBe(1);
  });

  it.each<RemoveOperationOptions>([
    { identifier: "nonexistent", idType: "id" },
    { identifier: "nonexistent", idType: "uuid" },
  ])("should return removed=false when %o is not found", async (options) => {
    const result = await removeReference(library, options);

    expect(result).toEqual({ removed: false });
    expect(library.saves).toBe(0);
  });

  it("should refuse an id that another process has just given to a second reference", async () => {
    const write = library.write.bind(library);
    vi.spyOn(library, "write").mockImplementation((change) => {
      library.changeExternally((draft) => draft.add({ ...item, custom: { uuid: uuidOf("2") } }));
      return write(change);
    });

    const removal = removeReference(library, { identifier: "smith-2023" });

    await expect(removal).rejects.toThrow(AmbiguousReferenceError);
    expect(library.items).toHaveLength(3);
  });
});

describe("removeReference with attachments on disk", () => {
  let tempDir: string;
  let libraryPath: string;
  let attachmentsDirectory: string;
  let locations: AttachmentLocations;
  let folder: string;
  let library: Library;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "remove-reference-"));
    libraryPath = path.join(tempDir, "library.json");
    attachmentsDirectory = path.join(tempDir, "attachments");
    locations = {
      attachmentsDirectory,
      libraryPath,
      backupDirectory: path.join(tempDir, "backups"),
    };
    folder = path.join(attachmentsDirectory, "a-aaaaaaaa");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "fulltext.pdf"), "pdf");
    await fs.writeFile(path.join(folder, "supplement-data.csv"), "csv");
    const attachments = {
      directory: "a-aaaaaaaa",
      files: [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "supplement-data.csv", role: "supplement" },
      ],
    };
    await fs.writeFile(
      libraryPath,
      JSON.stringify([
        { id: "a", type: "book", title: "A", custom: { uuid: "uuid-a", attachments } },
        { id: "b", type: "book", title: "B", custom: { uuid: "uuid-b" } },
      ])
    );
    library = await Library.load(libraryPath);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const filesOnDisk = async () => (await fs.readdir(folder)).sort();
  const idsInFile = async () =>
    JSON.parse(await fs.readFile(libraryPath, "utf-8")).map((item: CslItem) => item.id);

  it("deletes the files of every role when asked to", async () => {
    const result = await removeReference(library, {
      identifier: "a",
      locations,
      deleteAttachments: true,
    });

    expect(result.attachments).toMatchObject({
      deleted: ["fulltext.pdf", "supplement-data.csv"],
      kept: [],
    });
    expect(await fs.readdir(attachmentsDirectory)).toEqual([]);
    expect(await idsInFile()).toEqual(["b"]);
  });

  it("keeps the files by default and reports where they are", async () => {
    const result = await removeReference(library, { identifier: "a", locations });

    expect(result.attachments).toEqual({
      directory: folder.replace(/\\/g, "/"),
      deleted: [],
      kept: [{ filename: "fulltext.pdf" }, { filename: "supplement-data.csv" }],
      unverified: [],
    });
    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
  });

  it("deletes the files only after the removal is in the file", async () => {
    const write = library.write.bind(library);
    const seen: string[][] = [];
    vi.spyOn(library, "write").mockImplementation(async (change, steps) => {
      const result = await write(change, steps);
      seen.push(await idsInFile(), await filesOnDisk());
      return result;
    });

    await removeReference(library, {
      identifier: "a",
      locations,
      deleteAttachments: true,
    });

    // The removal, then the current file is read, and the files are set aside under the lock
    expect(seen.slice(0, 2)).toEqual([["b"], ["fulltext.pdf", "supplement-data.csv"]]);
    await expect(fs.readdir(folder)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("deletes nothing when saving fails", async () => {
    vi.spyOn(library, "write").mockRejectedValue(new Error("disk full"));

    await expect(
      removeReference(library, { identifier: "a", locations, deleteAttachments: true })
    ).rejects.toThrow("disk full");

    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    expect(await idsInFile()).toEqual(["a", "b"]);
  });

  it("deletes nothing when the reference is not found", async () => {
    const result = await removeReference(library, {
      identifier: "unknown",
      locations,
      deleteAttachments: true,
    });

    expect(result).toEqual({ removed: false });
    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
  });

  it("says nothing about attachments when there are none", async () => {
    const result = await removeReference(library, {
      identifier: "b",
      locations,
      deleteAttachments: true,
    });

    expect(result.removed).toBe(true);
    expect(result).not.toHaveProperty("attachments");
  });

  const UUID = "11111111-1111-4111-8111-111111111111";
  const PICK =
    "Not all of them have a uuid in the library file to choose them by, so open the library file in a text editor and give one of them another id. Or run `ref remove` without an identifier in a terminal and select it from the list.";
  it.each([
    {
      same: "id",
      idType: "id",
      ids: ["a", "a"],
      uuids: [],
      listed: '"Title 0", "Title 1"',
      hint: PICK,
    },
    {
      same: "id and uuid",
      idType: "id",
      ids: ["a", "a"],
      uuids: [UUID, UUID],
      listed: `"Title 0" (uuid ${UUID}), "Title 1" (uuid ${UUID})`,
      hint: 'They also have the same uuid, so open the library file in a text editor: delete the entry that you do not need, or give one of them another id and delete its "uuid" line, so that it gets a new uuid.',
    },
    {
      same: "uuid",
      idType: "uuid",
      ids: ["a0", "a1"],
      uuids: [UUID, UUID],
      listed: 'a0 ("Title 0"), a1 ("Title 1")',
      hint: 'Choose one by its id instead: a0, a1. To give one of them a new uuid, open the library file in a text editor and delete its "uuid" line.',
    },
    {
      same: "uuid and id",
      idType: "uuid",
      ids: ["a", "a"],
      uuids: [UUID, UUID],
      listed: 'a ("Title 0"), a ("Title 1")',
      hint: 'They also have the same id, so open the library file in a text editor: delete the entry that you do not need, or give one of them another id and delete its "uuid" line, so that it gets a new uuid.',
    },
  ] as const)(
    "removes nothing when two references have the same $same, and says what works",
    async ({ idType, ids, uuids, listed, hint }) => {
      const attachments = { directory: "a-aaaaaaaa", files: [] };
      const items = [0, 1].map((i) => ({
        id: ids[i],
        type: "book",
        title: `Title ${i}`,
        custom: { ...(uuids[i] && { uuid: uuids[i] }), attachments },
      }));
      await fs.writeFile(libraryPath, JSON.stringify(items));
      const before = await fs.readFile(libraryPath, "utf-8");
      const identifier = idType === "id" ? "a" : UUID;

      const removal = removeReference(await Library.load(libraryPath), {
        identifier,
        idType,
        locations,
        deleteAttachments: true,
      });

      await expect(removal).rejects.toThrow(AmbiguousReferenceError);
      await expect(removal).rejects.toThrow(
        `2 references have the ${idType} "${identifier}": ${listed}. It is not certain which one is meant, so nothing was done. ${hint}`
      );
      expect(await fs.readFile(libraryPath, "utf-8")).toBe(before);
      expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    }
  );
});

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  let mockLibrary: Library;
  const mockItem: CslItem = {
    id: "smith-2023",
    type: "article-journal",
    title: "Test Article",
    author: [{ family: "Smith", given: "John" }],
    issued: { "date-parts": [[2023]] },
    custom: { uuid: "uuid-1", created_at: "", timestamp: "" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockLibrary = {
      remove: vi.fn(),
      getAll: vi.fn().mockResolvedValue([mockItem]),
      save: vi.fn().mockResolvedValue(undefined),
    } as unknown as Library;
  });

  describe("remove by ID", () => {
    it("should remove reference by ID successfully", async () => {
      (mockLibrary.remove as ReturnType<typeof vi.fn>).mockResolvedValue({
        removed: true,
        removedItem: mockItem,
      });

      const options: RemoveOperationOptions = { identifier: "smith-2023", idType: "id" };
      const result = await removeReference(mockLibrary, options);

      expect(result.removed).toBe(true);
      expect(result.removedItem).toEqual(mockItem);
      expect(mockLibrary.remove).toHaveBeenCalledWith("smith-2023", { idType: "id" });
      expect(mockLibrary.save).toHaveBeenCalled();
    });

    it("should return removed=false when ID not found", async () => {
      (mockLibrary.remove as ReturnType<typeof vi.fn>).mockResolvedValue({ removed: false });

      const options: RemoveOperationOptions = { identifier: "nonexistent", idType: "id" };
      const result = await removeReference(mockLibrary, options);

      expect(result.removed).toBe(false);
      expect(result.removedItem).toBeUndefined();
      expect(mockLibrary.remove).toHaveBeenCalledWith("nonexistent", { idType: "id" });
      expect(mockLibrary.save).not.toHaveBeenCalled();
    });
  });

  describe("remove by UUID", () => {
    it("should remove reference by UUID successfully", async () => {
      (mockLibrary.remove as ReturnType<typeof vi.fn>).mockResolvedValue({
        removed: true,
        removedItem: mockItem,
      });

      const options: RemoveOperationOptions = { identifier: "uuid-1", idType: "uuid" };
      const result = await removeReference(mockLibrary, options);

      expect(result.removed).toBe(true);
      expect(result.removedItem).toEqual(mockItem);
      expect(mockLibrary.remove).toHaveBeenCalledWith("uuid-1", { idType: "uuid" });
      expect(mockLibrary.save).toHaveBeenCalled();
    });

    it("should return removed=false when UUID not found", async () => {
      (mockLibrary.remove as ReturnType<typeof vi.fn>).mockResolvedValue({ removed: false });

      const options: RemoveOperationOptions = { identifier: "nonexistent-uuid", idType: "uuid" };
      const result = await removeReference(mockLibrary, options);

      expect(result.removed).toBe(false);
      expect(result.removedItem).toBeUndefined();
      expect(mockLibrary.remove).toHaveBeenCalledWith("nonexistent-uuid", { idType: "uuid" });
      expect(mockLibrary.save).not.toHaveBeenCalled();
    });
  });

  describe("idType default", () => {
    it("should use idType='id' by default", async () => {
      (mockLibrary.remove as ReturnType<typeof vi.fn>).mockResolvedValue({
        removed: true,
        removedItem: mockItem,
      });

      const options: RemoveOperationOptions = { identifier: "smith-2023" };
      const result = await removeReference(mockLibrary, options);

      expect(result.removed).toBe(true);
      expect(mockLibrary.remove).toHaveBeenCalledWith("smith-2023", { idType: "id" });
    });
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
    const save = library.save.bind(library);
    const seen: string[][] = [];
    vi.spyOn(library, "save").mockImplementation(async () => {
      await save();
      seen.push(await filesOnDisk());
    });

    await removeReference(library, {
      identifier: "a",
      locations,
      deleteAttachments: true,
    });

    expect(seen).toEqual([["fulltext.pdf", "supplement-data.csv"]]);
  });

  it("deletes nothing when saving fails", async () => {
    vi.spyOn(library, "save").mockRejectedValue(new Error("disk full"));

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
    "To choose one, run `ref remove` without an identifier in a terminal and select it from the list. If the library file has a uuid for it, `ref remove --uuid <uuid>` works too.";
  it.each([
    { same: "id", idType: "id", ids: ["a", "a"], uuids: [], hint: PICK },
    {
      same: "id and uuid",
      idType: "id",
      ids: ["a", "a"],
      uuids: [UUID, UUID],
      hint: "They also have the same uuid, so correct the library file in a text editor: delete the entry you do not need, or give it another id.",
    },
    {
      same: "uuid",
      idType: "uuid",
      ids: ["a0", "a1"],
      uuids: [UUID, UUID],
      hint: "Remove one by its id instead: a0, a1.",
    },
    {
      same: "uuid and id",
      idType: "uuid",
      ids: ["a", "a"],
      uuids: [UUID, UUID],
      hint: "Correct the library file in a text editor: delete the entry you do not need, or its uuid.",
    },
  ] as const)(
    "removes nothing when two references have the same $same, and says what works",
    async ({ idType, ids, uuids, hint }) => {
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
        `2 references have the ${idType} "${identifier}": "Title 0", "Title 1". Nothing was removed. ${hint}`
      );
      expect(await fs.readFile(libraryPath, "utf-8")).toBe(before);
      expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    }
  );
});

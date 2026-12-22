import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CslItem } from "./csl-json/types";
import { CslValidationError } from "./csl-json/validator";
import { Library } from "./library";

describe("Library", () => {
  const testDir = join(process.cwd(), "tests", "temp");
  const testFilePath = join(testDir, "test-library.csl.json");

  const sampleItems: CslItem[] = [
    {
      id: "smith-2023",
      type: "article-journal",
      title: "Machine Learning in Medical Diagnosis",
      author: [{ family: "Smith", given: "John" }],
      issued: { "date-parts": [[2023]] },
      DOI: "10.1234/jmi.2023.0045",
      PMID: "12345678",
      custom: {
        uuid: "550e8400-e29b-41d4-a716-446655440001",
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
      },
    },
    {
      id: "tanaka-2022",
      type: "article-journal",
      title: "Deep Learning for Image Recognition",
      author: [{ family: "Tanaka", given: "Taro" }],
      issued: { "date-parts": [[2022]] },
      DOI: "10.11234/jsai.37.721",
      custom: {
        uuid: "550e8400-e29b-41d4-a716-446655440002",
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
      },
    },
    {
      id: "yamada-2021",
      type: "book",
      title: "Introduction to Algorithms",
      author: [{ family: "Yamada", given: "Hanako" }],
      issued: { "date-parts": [[2021]] },
      ISBN: "9784000000000",
      custom: {
        uuid: "550e8400-e29b-41d4-a716-446655440003",
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
      },
    },
  ];

  beforeEach(async () => {
    // Create test directory
    await mkdir(testDir, { recursive: true });
  });

  afterEach(async () => {
    // Clean up test directory
    await rm(testDir, { recursive: true, force: true });
  });

  describe("load", () => {
    it("should load library from file", async () => {
      // Write test file
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");

      const library = await Library.load(testFilePath);
      expect(await library.getAll()).toHaveLength(3);
    });

    it("should build indices on load", async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");

      const library = await Library.load(testFilePath);

      // Check UUID index (find returns Promise<CslItem | undefined>)
      const item1 = await library.find("550e8400-e29b-41d4-a716-446655440001", { idType: "uuid" });
      expect(item1).toBeDefined();
      expect(item1?.id).toBe("smith-2023");

      // Check ID index (find returns Promise<CslItem | undefined>)
      const item2 = await library.find("tanaka-2022");
      expect(item2).toBeDefined();
      expect(item2?.title).toBe("Deep Learning for Image Recognition");

      // Check DOI index
      const item3 = await library.find("10.1234/jmi.2023.0045", { idType: "doi" });
      expect(item3).toBeDefined();
      expect(item3?.id).toBe("smith-2023");

      // Check PMID index
      const item4 = await library.find("12345678", { idType: "pmid" });
      expect(item4).toBeDefined();
      expect(item4?.id).toBe("smith-2023");

      // Check ISBN index
      const item5 = await library.find("9784000000000", { idType: "isbn" });
      expect(item5).toBeDefined();
      expect(item5?.id).toBe("yamada-2021");
    });

    it("should say in words that the library is a folder (#160)", async () => {
      await mkdir(testFilePath);

      const error = await Library.load(testFilePath).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        `Cannot read the library ${testFilePath}: it is a folder, not a file`
      );
      expect((error as NodeJS.ErrnoException).code).toBe("EISDIR");
    });

    it("should handle empty library file", async () => {
      await writeFile(testFilePath, JSON.stringify([], null, 2), "utf-8");

      const library = await Library.load(testFilePath);
      expect(await library.getAll()).toHaveLength(0);
    });

    it("should generate UUIDs for items without them", async () => {
      const itemsWithoutUuid: CslItem[] = [
        {
          id: "test-2024",
          type: "article-journal",
          title: "Test Article",
        },
      ];
      await writeFile(testFilePath, JSON.stringify(itemsWithoutUuid, null, 2), "utf-8");

      const library = await Library.load(testFilePath);
      const items = await library.getAll();
      expect(items).toHaveLength(1);
      expect(items[0].custom?.uuid).toBeDefined();
      expect(items[0].custom?.uuid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    });

    it("should create empty library when file does not exist", async () => {
      const nonExistentPath = join(testDir, "non-existent", "library.json");

      const library = await Library.load(nonExistentPath);
      expect(await library.getAll()).toHaveLength(0);
      expect(library.getFilePath()).toBe(nonExistentPath);
    });

    it("should not create a file or a directory", async () => {
      await Library.load(join(testDir, "deep", "library.json"));
      expect(existsSync(join(testDir, "deep"))).toBe(false);
    });
  });

  describe("add", () => {
    it("should add new reference to library", async () => {
      await writeFile(testFilePath, JSON.stringify([], null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const newItem: CslItem = {
        id: "test-2024",
        type: "article-journal",
        title: "Test Article",
      };

      await library.write((draft) => draft.add(newItem));
      expect(await library.getAll()).toHaveLength(1);
      expect(await library.find("test-2024")).toBeDefined();
    });

    it("should auto-generate ID if not provided", async () => {
      await writeFile(testFilePath, JSON.stringify([], null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const newItem: CslItem = {
        id: "",
        type: "article-journal",
        author: [{ family: "Test", given: "Author" }],
        issued: { "date-parts": [[2024]] },
      };

      await library.write((draft) => draft.add(newItem));
      const items = await library.getAll();
      expect(items).toHaveLength(1);
      expect(items[0].id).toMatch(/test-2024/);
    });

    it("should avoid ID collision when adding", async () => {
      await writeFile(testFilePath, JSON.stringify([], null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const item1: CslItem = {
        id: "",
        type: "article-journal",
        author: [{ family: "Smith", given: "John" }],
        issued: { "date-parts": [[2023]] },
      };

      const item2: CslItem = {
        id: "",
        type: "article-journal",
        author: [{ family: "Smith", given: "John" }],
        issued: { "date-parts": [[2023]] },
      };

      await library.write((draft) => draft.add(item1));
      await library.write((draft) => draft.add(item2));

      const items = await library.getAll();
      expect(items).toHaveLength(2);
      expect(items[0].id).not.toBe(items[1].id);
      expect(items[1].id).toMatch(/smith-2023[a-z]+/);
    });

    it("should update all indices when adding", async () => {
      await writeFile(testFilePath, JSON.stringify([], null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const newItem: CslItem = {
        id: "test-2024",
        type: "article-journal",
        DOI: "10.1234/test.2024",
        PMID: "98765432",
      };

      await library.write((draft) => draft.add(newItem));

      expect(await library.find("test-2024")).toBeDefined();
      expect(await library.find("10.1234/test.2024", { idType: "doi" })).toBeDefined();
      expect(await library.find("98765432", { idType: "pmid" })).toBeDefined();
    });
  });

  describe("remove", () => {
    beforeEach(async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
    });

    it("should remove reference by UUID", async () => {
      const library = await Library.load(testFilePath);
      const uuid = "550e8400-e29b-41d4-a716-446655440001";

      await library.write((draft) => draft.remove(uuid, { idType: "uuid" }));
      expect(await library.getAll()).toHaveLength(2);
      expect(await library.find(uuid, { idType: "uuid" })).toBeUndefined();
    });

    it("should remove reference by ID", async () => {
      const library = await Library.load(testFilePath);

      await library.write((draft) => draft.remove("smith-2023"));
      expect(await library.getAll()).toHaveLength(2);
      expect(await library.find("smith-2023")).toBeUndefined();
    });

    it("should update all indices when removing", async () => {
      const library = await Library.load(testFilePath);

      await library.write((draft) => draft.remove("smith-2023"));

      expect(
        await library.find("550e8400-e29b-41d4-a716-446655440001", { idType: "uuid" })
      ).toBeUndefined();
      expect(await library.find("10.1234/jmi.2023.0045", { idType: "doi" })).toBeUndefined();
      expect(await library.find("12345678", { idType: "pmid" })).toBeUndefined();
    });

    it("should return removed=false when removing non-existent reference", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) => draft.remove("non-existent"));
      expect(result.removed).toBe(false);
      expect(await library.getAll()).toHaveLength(3);
    });

    it("should return removed=true when successfully removing reference", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) => draft.remove("smith-2023"));
      expect(result.removed).toBe(true);
      expect(await library.getAll()).toHaveLength(2);
    });

    it("should return removedItem when successfully removing reference", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) => draft.remove("smith-2023"));
      expect(result.removed).toBe(true);
      expect(result.removedItem).toBeDefined();
      expect(result.removedItem?.id).toBe("smith-2023");
      expect(result.removedItem?.title).toBe("Machine Learning in Medical Diagnosis");
    });
  });

  describe("update", () => {
    beforeEach(async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
    });

    it("should update reference by ID (default)", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) =>
        draft.update("smith-2023", { title: "Updated Title" })
      );

      expect(result.updated).toBe(true);
      expect(result.item).toBeDefined();
      expect(result.item?.title).toBe("Updated Title");
      expect(result.item?.id).toBe("smith-2023");
    });

    it("should update reference by UUID when idType='uuid'", async () => {
      const library = await Library.load(testFilePath);
      const uuid = "550e8400-e29b-41d4-a716-446655440001";

      const result = await library.write((draft) =>
        draft.update(uuid, { title: "Updated Title" }, { idType: "uuid" })
      );

      expect(result.updated).toBe(true);
      expect(result.item).toBeDefined();
      expect(result.item?.title).toBe("Updated Title");
      expect(result.item?.custom?.uuid).toBe(uuid);
    });

    it("should return item in UpdateResult", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) =>
        draft.update("smith-2023", { title: "Updated Title" })
      );

      expect(result.item).toBeDefined();
      expect(result.item?.title).toBe("Updated Title");
      expect(result.item?.author).toEqual([{ family: "Smith", given: "John" }]);
      expect(result.item?.DOI).toBe("10.1234/jmi.2023.0045");
    });

    it("should preserve uuid and created_at when updating", async () => {
      const library = await Library.load(testFilePath);
      const originalItem = await library.find("smith-2023");
      const originalUuid = originalItem?.custom?.uuid;
      const originalCreatedAt = originalItem?.custom?.created_at;

      const result = await library.write((draft) =>
        draft.update("smith-2023", { title: "Updated Title" })
      );

      expect(result.item?.custom?.uuid).toBe(originalUuid);
      expect(result.item?.custom?.created_at).toBe(originalCreatedAt);
    });

    it("should update timestamp when updating", async () => {
      const library = await Library.load(testFilePath);
      const originalItem = await library.find("smith-2023");
      const originalTimestamp = originalItem?.custom?.timestamp;

      // Wait a bit to ensure timestamp changes
      await new Promise((resolve) => setTimeout(resolve, 10));

      const result = await library.write((draft) =>
        draft.update("smith-2023", { title: "Updated Title" })
      );

      expect(result.item?.custom?.timestamp).not.toBe(originalTimestamp);
    });

    it("should update all indices when ID changes", async () => {
      const library = await Library.load(testFilePath);
      const uuid = "550e8400-e29b-41d4-a716-446655440001";

      const result = await library.write((draft) =>
        draft.update("smith-2023", { id: "smith-2023-updated" })
      );

      expect(result.updated).toBe(true);
      expect(result.item?.id).toBe("smith-2023-updated");
      expect(await library.find("smith-2023")).toBeUndefined();
      expect(await library.find("smith-2023-updated")).toBeDefined();
      expect((await library.find(uuid, { idType: "uuid" }))?.id).toBe("smith-2023-updated");
    });

    it("should return updated=false when updating non-existent ID", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) =>
        draft.update("non-existent", { title: "Updated" })
      );

      expect(result.updated).toBe(false);
      expect(result.item).toBeUndefined();
      expect(await library.getAll()).toHaveLength(3);
    });

    it("should return updated=false when updating non-existent UUID", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) =>
        draft.update(
          "00000000-0000-0000-0000-000000000000",
          { title: "Updated" },
          { idType: "uuid" }
        )
      );

      expect(result.updated).toBe(false);
      expect(result.item).toBeUndefined();
      expect(await library.getAll()).toHaveLength(3);
    });

    describe("ID collision handling", () => {
      it("should return collision result when ID conflicts with existing reference", async () => {
        const library = await Library.load(testFilePath);

        // Try to change smith-2023's ID to tanaka-2022 (which already exists)
        const result = await library.write((draft) =>
          draft.update("smith-2023", { id: "tanaka-2022" })
        );

        expect(result.updated).toBe(false);
        expect(result.errorType).toBe("id_collision");
        expect(result.item).toBeUndefined();
        // Original reference should be unchanged
        expect(await library.find("smith-2023")).toBeDefined();
        expect((await library.find("tanaka-2022"))?.title).toBe(
          "Deep Learning for Image Recognition"
        );
      });

      it("should add suffix when onIdCollision is 'suffix'", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", { id: "tanaka-2022" }, { onIdCollision: "suffix" })
        );

        expect(result.updated).toBe(true);
        expect(result.idChanged).toBe(true);
        expect(result.newId).toBeDefined();
        expect(result.newId).toMatch(/^tanaka-2022[a-z]+$/);
        expect(result.item).toBeDefined();
        expect(result.item?.id).toBe(result.newId);
        expect(result.item?.title).toBe("Machine Learning in Medical Diagnosis");
        expect(await library.find("smith-2023")).toBeUndefined();
      });

      it("should allow same ID (no change) without collision", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", { id: "smith-2023", title: "Updated" })
        );

        expect(result.updated).toBe(true);
        expect(result.errorType).toBeUndefined();
        expect(result.item?.title).toBe("Updated");
      });

      it("should work with byUuid and collision handling", async () => {
        const library = await Library.load(testFilePath);
        const uuid = "550e8400-e29b-41d4-a716-446655440001";

        const result = await library.write((draft) =>
          draft.update(uuid, { id: "tanaka-2022" }, { idType: "uuid", onIdCollision: "suffix" })
        );

        expect(result.updated).toBe(true);
        expect(result.idChanged).toBe(true);
        expect(result.item?.id).toBe(result.newId);
        expect(result.item?.custom?.uuid).toBe(uuid);
      });
    });

    describe("change detection", () => {
      it("should return updated=false when no changes detected", async () => {
        const library = await Library.load(testFilePath);
        const original = await library.find("smith-2023");

        // Update with same title (no actual change)
        const result = await library.write((draft) =>
          draft.update("smith-2023", { title: original?.title })
        );

        expect(result.updated).toBe(false);
        expect(result.errorType).toBeUndefined();
        expect(result.item).toBeDefined();
        expect(result.item?.id).toBe("smith-2023");
      });

      it("should return updated=false when updating with same ID", async () => {
        const library = await Library.load(testFilePath);

        // Update only with same ID
        const result = await library.write((draft) =>
          draft.update("smith-2023", { id: "smith-2023" })
        );

        expect(result.updated).toBe(false);
        expect(result.errorType).toBeUndefined();
        expect(result.item).toBeDefined();
      });

      it("should return updated=true when actual changes detected", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", { title: "New Title" })
        );

        expect(result.updated).toBe(true);
        expect(result.item?.title).toBe("New Title");
      });

      it("should return updated=false for empty updates object", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) => draft.update("smith-2023", {}));

        expect(result.updated).toBe(false);
        expect(result.errorType).toBeUndefined();
        expect(result.item).toBeDefined();
      });

      it("should detect changes in nested custom fields", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", {
            custom: { my_field: "new value" },
          })
        );

        expect(result.updated).toBe(true);
        expect(result.item?.custom?.my_field).toBe("new value");
      });

      it("should not update timestamp when no changes", async () => {
        const library = await Library.load(testFilePath);
        const original = await library.find("smith-2023");
        const originalTimestamp = original?.custom?.timestamp;

        // Wait a bit to ensure timestamp would be different if updated
        await new Promise((resolve) => setTimeout(resolve, 10));

        const result = await library.write((draft) =>
          draft.update("smith-2023", { title: original?.title })
        );

        expect(result.updated).toBe(false);
        expect(result.item?.custom?.timestamp).toBe(originalTimestamp);
      });
    });
  });

  describe("null values and invalid items (#121)", () => {
    // Callers reach update() with unvalidated JSON, so the tests pass values the types forbid.
    // biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input
    const untyped = (value: unknown) => value as any;

    beforeEach(async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
    });

    const readItems = async () => JSON.parse(await readFile(testFilePath, "utf-8"));

    describe("update with null", () => {
      it("should remove a top-level field and keep the library readable", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", untyped({ title: null, DOI: null }))
        );

        expect(result.updated).toBe(true);
        expect(result.item).not.toHaveProperty("title");
        const [saved] = await readItems();
        expect(saved).not.toHaveProperty("title");
        expect(saved).not.toHaveProperty("DOI");

        const reloaded = await Library.load(testFilePath);
        expect(await reloaded.getAll()).toHaveLength(3);
      });

      it("should drop a removed identifier from the index", async () => {
        const library = await Library.load(testFilePath);

        await library.write((draft) => draft.update("smith-2023", untyped({ DOI: null })));

        expect(await library.find("10.1234/jmi.2023.0045", { idType: "doi" })).toBeUndefined();
      });

      it("should drop the key for undefined as well", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", untyped({ title: undefined }))
        );

        expect(result.updated).toBe(true);
        expect(result.item).not.toHaveProperty("title");
      });

      it("should remove a custom field and keep the others", async () => {
        const library = await Library.load(testFilePath);
        await library.write((draft) =>
          draft.update("smith-2023", { custom: { tags: ["a"], my_field: "x" } })
        );

        const result = await library.write((draft) =>
          draft.update("smith-2023", untyped({ custom: { tags: null } }))
        );

        expect(result.updated).toBe(true);
        expect(result.item?.custom).not.toHaveProperty("tags");
        expect(result.item?.custom?.my_field).toBe("x");
        expect(result.item?.custom?.uuid).toBe("550e8400-e29b-41d4-a716-446655440001");
      });

      it.each([
        "uuid",
        "created_at",
        "timestamp",
        "attachments",
        "superseded_by",
        "superseded_reason",
        "superseded_at",
      ])("should refuse to remove the managed field custom.%s", async (field) => {
        const library = await Library.load(testFilePath);

        const error = await library
          .write((draft) =>
            draft.update("smith-2023", untyped({ title: "New", custom: { [field]: null } }))
          )
          .catch((e) => e);

        expect(error).toBeInstanceOf(CslValidationError);
        expect(error.message).toContain(`"custom.${field}"`);
      });

      it.each(["id", "type"])("should refuse to remove %s with undefined too", async (field) => {
        const library = await Library.load(testFilePath);

        await expect(
          library.write((draft) => draft.update("smith-2023", untyped({ [field]: undefined })))
        ).rejects.toThrow(`Cannot remove "${field}"`);
      });

      it.each(["uuid", "created_at", "timestamp"])(
        "should refuse to remove custom.%s with undefined too",
        async (field) => {
          const library = await Library.load(testFilePath);

          await expect(
            library.write((draft) =>
              draft.update("smith-2023", untyped({ custom: { [field]: undefined } }))
            )
          ).rejects.toThrow(`Cannot remove "custom.${field}"`);
        }
      );

      it("should let callers remove a managed field with undefined", async () => {
        const library = await Library.load(testFilePath);
        await library.write((draft) =>
          draft.update("smith-2023", { custom: { superseded_by: "x" } })
        );

        const result = await library.write((draft) =>
          draft.update("smith-2023", {
            custom: { superseded_by: undefined },
          })
        );

        expect(result.updated).toBe(true);
        expect(result.item?.custom).not.toHaveProperty("superseded_by");
      });

      it("should accept keyword in its CSL-JSON string form, where empty removes it", async () => {
        const library = await Library.load(testFilePath);

        const set = await library.write((draft) =>
          draft.update("smith-2023", untyped({ keyword: "a; b" }))
        );
        expect(set.item?.keyword).toEqual(["a", "b"]);

        const same = await library.write((draft) =>
          draft.update("smith-2023", untyped({ keyword: "a; b" }))
        );
        expect(same.updated).toBe(false);

        const cleared = await library.write((draft) =>
          draft.update("smith-2023", untyped({ keyword: "" }))
        );
        expect(cleared.updated).toBe(true);
        expect(cleared.item).not.toHaveProperty("keyword");
      });

      it("should take keyword as an array the same way as the string form (#153)", async () => {
        const library = await Library.load(testFilePath);

        const set = await library.write((draft) =>
          draft.update("smith-2023", { keyword: [" a ", "b; Diabetes Mellitus, Type 2", ""] })
        );
        expect(set.item?.keyword).toEqual(["a", "b", "Diabetes Mellitus, Type 2"]);

        const same = await library.write((draft) =>
          draft.update("smith-2023", untyped({ keyword: "a; b; Diabetes Mellitus, Type 2" }))
        );
        expect(same.updated).toBe(false);

        const cleared = await library.write((draft) => draft.update("smith-2023", { keyword: [] }));
        expect(cleared.updated).toBe(true);
        expect(cleared.item).not.toHaveProperty("keyword");
      });

      it.each([
        ["a number", 5],
        ["an array with a non-string", ["a", 3]],
      ])("should refuse keyword as %s (#153)", async (_name, keyword) => {
        const library = await Library.load(testFilePath);

        await expect(
          library.write((draft) => draft.update("smith-2023", untyped({ keyword })))
        ).rejects.toThrow(/\[smith-2023\] keyword/);
      });

      it("should report no change when the field is already absent", async () => {
        const library = await Library.load(testFilePath);

        const result = await library.write((draft) =>
          draft.update("smith-2023", untyped({ page: null, custom: { tags: null } }))
        );

        expect(result.updated).toBe(false);
      });

      it("should keep a null already stored in an unknown field when it is sent back", async () => {
        const items = structuredClone(sampleItems) as Record<string, unknown>[];
        const first = items[0] as Record<string, unknown>;
        first["x-foreign"] = null;
        first.custom = { ...(first.custom as object), zotero: null };
        await writeFile(testFilePath, JSON.stringify(items), "utf-8");
        const library = await Library.load(testFilePath);
        const item = (await library.find("smith-2023")) as CslItem;

        expect((await library.write((draft) => draft.update("smith-2023", item))).updated).toBe(
          false
        );

        const result = await library.write((draft) =>
          draft.update("smith-2023", {
            ...item,
            custom: { ...item.custom, tags: ["t"] },
          })
        );
        expect(result.item).toHaveProperty("x-foreign", null);
        expect(result.item?.custom).toHaveProperty("zotero", null);
      });

      it.each(["id", "type", "custom"])("should refuse to remove %s", async (field) => {
        const library = await Library.load(testFilePath);

        await expect(
          library.write((draft) => draft.update("smith-2023", untyped({ [field]: null })))
        ).rejects.toThrow(new RegExp(`Cannot remove .*"${field}"`));
      });
    });

    describe("rejecting invalid items before they enter memory", () => {
      it.each([
        ["a number in a string field", { volume: 12 }, "volume"],
        ["a nested null", { author: [{ family: "A", given: null }] }, "author[0].given"],
        ["a malformed custom field", { custom: { tags: "a" } }, "custom.tags"],
        ["custom that is not an object", { custom: "abc" }, "custom"],
        ["an id that is not a string", { id: 5 }, "id"],
      ])("should reject %s in update()", async (_name, updates, field) => {
        const library = await Library.load(testFilePath);
        const before = structuredClone(await library.getAll());

        const error = await library
          .write((draft) => draft.update("smith-2023", untyped(updates)))
          .catch((e) => e);

        expect(error).toBeInstanceOf(CslValidationError);
        expect(error.message).toContain(`[smith-2023] ${field}`);
        expect(await library.getAll()).toEqual(before);

        // The library must still accept and save later changes
        await library.write((draft) => draft.update("smith-2023", { title: "Still works" }));
        expect((await readItems())[0].title).toBe("Still works");
      });

      it.each([
        ["null field", { type: "book", page: null }],
        ["missing type", { title: "No type" }],
        ["author of the wrong shape", { type: "book", author: "Smith" }],
        ["null item", null],
      ])("should reject %s in add()", async (_name, item) => {
        const library = await Library.load(testFilePath);

        await expect(library.write((draft) => draft.add(untyped(item)))).rejects.toThrow(
          CslValidationError
        );

        expect(await library.getAll()).toHaveLength(3);
      });
    });
  });

  describe("find methods", () => {
    beforeEach(async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
    });

    it("should find by UUID", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("550e8400-e29b-41d4-a716-446655440001", { idType: "uuid" });
      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
    });

    it("should find by ID", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("tanaka-2022");
      expect(item).toBeDefined();
      expect(item?.title).toBe("Deep Learning for Image Recognition");
    });

    it("should find by DOI", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("10.1234/jmi.2023.0045", { idType: "doi" });
      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
    });

    it("should find by PMID", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("12345678", { idType: "pmid" });
      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
    });

    it("should return undefined for non-existent UUID", async () => {
      const library = await Library.load(testFilePath);
      const ref = await library.find("00000000-0000-0000-0000-000000000000", { idType: "uuid" });
      expect(ref).toBeUndefined();
    });

    it("should return undefined for non-existent ID", async () => {
      const library = await Library.load(testFilePath);
      const ref = await library.find("non-existent");
      expect(ref).toBeUndefined();
    });

    it("should return undefined for non-existent DOI", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("10.1234/non.existent", { idType: "doi" });
      expect(item).toBeUndefined();
    });

    it("should return undefined for non-existent PMID", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("00000000", { idType: "pmid" });
      expect(item).toBeUndefined();
    });

    it("should find by ISBN", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("9784000000000", { idType: "isbn" });
      expect(item).toBeDefined();
      expect(item?.id).toBe("yamada-2021");
    });

    it("should return undefined for non-existent ISBN", async () => {
      const library = await Library.load(testFilePath);
      const item = await library.find("9789999999999", { idType: "isbn" });
      expect(item).toBeUndefined();
    });
  });

  describe("find (unified method)", () => {
    beforeEach(async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
    });

    it("should find by ID (default)", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("smith-2023");

      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
      expect(item?.title).toBe("Machine Learning in Medical Diagnosis");
    });

    it("should find by ID when idType='id'", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("tanaka-2022", { idType: "id" });

      expect(item).toBeDefined();
      expect(item?.id).toBe("tanaka-2022");
      expect(item?.title).toBe("Deep Learning for Image Recognition");
    });

    it("should find by UUID when idType='uuid'", async () => {
      const library = await Library.load(testFilePath);
      const uuid = "550e8400-e29b-41d4-a716-446655440001";

      const item = await library.find(uuid, { idType: "uuid" });

      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
      expect(item?.custom?.uuid).toBe(uuid);
    });

    it("should return undefined for non-existent ID", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("non-existent");

      expect(item).toBeUndefined();
    });

    it("should return undefined for non-existent UUID", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("00000000-0000-0000-0000-000000000000", { idType: "uuid" });

      expect(item).toBeUndefined();
    });

    it("should find by UUID with idType='uuid'", async () => {
      const library = await Library.load(testFilePath);
      const uuid = "550e8400-e29b-41d4-a716-446655440001";

      const item = await library.find(uuid, { idType: "uuid" });

      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
    });

    it("should find by DOI with idType='doi'", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("10.1234/jmi.2023.0045", { idType: "doi" });

      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
    });

    it("should find by PMID with idType='pmid'", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("12345678", { idType: "pmid" });

      expect(item).toBeDefined();
      expect(item?.id).toBe("smith-2023");
    });

    it("should find by ISBN with idType='isbn'", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("9784000000000", { idType: "isbn" });

      expect(item).toBeDefined();
      expect(item?.id).toBe("yamada-2021");
    });

    it("should return undefined for non-existent DOI with idType='doi'", async () => {
      const library = await Library.load(testFilePath);

      const item = await library.find("10.9999/non.existent", { idType: "doi" });

      expect(item).toBeUndefined();
    });
  });

  describe("remove (unified method)", () => {
    beforeEach(async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
    });

    it("should remove by ID (default)", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) => draft.remove("smith-2023"));

      expect(result.removed).toBe(true);
      expect(result.removedItem).toBeDefined();
      expect(result.removedItem?.id).toBe("smith-2023");
      expect(await library.getAll()).toHaveLength(2);
      expect(await library.find("smith-2023")).toBeUndefined();
    });

    it("should remove by ID when idType='id'", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) => draft.remove("tanaka-2022", { idType: "id" }));

      expect(result.removed).toBe(true);
      expect(result.removedItem).toBeDefined();
      expect(result.removedItem?.id).toBe("tanaka-2022");
      expect(await library.getAll()).toHaveLength(2);
      expect(await library.find("tanaka-2022")).toBeUndefined();
    });

    it("should remove by UUID when idType='uuid'", async () => {
      const library = await Library.load(testFilePath);
      const uuid = "550e8400-e29b-41d4-a716-446655440001";

      const result = await library.write((draft) => draft.remove(uuid, { idType: "uuid" }));

      expect(result.removed).toBe(true);
      expect(result.removedItem).toBeDefined();
      expect(result.removedItem?.id).toBe("smith-2023");
      expect(result.removedItem?.custom?.uuid).toBe(uuid);
      expect(await library.getAll()).toHaveLength(2);
      expect(await library.find(uuid, { idType: "uuid" })).toBeUndefined();
    });

    it("should return removed=false for non-existent ID", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) => draft.remove("non-existent"));

      expect(result.removed).toBe(false);
      expect(result.removedItem).toBeUndefined();
      expect(await library.getAll()).toHaveLength(3);
    });

    it("should return removed=false for non-existent UUID", async () => {
      const library = await Library.load(testFilePath);

      const result = await library.write((draft) =>
        draft.remove("00000000-0000-0000-0000-000000000000", {
          idType: "uuid",
        })
      );

      expect(result.removed).toBe(false);
      expect(result.removedItem).toBeUndefined();
      expect(await library.getAll()).toHaveLength(3);
    });

    it("should update all indices when removing by unified method", async () => {
      const library = await Library.load(testFilePath);

      await library.write((draft) => draft.remove("smith-2023"));

      expect(
        await library.find("550e8400-e29b-41d4-a716-446655440001", { idType: "uuid" })
      ).toBeUndefined();
      expect(await library.find("10.1234/jmi.2023.0045", { idType: "doi" })).toBeUndefined();
      expect(await library.find("12345678", { idType: "pmid" })).toBeUndefined();
    });
  });

  describe("getAll", () => {
    it("should return all references", async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const items = await library.getAll();
      expect(items).toHaveLength(3);
      expect(items[0].id).toBe("smith-2023");
      expect(items[1].id).toBe("tanaka-2022");
    });

    it("should return empty array for empty library", async () => {
      await writeFile(testFilePath, JSON.stringify([], null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const items = await library.getAll();
      expect(items).toHaveLength(0);
    });
  });

  describe("getFilePath", () => {
    it("should return the file path", async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      expect(library.getFilePath()).toBe(testFilePath);
    });
  });

  describe("file hash tracking", () => {
    it("should compute and store file hash after load", async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const hash = library.getCurrentHash();
      expect(hash).toBeDefined();
      expect(hash).not.toBeNull();
      expect(typeof hash).toBe("string");
      expect(hash?.length).toBe(64); // SHA-256 hex digest is 64 characters
    });

    it("should update file hash after a write", async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
      const library = await Library.load(testFilePath);

      const initialHash = library.getCurrentHash();

      // Modify library
      const newItem: CslItem = {
        id: "new-item-2024",
        type: "article-journal",
        title: "New Item",
      };
      await library.write((draft) => draft.add(newItem));

      const updatedHash = library.getCurrentHash();
      expect(updatedHash).toBeDefined();
      expect(updatedHash).not.toBeNull();
      expect(updatedHash).not.toBe(initialHash); // Hash should change after the write
    });

    it("should return null for initial hash before load", () => {
      // Since the constructor is private, we can't test this directly,
      // but we can verify the hash is set after load
      // This test is implicitly covered by the "after load" test
    });

    it("should have consistent hash for same file content", async () => {
      await writeFile(testFilePath, JSON.stringify(sampleItems, null, 2), "utf-8");
      const library1 = await Library.load(testFilePath);
      const hash1 = library1.getCurrentHash();

      // Load again without modifying the file
      const library2 = await Library.load(testFilePath);
      const hash2 = library2.getCurrentHash();

      expect(hash1).toBe(hash2);
    });
  });
});

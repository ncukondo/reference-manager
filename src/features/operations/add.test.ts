import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { addReferences } from "./add.js";

// Mock the importer module
vi.mock("../import/importer.js", () => ({
  importFromInputs: vi.fn(),
}));

// Mock the attachments add module
vi.mock("./attachments/add.js", () => ({
  addAttachment: vi.fn(),
}));

import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import { importFromInputs } from "../import/importer.js";
import { addAttachment } from "./attachments/add.js";

const mockedImportFromInputs = vi.mocked(importFromInputs);
const mockedAddAttachment = vi.mocked(addAttachment);

describe("addReferences", () => {
  let library: InMemoryLibrary;

  const createItem = (
    id: string,
    options?: { doi?: string; title?: string; uuid?: string }
  ): CslItem => {
    // Extract author and year from id (e.g., "Smith-2020" -> author: Smith, year: 2020)
    const match = id.match(/^([A-Za-z]+)-(\d{4})/);
    const authorName = match?.[1] ?? undefined;
    const year = match?.[2] ? Number.parseInt(match[2], 10) : undefined;

    return {
      id,
      type: "article",
      title: options?.title ?? "Test Article",
      DOI: options?.doi,
      ...(authorName && { author: [{ family: authorName }] }),
      ...(year && { issued: { "date-parts": [[year]] } }),
      custom: {
        uuid: uuidOf(options?.uuid ?? id),
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
      },
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockedAddAttachment.mockResolvedValue({ success: true, filename: "test.md" });

    library = new InMemoryLibrary();
  });

  describe("items the schema rejects (#121)", () => {
    it("should report the invalid item as failed and add and save the others", async () => {
      const dir = await mkdtemp(join(tmpdir(), "add-test-"));
      try {
        const libraryPath = join(dir, "library.json");
        const library = await Library.load(libraryPath);
        const bad = { ...createItem("Bad-2021"), volume: 12 } as unknown as CslItem;
        mockedImportFromInputs.mockResolvedValue({
          results: [
            { success: true, item: createItem("Good-2020"), source: "refs.bib" },
            { success: true, item: bad, source: "refs.bib" },
            { success: true, item: createItem("Good-2022"), source: "refs.bib" },
          ],
        });

        const result = await addReferences(["refs.bib"], library, { force: true });

        expect(result.added.map((i) => i.id)).toEqual(["Good-2020", "Good-2022"]);
        expect(result.failed).toEqual([
          {
            source: "refs.bib",
            reason: "validation_error",
            error: expect.stringContaining("[Bad-2021] volume"),
          },
        ]);
        const ids = ["Good-2020", "Good-2022"];
        expect((await library.getAll()).map((i) => i.id)).toEqual(ids);
        const saved = JSON.parse(await readFile(libraryPath, "utf-8")) as CslItem[];
        expect(saved.map((i) => i.id)).toEqual(ids);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    // #157
    it("should report an unknown type and an impossible date as failed", async () => {
      mockedImportFromInputs.mockResolvedValue({
        results: [
          { success: true, item: { ...createItem("T-2020"), type: "nonsense" }, source: "a.json" },
          {
            success: true,
            item: { ...createItem("D-2020"), issued: { "date-parts": [[2021, 13, 45]] } },
            source: "a.json",
          },
          { success: true, item: createItem("Good-2020"), source: "a.json" },
        ],
      });

      const result = await addReferences(["a.json"], library, { force: true });

      expect(result.added.map((i) => i.id)).toEqual(["Good-2020"]);
      expect(result.failed.map(({ reason, error }) => [reason, error])).toEqual([
        [
          "validation_error",
          expect.stringContaining('[T-2020] type: "nonsense" is not a CSL type'),
        ],
        ["validation_error", expect.stringContaining("[D-2020] issued: month 13")],
      ]);
    });

    it("should not name an item without id by an id that it was not given", async () => {
      const { id: _id, ...noId } = createItem("x");
      mockedImportFromInputs.mockResolvedValue({
        results: [
          { success: true, item: { ...noId, type: "nonsense" } as CslItem, source: "a.json" },
        ],
      });

      const result = await addReferences(["a.json"], library, { force: true });

      const [failure] = result.failed;
      expect(failure?.error).toContain('(no id, title "Test Article") type');
      expect(failure?.error).not.toMatch(/\[[^\]]*\] type/);
    });

    it("should still propagate other errors from the library", async () => {
      library.saveError = new Error("disk on fire");
      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: createItem("Good-2020"), source: "refs.bib" }],
      });

      await expect(addReferences(["refs.bib"], library, {})).rejects.toThrow("disk on fire");
    });
  });

  describe("basic operations", () => {
    it("should add a single reference successfully", async () => {
      const newItem = createItem("Smith-2020", { doi: "10.1234/new" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/new" }],
      });

      const result = await addReferences(["10.1234/new"], library, {});

      expect(result.added).toHaveLength(1);
      expect(result.added[0]).toEqual({
        source: "10.1234/new",
        id: "Smith-2020", // Original ID is preserved
        uuid: uuidOf("Smith-2020"), // UUID from the added item
        title: "Test Article",
      });
      expect(result.failed).toHaveLength(0);
      expect(result.skipped).toHaveLength(0);
      expect(library.saves).toBe(1);
    });

    // As after `ref export`, a change and `ref add`: two references with one uuid could not be told apart
    it("should give a new uuid to a reference whose uuid the library has", async () => {
      library = new InMemoryLibrary([createItem("Smith-2020", { title: "Original" })]);
      const copy = createItem("Smith-2020-copy", { title: "Changed", uuid: "Smith-2020" });
      const second = createItem("Jones-2021", { uuid: "Smith-2020" });
      mockedImportFromInputs.mockResolvedValue({
        results: [
          { success: true, item: copy, source: "copy.json" },
          { success: true, item: second, source: "copy.json" },
        ],
      });

      const result = await addReferences(["copy.json"], library, { force: true });

      const uuids = library.items.map((item) => item.custom?.uuid);
      expect(uuids[0]).toBe(uuidOf("Smith-2020"));
      expect(new Set(uuids).size).toBe(3);
      expect(result.added.map(({ uuid }) => uuid)).toEqual(uuids.slice(1));
    });

    // Before, a reference with the uuid of one in the library was never its duplicate
    it("should treat one's own export as a duplicate by its identifiers", async () => {
      library = new InMemoryLibrary([createItem("Smith-2020", { doi: "10.1234/a" })]);
      const exported = createItem("Smith-2020", { doi: "10.1234/a" });
      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: exported, source: "export.json" }],
      });

      const result = await addReferences(["export.json"], library, {});

      expect(result.added).toHaveLength(0);
      expect(result.skipped).toEqual([
        { source: "export.json", existingId: "Smith-2020", duplicateType: "doi" },
      ]);
      expect(library.items).toHaveLength(1);
    });

    it("should add one's own export with --force, without the attachments of the original", async () => {
      const attachments = {
        directory: "Smith-2020-aaaa",
        files: [{ filename: "a.pdf", role: "fulltext" }],
      };
      const original = createItem("Smith-2020", { doi: "10.1234/a" });
      library = new InMemoryLibrary([{ ...original, custom: { ...original.custom, attachments } }]);
      const exported = library.items[0] as CslItem;
      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: exported, source: "export.json" }],
      });

      const result = await addReferences(["export.json"], library, { force: true });

      expect(result.added).toHaveLength(1);
      const [kept, copy] = library.items;
      expect(kept?.custom?.attachments).toEqual(attachments);
      expect(copy?.custom?.uuid).not.toBe(kept?.custom?.uuid);
      expect(copy?.custom?.attachments).toBeUndefined();
    });

    it("should add multiple references successfully", async () => {
      const item1 = createItem("Smith-2020", { doi: "10.1234/a" });
      const item2 = createItem("Jones-2021", { doi: "10.1234/b" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          { success: true, item: item1, source: "10.1234/a" },
          { success: true, item: item2, source: "10.1234/b" },
        ],
      });

      const result = await addReferences(["10.1234/a", "10.1234/b"], library, {});

      expect(result.added).toHaveLength(2);
      expect(result.failed).toHaveLength(0);
      expect(result.skipped).toHaveLength(0);
    });

    it("should return empty result when no inputs provided", async () => {
      mockedImportFromInputs.mockResolvedValue({ results: [] });

      const result = await addReferences([], library, {});

      expect(result.added).toHaveLength(0);
      expect(result.failed).toHaveLength(0);
      expect(result.skipped).toHaveLength(0);
      expect(library.saves).toBe(0);
    });
  });

  describe("import failures", () => {
    it("should report failed imports with reason", async () => {
      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: false, error: "Not found", source: "99999999", reason: "not_found" }],
      });

      const result = await addReferences(["99999999"], library, {});

      expect(result.added).toHaveLength(0);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]).toEqual({
        source: "99999999",
        error: "Not found",
        reason: "not_found",
      });
      expect(result.skipped).toHaveLength(0);
    });

    it("should handle mixed success and failure", async () => {
      const successItem = createItem("Smith-2020", { doi: "10.1234/good" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          { success: true, item: successItem, source: "10.1234/good" },
          { success: false, error: "Not found", source: "99999999", reason: "not_found" },
        ],
      });

      const result = await addReferences(["10.1234/good", "99999999"], library, {});

      expect(result.added).toHaveLength(1);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].reason).toBe("not_found");
    });
  });

  describe("duplicate detection", () => {
    it("should skip duplicates when force is false", async () => {
      // Existing item with DOI
      library = new InMemoryLibrary([createItem("Existing-2020", { doi: "10.1234/existing" })]);

      // New item with same DOI
      const newItem = createItem("New-2021", { doi: "10.1234/existing" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/existing" }],
      });

      const result = await addReferences(["10.1234/existing"], library, {
        force: false,
      });

      expect(result.added).toHaveLength(0);
      expect(result.skipped).toHaveLength(1);
      expect(result.skipped[0]).toEqual({
        source: "10.1234/existing",
        existingId: "Existing-2020",
        duplicateType: "doi",
      });
    });

    it("should add duplicates when force is true", async () => {
      library = new InMemoryLibrary([createItem("Existing-2020", { doi: "10.1234/existing" })]);

      const newItem = createItem("New-2021", { doi: "10.1234/existing" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/existing" }],
      });

      const result = await addReferences(["10.1234/existing"], library, {
        force: true,
      });

      expect(result.added).toHaveLength(1);
      expect(result.skipped).toHaveLength(0);
    });
  });

  describe("ID collision resolution", () => {
    it("should resolve original ID collision by appending suffix and report change", async () => {
      // Existing item with lowercase ID
      library = new InMemoryLibrary([
        createItem("smith-2020", { doi: "10.1234/a", title: "Article A" }),
      ]);

      // New item with original ID that collides (case-sensitive match)
      const newItem = createItem("smith-2020", { doi: "10.1234/b", title: "Article B" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/b" }],
      });

      const result = await addReferences(["10.1234/b"], library, {});

      expect(result.added).toHaveLength(1);
      expect(result.added[0].id).toBe("smith-2020a");
      // Original ID collision should be reported
      expect(result.added[0].idChanged).toBe(true);
      expect(result.added[0].originalId).toBe("smith-2020");
    });

    it("should handle multiple ID collisions with original ID", async () => {
      library = new InMemoryLibrary([
        createItem("smith-2020", { doi: "10.1234/a", title: "Article A" }),
        createItem("smith-2020a", { doi: "10.1234/b", title: "Article B" }),
        createItem("smith-2020b", { doi: "10.1234/c", title: "Article C" }),
      ]);

      // New item with original ID that collides
      const newItem = createItem("smith-2020", { doi: "10.1234/d", title: "Article D" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/d" }],
      });

      const result = await addReferences(["10.1234/d"], library, {});

      expect(result.added).toHaveLength(1);
      expect(result.added[0].id).toBe("smith-2020c");
      // Original ID collision should be reported
      expect(result.added[0].idChanged).toBe(true);
      expect(result.added[0].originalId).toBe("smith-2020");
    });

    it("should preserve original ID when no collision", async () => {
      const newItem = createItem("my-custom-key", { doi: "10.1234/unique" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/unique" }],
      });

      const result = await addReferences(["10.1234/unique"], library, {});

      expect(result.added).toHaveLength(1);
      // Original ID should be preserved as-is
      expect(result.added[0].id).toBe("my-custom-key");
      expect(result.added[0].idChanged).toBeUndefined();
      expect(result.added[0].originalId).toBeUndefined();
    });

    it("should NOT report idChanged when generated ID collides (no original ID)", async () => {
      library = new InMemoryLibrary([
        createItem("smith-2020", { doi: "10.1234/a", title: "Article A" }),
      ]);

      // New item without original ID (empty string)
      const newItem: CslItem = {
        id: "", // No original ID
        type: "article",
        title: "Article B",
        DOI: "10.1234/b",
        author: [{ family: "Smith" }],
        issued: { "date-parts": [[2020]] },
      };

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/b" }],
      });

      const result = await addReferences(["10.1234/b"], library, {});

      expect(result.added).toHaveLength(1);
      // Generated ID collision - suffix added but NOT reported
      expect(result.added[0].id).toBe("smith-2020a");
      expect(result.added[0].idChanged).toBeUndefined();
      expect(result.added[0].originalId).toBeUndefined();
    });

    it("should generate ID when original ID is undefined", async () => {
      // New item without id property
      const newItem: CslItem = {
        type: "article",
        title: "Test Article",
        DOI: "10.1234/test",
        author: [{ family: "Jones" }],
        issued: { "date-parts": [[2021]] },
      } as CslItem;

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/test" }],
      });

      const result = await addReferences(["10.1234/test"], library, {});

      expect(result.added).toHaveLength(1);
      // ID should be generated from author-year
      expect(result.added[0].id).toBe("jones-2021");
      expect(result.added[0].idChanged).toBeUndefined();
      expect(result.added[0].originalId).toBeUndefined();
    });
  });

  describe("on the current content of the library", () => {
    /** Another process adds a reference while this one is fetching metadata. */
    const importWhileAnotherProcessAdds = (other: CslItem, imported: CslItem[]) =>
      mockedImportFromInputs.mockImplementation(async () => {
        library.changeExternally((draft) => draft.add(other));
        return { results: imported.map((item) => ({ success: true, item, source: item.id })) };
      });

    it("should skip a reference that was added during the import", async () => {
      const doi = "10.1234/same";
      importWhileAnotherProcessAdds(createItem("Other-2020", { doi }), [
        createItem("New-2021", { doi }),
      ]);

      const result = await addReferences(["10.1234/same"], library, {});

      expect(result.skipped).toMatchObject([{ existingId: "Other-2020", duplicateType: "doi" }]);
      expect(library.items.map((item) => item.id)).toEqual(["Other-2020"]);
    });

    it("should not reuse an id that was taken during the import", async () => {
      importWhileAnotherProcessAdds(createItem("Smith-2020", { uuid: "other" }), [
        createItem("Smith-2020", { title: "Another title" }),
      ]);

      const result = await addReferences(["refs.json"], library, { force: true });

      expect(result.added).toMatchObject([{ id: "Smith-2020a", originalId: "Smith-2020" }]);
      expect(library.items.map((item) => item.id)).toEqual(["Smith-2020", "Smith-2020a"]);
    });

    it("should give every reference of a batch its own id", async () => {
      const results = [1, 2, 3].map((n) => ({
        success: true as const,
        item: createItem("Smith-2020", { uuid: `uuid-${n}`, title: `Title ${n}` }),
        source: `${n}`,
      }));
      mockedImportFromInputs.mockResolvedValue({ results });

      const result = await addReferences(["refs.json"], library, {});

      expect(result.added.map((item) => item.id)).toEqual([
        "Smith-2020",
        "Smith-2020a",
        "Smith-2020b",
      ]);
      expect(library.saves).toBe(1);
    });
  });

  describe("duplicates within one batch", () => {
    const importItems = (items: CslItem[]) =>
      mockedImportFromInputs.mockResolvedValue({
        results: items.map((item) => ({ success: true as const, item, source: item.id })),
      });

    it("should skip a later item that duplicates an earlier one, as a duplicate in the library", async () => {
      const doi = "10.1234/twice";
      importItems([
        createItem("First-2020", { doi }),
        createItem("Other-2021", { doi: "10.1234/other" }),
        createItem("Second-2020", { doi: `https://doi.org/${doi}`, uuid: "second" }),
      ]);

      const result = await addReferences(["refs.json"], library, {});

      expect(result.added.map((item) => item.id)).toEqual(["First-2020", "Other-2021"]);
      expect(result.skipped).toEqual([
        {
          source: "Second-2020",
          existingId: "First-2020",
          duplicateType: "doi",
          inSameInput: true,
        },
      ]);
      expect(library.items.map((item) => item.id)).toEqual(["First-2020", "Other-2021"]);
    });

    it("should compare with the library first", async () => {
      const doi = "10.1234/known";
      await library.write((draft) => draft.add(createItem("Known-2019", { doi })));
      importItems([createItem("First-2020", { doi }), createItem("Second-2020", { doi })]);

      const result = await addReferences(["refs.json"], library, {});

      expect(result.added).toEqual([]);
      expect(result.skipped.map((item) => item.existingId)).toEqual(["Known-2019", "Known-2019"]);
      expect(result.skipped.some((item) => item.inSameInput)).toBe(false);
    });

    it("should compare DOIs without regard to case", async () => {
      importItems([
        createItem("First-2020", { doi: "10.1234/ABC" }),
        createItem("Second-2020", { doi: "doi:10.1234/abc" }),
      ]);

      const result = await addReferences(["refs.json"], library, {});

      expect(result.added.map((item) => item.id)).toEqual(["First-2020"]);
      expect(result.skipped.map((item) => item.existingId)).toEqual(["First-2020"]);
    });

    it("should add them all with force", async () => {
      const doi = "10.1234/twice";
      importItems([createItem("First-2020", { doi }), createItem("Second-2020", { doi })]);

      const result = await addReferences(["refs.json"], library, { force: true });

      expect(result.added.map((item) => item.id)).toEqual(["First-2020", "Second-2020"]);
    });
  });

  describe("library save behavior", () => {
    it("should save library after adding references", async () => {
      const newItem = createItem("Smith-2020");

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "file.json" }],
      });

      await addReferences(["file.json"], library, {});

      expect(library.saves).toBe(1);
    });

    it("should not save library when nothing was added", async () => {
      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: false, error: "Not found", source: "99999999" }],
      });

      await addReferences(["99999999"], library, {});

      expect(library.saves).toBe(0);
    });

    it("should not save when all items are skipped as duplicates", async () => {
      library = new InMemoryLibrary([createItem("Existing-2020", { doi: "10.1234/existing" })]);

      const newItem = createItem("New-2021", { doi: "10.1234/existing" });

      mockedImportFromInputs.mockResolvedValue({
        results: [{ success: true, item: newItem, source: "10.1234/existing" }],
      });

      await addReferences(["10.1234/existing"], library, { force: false });

      expect(library.saves).toBe(0);
    });
  });

  describe("options passing", () => {
    it("should pass format option to importFromInputs", async () => {
      mockedImportFromInputs.mockResolvedValue({ results: [] });

      await addReferences(["input"], library, { format: "bibtex" });

      expect(mockedImportFromInputs).toHaveBeenCalledWith(
        ["input"],
        expect.objectContaining({ format: "bibtex" })
      );
    });

    it("should pass contactEmail option to importFromInputs", async () => {
      mockedImportFromInputs.mockResolvedValue({ results: [] });

      await addReferences(["10.1000/xyz"], library, { contactEmail: "user@example.com" });

      expect(mockedImportFromInputs).toHaveBeenCalledWith(
        ["10.1000/xyz"],
        expect.objectContaining({ contactEmail: "user@example.com" })
      );
    });

    it("should pass pubmedConfig option to importFromInputs", async () => {
      mockedImportFromInputs.mockResolvedValue({ results: [] });

      const pubmedConfig = { email: "test@example.com", apiKey: "key123" };

      await addReferences(["12345678"], library, { pubmedConfig });

      expect(mockedImportFromInputs).toHaveBeenCalledWith(
        ["12345678"],
        expect.objectContaining({ pubmedConfig })
      );
    });
  });

  describe("urlData persistence", () => {
    it("should save fulltext as attachment when urlData is present", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example\n\nContent here",
              warnings: [],
            },
          },
        ],
      });

      await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      // Should have called addAttachment for fulltext
      expect(mockedAddAttachment).toHaveBeenCalledWith(
        library,
        expect.objectContaining({
          identifier: uuidOf("Smith-2024"),
          role: "fulltext",
          attachmentsDirectory: "/tmp/attachments",
        })
      );
    });

    it("should save archive as attachment when urlData has archive", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example",
              archive: { data: "MHTML content", extension: "mhtml" },
              warnings: [],
            },
          },
        ],
      });

      await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      // Should have called addAttachment for both fulltext and archive
      expect(mockedAddAttachment).toHaveBeenCalledTimes(2);
      expect(mockedAddAttachment).toHaveBeenCalledWith(
        library,
        expect.objectContaining({
          role: "fulltext",
        })
      );
      expect(mockedAddAttachment).toHaveBeenCalledWith(
        library,
        expect.objectContaining({
          role: "archive",
        })
      );
    });

    it("should not save urlData when attachmentsDirectory is not provided", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example",
              warnings: [],
            },
          },
        ],
      });

      await addReferences(["https://example.com"], library, {});

      expect(mockedAddAttachment).not.toHaveBeenCalled();
    });

    it("should continue add operation when saveUrlData throws and log warning to stderr", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example",
              warnings: [],
            },
          },
        ],
      });

      // Make addAttachment throw
      mockedAddAttachment.mockRejectedValue(new Error("disk full"));

      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      const result = await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      // The add operation should still succeed despite saveUrlData failure
      expect(result.added).toHaveLength(1);
      expect(result.added[0].id).toBe("Smith-2024");
      expect(result.failed).toHaveLength(0);

      // Error should be logged to stderr
      expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining("disk full"));

      stderrSpy.mockRestore();
    });

    it("should save fulltext with force: true to overwrite existing", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Updated content",
              warnings: [],
            },
          },
        ],
      });

      await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      // fulltext attachment should be saved with force: true
      expect(mockedAddAttachment).toHaveBeenCalledWith(
        library,
        expect.objectContaining({
          role: "fulltext",
          force: true,
        })
      );
    });

    it("should include urlData.warnings in added item", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example",
              warnings: [
                "JavaScript disabled: dynamic content may be missing",
                "Some images failed to load",
              ],
            },
          },
        ],
      });

      const result = await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      expect(result.added).toHaveLength(1);
      expect(result.added[0].warnings).toEqual([
        "JavaScript disabled: dynamic content may be missing",
        "Some images failed to load",
      ]);
    });

    it("should not include warnings field when urlData.warnings is empty", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example",
              warnings: [],
            },
          },
        ],
      });

      const result = await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      expect(result.added).toHaveLength(1);
      expect(result.added[0].warnings).toBeUndefined();
    });

    it("should include saveUrlData error as warning when save fails", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/url" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "https://example.com",
            urlData: {
              fulltext: "# Example",
              warnings: ["Some images failed to load"],
            },
          },
        ],
      });

      // Make addAttachment throw
      mockedAddAttachment.mockRejectedValue(new Error("disk full"));

      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      const result = await addReferences(["https://example.com"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      expect(result.added).toHaveLength(1);
      // Should contain both the original urlData warning and the saveUrlData error
      expect(result.added[0].warnings).toEqual(
        expect.arrayContaining(["Some images failed to load", expect.stringContaining("disk full")])
      );

      stderrSpy.mockRestore();
    });

    it("should not save urlData for non-URL imports", async () => {
      const newItem = createItem("Smith-2024", { doi: "10.1234/normal" });

      mockedImportFromInputs.mockResolvedValue({
        results: [
          {
            success: true,
            item: newItem,
            source: "10.1234/normal",
            // no urlData
          },
        ],
      });

      await addReferences(["10.1234/normal"], library, {
        attachmentsDirectory: "/tmp/attachments",
      });

      expect(mockedAddAttachment).not.toHaveBeenCalled();
    });
  });
});

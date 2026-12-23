import { mkdir } from "node:fs/promises";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { applyFixAction, getFixActionsForFinding } from "./fix-actions.js";
import type { CheckFinding } from "./types.js";

// Mock fetcher for metadata update
vi.mock("../import/fetcher.js", () => ({
  fetchDoi: vi.fn(),
  fetchPmids: vi.fn(),
}));

describe("getFixActionsForFinding", () => {
  it("should return retraction actions for retracted finding", () => {
    const finding: CheckFinding = {
      type: "retracted",
      message: "This article was retracted on 2024-06-01",
      details: { retractionDoi: "10.1234/retraction", retractionDate: "2024-06-01" },
    };

    const actions = getFixActionsForFinding(finding);

    expect(actions).toHaveLength(4);
    expect(actions.map((a) => a.type)).toEqual([
      "add_retracted_tag",
      "add_retraction_note",
      "remove_from_library",
      "skip",
    ]);
  });

  it("should return version change actions for version_changed finding", () => {
    const finding: CheckFinding = {
      type: "version_changed",
      message: "Published version available: 10.5678/published",
      details: { newDoi: "10.5678/published" },
    };

    const actions = getFixActionsForFinding(finding);

    expect(actions).toHaveLength(4);
    // The additive option is listed first: overwriting in place changes what the preprint's
    // citation key resolves to (#108).
    expect(actions.map((a) => a.type)).toEqual([
      "add_published_and_supersede",
      "update_from_published",
      "add_version_tag",
      "skip",
    ]);
  });

  it("should return concern actions for expression of concern finding", () => {
    const finding: CheckFinding = {
      type: "concern",
      message: "Expression of concern issued",
    };

    const actions = getFixActionsForFinding(finding);

    expect(actions).toHaveLength(3);
    expect(actions.map((a) => a.type)).toEqual(["add_concern_tag", "add_concern_note", "skip"]);
  });

  it("should return empty actions for ok finding", () => {
    const finding: CheckFinding = {
      type: "ok",
      message: "No issues found",
    };

    const actions = getFixActionsForFinding(finding);

    expect(actions).toHaveLength(0);
  });

  it("should include a label for each action", () => {
    const finding: CheckFinding = {
      type: "retracted",
      message: "Retracted",
      details: { retractionDoi: "10.1234/retraction" },
    };

    const actions = getFixActionsForFinding(finding);
    for (const action of actions) {
      expect(action.label).toBeTruthy();
      expect(typeof action.label).toBe("string");
    }
  });
});

describe("the findings of #199", () => {
  const item: CslItem = {
    id: "ref",
    type: "article-journal",
    DOI: "10.1234/x",
    custom: { uuid: uuidOf("1") },
  };
  const details = { retractionDoi: "10.1234/notice", retractionDate: "2024-06-01" };

  it.each([
    ["withdrawn", "withdrawn", "withdrawal", "WITHDRAWN"],
    ["removed", "removed", "removal", "REMOVED BY PUBLISHER"],
    ["partially_retracted", "partially-retracted", "retraction", "PARTIALLY RETRACTED"],
  ] as const)(
    "offers a tag and a note that say what happened: %s",
    async (type, tag, noun, note) => {
      const finding: CheckFinding = { type, message: "Message", details };
      const actions = getFixActionsForFinding(finding);
      expect(actions.slice(0, 2)).toEqual([
        { type: "add_retracted_tag", label: `Add tag "${tag}"` },
        { type: "add_retraction_note", label: `Add note with ${noun} details` },
      ]);

      const library = new InMemoryLibrary([item]);
      await applyFixAction(library, item, finding, "add_retracted_tag");
      expect(library.items[0]?.custom?.tags).toEqual([tag]);
      await applyFixAction(library, library.items[0] as CslItem, finding, "add_retraction_note");
      expect(library.items[0]?.note).toBe(`${note}. Date: 2024-06-01. DOI: 10.1234/notice`);
    }
  );

  it("offers to remove the reference if nothing of the article stands", () => {
    const offersRemoval = (type: CheckFinding["type"]) =>
      getFixActionsForFinding({ type, message: "" }).some((a) => a.type === "remove_from_library");
    expect(offersRemoval("withdrawn")).toBe(true);
    expect(offersRemoval("removed")).toBe(true);
    expect(offersRemoval("partially_retracted")).toBe(false);
  });

  it.each([
    ["new_version", "new version", "has-new-version"],
    ["new_edition", "new edition", "has-new-edition"],
  ])("does not call a %s the published version", async (updateType, noun, tag) => {
    const finding: CheckFinding = {
      type: "version_changed",
      message: "Message",
      details: { newDoi: "10.1234/x.v2", updateType },
    };
    expect(getFixActionsForFinding(finding).map(({ label }) => label)).toEqual([
      `Add ${noun} as a new record, supersede this one`,
      `Update metadata from ${noun}`,
      `Add tag "${tag}"`,
      "Skip",
    ]);

    const other = { ...item, id: "v2", DOI: "10.1234/x.v2", custom: { uuid: uuidOf("2") } };
    const library = new InMemoryLibrary([item, other]);
    await applyFixAction(library, item, finding, "add_version_tag");
    expect(library.items[0]?.custom?.tags).toEqual([tag]);
    const tagged = library.items[0] as CslItem;
    const result = await applyFixAction(library, tagged, finding, "add_published_and_supersede");
    expect(result.applied).toBe(true);
    expect(library.items[0]?.custom).toMatchObject({
      superseded_by: uuidOf("2"),
      superseded_reason: "other",
    });
  });
});

describe("applyFixAction", () => {
  let library: InMemoryLibrary;

  const baseItem: CslItem = {
    id: "test-2024",
    type: "article-journal",
    title: "Test Article",
    DOI: "10.1234/test",
    custom: { uuid: uuidOf("1"), tags: ["existing-tag"] },
  };

  /** The reference as it is in the library now. */
  const saved = () => library.items[0] as CslItem;

  beforeEach(() => {
    vi.clearAllMocks();
    library = new InMemoryLibrary([baseItem]);
  });

  describe("add_retracted_tag", () => {
    it("should add 'retracted' tag to reference", async () => {
      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
        details: { retractionDoi: "10.1234/retraction" },
      };

      const result = await applyFixAction(library, baseItem, finding, "add_retracted_tag");

      expect(result.applied).toBe(true);
      expect(saved().custom?.tags).toEqual(["existing-tag", "retracted"]);
      expect(library.saves).toBe(1);
    });

    it("should not duplicate tag if already present", async () => {
      const itemWithTag: CslItem = {
        ...baseItem,
        custom: { uuid: uuidOf("1"), tags: ["retracted"] },
      };
      library = new InMemoryLibrary([itemWithTag]);

      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
      };

      const result = await applyFixAction(library, itemWithTag, finding, "add_retracted_tag");

      expect(result.applied).toBe(true);
      expect(saved().custom?.tags).toEqual(["retracted"]);
    });

    it("should create tags array if custom has no tags", async () => {
      const itemNoTags: CslItem = {
        ...baseItem,
        custom: { uuid: uuidOf("1") },
      };
      library = new InMemoryLibrary([itemNoTags]);

      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
      };

      const result = await applyFixAction(library, itemNoTags, finding, "add_retracted_tag");

      expect(result.applied).toBe(true);
      expect(saved().custom?.tags).toEqual(["retracted"]);
    });
  });

  describe("add_retraction_note", () => {
    it("should add retraction details to note field", async () => {
      const finding: CheckFinding = {
        type: "retracted",
        message: "This article was retracted on 2024-06-01",
        details: { retractionDoi: "10.1234/retraction", retractionDate: "2024-06-01" },
      };

      const result = await applyFixAction(library, baseItem, finding, "add_retraction_note");

      expect(result.applied).toBe(true);
      expect(saved()).toMatchObject({
        note: expect.stringContaining("RETRACTED"),
      });
      expect(library.saves).toBe(1);
    });

    it("should append to existing note", async () => {
      const itemWithNote: CslItem = {
        ...baseItem,
        note: "Existing note content",
      };
      library = new InMemoryLibrary([itemWithNote]);

      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
        details: { retractionDoi: "10.1234/retraction" },
      };

      const result = await applyFixAction(library, itemWithNote, finding, "add_retraction_note");

      expect(result.applied).toBe(true);
      const noteValue = saved().note;
      expect(noteValue).toContain("Existing note content");
      expect(noteValue).toContain("RETRACTED");
    });
  });

  describe("remove_from_library", () => {
    it("should remove reference from library", async () => {
      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
      };

      const result = await applyFixAction(library, baseItem, finding, "remove_from_library");

      expect(result.applied).toBe(true);
      expect(result.removed).toBe(true);
      expect(library.items).toEqual([]);
      expect(library.saves).toBe(1);
    });

    const finding: CheckFinding = { type: "retracted", message: "Retracted" };

    it("should keep the attachments and tell where they are", async () => {
      const tempDir = await mkdtemp(join(tmpdir(), "fix-actions-"));
      try {
        const file = join(tempDir, "a-1", "x.csv");
        await mkdir(dirname(file));
        await writeFile(file, "csv");
        const files = [{ filename: "x.csv", role: "supplement" }];
        const item = { ...baseItem, custom: { attachments: { directory: "a-1", files } } };
        library = new InMemoryLibrary([item as CslItem]);

        const result = await applyFixAction(
          library,
          item as CslItem,
          finding,
          "remove_from_library",
          {
            attachmentsDirectory: tempDir,
            libraryPath: join(tempDir, "library", "library.json"),
            backupDirectory: join(tempDir, "backups"),
          }
        );

        expect(result.message).toMatch(/^Removed test-2024\nFiles left in .*a-1:\n {2}x\.csv$/);
        expect(await readFile(file, "utf-8")).toBe("csv");
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("should remove the reference that was shown if its id occurs twice", async () => {
      const [first, twin] = ["first", "twin"].map((name) => ({
        ...baseItem,
        title: name,
        custom: { uuid: uuidOf(name) },
      })) as [CslItem, CslItem];
      library = new InMemoryLibrary([first, twin]);

      const result = await applyFixAction(library, twin, finding, "remove_from_library");

      expect(result.removed).toBe(true);
      expect(library.items.map(({ title }) => title)).toEqual(["first"]);
    });

    it("should remove nothing if the uuid occurs twice as well", async () => {
      library = new InMemoryLibrary([baseItem, { ...baseItem, title: "Twin" }]);

      const result = await applyFixAction(library, baseItem, finding, "remove_from_library");

      expect(result).toMatchObject({
        applied: false,
        message: expect.stringMatching(/^Not applied: 2 references .* have the same uuid/),
      });
      expect(library.items).toHaveLength(2);
    });

    it("should report failure if removal fails", async () => {
      library = new InMemoryLibrary([]);

      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
      };

      const result = await applyFixAction(library, baseItem, finding, "remove_from_library");

      expect(result.applied).toBe(false);
      expect(library.saves).toBe(0);
    });
  });

  describe("update_from_published", () => {
    it("should fetch and update metadata from published DOI", async () => {
      const { fetchDoi } = await import("../import/fetcher.js");
      const mockFetch = vi.mocked(fetchDoi);
      mockFetch.mockResolvedValueOnce({
        success: true,
        item: {
          id: "published-2024",
          type: "article-journal",
          title: "Published Title",
          DOI: "10.5678/published",
          "container-title": "Nature",
          volume: "100",
          page: "1-10",
        },
      });

      const finding: CheckFinding = {
        type: "version_changed",
        message: "Published version available",
        details: { newDoi: "10.5678/published" },
      };

      const result = await applyFixAction(library, baseItem, finding, "update_from_published");

      expect(result.applied).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith("10.5678/published", {});
      expect(saved()).toMatchObject({
        DOI: "10.5678/published",
        title: "Published Title",
        "container-title": "Nature",
      });
      expect(library.saves).toBe(1);
    });

    it("should send the user's contact address with the DOI request (#162)", async () => {
      const { fetchDoi } = await import("../import/fetcher.js");
      const mockFetch = vi.mocked(fetchDoi);
      mockFetch.mockResolvedValue({ success: false, error: "Not found", reason: "not_found" });
      const finding: CheckFinding = {
        type: "version_changed",
        message: "Published version available",
        details: { newDoi: "10.5678/published" },
      };
      const contact = { email: "user@example.com" };

      for (const action of ["update_from_published", "add_published_and_supersede"] as const) {
        mockFetch.mockClear();
        await applyFixAction(library, baseItem, finding, action, undefined, contact);
        expect(mockFetch).toHaveBeenCalledWith("10.5678/published", contact);
      }

      mockFetch.mockClear();
      await applyFixAction(
        library,
        { ...baseItem, DOI: "10.1234/original" },
        { type: "metadata_mismatch", message: "", details: { updatedFields: ["title"] } },
        "update_all_fields",
        undefined,
        contact
      );
      expect(mockFetch).toHaveBeenCalledWith("10.1234/original", contact);
    });

    it("should fail if no newDoi in finding details", async () => {
      const finding: CheckFinding = {
        type: "version_changed",
        message: "Published version available",
      };

      const result = await applyFixAction(library, baseItem, finding, "update_from_published");

      expect(result.applied).toBe(false);
      expect(result.message).toContain("No published DOI");
    });

    it("should fail if DOI fetch fails", async () => {
      const { fetchDoi } = await import("../import/fetcher.js");
      const mockFetch = vi.mocked(fetchDoi);
      mockFetch.mockResolvedValueOnce({
        success: false,
        error: "Not found",
        reason: "not_found",
      });

      const finding: CheckFinding = {
        type: "version_changed",
        message: "Published version available",
        details: { newDoi: "10.5678/published" },
      };

      const result = await applyFixAction(library, baseItem, finding, "update_from_published");

      expect(result.applied).toBe(false);
      expect(result.message).toContain("Failed to fetch");
    });
  });

  describe("add_version_tag", () => {
    it("should add 'has-published-version' tag", async () => {
      const finding: CheckFinding = {
        type: "version_changed",
        message: "Published version available",
        details: { newDoi: "10.5678/published" },
      };

      const result = await applyFixAction(library, baseItem, finding, "add_version_tag");

      expect(result.applied).toBe(true);
      expect(saved().custom?.tags).toEqual(["existing-tag", "has-published-version"]);
    });
  });

  describe("add_concern_tag", () => {
    it("should add 'expression-of-concern' tag", async () => {
      const finding: CheckFinding = {
        type: "concern",
        message: "Expression of concern",
      };

      const result = await applyFixAction(library, baseItem, finding, "add_concern_tag");

      expect(result.applied).toBe(true);
      expect(saved().custom?.tags).toEqual(["existing-tag", "expression-of-concern"]);
    });
  });

  describe("add_concern_note", () => {
    it("should add concern details to note field", async () => {
      const finding: CheckFinding = {
        type: "concern",
        message: "Expression of concern issued on 2024-03-01",
      };

      const result = await applyFixAction(library, baseItem, finding, "add_concern_note");

      expect(result.applied).toBe(true);
      expect(saved()).toMatchObject({
        note: expect.stringContaining("EXPRESSION OF CONCERN"),
      });
    });
  });

  describe("metadata findings", () => {
    it("should return metadata actions for metadata_mismatch finding", () => {
      const finding: CheckFinding = {
        type: "metadata_mismatch",
        message: "Local metadata significantly differs from the remote record",
        details: {
          updatedFields: ["title", "author"],
          fieldDiffs: [
            { field: "title", local: "Wrong Title", remote: "Correct Title" },
            { field: "author", local: "Smith", remote: "Brown" },
          ],
        },
      };

      const actions = getFixActionsForFinding(finding);

      expect(actions).toHaveLength(2);
      expect(actions.map((a) => a.type)).toEqual(["update_all_fields", "skip"]);
    });

    it("should return metadata actions for metadata_outdated finding", () => {
      const finding: CheckFinding = {
        type: "metadata_outdated",
        message: "Remote metadata has been updated since import",
        details: {
          updatedFields: ["page", "volume"],
          fieldDiffs: [
            { field: "page", local: null, remote: "123-145" },
            { field: "volume", local: null, remote: "42" },
          ],
        },
      };

      const actions = getFixActionsForFinding(finding);

      expect(actions).toHaveLength(2);
      expect(actions.map((a) => a.type)).toEqual(["update_all_fields", "skip"]);
    });
  });

  describe("null in remote metadata (#121)", () => {
    it.each(["update_all_fields", "update_from_published"] as const)(
      "%s should remove the field and keep the library readable",
      async (action) => {
        const dir = await mkdtemp(join(tmpdir(), "fix-actions-test-"));
        try {
          const libraryPath = join(dir, "library.json");
          const stored = { id: "a", type: "book", DOI: "10.1/a", page: "1-2", language: "en" };
          await writeFile(libraryPath, JSON.stringify([stored]), "utf-8");
          const library = await Library.load(libraryPath);
          const item = (await library.find("a")) as CslItem;
          const { fetchDoi } = await import("../import/fetcher.js");
          vi.mocked(fetchDoi).mockResolvedValueOnce({
            success: true,
            item: { id: "r", type: "book", page: null, language: null } as unknown as CslItem,
          });

          const result = await applyFixAction(
            library,
            item,
            {
              type: "metadata_mismatch",
              message: "",
              details: { updatedFields: ["page", "language"], newDoi: "10.1/b" },
            },
            action
          );

          expect(result.applied).toBe(true);
          const [saved] = JSON.parse(await readFile(libraryPath, "utf-8"));
          expect(saved).not.toHaveProperty("page");
          expect(saved).not.toHaveProperty("language");
          expect(await (await Library.load(libraryPath)).getAll()).toHaveLength(1);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
    );
  });

  describe("update_all_fields", () => {
    it("should fetch DOI and update changed fields", async () => {
      const { fetchDoi } = await import("../import/fetcher.js");
      const mockFetch = vi.mocked(fetchDoi);
      mockFetch.mockResolvedValueOnce({
        success: true,
        item: {
          id: "fetched-2024",
          type: "article-journal",
          title: "Correct Title",
          page: "123-145",
          volume: "42",
          DOI: "10.1234/test",
        },
      });

      const finding: CheckFinding = {
        type: "metadata_outdated",
        message: "Remote metadata has been updated since import",
        details: {
          updatedFields: ["page", "volume"],
          fieldDiffs: [
            { field: "page", local: null, remote: "123-145" },
            { field: "volume", local: null, remote: "42" },
          ],
        },
      };

      const result = await applyFixAction(library, baseItem, finding, "update_all_fields");

      expect(result.applied).toBe(true);
      expect(result.message).toContain("page");
      expect(result.message).toContain("volume");
      expect(saved()).toMatchObject({
        page: "123-145",
        volume: "42",
      });
      expect(library.saves).toBe(1);
    });

    it("should fail if item has no DOI or PMID", async () => {
      const itemNoId: CslItem = {
        id: "no-id-2024",
        type: "article-journal",
        title: "Test",
        custom: { uuid: uuidOf("no-id") },
      };
      library = new InMemoryLibrary([itemNoId]);

      const finding: CheckFinding = {
        type: "metadata_outdated",
        message: "Outdated",
        details: { updatedFields: ["page"] },
      };

      const result = await applyFixAction(library, itemNoId, finding, "update_all_fields");

      expect(result.applied).toBe(false);
      expect(result.message).toContain("No DOI or PMID");
    });

    it("should fetch via PubMed for PMID-only items", async () => {
      const { fetchPmids } = await import("../import/fetcher.js");
      const mockFetchPmids = vi.mocked(fetchPmids);
      mockFetchPmids.mockResolvedValueOnce([
        {
          pmid: "12345678",
          success: true,
          item: {
            id: "fetched-pmid",
            type: "article-journal",
            title: "Updated Title",
            page: "100-110",
            volume: "5",
          },
        },
      ]);

      const pmidItem: CslItem = {
        id: "pmid-2024",
        type: "article-journal",
        title: "Old Title",
        PMID: "12345678",
        custom: { uuid: uuidOf("pmid") },
      };
      library = new InMemoryLibrary([pmidItem]);

      const finding: CheckFinding = {
        type: "metadata_outdated",
        message: "Outdated",
        details: { updatedFields: ["page", "volume"] },
      };

      const result = await applyFixAction(library, pmidItem, finding, "update_all_fields");

      expect(result.applied).toBe(true);
      expect(result.message).toContain("page");
      expect(result.message).toContain("volume");
      expect(saved()).toMatchObject({ page: "100-110", volume: "5" });
    });

    it("should fail if PubMed fetch fails for PMID-only items", async () => {
      const { fetchPmids } = await import("../import/fetcher.js");
      const mockFetchPmids = vi.mocked(fetchPmids);
      mockFetchPmids.mockResolvedValueOnce([
        {
          pmid: "12345678",
          success: false,
          error: "Not found",
          reason: "not_found",
        },
      ]);

      const pmidItem: CslItem = {
        id: "pmid-fail-2024",
        type: "article-journal",
        title: "Title",
        PMID: "12345678",
        custom: { uuid: uuidOf("pmid-fail") },
      };
      library = new InMemoryLibrary([pmidItem]);

      const finding: CheckFinding = {
        type: "metadata_outdated",
        message: "Outdated",
        details: { updatedFields: ["page"] },
      };

      const result = await applyFixAction(library, pmidItem, finding, "update_all_fields");

      expect(result.applied).toBe(false);
      expect(result.message).toContain("Failed to fetch metadata for PMID");
    });

    it("should fail if DOI fetch fails", async () => {
      const { fetchDoi } = await import("../import/fetcher.js");
      const mockFetch = vi.mocked(fetchDoi);
      mockFetch.mockResolvedValueOnce({
        success: false,
        error: "Not found",
        reason: "not_found",
      });

      const finding: CheckFinding = {
        type: "metadata_mismatch",
        message: "Mismatch",
        details: { updatedFields: ["title"] },
      };

      const result = await applyFixAction(library, baseItem, finding, "update_all_fields");

      expect(result.applied).toBe(false);
      expect(result.message).toContain("Failed to fetch");
    });
  });

  it("should say so if another process has removed the reference", async () => {
    library = new InMemoryLibrary([]);

    const result = await applyFixAction(
      library,
      baseItem,
      { type: "retracted", message: "Retracted" },
      "add_retracted_tag"
    );

    expect(result).toEqual({
      applied: false,
      message: "Reference test-2024 does not exist any more",
      gone: true,
    });
  });

  describe("after another process has given the id to another reference", () => {
    const retracted: CheckFinding = { type: "retracted", message: "Retracted" };
    const actions = ["remove_from_library", "add_retracted_tag"] as const;

    it.each(actions)("%s should change the one that was shown", async (action) => {
      const shown = { ...baseItem, custom: { uuid: uuidOf("shown") } } as CslItem;
      library = new InMemoryLibrary([shown]);
      library.changeExternally((draft) => {
        draft.update(shown, { id: "renamed" });
        draft.add({ id: baseItem.id, type: "book", title: "Other" });
      });

      expect(await applyFixAction(library, shown, retracted, action)).toMatchObject({
        applied: true,
      });
      const other = library.items.find(({ title }) => title === "Other");
      expect(other?.custom?.tags).toBeUndefined();
      expect(library.items).toHaveLength(action === "remove_from_library" ? 1 : 2);
    });

    // Without a uuid in the file, reading it again makes up another one, and only the id is left
    it.each(actions)("%s should not touch the other one without uuids", async (action) => {
      const dir = await mkdtemp(join(tmpdir(), "fix-actions-test-"));
      try {
        const path = join(dir, "library.json");
        const shownItem = { id: "a", type: "book", title: "Shown" };
        await writeFile(path, JSON.stringify([shownItem]));
        const fileLibrary = await Library.load(path);
        const shown = (await fileLibrary.find("a")) as CslItem;
        const others = [
          { ...shownItem, title: "Other" },
          { ...shownItem, id: "renamed" },
        ];
        await writeFile(path, JSON.stringify(others));

        expect(await applyFixAction(fileLibrary, shown, retracted, action)).toMatchObject({
          applied: false,
          gone: true,
        });
        expect(JSON.parse(await readFile(path, "utf-8"))).toEqual(others);

        // Still the same one: found by its id
        await writeFile(path, JSON.stringify([others[1], shownItem]));
        expect(await applyFixAction(fileLibrary, shown, retracted, action)).toMatchObject({
          applied: true,
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe("after another command has changed the reference since it was shown", () => {
    const retracted: CheckFinding = { type: "retracted", message: "Retracted" };

    it("should add a tag to the current ones", async () => {
      library.changeExternally((draft) =>
        draft.update(baseItem, { custom: { tags: ["existing-tag", "theirs"] } } as Partial<CslItem>)
      );

      const result = await applyFixAction(library, baseItem, retracted, "add_retracted_tag");

      expect(result).toMatchObject({ applied: true, item: { id: "test-2024" } });
      expect(saved().custom?.tags).toEqual(["existing-tag", "theirs", "retracted"]);
    });

    it("should add a note to the current one", async () => {
      library.changeExternally((draft) => draft.update(baseItem, { note: "Theirs" }));

      await applyFixAction(library, baseItem, retracted, "add_retraction_note");

      expect(saved().note).toBe("Theirs\n\nRETRACTED");
    });

    it("should leave the reference alone if a field to update has changed, and say so", async () => {
      const { fetchDoi } = await import("../import/fetcher.js");
      vi.mocked(fetchDoi).mockResolvedValueOnce({
        success: true,
        item: { id: "x", type: "article-journal", title: "Remote", volume: "2" },
      });
      library.changeExternally((draft) => draft.update(baseItem, { title: "Theirs" }));
      const before = library.items;

      const result = await applyFixAction(
        library,
        baseItem,
        { type: "metadata_mismatch", message: "", details: { updatedFields: ["title", "volume"] } },
        "update_all_fields"
      );

      expect(result).toEqual({
        applied: false,
        message: "Not applied: another command has changed title of test-2024 since the check",
      });
      expect(library.items).toEqual(before);
    });
  });

  it("should say how to tell apart references with one uuid", async () => {
    library = new InMemoryLibrary([baseItem, { ...baseItem, id: "test-copy" }]);

    const result = await applyFixAction(
      library,
      baseItem,
      { type: "retracted", message: "Retracted" },
      "add_retracted_tag"
    );

    expect(result.applied).toBe(false);
    expect(result.message).toMatch(
      /^Not applied: References test-2024, test-copy have the same uuid .*`ref remove <id>`/
    );
  });

  describe("skip", () => {
    it("should do nothing and return applied=true", async () => {
      const finding: CheckFinding = {
        type: "retracted",
        message: "Retracted",
      };

      const result = await applyFixAction(library, baseItem, finding, "skip");

      expect(result.applied).toBe(true);
      expect(result.message).toContain("Skipped");
      expect(library.saves).toBe(0);
    });
  });
});

describe("add_published_and_supersede", () => {
  const preprint: CslItem = {
    id: "preprint-2024",
    type: "article-journal",
    title: "Preprint Title",
    DOI: "10.1234/preprint",
    custom: { uuid: uuidOf("preprint") },
  };

  const finding: CheckFinding = {
    type: "version_changed",
    message: "Published version available: 10.5678/published",
    details: { newDoi: "10.5678/published" },
  };

  let library: InMemoryLibrary;

  /** The reference with this position, as it is now. */
  const at = (index: number) => library.items[index] as CslItem;

  beforeEach(() => {
    vi.clearAllMocks();
    library = new InMemoryLibrary([preprint]);
  });

  it("adds the published version and points the preprint at it", async () => {
    const { fetchDoi } = await import("../import/fetcher.js");
    vi.mocked(fetchDoi).mockResolvedValueOnce({
      success: true,
      item: {
        id: "ignored-id",
        type: "article-journal",
        title: "Published Title",
        DOI: "10.5678/published",
        "container-title": "Nature",
        custom: { uuid: uuidOf("ignored") },
      },
    });

    const result = await applyFixAction(library, at(0), finding, "add_published_and_supersede");

    expect(result.applied).toBe(true);
    expect(result.message).toBe(
      "Added anon-nd-published_title and marked preprint-2024 as superseded by it"
    );
    expect(library.items).toHaveLength(2);
    expect(at(0).custom?.superseded_by).toBe(at(1).custom?.uuid);
    expect(library.saves).toBe(1);
    expect(at(0).custom?.superseded_reason).toBe("published_version");
  });

  // Library.add generates a colliding-safe citation key and a uuid the pointer can target;
  // carrying the fetched ones over would defeat both.
  it("drops the fetched id and custom block before adding", async () => {
    const { fetchDoi } = await import("../import/fetcher.js");
    vi.mocked(fetchDoi).mockResolvedValueOnce({
      success: true,
      item: {
        id: "ignored-id",
        type: "article-journal",
        title: "Published Title",
        DOI: "10.5678/published",
        custom: { uuid: uuidOf("ignored") },
      },
    });

    await applyFixAction(library, at(0), finding, "add_published_and_supersede");

    expect(at(1).id).not.toBe("ignored-id");
    expect(at(1).custom?.uuid).not.toBe(uuidOf("ignored"));
    expect(at(1).DOI).toBe("10.5678/published");
  });

  // Otherwise the fix would create exactly the duplicate this feature exists to resolve.
  it("reuses a published version that is already in the library", async () => {
    const existing: CslItem = {
      id: "already-here",
      type: "article-journal",
      title: "Published Title",
      DOI: "10.5678/published",
      custom: { uuid: uuidOf("existing") },
    };
    library = new InMemoryLibrary([preprint, existing]);

    const { fetchDoi } = await import("../import/fetcher.js");

    const result = await applyFixAction(library, at(0), finding, "add_published_and_supersede");

    expect(result.applied).toBe(true);
    expect(fetchDoi).not.toHaveBeenCalled();
    expect(library.items).toHaveLength(2);
    expect(at(0).custom?.superseded_by).toBe(uuidOf("existing"));
  });

  it("reuses a published version whose DOI is written in another case", async () => {
    const existing: CslItem = {
      id: "already-here",
      type: "article-journal",
      title: "Published Title",
      DOI: "10.5678/PUBLISHED",
      custom: { uuid: uuidOf("existing") },
    };
    library = new InMemoryLibrary([preprint, existing]);

    const { fetchDoi } = await import("../import/fetcher.js");

    const result = await applyFixAction(library, at(0), finding, "add_published_and_supersede");

    expect(result.applied).toBe(true);
    expect(fetchDoi).not.toHaveBeenCalled();
    expect(library.items).toHaveLength(2);
    expect(at(0).custom?.superseded_by).toBe(uuidOf("existing"));
  });

  it("reports a fetch failure without touching the library", async () => {
    const { fetchDoi } = await import("../import/fetcher.js");
    vi.mocked(fetchDoi).mockResolvedValueOnce({ success: false, error: "404 Not Found" } as never);

    const result = await applyFixAction(library, at(0), finding, "add_published_and_supersede");

    expect(result.applied).toBe(false);
    expect(result.message).toContain("Failed to fetch metadata for 10.5678/published");
    expect(library.saves).toBe(0);
  });

  it("reports a finding with no published DOI", async () => {
    const result = await applyFixAction(
      library,
      at(0),
      { type: "version_changed", message: "Published version available" },
      "add_published_and_supersede"
    );

    expect(result.applied).toBe(false);
    expect(result.message).toBe("No published DOI available in finding details");
  });

  // The record was added even though the pointer could not be written; saying "nothing
  // happened" would leave the user unaware of a new entry in their library.
  it("says the record was added when the mark cannot be written", async () => {
    const { fetchDoi } = await import("../import/fetcher.js");
    // Meanwhile another process removes the preprint
    vi.mocked(fetchDoi).mockImplementationOnce(async () => {
      library.changeExternally((draft) => draft.remove("preprint-2024"));
      return {
        success: true,
        item: { id: "x", type: "article-journal", title: "Published", DOI: "10.5678/published" },
      };
    });

    const result = await applyFixAction(library, at(0), finding, "add_published_and_supersede");

    expect(result.applied).toBe(false);
    expect(result.message).toContain("Added anon-nd-published");
    expect(result.message).toContain("could not mark preprint-2024 as superseded (not_found)");
    expect(library.items.map((item) => item.DOI)).toEqual(["10.5678/published"]);
  });
});

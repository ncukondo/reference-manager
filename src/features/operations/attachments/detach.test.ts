/**
 * Tests for attachment detach operation
 */

import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import { type DetachAttachmentOptions, detachAttachment } from "./detach.js";

describe("detachAttachment", () => {
  let tempDir: string;
  let attachmentsBaseDir: string;
  let attachDir: string;
  let library: InMemoryLibrary;
  let mockReference: CslItem;

  /** The reference as it is in the library now. */
  const saved = () => library.items[0];

  beforeEach(async () => {
    tempDir = join(tmpdir(), `refmgr-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    attachmentsBaseDir = join(tempDir, "attachments");
    attachDir = join(attachmentsBaseDir, "Smith-2024-123e4567");

    await mkdir(attachDir, { recursive: true });
    await writeFile(join(attachDir, "fulltext.pdf"), "PDF content");
    await writeFile(join(attachDir, "supplement-table-s1.xlsx"), "Excel content");
    await writeFile(join(attachDir, "notes.md"), "Notes content");

    mockReference = {
      id: "Smith-2024",
      type: "article-journal",
      title: "Test Article",
      author: [{ family: "Smith", given: "John" }],
      issued: { "date-parts": [[2024]] },
      custom: {
        uuid: "123e4567-e89b-42d3-a456-426614174000",
        attachments: {
          directory: "Smith-2024-123e4567",
          files: [
            { filename: "fulltext.pdf", role: "fulltext" },
            { filename: "supplement-table-s1.xlsx", role: "supplement", label: "Table S1" },
            { filename: "notes.md", role: "notes" },
          ],
        },
      },
    };

    library = new InMemoryLibrary([mockReference]);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe("remove from metadata only", () => {
    it("should remove attachment from metadata but keep file", async () => {
      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        filename: "notes.md",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.detached).toEqual(["notes.md"]);
      expect(result.deleted).toEqual([]);

      // File should still exist
      const files = await readdir(attachDir);
      expect(files).toContain("notes.md");

      // Metadata should be updated
      expect(saved()?.custom?.attachments?.files).toHaveLength(2);
      expect(saved()?.custom?.attachments?.files).not.toContainEqual({
        filename: "notes.md",
        role: "notes",
      });
    });
  });

  it("should keep unknown keys of the container and of the remaining files (#128)", async () => {
    const remaining = { filename: "fulltext.pdf", role: "fulltext", "x-sha256": "abc" };
    const existing = {
      directory: "Smith-2024-123e4567",
      "x-synced-at": "2024-02-01",
      files: [remaining, { filename: "notes.md", role: "notes" }],
    };
    library = new InMemoryLibrary([
      { ...mockReference, custom: { ...mockReference.custom, attachments: existing } },
    ]);

    await detachAttachment(library, {
      identifier: "Smith-2024",
      filename: "notes.md",
      attachmentsDirectory: attachmentsBaseDir,
    });

    expect(saved()?.custom?.attachments).toEqual({ ...existing, files: [remaining] });
  });

  describe("delete file with --remove-files", () => {
    it("should remove file from disk when removeFiles=true", async () => {
      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        filename: "notes.md",
        removeFiles: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.detached).toEqual(["notes.md"]);
      expect(result.deleted).toEqual(["notes.md"]);

      // File should be deleted
      const files = await readdir(attachDir);
      expect(files).not.toContain("notes.md");
    });
  });

  describe("remove all files of role with --all", () => {
    it("should detach all files of specified role", async () => {
      // Add another supplement
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            ...mockReference.custom,
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "supplement-table-s1.xlsx", role: "supplement", label: "Table S1" },
                { filename: "supplement-figure-s1.png", role: "supplement", label: "Figure S1" },
                { filename: "notes.md", role: "notes" },
              ],
            },
          },
        },
      ]);
      await writeFile(join(attachDir, "supplement-figure-s1.png"), "PNG content");

      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        role: "supplement",
        all: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.detached).toHaveLength(2);
      expect(result.detached).toContain("supplement-table-s1.xlsx");
      expect(result.detached).toContain("supplement-figure-s1.png");

      // Metadata should only have fulltext and notes
      expect(saved()?.custom?.attachments?.files).toHaveLength(2);
    });

    it("should delete all files of role when removeFiles=true", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            ...mockReference.custom,
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "supplement-table-s1.xlsx", role: "supplement", label: "Table S1" },
                { filename: "supplement-figure-s1.png", role: "supplement", label: "Figure S1" },
                { filename: "notes.md", role: "notes" },
              ],
            },
          },
        },
      ]);
      await writeFile(join(attachDir, "supplement-figure-s1.png"), "PNG content");

      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        role: "supplement",
        all: true,
        removeFiles: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.deleted).toHaveLength(2);

      // Files should be deleted
      const files = await readdir(attachDir);
      expect(files).not.toContain("supplement-table-s1.xlsx");
      expect(files).not.toContain("supplement-figure-s1.png");
    });
  });

  describe("directory cleanup when last file removed", () => {
    it("should delete directory when last file removed with removeFiles=true", async () => {
      // Reference with single file
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [{ filename: "fulltext.pdf", role: "fulltext" }],
            },
          },
        },
      ]);

      // Remove other files from disk
      await rm(join(attachDir, "supplement-table-s1.xlsx"));
      await rm(join(attachDir, "notes.md"));

      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        filename: "fulltext.pdf",
        removeFiles: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.directoryDeleted).toBe(true);

      // Directory should be deleted
      await expect(readdir(attachDir)).rejects.toThrow();
    });

    it("should not delete directory when files remain", async () => {
      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        filename: "notes.md",
        removeFiles: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.directoryDeleted).toBeFalsy();

      // Directory should still exist
      const files = await readdir(attachDir);
      expect(files.length).toBeGreaterThan(0);
    });
  });

  describe("error handling", () => {
    it("should return error when reference not found", async () => {
      library = new InMemoryLibrary([]);

      const options: DetachAttachmentOptions = {
        identifier: "NonExistent",
        filename: "fulltext.pdf",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not found/i);
    });

    it("should return error when file not in metadata", async () => {
      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        filename: "nonexistent.pdf",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not found/i);
    });

    it("should return error when no filename or role specified", async () => {
      const options: DetachAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await detachAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/filename or role/i);
    });

    it("should delete no file when it cannot tell which reference is meant", async () => {
      // A library that has the uuid twice, as `ref add` of an export did before
      library = new InMemoryLibrary([mockReference, { ...mockReference, id: "Smith-2024-copy" }]);

      const result = await detachAttachment(library, {
        identifier: "Smith-2024",
        filename: "notes.md",
        removeFiles: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain("References Smith-2024, Smith-2024-copy have the same uuid");
      expect(result.deleted).toEqual([]);
      expect(await readdir(attachDir)).toContain("notes.md");
      expect(saved()?.custom?.attachments?.files).toHaveLength(3);
    });
  });
  // ADR-018, section 4: files are deleted only if nobody records them when they are set aside
  describe("--remove-files while others write", () => {
    const detach = () =>
      detachAttachment(library, {
        identifier: "Smith-2024",
        filename: "notes.md",
        removeFiles: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

    it("should keep a file that `attach add` saved again under the same name meanwhile", async () => {
      // After the list is saved, before the files are checked
      const write = library.write.bind(library);
      let writes = 0;
      library.write = (async (change, steps) => {
        const result = await write(change, steps);
        if (++writes === 1) {
          library.changeExternally((draft) => {
            const item = draft.find("Smith-2024") as CslItem;
            const attachments = item.custom?.attachments;
            const files = [...(attachments?.files ?? []), { filename: "notes.md", role: "notes" }];
            draft.update("Smith-2024", {
              custom: { attachments: { ...attachments, files } },
            } as Partial<CslItem>);
          });
        }
        return result;
      }) as typeof library.write;

      const result = await detach();

      expect(result.success).toBe(true);
      expect(result.deleted).toEqual([]);
      expect(result.kept).toEqual([
        { filename: "notes.md", reason: "the folder is also used by [Smith-2024]" },
      ]);
      expect(await readdir(attachDir)).toContain("notes.md");
    });

    it("should keep the files of a folder that another reference uses", async () => {
      library = new InMemoryLibrary([
        mockReference,
        {
          id: "Other",
          type: "book",
          custom: {
            uuid: "223e4567-e89b-42d3-a456-426614174000",
            attachments: { directory: "Smith-2024-123e4567", files: [] },
          },
        },
      ]);

      const result = await detach();

      expect(result.deleted).toEqual([]);
      expect(result.kept).toEqual([
        { filename: "notes.md", reason: "the folder is also used by [Other]" },
      ]);
      expect(await readdir(attachDir)).toContain("notes.md");
    });

    it("should delete a detached file that nobody records", async () => {
      const result = await detach();
      expect(result).toMatchObject({ success: true, deleted: ["notes.md"], kept: [] });
      expect(await readdir(attachDir)).not.toContain("notes.md");
    });
  });
});

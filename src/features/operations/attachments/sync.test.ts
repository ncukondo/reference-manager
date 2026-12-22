/**
 * Tests for attachment sync operation
 */

import { access, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import {
  type InferredFile,
  type SyncAttachmentOptions,
  suggestRoleFromContext,
  syncAttachments,
} from "./sync.js";

describe("syncAttachments", () => {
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
          files: [{ filename: "fulltext.pdf", role: "fulltext" }],
        },
      },
    };

    library = new InMemoryLibrary([mockReference]);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe("detect new files", () => {
    it("should detect new files in directory", async () => {
      // Add new file to directory
      await writeFile(join(attachDir, "notes.md"), "Notes content");
      await writeFile(join(attachDir, "supplement-data.csv"), "CSV content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.newFiles).toHaveLength(2);
      expect(result.newFiles).toContainEqual(
        expect.objectContaining({ filename: "notes.md", role: "notes" })
      );
      expect(result.newFiles).toContainEqual(
        expect.objectContaining({
          filename: "supplement-data.csv",
          role: "supplement",
          label: "data",
        })
      );
      expect(result.applied).toBe(false);
    });
  });

  describe("infer role from filename", () => {
    it("should infer fulltext role", async () => {
      await writeFile(join(attachDir, "fulltext.md"), "Markdown content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.newFiles).toContainEqual(
        expect.objectContaining({ filename: "fulltext.md", role: "fulltext" })
      );
    });

    it("should infer supplement role with label", async () => {
      await writeFile(join(attachDir, "supplement-table-s1.xlsx"), "Excel content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.newFiles).toContainEqual(
        expect.objectContaining({
          filename: "supplement-table-s1.xlsx",
          role: "supplement",
          label: "table-s1",
        })
      );
    });

    it("should infer notes role with label", async () => {
      await writeFile(join(attachDir, "notes-reading.md"), "Reading notes");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.newFiles).toContainEqual(
        expect.objectContaining({
          filename: "notes-reading.md",
          role: "notes",
          label: "reading",
        })
      );
    });

    it("should infer draft role", async () => {
      await writeFile(join(attachDir, "draft-v1.pdf"), "Draft content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.newFiles).toContainEqual(
        expect.objectContaining({
          filename: "draft-v1.pdf",
          role: "draft",
          label: "v1",
        })
      );
    });

    it("should use 'other' role for unknown patterns", async () => {
      await writeFile(join(attachDir, "random-file.txt"), "Random content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.newFiles).toContainEqual(
        expect.objectContaining({
          filename: "random-file.txt",
          role: "other",
          label: "random-file",
        })
      );
    });
  });

  describe("detect missing files", () => {
    it("should detect files in metadata but not on disk", async () => {
      // Reference has file in metadata that doesn't exist on disk
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "missing.pdf", role: "supplement" },
              ],
            },
          },
        },
      ]);

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.missingFiles).toEqual(["missing.pdf"]);
    });
  });

  describe("apply changes with --yes", () => {
    it("should add new files to metadata when yes=true", async () => {
      await writeFile(join(attachDir, "notes.md"), "Notes content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);
      expect(library.saves).toBe(1);
      expect(saved()?.custom?.attachments?.files).toHaveLength(2);
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({ filename: "notes.md", role: "notes" })
      );
    });

    it("should not call update when dry-run", async () => {
      await writeFile(join(attachDir, "notes.md"), "Notes content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(false);
      expect(library.saves).toBe(0);
    });
  });

  describe("remove missing with --fix", () => {
    it("should remove missing files from metadata when fix=true", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "missing.pdf", role: "supplement" },
              ],
            },
          },
        },
      ]);

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        fix: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);
      expect(saved()?.custom?.attachments?.files).toHaveLength(1);
      expect(saved()?.custom?.attachments?.files).not.toContainEqual(
        expect.objectContaining({ filename: "missing.pdf" })
      );
    });

    it("should apply both new and fix when both flags set", async () => {
      await writeFile(join(attachDir, "notes.md"), "Notes content");
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "missing.pdf", role: "supplement" },
              ],
            },
          },
        },
      ]);

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        fix: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);
      // Should have fulltext.pdf + notes.md (missing.pdf removed)
      expect(saved()?.custom?.attachments?.files).toHaveLength(2);
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({ filename: "fulltext.pdf" })
      );
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({ filename: "notes.md" })
      );
    });
  });

  describe("no changes", () => {
    it("should report no changes when in sync", async () => {
      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.newFiles).toHaveLength(0);
      expect(result.missingFiles).toHaveLength(0);
      expect(result.applied).toBe(false);
    });
  });

  describe("suggestRoleFromContext", () => {
    it("should suggest fulltext for .pdf when no fulltext exists", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("paper.pdf", existingFiles)).toBe("fulltext");
    });

    it("should suggest notes for .md with an unknown name when no fulltext exists (#179)", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("paper.md", existingFiles)).toBe("notes");
    });

    it("should suggest supplement for .pdf when fulltext already exists", () => {
      const existingFiles: InferredFile[] = [{ filename: "fulltext.pdf", role: "fulltext" }];
      expect(suggestRoleFromContext("mmc1.pdf", existingFiles)).toBe("supplement");
    });

    it("should suggest notes for .md when a fulltext Markdown exists (#179)", () => {
      const existingFiles: InferredFile[] = [{ filename: "fulltext.md", role: "fulltext" }];
      expect(suggestRoleFromContext("readme.md", existingFiles)).toBe("notes");
    });

    it("should suggest fulltext for .pdf when only a fulltext Markdown exists (#154)", () => {
      const existingFiles: InferredFile[] = [{ filename: "fulltext.md", role: "fulltext" }];
      expect(suggestRoleFromContext("paper.pdf", existingFiles)).toBe("fulltext");
    });

    it("should suggest notes for .md when only a fulltext PDF exists (#179)", () => {
      const existingFiles: InferredFile[] = [{ filename: "fulltext.pdf", role: "fulltext" }];
      expect(suggestRoleFromContext("summary.md", existingFiles)).toBe("notes");
    });

    it("should suggest notes for .txt and for upper-case extensions (#179)", () => {
      expect(suggestRoleFromContext("readme.txt", [])).toBe("notes");
      expect(suggestRoleFromContext("MEMO.TXT", [])).toBe("notes");
      expect(suggestRoleFromContext("Summary.MD", [])).toBe("notes");
    });

    it("should suggest supplement for data-like extensions (.xlsx)", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("data.xlsx", existingFiles)).toBe("supplement");
    });

    it("should suggest supplement for data-like extensions (.csv)", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("data.csv", existingFiles)).toBe("supplement");
    });

    it("should suggest supplement for data-like extensions (.tsv)", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("data.tsv", existingFiles)).toBe("supplement");
    });

    it("should suggest supplement for data-like extensions (.zip)", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("archive.zip", existingFiles)).toBe("supplement");
    });

    it("should suggest supplement for data-like extensions (.tar.gz)", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("archive.tar.gz", existingFiles)).toBe("supplement");
    });

    it("should return null for unknown extensions", () => {
      const existingFiles: InferredFile[] = [];
      expect(suggestRoleFromContext("readme.xyz", existingFiles)).toBeNull();
    });

    it("should consider fulltext from existing files (not just metadata)", () => {
      const existingFiles: InferredFile[] = [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "notes.md", role: "notes" },
      ];
      expect(suggestRoleFromContext("another.pdf", existingFiles)).toBe("supplement");
    });

    it("should handle multiple existing fulltext files", () => {
      const existingFiles: InferredFile[] = [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "fulltext.md", role: "fulltext" },
      ];
      expect(suggestRoleFromContext("extra.pdf", existingFiles)).toBe("supplement");
    });
  });

  describe("roleOverrides", () => {
    it("should apply role overrides when yes=true", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement", label: "table-s1" },
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "mmc1.pdf",
          role: "supplement",
          label: "table-s1",
        })
      );
    });

    it("should override only specific files, others keep inferred role", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");
      await writeFile(join(attachDir, "notes-reading.md"), "Notes content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement" },
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);
      // mmc1.pdf should have overridden role
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "mmc1.pdf",
          role: "supplement",
        })
      );
      // notes-reading.md should keep inferred role
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "notes-reading.md",
          role: "notes",
          label: "reading",
        })
      );
    });

    it("should ignore overrides in dry-run mode", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement" },
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(false);
      expect(library.saves).toBe(0);
    });

    it("should gracefully ignore overrides for non-existent filenames", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "nonexistent.pdf": { role: "fulltext" },
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);
      // mmc1.pdf should keep its inferred role (other)
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "mmc1.pdf",
          role: "other",
        })
      );
    });

    it("should apply override with role only (no label)", async () => {
      await writeFile(join(attachDir, "PIIS0092867424000011.pdf"), "Paper content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "PIIS0092867424000011.pdf": { role: "supplement" },
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      const file = saved()?.custom?.attachments?.files?.find(
        (f: { filename: string }) => f.filename === "PIIS0092867424000011.pdf"
      );
      expect(file).toBeDefined();
      expect(file?.role).toBe("supplement");
      expect(file?.label).toBeUndefined();
    });
  });

  describe("renames", () => {
    it("should rename file on disk and update metadata when renames provided", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement" },
        },
        renames: {
          "mmc1.pdf": "supplement-mmc1.pdf",
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);

      // Verify file was renamed on disk
      await expect(access(join(attachDir, "supplement-mmc1.pdf"))).resolves.toBeUndefined();
      await expect(access(join(attachDir, "mmc1.pdf"))).rejects.toThrow();

      // Verify metadata uses the new filename
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "supplement-mmc1.pdf",
          role: "supplement",
        })
      );
    });

    it("should skip rename when target file already exists (conflict)", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");
      await writeFile(join(attachDir, "supplement-mmc1.pdf"), "Existing file");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement" },
        },
        renames: {
          "mmc1.pdf": "supplement-mmc1.pdf",
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);

      // Both files still exist on disk (rename was skipped)
      await expect(access(join(attachDir, "mmc1.pdf"))).resolves.toBeUndefined();
      await expect(access(join(attachDir, "supplement-mmc1.pdf"))).resolves.toBeUndefined();

      // Metadata should use the original filename (rename was skipped)
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "mmc1.pdf",
          role: "supplement",
        })
      );
    });

    it("should keep original filename in metadata when no renames provided", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement" },
        },
        // No renames — equivalent to --no-rename
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(true);

      // File should not be renamed
      await expect(access(join(attachDir, "mmc1.pdf"))).resolves.toBeUndefined();

      // Metadata should use the original filename
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({
          filename: "mmc1.pdf",
          role: "supplement",
        })
      );
    });

    it("should rename multiple files in a single sync", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Content 1");
      await writeFile(join(attachDir, "PIIS123.pdf"), "Content 2");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: {
          "mmc1.pdf": { role: "supplement" },
          "PIIS123.pdf": { role: "notes" },
        },
        renames: {
          "mmc1.pdf": "supplement-mmc1.pdf",
          "PIIS123.pdf": "notes-PIIS123.pdf",
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);

      // Verify both files renamed on disk
      await expect(access(join(attachDir, "supplement-mmc1.pdf"))).resolves.toBeUndefined();
      await expect(access(join(attachDir, "notes-PIIS123.pdf"))).resolves.toBeUndefined();

      // Verify metadata
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({ filename: "supplement-mmc1.pdf", role: "supplement" })
      );
      expect(saved()?.custom?.attachments?.files).toContainEqual(
        expect.objectContaining({ filename: "notes-PIIS123.pdf", role: "notes" })
      );
    });

    it("should not rename files in dry-run mode", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Supplement content");

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        // no yes: true — dry-run
        attachmentsDirectory: attachmentsBaseDir,
        renames: {
          "mmc1.pdf": "supplement-mmc1.pdf",
        },
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(true);
      expect(result.applied).toBe(false);

      // File should not be renamed
      await expect(access(join(attachDir, "mmc1.pdf"))).resolves.toBeUndefined();
    });
  });

  describe("a fulltext is a PDF or Markdown file, named in any case (#180)", () => {
    it("should infer fulltext only for fulltext.pdf and fulltext.md, in any case", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            ...mockReference.custom,
            attachments: { directory: "Smith-2024-123e4567", files: [] },
          },
        },
      ]);
      // On macOS and Windows, FULLTEXT.PDF would be the fulltext.pdf of beforeEach
      await rm(join(attachDir, "fulltext.pdf"));
      for (const name of [
        "FULLTEXT.PDF",
        "Fulltext.md",
        "fulltext.txt",
        "fulltext-v2.docx",
        "Notes-x.md",
      ]) {
        await writeFile(join(attachDir, name), "Content");
      }

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.newFiles).toHaveLength(5);
      expect(result.newFiles).toEqual(
        expect.arrayContaining([
          { filename: "FULLTEXT.PDF", role: "fulltext" },
          { filename: "Fulltext.md", role: "fulltext" },
          { filename: "fulltext.txt", role: "other", label: "fulltext" },
          { filename: "fulltext-v2.docx", role: "other", label: "fulltext-v2" },
          { filename: "Notes-x.md", role: "notes", label: "x" },
        ])
      );
    });

    it("should refuse to record a file of another format as fulltext", async () => {
      await writeFile(join(attachDir, "paper.docx"), "Content");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: { "paper.docx": { role: "fulltext" } },
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe(
        "Cannot record paper.docx as fulltext: a fulltext is a PDF or Markdown file. Nothing was changed"
      );
      expect(library.saves).toBe(0);
    });

    it("should record a fulltext Markdown beside a fulltext.txt of an earlier version", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            ...mockReference.custom,
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "fulltext.txt", role: "fulltext" },
              ],
            },
          },
        },
      ]);
      await writeFile(join(attachDir, "fulltext.txt"), "Text");
      await writeFile(join(attachDir, "fulltext.md"), "Markdown");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.success).toBe(true);
      expect(result.addedFiles).toEqual([{ filename: "fulltext.md", role: "fulltext" }]);
    });
  });

  describe("a second fulltext of a format (#154)", () => {
    it("should refuse to record a new file as fulltext of a recorded format", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");
      await writeFile(join(attachDir, "notes.md"), "Notes");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: { "mmc1.pdf": { role: "fulltext" } },
        renames: { "mmc1.pdf": "fulltext-mmc1.pdf" },
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe(
        "Cannot record mmc1.pdf as fulltext: a fulltext PDF is already recorded (fulltext.pdf). Nothing was changed"
      );
      expect(library.saves).toBe(0);
      expect((await readdir(attachDir)).sort()).toEqual(["fulltext.pdf", "mmc1.pdf", "notes.md"]);
    });

    it("should refuse a file named as fulltext of a recorded format", async () => {
      await writeFile(join(attachDir, "fulltext-v2.pdf"), "Content");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain("Cannot record fulltext-v2.pdf as fulltext");
      expect(library.saves).toBe(0);
    });

    it("should refuse two new fulltext files of one format", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            ...mockReference.custom,
            attachments: { directory: "Smith-2024-123e4567", files: [] },
          },
        },
      ]);
      await writeFile(join(attachDir, "fulltext-v2.pdf"), "Content");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.success).toBe(false);
      // The name of the convention is the fulltext; the other one is refused
      expect(result.error).toBe(
        "Cannot record fulltext-v2.pdf as fulltext: fulltext.pdf is a fulltext PDF too. Nothing was changed"
      );
      expect(library.saves).toBe(0);
    });

    it("should record a fulltext of another format", async () => {
      await writeFile(join(attachDir, "fulltext.md"), "Markdown");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.success).toBe(true);
      expect(saved()?.custom?.attachments?.files).toContainEqual({
        filename: "fulltext.md",
        role: "fulltext",
      });
    });

    it("should record a new fulltext when --fix removes the missing one", async () => {
      await rm(join(attachDir, "fulltext.pdf"));
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        fix: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: { "mmc1.pdf": { role: "fulltext" } },
      });

      expect(result.success).toBe(true);
      expect(saved()?.custom?.attachments?.files).toEqual([
        { filename: "mmc1.pdf", role: "fulltext" },
      ]);
    });
  });

  describe("what was recorded (#169)", () => {
    it("should return the recorded list in a dry run", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.existingFiles).toEqual([{ filename: "fulltext.pdf", role: "fulltext" }]);
      expect(result.addedFiles).toBeUndefined();
    });

    it("should return the names and roles that were recorded", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");
      await writeFile(join(attachDir, "supplement-data.csv"), "Data");
      await writeFile(join(attachDir, "readme.txt"), "Text");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: { "mmc1.pdf": { role: "supplement" } },
        renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
      });

      expect(result.success).toBe(true);
      expect(result.addedFiles).toEqual([
        { filename: "supplement-mmc1.pdf", role: "supplement", renamedFrom: "mmc1.pdf" },
        { filename: "readme.txt", role: "other", label: "readme" },
        { filename: "supplement-data.csv", role: "supplement", label: "data" },
      ]);
    });

    it("should return the old name when a rename was skipped", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");
      await writeFile(join(attachDir, "supplement-mmc1.pdf"), "Theirs");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        yes: true,
        attachmentsDirectory: attachmentsBaseDir,
        roleOverrides: { "mmc1.pdf": { role: "supplement" } },
        renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
      });

      expect(result.addedFiles).toContainEqual({ filename: "mmc1.pdf", role: "supplement" });
    });

    it("should return the removed files with --fix, and none without", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            ...mockReference.custom,
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "notes-gone.md", role: "notes", label: "gone" },
              ],
            },
          },
        },
      ]);
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");
      const options = { identifier: "Smith-2024", attachmentsDirectory: attachmentsBaseDir };

      const kept = await syncAttachments(library, { ...options, yes: true });
      expect(kept.applied).toBe(true);
      expect(kept.removedFiles).toBeUndefined();

      const fixed = await syncAttachments(library, { ...options, fix: true });
      expect(fixed.removedFiles).toEqual(["notes-gone.md"]);
    });

    it("should take the files in the order of their names in NFC", async () => {
      // "é" as NFD (e + combining accent) sorts before "a" by code unit, after it in NFC
      await writeFile(join(attachDir, "e\u0301b.pdf"), "1");
      await writeFile(join(attachDir, "\u00e9a.pdf"), "2");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      });

      const names = result.newFiles.map((f) => f.filename.normalize("NFC"));
      expect(names).toEqual(["\u00e9a.pdf", "\u00e9b.pdf"]);
    });

    it("should list no added files with --fix only", async () => {
      await writeFile(join(attachDir, "mmc1.pdf"), "Content");

      const result = await syncAttachments(library, {
        identifier: "Smith-2024",
        fix: true,
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.applied).toBe(false);
      expect(result.addedFiles).toBeUndefined();
    });
  });

  describe("error handling", () => {
    it("should return error when reference not found", async () => {
      library = new InMemoryLibrary([]);

      const options: SyncAttachmentOptions = {
        identifier: "NonExistent",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not found/i);
    });

    it("should return error when no attachments exist", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
          },
        },
      ]);

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/no attachments/i);
    });

    it("should return error when directory does not exist", async () => {
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "nonexistent-dir",
              files: [],
            },
          },
        },
      ]);

      const options: SyncAttachmentOptions = {
        identifier: "Smith-2024",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await syncAttachments(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/directory.*not.*exist/i);
    });
  });
});

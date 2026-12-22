/**
 * Tests for attachment add operation
 */

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import { type AddAttachmentOptions, addAttachment } from "./add.js";

describe("addAttachment", () => {
  let tempDir: string;
  let attachmentsBaseDir: string;
  let sourceFile: string;
  let library: InMemoryLibrary;
  let mockReference: CslItem;

  /** The reference as it is in the library now. */
  const saved = () => library.items[0];

  beforeEach(async () => {
    // Create temp directories
    tempDir = join(tmpdir(), `refmgr-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    attachmentsBaseDir = join(tempDir, "attachments");
    const sourceDir = join(tempDir, "source");

    await mkdir(attachmentsBaseDir, { recursive: true });
    await mkdir(sourceDir, { recursive: true });

    // Create source file
    sourceFile = join(sourceDir, "test.pdf");
    await writeFile(sourceFile, "PDF content");

    // Mock reference
    mockReference = {
      id: "Smith-2024",
      type: "article-journal",
      title: "Test Article",
      author: [{ family: "Smith", given: "John" }],
      issued: { "date-parts": [[2024]] },
      custom: {
        uuid: "123e4567-e89b-42d3-a456-426614174000",
      },
    };

    library = new InMemoryLibrary([mockReference]);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe("copy file to directory", () => {
    it("should copy file and update metadata", async () => {
      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.filename).toBe("supplement.pdf");
      expect(result.directory).toMatch(/Smith-2024-123e4567/);

      // Verify library was updated
      expect(library.saves).toBe(1);
      expect(saved()?.custom?.attachments?.files).toHaveLength(1);
      expect(saved()?.custom?.attachments?.files[0]).toEqual({
        filename: "supplement.pdf",
        role: "supplement",
      });
    });

    it("should generate filename with label", async () => {
      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        label: "Table S1",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.filename).toBe("supplement-table-s1.pdf");

      expect(saved()?.custom?.attachments?.files[0]).toEqual({
        filename: "supplement-table-s1.pdf",
        role: "supplement",
        label: "Table S1",
      });
    });

    it("should preserve original file when copying", async () => {
      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      await addAttachment(library, options);

      // Original file should still exist
      const { stat } = await import("node:fs/promises");
      await expect(stat(sourceFile)).resolves.toBeDefined();
    });
  });

  describe("move file option", () => {
    it("should move file instead of copy when move=true", async () => {
      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        move: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(true);

      // Original file should not exist
      const { stat } = await import("node:fs/promises");
      await expect(stat(sourceFile)).rejects.toThrow();
    });
  });

  describe("metadata update", () => {
    it("should preserve existing attachments when adding new", async () => {
      // Mock reference with existing attachment
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [{ filename: "notes.md", role: "notes" }],
            },
          },
        },
      ]);

      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      await addAttachment(library, options);

      expect(saved()?.custom?.attachments?.files).toHaveLength(2);
      expect(saved()?.custom?.attachments?.files).toEqual([
        { filename: "notes.md", role: "notes" },
        { filename: "supplement.pdf", role: "supplement" },
      ]);
    });

    it("should keep unknown keys of the container and of the other files (#128)", async () => {
      const existing = {
        directory: "Smith-2024-123e4567",
        "x-synced-at": "2024-02-01",
        files: [{ filename: "notes.md", role: "notes", "x-sha256": "abc" }],
      };
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: existing,
          },
        },
      ]);

      await addAttachment(library, {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(saved()?.custom?.attachments).toEqual({
        ...existing,
        files: [...existing.files, { filename: "supplement.pdf", role: "supplement" }],
      });
    });
  });

  describe("fulltext role constraint", () => {
    it("should allow one fulltext PDF and one fulltext Markdown", async () => {
      // Mock reference with existing fulltext PDF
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

      // Create a markdown source file
      const mdFile = join(tempDir, "source", "test.md");
      await writeFile(mdFile, "# Markdown content");

      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: mdFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(true);
      expect(saved()?.custom?.attachments?.files).toHaveLength(2);
    });

    it("should reject third fulltext file when same format exists", async () => {
      // Mock reference with existing fulltext PDF and MD
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [
                { filename: "fulltext.pdf", role: "fulltext" },
                { filename: "fulltext.md", role: "fulltext" },
              ],
            },
          },
        },
      ]);

      // Try to add another PDF - should reject because PDF already exists
      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(false);
      // Rejects with "PDF already exists" rather than "max 2" because same format exists
      expect(result.error).toMatch(/fulltext.*pdf.*exists/i);
    });

    it("should reject second fulltext PDF", async () => {
      // Mock reference with existing fulltext PDF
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

      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/fulltext.*pdf.*exists/i);
    });
  });

  describe("a list of an earlier version with two fulltext PDFs (#180)", () => {
    const withFiles = (files: { filename: string; role: string }[]) =>
      new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: { directory: "Smith-2024-123e4567", files },
          },
        },
      ]);
    const twoPdfs = [
      { filename: "fulltext.pdf", role: "fulltext" },
      { filename: "fulltext-alt.pdf", role: "fulltext" },
    ];

    it("should record a fulltext Markdown, as attach sync does", async () => {
      library = withFiles(twoPdfs);
      const mdFile = join(tempDir, "source", "paper.md");
      await writeFile(mdFile, "# Markdown content");

      const result = await addAttachment(library, {
        identifier: "Smith-2024",
        filePath: mdFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result).toEqual(expect.objectContaining({ success: true, filename: "fulltext.md" }));
      expect(saved()?.custom?.attachments?.files).toEqual([
        ...twoPdfs,
        { filename: "fulltext.md", role: "fulltext" },
      ]);
    });

    it("should still refuse a third fulltext PDF", async () => {
      library = withFiles(twoPdfs);
      const pdfFile = join(tempDir, "source", "other.pdf");
      await writeFile(pdfFile, "PDF");

      const result = await addAttachment(library, {
        identifier: "Smith-2024",
        filePath: pdfFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/fulltext PDF already exists/);
      expect(saved()?.custom?.attachments?.files).toEqual(twoPdfs);
    });

    it("should refuse a fulltext of another format, as attach sync does", async () => {
      for (const files of [[], [{ filename: "fulltext.pdf", role: "fulltext" }]]) {
        library = withFiles(files);
        const docFile = join(tempDir, "source", "paper.docx");
        await writeFile(docFile, "DOCX");

        const result = await addAttachment(library, {
          identifier: "Smith-2024",
          filePath: docFile,
          role: "fulltext",
          attachmentsDirectory: attachmentsBaseDir,
        });

        expect(result.success).toBe(false);
        expect(result.error).toBe(
          "A fulltext is a PDF or Markdown file (.pdf, .md). Attach other files with another role, such as --role supplement"
        );
      }
    });

    it("should record a .markdown file as fulltext.md, as fulltext attach does", async () => {
      library = withFiles([]);
      const mdFile = join(tempDir, "source", "paper.markdown");
      await writeFile(mdFile, "# Markdown");

      const result = await addAttachment(library, {
        identifier: "Smith-2024",
        filePath: mdFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result).toEqual(expect.objectContaining({ success: true, filename: "fulltext.md" }));
    });

    for (const name of ["Fulltext.pdf", "fulltext.PDF", "fulltext-v2.pdf"]) {
      it(`should replace with force a fulltext PDF recorded as ${name}, under that name`, async () => {
        library = withFiles([
          { filename: name, role: "fulltext" },
          { filename: "notes.md", role: "notes" },
        ]);
        const folder = join(attachmentsBaseDir, "Smith-2024-123e4567");
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, name), "old");
        const add = (force: boolean) =>
          addAttachment(library, {
            identifier: "Smith-2024",
            filePath: sourceFile,
            role: "fulltext",
            force,
            attachmentsDirectory: attachmentsBaseDir,
          });

        const refused = await add(false);
        const replaced = await add(true);

        expect(refused.error).toBe("A fulltext PDF already exists. Use --force to overwrite.");
        expect(replaced).toEqual(
          expect.objectContaining({ success: true, filename: name, overwritten: true })
        );
        expect(saved()?.custom?.attachments?.files).toEqual([
          { filename: name, role: "fulltext" },
          { filename: "notes.md", role: "notes" },
        ]);
        expect(await readFile(join(folder, name), "utf-8")).toBe("PDF content");
      });
    }

    it("should record a fulltext PDF beside a fulltext.txt that sync recorded, as sync does", async () => {
      library = withFiles([
        { filename: "fulltext.txt", role: "fulltext" },
        { filename: "fulltext.md", role: "fulltext" },
      ]);

      const result = await addAttachment(library, {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "fulltext",
        attachmentsDirectory: attachmentsBaseDir,
      });

      expect(result).toEqual(expect.objectContaining({ success: true, filename: "fulltext.pdf" }));
    });
  });

  describe("overwrite with --force", () => {
    it("should fail when file exists without force", async () => {
      // Mock reference with existing attachment
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [{ filename: "supplement.pdf", role: "supplement" }],
            },
          },
        },
      ]);

      // Create the existing attachment directory and file
      const attachDir = join(attachmentsBaseDir, "Smith-2024-123e4567");
      await mkdir(attachDir, { recursive: true });
      await writeFile(join(attachDir, "supplement.pdf"), "existing");

      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.existingFile).toBe("supplement.pdf");
      expect(result.requiresConfirmation).toBe(true);
    });

    it("should overwrite when force=true", async () => {
      // Mock reference with existing attachment
      library = new InMemoryLibrary([
        {
          ...mockReference,
          custom: {
            uuid: "123e4567-e89b-42d3-a456-426614174000",
            attachments: {
              directory: "Smith-2024-123e4567",
              files: [{ filename: "supplement.pdf", role: "supplement" }],
            },
          },
        },
      ]);

      // Create the existing attachment directory and file
      const attachDir = join(attachmentsBaseDir, "Smith-2024-123e4567");
      await mkdir(attachDir, { recursive: true });
      await writeFile(join(attachDir, "supplement.pdf"), "existing");

      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        force: true,
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(true);
      expect(result.overwritten).toBe(true);
    });
  });

  describe("error handling", () => {
    it("should return error when reference not found", async () => {
      library = new InMemoryLibrary([]);

      const options: AddAttachmentOptions = {
        identifier: "NonExistent",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not found/i);
    });

    it("should return error when source file does not exist", async () => {
      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: "/nonexistent/file.pdf",
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not found|does not exist/i);
    });

    it("should return error when reference has no UUID", async () => {
      vi.spyOn(library, "find").mockResolvedValue({ ...mockReference, custom: undefined });

      const options: AddAttachmentOptions = {
        identifier: "Smith-2024",
        filePath: sourceFile,
        role: "supplement",
        attachmentsDirectory: attachmentsBaseDir,
      };

      const result = await addAttachment(library, options);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/uuid/i);
    });
  });
});

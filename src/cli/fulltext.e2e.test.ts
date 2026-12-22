/**
 * End-to-end tests for fulltext commands
 * Tests actual CLI execution with file operations
 *
 * Note: Uses REFERENCE_MANAGER_ATTACHMENTS_DIR environment variable
 * to set the attachments directory for testing in isolation.
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Fulltext Command E2E", () => {
  let testDir: string;
  let libraryPath: string;
  let fulltextDir: string;

  // Helper to run CLI with test fulltext directory
  const runWithFulltext = (args: string[], stdinData?: string) =>
    runCli(args, stdinData, fulltextDir);

  beforeEach(async () => {
    // Create test directory
    testDir = path.join(os.tmpdir(), `fulltext-e2e-test-${Date.now()}`);
    await fs.mkdir(testDir, { recursive: true });

    // Create fulltext directory for testing
    fulltextDir = path.join(testDir, "fulltext");
    await fs.mkdir(fulltextDir, { recursive: true });

    // Create library with a reference
    libraryPath = path.join(testDir, "library.json");
    const library = [
      {
        id: "Smith-2024",
        type: "article-journal",
        title: "Test Article",
        author: [{ family: "Smith", given: "John" }],
        issued: { "date-parts": [[2024]] },
        custom: {
          uuid: "123e4567-e89b-12d3-a456-426614174000",
          created_at: "2024-01-01T00:00:00.000Z",
          timestamp: "2024-01-01T00:00:00.000Z",
        },
      },
      {
        id: "Jones-2023",
        type: "book",
        title: "Another Reference",
        author: [{ family: "Jones", given: "Jane" }],
        issued: { "date-parts": [[2023]] },
        custom: {
          uuid: "987e6543-e21b-12d3-a456-426614174000",
          created_at: "2024-01-01T00:00:00.000Z",
          timestamp: "2024-01-01T00:00:00.000Z",
        },
      },
    ];
    await fs.writeFile(libraryPath, JSON.stringify(library, null, 2), "utf-8");
  });

  afterEach(async () => {
    // Clean up test directory
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe("fulltext attach", () => {
    it("should attach a PDF file to a reference", async () => {
      // Create a test PDF file
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content here", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Attached pdf:");

      // Verify the directory was created in fulltext directory (new structure)
      const dirs = await fs.readdir(fulltextDir);
      expect(dirs.length).toBe(1);
      expect(dirs[0]).toContain("Smith-2024");

      // Verify the file is inside the directory
      const refDir = path.join(fulltextDir, dirs[0]);
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(1);
      expect(files[0]).toBe("fulltext.pdf");
    });

    it("should attach a Markdown file to a list with two fulltext PDFs, as attach sync does (#180)", async () => {
      // A list written by attach sync of an earlier version
      const directory = "Smith-2024-123e4567";
      const twoPdfs = [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "fulltext-alt.pdf", role: "fulltext" },
      ];
      const library = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
      library[0].custom.attachments = { directory, files: twoPdfs };
      await fs.writeFile(libraryPath, JSON.stringify(library, null, 2), "utf-8");
      await fs.mkdir(path.join(fulltextDir, directory));
      for (const { filename } of twoPdfs) {
        await fs.writeFile(path.join(fulltextDir, directory, filename), "PDF", "utf-8");
      }
      const mdPath = path.join(testDir, "paper.md");
      await fs.writeFile(mdPath, "# Paper", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        mdPath,
        "--library",
        libraryPath,
      ]);

      expect(result.stderr).not.toContain("max 2 files");
      expect(result.exitCode).toBe(0);
      const saved = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
      expect(saved[0].custom.attachments.files).toEqual([
        ...twoPdfs,
        { filename: "fulltext.md", role: "fulltext" },
      ]);
    });

    it("should attach a Markdown file to a reference", async () => {
      const mdPath = path.join(testDir, "notes.md");
      await fs.writeFile(mdPath, "# Notes\n\nSome content", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        mdPath,
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Attached markdown:");

      // Verify the directory was created (new structure)
      const dirs = await fs.readdir(fulltextDir);
      expect(dirs.length).toBe(1);

      // Verify the file is inside the directory
      const refDir = path.join(fulltextDir, dirs[0]);
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(1);
      expect(files[0]).toBe("fulltext.md");
    });

    it("should attach with explicit --pdf flag", async () => {
      // A PDF saved with another extension
      const filePath = path.join(testDir, "document.txt");
      await fs.writeFile(filePath, "%PDF-1.4\nSome content", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        "--pdf",
        filePath,
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Attached pdf:");
      // Named as the type given (#180)
      const [dir] = await fs.readdir(fulltextDir);
      expect(await fs.readdir(path.join(fulltextDir, dir))).toEqual(["fulltext.pdf"]);
    });

    describe("a type given that does not match the file (#180)", () => {
      const attach = (file: string, ...flags: string[]) =>
        runWithFulltext([
          "fulltext",
          "attach",
          "Smith-2024",
          ...flags,
          file,
          "--library",
          libraryPath,
        ]);
      const recorded = async () => {
        const saved = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
        return saved[0].custom.attachments?.files ?? [];
      };

      it("should refuse --markdown for a .pdf file and --pdf for a .md file", async () => {
        const pdfPath = path.join(testDir, "paper.pdf");
        await fs.writeFile(pdfPath, "%PDF-1.4\n", "utf-8");
        const mdPath = path.join(testDir, "paper.md");
        await fs.writeFile(mdPath, "# Paper", "utf-8");

        const asMarkdown = await attach(pdfPath, "--markdown");
        const asPdf = await attach(mdPath, "--pdf");

        expect(asMarkdown.exitCode).toBe(1);
        expect(asMarkdown.stderr).toContain("paper.pdf is a PDF file, not Markdown");
        expect(asPdf.exitCode).toBe(1);
        expect(asPdf.stderr).toContain("paper.md is a Markdown file, not PDF");
        expect(await recorded()).toEqual([]);
      });

      it("should refuse --pdf for a file that does not start as a PDF", async () => {
        const txtPath = path.join(testDir, "document.txt");
        await fs.writeFile(txtPath, "Plain text", "utf-8");

        const result = await attach(txtPath, "--pdf");

        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(
          "document.txt is not a PDF file (it does not start with %PDF-)"
        );
        expect(await recorded()).toEqual([]);
      });

      it("should record a text file given with --markdown as fulltext.md", async () => {
        const txtPath = path.join(testDir, "notes.txt");
        await fs.writeFile(txtPath, "Plain text is Markdown", "utf-8");

        const result = await attach(txtPath, "--markdown");

        expect(result.exitCode).toBe(0);
        expect(await recorded()).toEqual([{ filename: "fulltext.md", role: "fulltext" }]);
      });
    });

    it("should replace with --force a fulltext recorded under another name (#180)", async () => {
      const directory = "Smith-2024-123e4567";
      const library = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
      library[0].custom.attachments = {
        directory,
        files: [{ filename: "FULLTEXT.pdf", role: "fulltext" }],
      };
      await fs.writeFile(libraryPath, JSON.stringify(library, null, 2), "utf-8");
      await fs.mkdir(path.join(fulltextDir, directory));
      await fs.writeFile(path.join(fulltextDir, directory, "FULLTEXT.pdf"), "%PDF-old", "utf-8");
      const newPath = path.join(testDir, "new.pdf");
      await fs.writeFile(newPath, "%PDF-new", "utf-8");
      const attachNew = (...flags: string[]) =>
        runWithFulltext([
          "fulltext",
          "attach",
          "Smith-2024",
          newPath,
          ...flags,
          "--library",
          libraryPath,
        ]);

      const withoutForce = await attachNew();
      const withForce = await attachNew("--force");

      expect(withoutForce.exitCode).toBe(1);
      expect(withForce.exitCode).toBe(0);
      const saved = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
      expect(saved[0].custom.attachments.files).toEqual([
        { filename: "FULLTEXT.pdf", role: "fulltext" },
      ]);
      expect(await fs.readFile(path.join(fulltextDir, directory, "FULLTEXT.pdf"), "utf-8")).toBe(
        "%PDF-new"
      );
    });

    it("should return error for non-existent reference", async () => {
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "NonExistent",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("should return error for undetectable file type", async () => {
      const txtPath = path.join(testDir, "document.txt");
      await fs.writeFile(txtPath, "Some content", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        txtPath,
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Cannot detect file type");
    });

    it("should move file with --move option", async () => {
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--move",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Attached pdf:");

      // Verify original file was moved (no longer exists)
      const exists = await fs
        .access(pdfPath)
        .then(() => true)
        .catch(() => false);
      expect(exists).toBe(false);
    });

    it("should require confirmation when file already attached", async () => {
      // First attachment
      const pdf1 = path.join(testDir, "paper1.pdf");
      await fs.writeFile(pdf1, "First PDF", "utf-8");

      await runWithFulltext(["fulltext", "attach", "Smith-2024", pdf1, "--library", libraryPath]);

      // Second attachment without --force
      const pdf2 = path.join(testDir, "paper2.pdf");
      await fs.writeFile(pdf2, "Second PDF", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdf2,
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("already exists");
      expect(result.stderr).toContain("--force");
    });

    it("should overwrite with --force option", async () => {
      // First attachment
      const pdf1 = path.join(testDir, "paper1.pdf");
      await fs.writeFile(pdf1, "First PDF", "utf-8");

      await runWithFulltext(["fulltext", "attach", "Smith-2024", pdf1, "--library", libraryPath]);

      // Second attachment with --force
      const pdf2 = path.join(testDir, "paper2.pdf");
      await fs.writeFile(pdf2, "Second PDF", "utf-8");

      const result = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdf2,
        "--force",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("overwritten");
    });

    it("should attach from stdin with explicit type", async () => {
      const result = await runWithFulltext(
        ["fulltext", "attach", "Smith-2024", "--markdown", "--library", libraryPath],
        "# Notes from stdin"
      );

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Attached markdown:");
    });
  });

  describe("fulltext get", () => {
    beforeEach(async () => {
      // Attach a PDF file first
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content here", "utf-8");

      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);
    });

    it("should get file path for attached PDF", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--pdf",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("pdf:");
      // Output uses forward slashes for cross-platform consistency
      expect(result.stdout).toContain(fulltextDir.replace(/\\/g, "/"));
    });

    it("should get all attached file paths", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("pdf:");
    });

    it("should output content to stdout with --stdout", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--pdf",
        "--stdout",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("PDF content here");
    });

    it("should return error for non-existent reference", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "get",
        "NonExistent",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("should return error for reference without fulltext", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "get",
        "Jones-2023",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No fulltext attached");
    });

    it("should return error for non-attached type", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--markdown",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No markdown fulltext attached");
    });

    describe("stdout auto-markdown", () => {
      it("should output markdown content when --stdout used without type flag", async () => {
        // Attach markdown to Smith-2024
        const mdPath = path.join(testDir, "paper.md");
        await fs.writeFile(mdPath, "# Auto-selected markdown content", "utf-8");
        await runWithFulltext([
          "fulltext",
          "attach",
          "Smith-2024",
          mdPath,
          "--library",
          libraryPath,
        ]);

        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "--stdout",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("# Auto-selected markdown content");
      });

      it("should show guidance on stderr when only PDF exists with --stdout", async () => {
        // Smith-2024 already has PDF attached from beforeEach
        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "--stdout",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("No markdown fulltext attached to 'Smith-2024'");
        expect(result.stderr).toContain("PDF is available");
        expect(result.stderr).toContain("--pdf");
      });
    });

    describe("multi-ID support", () => {
      it("should get paths for multiple identifiers", async () => {
        // Also attach PDF to Jones-2023
        const pdfPath2 = path.join(testDir, "paper2.pdf");
        await fs.writeFile(pdfPath2, "Jones PDF content", "utf-8");
        await runWithFulltext([
          "fulltext",
          "attach",
          "Jones-2023",
          pdfPath2,
          "--library",
          libraryPath,
        ]);

        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "Jones-2023",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("Smith-2024:");
        expect(result.stdout).toContain("Jones-2023:");
        expect(result.stdout).toContain("pdf:");
      });

      it("should show mixed success and failure for multiple IDs", async () => {
        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "Jones-2023",
          "--library",
          libraryPath,
        ]);

        // Smith-2024 has fulltext, Jones-2023 does not (in this beforeEach)
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toContain("Smith-2024:");
        expect(result.stdout).toContain("pdf:");
        expect(result.stderr).toContain("No fulltext attached");
      });

      it("should return JSON object for single ID with -o json", async () => {
        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "-o",
          "json",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(0);
        const parsed = JSON.parse(result.stdout);
        expect(parsed.id).toBe("Smith-2024");
        expect(parsed.success).toBe(true);
        expect(parsed.paths.pdf).toBeDefined();
        // Should be an object, not an array
        expect(Array.isArray(parsed)).toBe(false);
      });

      it("should return JSON array for multiple IDs with -o json", async () => {
        // Also attach PDF to Jones-2023
        const pdfPath2 = path.join(testDir, "paper2.pdf");
        await fs.writeFile(pdfPath2, "Jones PDF content", "utf-8");
        await runWithFulltext([
          "fulltext",
          "attach",
          "Jones-2023",
          pdfPath2,
          "--library",
          libraryPath,
        ]);

        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "Jones-2023",
          "-o",
          "json",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(0);
        const parsed = JSON.parse(result.stdout);
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed).toHaveLength(2);
        expect(parsed[0].id).toBe("Smith-2024");
        expect(parsed[1].id).toBe("Jones-2023");
      });

      it("should return JSON failure for single ID error with -o json", async () => {
        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Jones-2023",
          "-o",
          "json",
          "--library",
          libraryPath,
        ]);

        // Jones-2023 has no fulltext
        expect(result.exitCode).toBe(1);
        const parsed = JSON.parse(result.stdout);
        expect(parsed.id).toBe("Jones-2023");
        expect(parsed.success).toBe(false);
        expect(parsed.error).toBeDefined();
      });

      it("should error when --stdout used with multiple IDs", async () => {
        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "Jones-2023",
          "--stdout",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("--stdout cannot be used with multiple identifiers");
      });

      it("should accept multiple IDs from stdin", async () => {
        // Also attach PDF to Jones-2023
        const pdfPath2 = path.join(testDir, "paper2.pdf");
        await fs.writeFile(pdfPath2, "Jones PDF content", "utf-8");
        await runWithFulltext([
          "fulltext",
          "attach",
          "Jones-2023",
          pdfPath2,
          "--library",
          libraryPath,
        ]);

        const result = await runWithFulltext(
          ["fulltext", "get", "--library", libraryPath],
          "Smith-2024\nJones-2023\n"
        );

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("Smith-2024:");
        expect(result.stdout).toContain("Jones-2023:");
      });

      it("should maintain backward compatible single ID output", async () => {
        const result = await runWithFulltext([
          "fulltext",
          "get",
          "Smith-2024",
          "--library",
          libraryPath,
        ]);

        expect(result.exitCode).toBe(0);
        // Single ID should NOT have "Smith-2024:" prefix
        expect(result.stdout).not.toContain("Smith-2024:");
        expect(result.stdout).toContain("pdf:");
      });
    });
  });

  describe("fulltext detach", () => {
    beforeEach(async () => {
      // Attach both PDF and Markdown files
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");
      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      const mdPath = path.join(testDir, "notes.md");
      await fs.writeFile(mdPath, "# Notes", "utf-8");
      await runWithFulltext(["fulltext", "attach", "Smith-2024", mdPath, "--library", libraryPath]);
    });

    it("should detach PDF only", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "detach",
        "Smith-2024",
        "--pdf",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Detached pdf");

      // Verify file still exists on disk (not deleted) - check inside directory
      const dirs = await fs.readdir(fulltextDir);
      expect(dirs.length).toBe(1);
      const refDir = path.join(fulltextDir, dirs[0]);
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(2); // Both files still exist
    });

    it("should detach and delete with --remove-files option", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "detach",
        "Smith-2024",
        "--pdf",
        "--remove-files",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("deleted");

      // Verify PDF was deleted - check inside directory
      const dirs = await fs.readdir(fulltextDir);
      expect(dirs.length).toBe(1);
      const refDir = path.join(fulltextDir, dirs[0]);
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(1); // Only markdown remains
      expect(files[0]).toBe("fulltext.md");
    });

    it("should detach all attached files", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "detach",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Detached pdf");
      expect(result.stderr).toContain("Detached markdown");
    });

    it("should return error for non-existent reference", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "detach",
        "NonExistent",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("should return error for reference without fulltext", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "detach",
        "Jones-2023",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No fulltext");
    });
  });

  describe("fulltext workflow", () => {
    it("should complete full attach-get-detach workflow", async () => {
      // 1. Attach a PDF
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF workflow test content", "utf-8");

      const attachResult = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);
      expect(attachResult.exitCode).toBe(0);

      // 2. Get the file path
      const getResult = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--pdf",
        "--library",
        libraryPath,
      ]);
      expect(getResult.exitCode).toBe(0);
      expect(getResult.stdout).toContain("pdf:");

      // 3. Get content via stdout
      const contentResult = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--pdf",
        "--stdout",
        "--library",
        libraryPath,
      ]);
      expect(contentResult.exitCode).toBe(0);
      expect(contentResult.stdout).toBe("PDF workflow test content");

      // 4. Detach and delete
      const detachResult = await runWithFulltext([
        "fulltext",
        "detach",
        "Smith-2024",
        "--pdf",
        "--remove-files",
        "--library",
        libraryPath,
      ]);
      expect(detachResult.exitCode).toBe(0);

      // 5. Verify get now fails
      const getAfterResult = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);
      expect(getAfterResult.exitCode).toBe(1);
      expect(getAfterResult.stderr).toContain("No fulltext");
    });

    it("should attach both PDF and Markdown to same reference", async () => {
      // Attach PDF
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");
      const pdfResult = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);
      expect(pdfResult.exitCode).toBe(0);

      // Attach Markdown
      const mdPath = path.join(testDir, "notes.md");
      await fs.writeFile(mdPath, "# Notes", "utf-8");
      const mdResult = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        mdPath,
        "--library",
        libraryPath,
      ]);
      expect(mdResult.exitCode).toBe(0);

      // Get both paths
      const getResult = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);
      expect(getResult.exitCode).toBe(0);
      expect(getResult.stdout).toContain("pdf:");
      expect(getResult.stdout).toContain("markdown:");
    });
  });

  describe("fulltext open", () => {
    beforeEach(async () => {
      // Attach a PDF file first
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content here", "utf-8");

      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);
    });

    it("should return error for non-existent reference", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "open",
        "NonExistent",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("should return error for reference without fulltext", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "open",
        "Jones-2023",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No fulltext attached");
    });

    it("should return error for non-attached type", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "open",
        "Smith-2024",
        "--markdown",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No markdown attached");
    });

    it("should read identifier from stdin in pipeline mode", async () => {
      // Test error case with stdin - reference not found
      const result = await runWithFulltext(
        ["fulltext", "open", "--library", libraryPath],
        "NonExistent\n"
      );

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("not found");
    });

    it("should read valid identifier from stdin and process", async () => {
      // REFERENCE_MANAGER_NO_OPEN=1 (vitest.isolation.ts): the opener does nothing
      const result = await runWithFulltext(
        ["fulltext", "open", "--library", libraryPath],
        "Smith-2024\n"
      );

      expect(result.stderr).toContain("Opened pdf:");
      expect(result.stderr).toContain("fulltext.pdf");
      expect(result.exitCode).toBe(0);
    });
  });

  describe("Fulltext uses new attachments storage (Step 18)", () => {
    it("should store fulltext in new per-reference directory structure", async () => {
      // 1. Run `ref fulltext attach <id> paper.pdf`
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content for storage test", "utf-8");

      const attachResult = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);
      expect(attachResult.exitCode).toBe(0);

      // 2. Verify file in new directory structure
      // Directory should be named: {id}[-PMID{pmid}]-{uuid-prefix}/
      // For Smith-2024 with uuid 123e4567-..., it should be: Smith-2024-123e4567/
      const dirs = await fs.readdir(fulltextDir);
      expect(dirs.length).toBe(1);
      expect(dirs[0]).toMatch(/^Smith-2024-[a-f0-9]{8}$/);

      const refDir = path.join(fulltextDir, dirs[0]);
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(1);
      expect(files[0]).toBe("fulltext.pdf");

      // 3. Run `ref fulltext open <id>` - verify path resolution works
      // (REFERENCE_MANAGER_NO_OPEN=1 from vitest.isolation.ts: nothing is actually opened)
      const openResult = await runWithFulltext([
        "fulltext",
        "open",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);
      expect(openResult.stderr).toContain(path.join(refDir, "fulltext.pdf"));
      expect(openResult.exitCode).toBe(0);

      // 4. Run `ref fulltext get <id> --pdf`
      const getResult = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--pdf",
        "--library",
        libraryPath,
      ]);
      expect(getResult.exitCode).toBe(0);
      // 5. Verify correct path returned - should be in new directory structure
      expect(getResult.stdout).toContain(dirs[0]);
      expect(getResult.stdout).toContain("fulltext.pdf");

      // 6. Run `ref attach list <id>` - using fulltext dir as attachments dir
      const listResult = await runCli(
        ["attach", "list", "Smith-2024", "--library", libraryPath],
        undefined,
        fulltextDir // Use same dir for both fulltext and attachments
      );
      expect(listResult.exitCode).toBe(0);
      // 7. Verify fulltext appears with role=fulltext
      expect(listResult.stdout).toContain("fulltext");
      expect(listResult.stdout).toContain("fulltext.pdf");
    });

    it("should verify fulltext get --stdout returns correct content", async () => {
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content verification", "utf-8");

      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      const result = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--pdf",
        "--stdout",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("PDF content verification");
    });
  });

  describe("Mixed attachments (Step 18)", () => {
    it("should store fulltext and supplement in same directory", async () => {
      // 1. Add fulltext via `ref fulltext attach`
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");

      const fulltextResult = await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);
      expect(fulltextResult.exitCode).toBe(0);

      // Get directory name
      const dirs = await fs.readdir(fulltextDir);
      expect(dirs.length).toBe(1);
      const refDir = path.join(fulltextDir, dirs[0]);

      // 2. Add supplement via `ref attach add --role supplement`
      // Using the same directory (fulltextDir) as attachments dir
      const suppPath = path.join(testDir, "table.xlsx");
      await fs.writeFile(suppPath, "Excel data", "utf-8");

      const suppResult = await runCli(
        [
          "attach",
          "add",
          "Smith-2024",
          suppPath,
          "--role",
          "supplement",
          "--label",
          "Table S1",
          "--library",
          libraryPath,
        ],
        undefined,
        fulltextDir // Use same dir for attachments
      );
      expect(suppResult.exitCode).toBe(0);

      // 3. Verify both in same directory
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(2);
      expect(files).toContain("fulltext.pdf");
      expect(files).toContain("supplement-table-s1.xlsx");

      // 4. Verify both listed correctly via attach list
      const listResult = await runCli(
        ["attach", "list", "Smith-2024", "--library", libraryPath],
        undefined,
        fulltextDir
      );
      expect(listResult.exitCode).toBe(0);
      expect(listResult.stdout).toContain("fulltext");
      expect(listResult.stdout).toContain("fulltext.pdf");
      expect(listResult.stdout).toContain("supplement");
      expect(listResult.stdout).toContain("supplement-table-s1.xlsx");
      expect(listResult.stdout).toContain("Table S1");
    });

    it("should handle both fulltext formats with supplements", async () => {
      // Add PDF fulltext
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");
      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      // Add Markdown fulltext
      const mdPath = path.join(testDir, "paper.md");
      await fs.writeFile(mdPath, "# Paper\nContent here", "utf-8");
      await runWithFulltext(["fulltext", "attach", "Smith-2024", mdPath, "--library", libraryPath]);

      // Add supplements
      const dirs = await fs.readdir(fulltextDir);
      const suppPath = path.join(testDir, "data.csv");
      await fs.writeFile(suppPath, "col1,col2", "utf-8");
      await runCli(
        ["attach", "add", "Smith-2024", suppPath, "--role", "supplement", "--library", libraryPath],
        undefined,
        fulltextDir
      );

      // Verify directory structure
      const refDir = path.join(fulltextDir, dirs[0]);
      const files = await fs.readdir(refDir);
      expect(files.length).toBe(3);
      expect(files).toContain("fulltext.pdf");
      expect(files).toContain("fulltext.md");
      expect(files).toContain("supplement.csv");

      // Verify fulltext get returns both
      const getResult = await runWithFulltext([
        "fulltext",
        "get",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);
      expect(getResult.exitCode).toBe(0);
      expect(getResult.stdout).toContain("pdf:");
      expect(getResult.stdout).toContain("markdown:");

      // Verify attach list shows all
      const listResult = await runCli(
        ["attach", "list", "Smith-2024", "--library", libraryPath],
        undefined,
        fulltextDir
      );
      expect(listResult.exitCode).toBe(0);
      expect(listResult.stdout).toContain("fulltext");
      expect(listResult.stdout).toContain("supplement");
    });
  });

  describe("remove command integration", () => {
    it("should warn when removing reference with fulltext attached", async () => {
      // First attach a PDF
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");

      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      // Try to remove without --force (non-TTY mode)
      const result = await runWithFulltext(["remove", "Smith-2024", "--library", libraryPath]);

      // Should require --force when fulltext attached in non-TTY
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("fulltext");
    });

    it("should remove reference and delete fulltext with --force", async () => {
      // First attach a PDF
      const pdfPath = path.join(testDir, "paper.pdf");
      await fs.writeFile(pdfPath, "PDF content", "utf-8");

      await runWithFulltext([
        "fulltext",
        "attach",
        "Smith-2024",
        pdfPath,
        "--library",
        libraryPath,
      ]);

      // Remove with --force
      const result = await runWithFulltext([
        "remove",
        "Smith-2024",
        "--force",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Removed");
      expect(result.stderr).toContain("Deleted attachments");
      expect(result.stderr).toContain("fulltext.pdf");

      // Verify fulltext file was deleted
      const files = await fs.readdir(fulltextDir);
      expect(files.length).toBe(0);
    });
  });
  describe("fulltext discover", () => {
    it("should show error when reference not found", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "discover",
        "nonexistent",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Reference 'nonexistent' not found");
    });

    it("should show error when reference has no DOI or PMID", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "discover",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No DOI or PMID found");
    });
  });

  describe("fulltext fetch", () => {
    it("should show error when reference not found", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "fetch",
        "nonexistent",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Reference 'nonexistent' not found");
    });

    it("should show error when reference has no DOI or PMID", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "fetch",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No DOI or PMID found");
    });
  });

  describe("fulltext convert", () => {
    it("should show error when reference not found", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "convert",
        "nonexistent",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Reference 'nonexistent' not found");
    });

    it("should show error when no XML file attached", async () => {
      const result = await runWithFulltext([
        "fulltext",
        "convert",
        "Smith-2024",
        "--library",
        libraryPath,
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("No PMC XML file");
    });
  });
});

const CLI_PATH = path.resolve("bin/cli.js");

/**
 * Run CLI command with optional stdin input
 * @param args CLI arguments
 * @param stdinData Optional stdin input
 * @param fulltextDir Optional fulltext/attachments directory to use via environment variable
 */
function runCli(
  args: string[],
  stdinData?: string,
  fulltextDir?: string
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // Set both fulltext and attachments directory via environment variable for testing
    // Set attachments directory via environment variable for testing
    const env = {
      ...process.env,
      NODE_ENV: "test",
      ...(fulltextDir && { REFERENCE_MANAGER_ATTACHMENTS_DIR: fulltextDir }),
    };

    const proc = spawn("node", [CLI_PATH, ...args], { env });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("close", (code) => {
      resolve({
        exitCode: code ?? 0,
        stdout,
        stderr,
      });
    });

    if (stdinData) {
      proc.stdin.write(stdinData);
      proc.stdin.end();
    } else {
      proc.stdin.end();
    }
  });
}

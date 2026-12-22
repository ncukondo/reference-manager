import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FulltextConfig } from "../../config/schema.js";
import { withContactHint } from "../../features/import/contact.js";
import type { AddReferencesResult } from "../../features/operations/add.js";
import type { FulltextFetchResult } from "../../features/operations/fulltext/fetch.js";
import type { ExecutionContext } from "../execution-context.js";
import {
  type AddCommandOptions,
  type AddCommandResult,
  type AutoFetchOptions,
  autoFetchFulltext,
  executeAdd,
  formatAddOutput,
  getExitCode,
  printUrlProgress,
} from "./add.js";

describe("add command", () => {
  describe("executeAdd", () => {
    const mockImport = vi.fn();

    const createContext = (): ExecutionContext =>
      ({
        type: "local",
        library: {
          import: mockImport,
        },
      }) as unknown as ExecutionContext;

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("should call context.library.import with inputs and force option", async () => {
      const mockResult: AddReferencesResult = {
        added: [{ id: "Smith-2024", title: "Test Paper" }],
        failed: [],
        skipped: [],
      };
      mockImport.mockResolvedValue(mockResult);

      const options: AddCommandOptions = {
        inputs: ["10.1234/test"],
        force: false,
      };
      const context = createContext();

      const result = await executeAdd(options, context);

      expect(mockImport).toHaveBeenCalledWith(["10.1234/test"], {
        force: false,
      });
      expect(result).toEqual(mockResult);
    });

    it("should pass format option", async () => {
      const mockResult: AddReferencesResult = {
        added: [],
        failed: [],
        skipped: [],
      };
      mockImport.mockResolvedValue(mockResult);

      const options: AddCommandOptions = {
        inputs: ["test.bib"],
        force: true,
        format: "bibtex",
      };
      const context = createContext();

      await executeAdd(options, context);

      expect(mockImport).toHaveBeenCalledWith(["test.bib"], {
        force: true,
        format: "bibtex",
      });
    });

    it("should pass isbn format option", async () => {
      const mockResult: AddReferencesResult = {
        added: [],
        failed: [],
        skipped: [],
      };
      mockImport.mockResolvedValue(mockResult);

      const options: AddCommandOptions = {
        inputs: ["ISBN:9784000000000"],
        force: true,
        format: "isbn",
      };
      const context = createContext();

      await executeAdd(options, context);

      expect(mockImport).toHaveBeenCalledWith(["ISBN:9784000000000"], {
        force: true,
        format: "isbn",
      });
    });

    it("should pass pubmedConfig option", async () => {
      const mockResult: AddReferencesResult = {
        added: [],
        failed: [],
        skipped: [],
      };
      mockImport.mockResolvedValue(mockResult);

      const options: AddCommandOptions = {
        inputs: ["12345678"],
        force: true,
        format: "pmid",
        pubmedConfig: { email: "test@example.com" },
      };
      const context = createContext();

      await executeAdd(options, context);

      expect(mockImport).toHaveBeenCalledWith(["12345678"], {
        force: true,
        format: "pmid",
        pubmedConfig: { email: "test@example.com" },
      });
    });

    it("should pass contactEmail option", async () => {
      mockImport.mockResolvedValue({ added: [], failed: [], skipped: [] });

      const options: AddCommandOptions = {
        inputs: ["10.1000/xyz"],
        force: false,
        contactEmail: "user@example.com",
      };

      await executeAdd(options, createContext());

      expect(mockImport).toHaveBeenCalledWith(["10.1000/xyz"], {
        force: false,
        contactEmail: "user@example.com",
      });
    });

    it("should pass stdinContent option", async () => {
      const mockResult: AddReferencesResult = {
        added: [],
        failed: [],
        skipped: [],
      };
      mockImport.mockResolvedValue(mockResult);

      const options: AddCommandOptions = {
        inputs: ["-"],
        force: false,
        stdinContent: "@article{test, title={Test}}",
      };
      const context = createContext();

      await executeAdd(options, context);

      expect(mockImport).toHaveBeenCalledWith(["-"], {
        force: false,
        stdinContent: "@article{test, title={Test}}",
      });
    });
  });

  describe("formatAddOutput", () => {
    // The hint is longer than the 80 characters an error is cut to (#162)
    describe("contact address hint", () => {
      const message = (doi: string) => `Crossref API responded with status 429 for DOI ${doi}`;
      const result: AddCommandResult = {
        added: [],
        failed: [
          {
            source: "10.1000/a",
            error: withContactHint(message("10.1000/a"), "crossref", 429, {}),
            reason: "fetch_error",
          },
          {
            source: "10.1000/b",
            error: withContactHint(message("10.1000/b"), "crossref", 429, {}),
            reason: "fetch_error",
          },
          { source: "10.1000/c", error: "Not found", reason: "not_found" },
        ],
        skipped: [],
      };
      const hint = withContactHint("x", "crossref", 429, {}).slice("x. ".length);

      it.each([false, true])("prints it whole on its own line, once (verbose: %s)", (verbose) => {
        const lines = formatAddOutput(result, verbose).split("\n");

        expect(lines).toContain(`  - 10.1000/a: ${message("10.1000/a")}`);
        expect(lines).toContain(`  - 10.1000/b: ${message("10.1000/b")}`);
        expect(lines).toContain("  - 10.1000/c: Not found");
        expect(lines.filter((line) => line === hint)).toHaveLength(1);
        expect(lines.indexOf(hint)).toBeGreaterThan(lines.indexOf("  - 10.1000/c: Not found"));
      });
    });

    it("should format successful additions", () => {
      const result: AddCommandResult = {
        added: [
          { id: "Smith-2024", title: "Machine Learning Applications" },
          { id: "Jones-2023", title: "Data Science Methods" },
        ],
        failed: [],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Added 2 reference(s):");
      expect(output).toContain("Smith-2024");
      expect(output).toContain("Machine Learning Applications");
      expect(output).toContain("Jones-2023");
      expect(output).toContain("Data Science Methods");
    });

    it("should format with ID change indication", () => {
      const result: AddCommandResult = {
        added: [
          { id: "Smith-2024a", title: "New Paper", idChanged: true, originalId: "Smith-2024" },
        ],
        failed: [],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Smith-2024a");
      expect(output).toContain("(was: Smith-2024)");
    });

    it("should format failed items", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [{ source: "99999999", error: "Not found" }],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Failed to add 1 item(s):");
      expect(output).toContain("99999999");
      expect(output).toContain("Not found");
    });

    it("should format skipped duplicates", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [],
        skipped: [{ source: "10.1234/test", existingId: "Smith-2024" }],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Skipped 1 duplicate(s):");
      expect(output).toContain("10.1234/test");
      expect(output).toContain("Smith-2024");
    });

    it("should say when a duplicate was added from the same input", () => {
      const result: AddCommandResult = {
        added: [{ id: "Smith-2024", title: "Paper 1" }],
        failed: [],
        skipped: [
          { source: "second.json", existingId: "Smith-2024", inSameInput: true },
          { source: "third.json", existingId: "Jones-2023" },
        ],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("  - second.json: matches 'Smith-2024', added from the same input");
      expect(output).toContain("  - third.json: matches existing 'Jones-2023'");
    });

    it("should format mixed results", () => {
      const result: AddCommandResult = {
        added: [{ id: "Smith-2024", title: "Paper 1" }],
        failed: [{ source: "invalid", error: "Parse error" }],
        skipped: [{ source: "10.1234/dup", existingId: "Jones-2023" }],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Added 1 reference(s):");
      expect(output).toContain("Failed to add 1 item(s):");
      expect(output).toContain("Skipped 1 duplicate(s):");
    });

    it("should show verbose output when requested", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [
          { source: "99999999", error: "HTTP 404 - Not found\nAPI: https://api.example.com" },
        ],
        skipped: [],
      };

      const output = formatAddOutput(result, true);

      expect(output).toContain("HTTP 404 - Not found");
      expect(output).toContain("API: https://api.example.com");
    });

    it.each([false, true])(
      "should show id, field, reason and fix of every problem in an invalid item (verbose: %s)",
      (verbose) => {
        const error = [
          "Cannot add an invalid reference:",
          '  - [k1] volume: expected string, received number → replace it with "12"',
          `  - [k1] page: expected string, received null → ${"remove it or replace it with a string"}`,
        ].join("\n");

        const output = formatAddOutput(
          {
            added: [],
            failed: [
              { source: "refs.bib", error, reason: "validation_error" },
              { source: "10.1/x", error: "Not found", reason: "not_found" },
            ],
            skipped: [],
          },
          verbose
        );

        expect(output).toBe(
          [
            "Failed to add 2 item(s):",
            "  - refs.bib: Cannot add an invalid reference:",
            '      - [k1] volume: expected string, received number → replace it with "12"',
            "      - [k1] page: expected string, received null → remove it or replace it with a string",
            "  - 10.1/x: Not found",
          ].join("\n")
        );
      }
    );

    it("should truncate long errors in non-verbose mode", () => {
      const longError = "A".repeat(200);
      const result: AddCommandResult = {
        added: [],
        failed: [{ source: "test", error: longError }],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output.length).toBeLessThan(longError.length);
      expect(output).toContain("...");
    });

    it("should format empty result", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Added 0 reference(s).");
    });

    it("should format warnings for added items", () => {
      const result: AddCommandResult = {
        added: [
          {
            id: "Smith-2024",
            title: "Test Paper",
            warnings: ["JavaScript disabled: dynamic content may be missing"],
          },
        ],
        failed: [],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Added 1 reference(s):");
      expect(output).toContain("Smith-2024");
      expect(output).toContain("Warning");
      expect(output).toContain("JavaScript disabled: dynamic content may be missing");
    });

    it("should format multiple warnings for added items", () => {
      const result: AddCommandResult = {
        added: [
          {
            id: "Smith-2024",
            title: "Test Paper",
            warnings: ["Warning 1", "Warning 2"],
          },
        ],
        failed: [],
        skipped: [],
      };

      const output = formatAddOutput(result, false);

      expect(output).toContain("Warning");
      expect(output).toContain("Warning 1");
      expect(output).toContain("Warning 2");
    });
  });

  describe("getExitCode", () => {
    it("should return 0 when at least one reference added", () => {
      const result: AddCommandResult = {
        added: [{ id: "Smith-2024", title: "Test" }],
        failed: [],
        skipped: [],
      };

      expect(getExitCode(result)).toBe(0);
    });

    it("should return 0 for partial success (some added, some failed)", () => {
      const result: AddCommandResult = {
        added: [{ id: "Smith-2024", title: "Test" }],
        failed: [{ source: "invalid", error: "Error" }],
        skipped: [],
      };

      expect(getExitCode(result)).toBe(0);
    });

    it("should return 0 when all skipped (no failures)", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [],
        skipped: [{ source: "dup", existingId: "existing" }],
      };

      expect(getExitCode(result)).toBe(0);
    });

    it("should return 1 when complete failure (nothing added, has failures)", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [{ source: "invalid", error: "Error" }],
        skipped: [],
      };

      expect(getExitCode(result)).toBe(1);
    });

    it("should return 0 when empty input (nothing to add)", () => {
      const result: AddCommandResult = {
        added: [],
        failed: [],
        skipped: [],
      };

      expect(getExitCode(result)).toBe(0);
    });
  });

  describe("autoFetchFulltext", () => {
    const mockFulltextFetch = vi.fn();

    const createContext = (): ExecutionContext =>
      ({
        type: "local",
        library: {
          import: vi.fn(),
        },
      }) as unknown as ExecutionContext;

    const defaultFulltextConfig: FulltextConfig = {
      preferSources: ["pmc", "arxiv", "unpaywall", "core"],
      autoFetchOnAdd: false,
      sources: {
        unpaywallEmail: undefined,
        coreApiKey: undefined,
      },
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("should call fulltextFetch for each added item", async () => {
      const successResult: FulltextFetchResult = {
        success: true,
        referenceId: "Smith-2024",
        source: "pmc",
        attachedFiles: ["pdf"],
      };
      mockFulltextFetch.mockResolvedValue(successResult);

      const addedItems = [
        { id: "Smith-2024", title: "Test Paper 1" },
        { id: "Jones-2023", title: "Test Paper 2" },
      ];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      const results = await autoFetchFulltext(addedItems, createContext(), options);

      expect(mockFulltextFetch).toHaveBeenCalledTimes(2);
      expect(results).toHaveLength(2);
    });

    it("should pass correct options to fulltextFetch", async () => {
      const successResult: FulltextFetchResult = {
        success: true,
        referenceId: "Smith-2024",
        source: "pmc",
        attachedFiles: ["pdf"],
      };
      mockFulltextFetch.mockResolvedValue(successResult);

      const addedItems = [{ id: "Smith-2024", title: "Test Paper" }];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      await autoFetchFulltext(addedItems, createContext(), options);

      expect(mockFulltextFetch).toHaveBeenCalledWith(expect.anything(), {
        identifier: "Smith-2024",
        idType: "id",
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
      });
    });

    it("should return empty array when no items added", async () => {
      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      const results = await autoFetchFulltext([], createContext(), options);

      expect(results).toEqual([]);
      expect(mockFulltextFetch).not.toHaveBeenCalled();
    });

    it("should not throw when fulltextFetch fails", async () => {
      mockFulltextFetch.mockResolvedValue({
        success: false,
        error: "No OA sources found for Smith-2024",
      });

      const addedItems = [{ id: "Smith-2024", title: "Test Paper" }];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      const results = await autoFetchFulltext(addedItems, createContext(), options);

      expect(results).toHaveLength(1);
      expect(results[0]?.success).toBe(false);
    });

    it("should not throw when fulltextFetch throws an exception", async () => {
      mockFulltextFetch.mockRejectedValue(new Error("Network error"));

      const addedItems = [{ id: "Smith-2024", title: "Test Paper" }];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      const results = await autoFetchFulltext(addedItems, createContext(), options);

      expect(results).toHaveLength(1);
      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toContain("Network error");
    });

    it("should return results that do not affect add exit code even when all fetch fail", async () => {
      mockFulltextFetch.mockRejectedValue(new Error("Network timeout"));

      const addedItems = [
        { id: "Smith-2024", title: "Test Paper 1" },
        { id: "Jones-2023", title: "Test Paper 2" },
      ];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      // autoFetchFulltext should complete without throwing
      const results = await autoFetchFulltext(addedItems, createContext(), options);

      // All results are failures, but function completed normally
      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(result.success).toBe(false);
      }
    });

    it("should return error message when no OA source found", async () => {
      mockFulltextFetch.mockResolvedValue({
        success: false,
        error: "No OA sources found for Smith-2024",
      });

      const addedItems = [{ id: "Smith-2024", title: "Test Paper" }];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      const results = await autoFetchFulltext(addedItems, createContext(), options);

      expect(results).toHaveLength(1);
      expect(results[0]?.success).toBe(false);
      expect(results[0]?.error).toContain("No OA sources found");
    });

    it("should continue fetching remaining items when one fails", async () => {
      mockFulltextFetch.mockRejectedValueOnce(new Error("Network error")).mockResolvedValueOnce({
        success: true,
        referenceId: "Jones-2023",
        source: "arxiv",
        attachedFiles: ["pdf"],
      });

      const addedItems = [
        { id: "Smith-2024", title: "Test Paper 1" },
        { id: "Jones-2023", title: "Test Paper 2" },
      ];

      const options: AutoFetchOptions = {
        fulltextConfig: defaultFulltextConfig,
        fulltextDirectory: "/tmp/attachments",
        fulltextFetchFn: mockFulltextFetch,
      };

      const results = await autoFetchFulltext(addedItems, createContext(), options);

      expect(results).toHaveLength(2);
      expect(results[0]?.success).toBe(false);
      expect(results[1]?.success).toBe(true);
    });
  });

  describe("printUrlProgress", () => {
    let stderrWriteSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      stderrWriteSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    afterEach(() => {
      stderrWriteSpy.mockRestore();
    });

    it("should print 'Fetching <URL>...' for URL inputs", () => {
      printUrlProgress(["https://example.com/article"], false);

      expect(stderrWriteSpy).toHaveBeenCalledWith("Fetching https://example.com/article...\n");
    });

    it("should not print anything for non-URL inputs", () => {
      printUrlProgress(["10.1234/test", "ISBN:9784000000000"], false);

      expect(stderrWriteSpy).not.toHaveBeenCalled();
    });

    it("should print progress for each URL when multiple inputs include URLs", () => {
      printUrlProgress(["10.1234/test", "https://example.com/a", "https://example.com/b"], false);

      expect(stderrWriteSpy).toHaveBeenCalledTimes(2);
      expect(stderrWriteSpy).toHaveBeenCalledWith("Fetching https://example.com/a...\n");
      expect(stderrWriteSpy).toHaveBeenCalledWith("Fetching https://example.com/b...\n");
    });

    it("should not print when quiet is true", () => {
      printUrlProgress(["https://example.com/article"], true);

      expect(stderrWriteSpy).not.toHaveBeenCalled();
    });

    it("should not print for empty inputs", () => {
      printUrlProgress([], false);

      expect(stderrWriteSpy).not.toHaveBeenCalled();
    });
  });
});

/**
 * End-to-end tests for add command
 * Tests actual CLI execution with stdin handling
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Add Command E2E", () => {
  let testDir: string;
  let libraryPath: string;

  beforeEach(async () => {
    // Create test directory
    testDir = path.join(os.tmpdir(), `add-e2e-test-${Date.now()}`);
    await fs.mkdir(testDir, { recursive: true });

    // Create empty library
    libraryPath = path.join(testDir, "library.json");
    await fs.writeFile(libraryPath, "[]", "utf-8");
  });

  afterEach(async () => {
    // Clean up test directory
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe("stdin handling", () => {
    it("should read JSON from stdin", async () => {
      const jsonData = JSON.stringify([
        { id: "stdin1", type: "article-journal", title: "From Stdin" },
      ]);

      const result = await runCli(["add", "--library", libraryPath], jsonData);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("From Stdin");
    });

    it("should read multiple references from stdin", async () => {
      const jsonData = JSON.stringify([
        { id: "stdin1", type: "article-journal", title: "First Stdin" },
        { id: "stdin2", type: "book", title: "Second Stdin" },
      ]);

      const result = await runCli(["add", "--library", libraryPath], jsonData);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 2 reference");
    });

    it("should read BibTeX from stdin with explicit format", async () => {
      const bibtexData = `@article{bibtex2024,
  title = {BibTeX from Stdin},
  year = {2024}
}`;

      const result = await runCli(["add", "--library", libraryPath, "-i", "bibtex"], bibtexData);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("BibTeX from Stdin");
    });

    it("should read RIS from stdin with explicit format", async () => {
      const risData = `TY  - JOUR
TI  - RIS from Stdin
PY  - 2024
ER  - `;

      const result = await runCli(["add", "--library", libraryPath, "-i", "ris"], risData);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("RIS from Stdin");
    });
  });

  describe("file import via CLI", () => {
    it("should import from JSON file", async () => {
      const jsonPath = path.join(testDir, "refs.json");
      await fs.writeFile(
        jsonPath,
        JSON.stringify([{ id: "file1", type: "article-journal", title: "From File" }]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, jsonPath]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("From File");
    });

    it("should import from BibTeX file", async () => {
      const bibPath = path.join(testDir, "refs.bib");
      await fs.writeFile(
        bibPath,
        `@article{bib2024,
  title = {BibTeX Article},
  year = {2024}
}`,
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, bibPath]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("BibTeX Article");
    });

    it("should import from multiple files", async () => {
      const file1 = path.join(testDir, "file1.json");
      const file2 = path.join(testDir, "file2.json");

      await fs.writeFile(
        file1,
        JSON.stringify([{ id: "f1", type: "article-journal", title: "First File" }]),
        "utf-8"
      );
      await fs.writeFile(
        file2,
        JSON.stringify([{ id: "f2", type: "book", title: "Second File" }]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, file1, file2]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 2 reference");
    });

    // The line endings are written here, so that git cannot convert them
    const crlfNbib = [
      "PMID- 12345678",
      "TI  - A PubMed Export with CRLF",
      "FAU - Smith, John",
      "DP  - 2024",
      "",
    ].join("\r\n");

    it("should import an NBIB file with CRLF line endings", async () => {
      const nbibPath = path.join(testDir, "pubmed.nbib");
      await fs.writeFile(nbibPath, crlfNbib, "utf-8");

      const result = await runCli(["add", "--library", libraryPath, nbibPath]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("A PubMed Export with CRLF");
    });

    it("should import NBIB with CRLF line endings from stdin", async () => {
      const result = await runCli(["add", "--library", libraryPath], crlfNbib);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("A PubMed Export with CRLF");
    });

    it("should keep the PMID and add each author once from a PubMed export (#167, #168)", async () => {
      const nbibPath = path.join(testDir, "pubmed.nbib");
      // Shaped like a PubMed export, without DOI so that only the PMID finds the duplicate
      const nbib = [
        "PMID- 11111111",
        "OWN - NLM",
        "IS  - 1234-5678 (Electronic)",
        "DP  - 2024 Jan",
        "TI  - First PubMed record",
        "FAU - Smith, John A",
        "AU  - Smith JA",
        "AD  - Example University, Example City. smith@example.com.",
        "FAU - Doe, Jane",
        "AU  - Doe J",
        "PT  - Journal Article",
        "PT  - Research Support, Non-U.S. Gov't",
        "PMC - PMC1111111",
        "",
        "PMID- 22222222",
        "DP  - 2023",
        "TI  - Second PubMed record",
        "FAU - Roe, Richard",
        "AU  - Roe R",
        "PT  - Journal Article",
        "",
      ].join("\r\n");
      await fs.writeFile(nbibPath, nbib, "utf-8");

      const first = await runCli(["add", "--library", libraryPath, nbibPath]);

      expect(first.exitCode).toBe(0);
      expect(first.stderr).toContain("Added 2 reference");
      const saved = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
      expect(saved).toHaveLength(2);
      expect(saved[0]).toMatchObject({
        PMID: "11111111",
        PMCID: "PMC1111111",
        ISSN: "1234-5678",
        author: [
          { family: "Smith", given: "John A" },
          { family: "Doe", given: "Jane" },
        ],
      });
      expect(saved[1]).toMatchObject({
        PMID: "22222222",
        author: [{ family: "Roe", given: "Richard" }],
      });

      const second = await runCli(["add", "--library", libraryPath, "-o", "json", nbibPath]);

      const output = JSON.parse(second.stdout);
      expect(output.summary).toMatchObject({ added: 0, skipped: 2, failed: 0 });
      expect(output.skipped.map((s: { duplicateType: string }) => s.duplicateType)).toEqual([
        "pmid",
        "pmid",
      ]);
    });

    it("should fail on a file with nothing to import", async () => {
      const risPath = path.join(testDir, "empty.ris");
      await fs.writeFile(risPath, "TY  - JOUR\r\nER  - \r\n", "utf-8");

      const result = await runCli(["add", "--library", libraryPath, risPath]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Failed to add 1 item(s)");
      expect(result.stderr).toContain("RIS entry 1 has no fields that could be read");
      expect(JSON.parse(await fs.readFile(libraryPath, "utf-8"))).toEqual([]);
    });

    it("should add the RIS records it can read and report the others (#190)", async () => {
      const risPath = path.join(testDir, "mixed.ris");
      const ris = [
        "TY  - JOUR\nTI  - First\nAU  - Smith, John\nDA  - 2020\nER  -",
        "TY  -\nTI  - Second\nAU  - Doe, Jane\nDA  - 2021\nER  -",
        "TY  - JOUR\nTI  - Third\nPY  - 2020\nPY  - 2021\nER  -",
      ];
      await fs.writeFile(risPath, ris.join("\r\n"), "utf-8");

      const text = await runCli(["add", "--library", libraryPath, risPath]);

      expect(text.exitCode).toBe(0);
      expect(text.stderr).toContain("Added 2 reference(s)");
      expect(text.stderr).toContain(
        "Warning: RIS entry 2 has an empty type (TY), imported as document"
      );
      expect(text.stderr).toContain("Failed to add 1 item(s)");
      expect(text.stderr).toContain(
        "RIS entry 3: Failed to convert DA,PY to issued (PY given 2 times)"
      );
      const saved = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
      expect(saved.map((item: { id: string }) => item.id)).toEqual(["smith-2020", "doe-2021"]);

      const json = await runCli([
        "add",
        "--library",
        libraryPath,
        "--force",
        "-o",
        "json",
        risPath,
      ]);

      const output = JSON.parse(json.stdout);
      expect(output.summary).toMatchObject({ total: 3, added: 2, failed: 1 });
      expect(output.added[0].warnings).toBeUndefined();
      expect(output.added[1].warnings).toEqual([
        "RIS entry 2 has an empty type (TY), imported as document",
      ]);
      expect(output.failed[0].reason).toBe("parse_error");

      await fs.writeFile(risPath, ris[2] ?? "", "utf-8");
      const failed = await runCli(["add", "--library", libraryPath, "-o", "json", risPath]);
      expect(failed.exitCode).toBe(1);
      expect(JSON.parse(failed.stdout)).toMatchObject({
        summary: { total: 1, added: 0, failed: 1 },
        failed: [
          {
            reason: "parse_error",
            error: "RIS entry 1: Failed to convert DA,PY to issued (PY given 2 times)",
          },
        ],
      });
    });
  });

  describe("identifier input via CLI", () => {
    it("should recognize ISBN identifier with prefix", async () => {
      // Use a well-known ISBN that should resolve
      const result = await runCli(["add", "--library", libraryPath, "ISBN:9780596517748"]);

      // Should attempt to fetch (may succeed or fail depending on network/API)
      // The key is that it should NOT show "not a valid PMID or DOI" error
      expect(result.stderr).not.toContain("not a valid PMID or DOI");
      expect(result.stderr).not.toContain("not a valid PMID, DOI, or ISBN");
    });

    it("should recognize ISBN-13 without prefix", async () => {
      const result = await runCli(["add", "--library", libraryPath, "9780596517748"]);

      expect(result.stderr).not.toContain("not a valid PMID or DOI");
      expect(result.stderr).not.toContain("not a valid PMID, DOI, or ISBN");
    });

    it("should show updated error message for invalid identifier", async () => {
      const result = await runCli(["add", "--library", libraryPath, "invalid-identifier-12345"]);

      // Should show the updated error message that includes ISBN (truncated in non-verbose mode)
      // Old message was "not a valid PMID or DOI", new message starts with "not a valid PMID,"
      expect(result.stderr).not.toContain("not a valid PMID or DOI");
      expect(result.stderr).toContain("not a valid PMID,");
    });
  });

  describe("exit codes", () => {
    it("should return exit code 0 on success", async () => {
      const jsonPath = path.join(testDir, "refs.json");
      await fs.writeFile(
        jsonPath,
        JSON.stringify([{ id: "success1", type: "article-journal", title: "Success" }]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, jsonPath]);

      expect(result.exitCode).toBe(0);
    });

    it("should return exit code 1 when all inputs fail", async () => {
      // Non-existent file that looks like an identifier but isn't valid
      const result = await runCli(["add", "--library", libraryPath, "invalid-identifier"]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Failed");
    });

    it("should return exit code 0 for empty input (no stdin, no files)", async () => {
      // Use runCli with empty stdin to test no-input case
      const result = await runCli(["add", "--library", libraryPath], "");

      // With no stdin and no files, should complete with 0
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 0 reference");
    });

    it("should return exit code 0 for the export of an empty library", async () => {
      const exported = await runCli(["export", "--all", "--library", libraryPath]);
      expect(exported.exitCode).toBe(0);
      expect(JSON.parse(exported.stdout)).toEqual([]);

      const result = await runCli(["add", "--library", libraryPath], exported.stdout);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 0 reference");
      expect(result.stderr).not.toContain("Failed");
    });

    it("should return exit code 0 for a JSON file with an empty array", async () => {
      const jsonPath = path.join(testDir, "empty.json");
      await fs.writeFile(jsonPath, "[]", "utf-8");

      const result = await runCli(["add", "--library", libraryPath, jsonPath]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 0 reference");
    });

    it("should return exit code 0 for partial success", async () => {
      const validFile = path.join(testDir, "valid.json");
      await fs.writeFile(
        validFile,
        JSON.stringify([{ id: "valid1", type: "article-journal", title: "Valid" }]),
        "utf-8"
      );

      const result = await runCli([
        "add",
        "--library",
        libraryPath,
        validFile,
        "invalid-identifier",
      ]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).toContain("Failed");
    });
  });

  describe("output formatting", () => {
    it("should show added references in output", async () => {
      const jsonPath = path.join(testDir, "refs.json");
      await fs.writeFile(
        jsonPath,
        JSON.stringify([
          {
            id: "smith2024",
            type: "article-journal",
            title: "Machine Learning Paper",
            author: [{ family: "Smith" }],
            issued: { "date-parts": [[2024]] },
          },
        ]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, jsonPath]);

      // Original ID is preserved
      expect(result.stderr).toContain("smith2024");
      expect(result.stderr).toContain("Machine Learning Paper");
    });

    it("should show failure details with --verbose", async () => {
      const result = await runCli([
        "add",
        "--library",
        libraryPath,
        "--verbose",
        "not-valid-input",
      ]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Failed");
      // Verbose output should contain more details
      expect(result.stderr.length).toBeGreaterThan(0);
    });
  });

  describe("--verbose (#160)", () => {
    // A file that does not exist is taken for an identifier: a long error, cut without --verbose
    const missing = () => path.join(testDir, "missing-file.json");

    it("cuts a long error without --verbose", async () => {
      const result = await runCli(["add", "--library", libraryPath, missing()]);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("...");
      expect(result.stderr).not.toContain("Hint: If this is a file path");
    });

    it.each([
      ["after the subcommand", (args: string[]) => ["add", "--verbose", ...args]],
      ["before the subcommand", (args: string[]) => ["--verbose", "add", ...args]],
    ])("keeps the whole error with --verbose %s", async (_, build) => {
      const result = await runCli(build(["--library", libraryPath, missing()]));

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Hint: If this is a file path, check that the file exists.");
    });
  });

  describe("duplicate handling", () => {
    it("should skip duplicates by default", async () => {
      // Add first reference
      const file1 = path.join(testDir, "first.json");
      await fs.writeFile(
        file1,
        JSON.stringify([
          {
            id: "dup2024",
            type: "article-journal",
            title: "Duplicate Test",
            DOI: "10.1000/duplicate",
          },
        ]),
        "utf-8"
      );

      await runCli(["add", "--library", libraryPath, file1]);

      // Try to add same reference again
      const file2 = path.join(testDir, "second.json");
      await fs.writeFile(
        file2,
        JSON.stringify([
          {
            id: "dup2024new",
            type: "article-journal",
            title: "Duplicate Test New",
            DOI: "10.1000/duplicate",
          },
        ]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, file2]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Skipped 1 duplicate");
    });

    it("should add duplicates with --force", async () => {
      // Add first reference
      const file1 = path.join(testDir, "first.json");
      await fs.writeFile(
        file1,
        JSON.stringify([
          {
            id: "force2024",
            type: "article-journal",
            title: "Force Test",
            DOI: "10.1000/force",
          },
        ]),
        "utf-8"
      );

      await runCli(["add", "--library", libraryPath, file1]);

      // Add same reference with --force
      const file2 = path.join(testDir, "second.json");
      await fs.writeFile(
        file2,
        JSON.stringify([
          {
            id: "force2024new",
            type: "article-journal",
            title: "Force Test New",
            DOI: "10.1000/force",
          },
        ]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, "--force", file2]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).not.toContain("Skipped");
    });

    it("should detect ISBN duplicates for book type", async () => {
      // Add first book with ISBN
      const file1 = path.join(testDir, "book1.json");
      await fs.writeFile(
        file1,
        JSON.stringify([
          {
            id: "book2024",
            type: "book",
            title: "Introduction to Programming",
            ISBN: "9784000000000",
          },
        ]),
        "utf-8"
      );

      await runCli(["add", "--library", libraryPath, file1]);

      // Try to add book with same ISBN (different title)
      const file2 = path.join(testDir, "book2.json");
      await fs.writeFile(
        file2,
        JSON.stringify([
          {
            id: "book2024new",
            type: "book",
            title: "Different Title Same ISBN",
            ISBN: "9784000000000",
          },
        ]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, file2]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Skipped 1 duplicate");
    });

    it("should allow different chapters with same ISBN", async () => {
      // Add first chapter
      const file1 = path.join(testDir, "chapter1.json");
      await fs.writeFile(
        file1,
        JSON.stringify([
          {
            id: "chapter1",
            type: "chapter",
            title: "Chapter 1: Introduction",
            "container-title": "Programming Book",
            ISBN: "9784000000000",
          },
        ]),
        "utf-8"
      );

      await runCli(["add", "--library", libraryPath, file1]);

      // Add different chapter from same book
      const file2 = path.join(testDir, "chapter2.json");
      await fs.writeFile(
        file2,
        JSON.stringify([
          {
            id: "chapter2",
            type: "chapter",
            title: "Chapter 2: Advanced Topics",
            "container-title": "Programming Book",
            ISBN: "9784000000000",
          },
        ]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, file2]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.stderr).not.toContain("Skipped");
    });

    it("should detect duplicate chapters with same ISBN and title", async () => {
      // Add first chapter
      const file1 = path.join(testDir, "chapter1.json");
      await fs.writeFile(
        file1,
        JSON.stringify([
          {
            id: "chapter1",
            type: "chapter",
            title: "Chapter 1: Introduction",
            "container-title": "Programming Book",
            ISBN: "9784000000000",
          },
        ]),
        "utf-8"
      );

      await runCli(["add", "--library", libraryPath, file1]);

      // Try to add same chapter again
      const file2 = path.join(testDir, "chapter2.json");
      await fs.writeFile(
        file2,
        JSON.stringify([
          {
            id: "chapter1new",
            type: "chapter",
            title: "Chapter 1: Introduction",
            "container-title": "Programming Book",
            ISBN: "9784000000000",
          },
        ]),
        "utf-8"
      );

      const result = await runCli(["add", "--library", libraryPath, file2]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Skipped 1 duplicate");
    });
  });

  describe("--fetch-fulltext option", () => {
    it("should add reference and attempt fulltext fetch with --fetch-fulltext", async () => {
      const jsonData = JSON.stringify([
        {
          id: "NoDoi-2024",
          type: "article-journal",
          title: "Article Without DOI",
        },
      ]);

      const result = await runCli(["add", "--library", libraryPath, "--fetch-fulltext"], jsonData);

      // Add should succeed
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      // Fulltext fetch attempted but fails (no DOI/PMID on reference)
      expect(result.stderr).toContain("Fulltext for");
    });

    it("should skip fulltext fetch with --no-fetch-fulltext", async () => {
      const jsonData = JSON.stringify([
        {
          id: "NoDoi-2024b",
          type: "article-journal",
          title: "Another Article Without DOI",
        },
      ]);

      const result = await runCli(
        ["add", "--library", libraryPath, "--no-fetch-fulltext"],
        jsonData
      );

      // Add should succeed
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      // No fulltext fetch attempted
      expect(result.stderr).not.toContain("Fulltext for");
    });

    it("should skip fulltext fetch with --no-fetch-fulltext even when config enables it", async () => {
      // Create config file that enables auto-fetch
      const configPath = path.join(testDir, "config.toml");
      await fs.writeFile(configPath, "[fulltext]\nauto_fetch_on_add = true\n", "utf-8");

      const jsonData = JSON.stringify([
        {
          id: "NoDoi-2024c",
          type: "article-journal",
          title: "Yet Another Article",
        },
      ]);

      const result = await runCli(
        ["add", "--library", libraryPath, "--config", configPath, "--no-fetch-fulltext"],
        jsonData
      );

      // Add should succeed
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      // No fulltext fetch attempted (CLI flag overrides config)
      expect(result.stderr).not.toContain("Fulltext for");
    });

    it("should auto-fetch fulltext when config enables it", async () => {
      // Create config file that enables auto-fetch
      const configPath = path.join(testDir, "config.toml");
      await fs.writeFile(configPath, "[fulltext]\nauto_fetch_on_add = true\n", "utf-8");

      const jsonData = JSON.stringify([
        {
          id: "NoDoi-2024d",
          type: "article-journal",
          title: "Config Auto Fetch Article",
        },
      ]);

      const result = await runCli(
        ["add", "--library", libraryPath, "--config", configPath],
        jsonData
      );

      // Add should succeed
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Added 1 reference");
      // Fulltext fetch attempted via config
      expect(result.stderr).toContain("Fulltext for");
    });
  });
});

const CLI_PATH = path.resolve("bin/cli.js");

/**
 * Run CLI command with stdin input
 */
function runCli(
  args: string[],
  stdinData?: string
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn("node", [CLI_PATH, ...args], {
      env: { ...process.env, NODE_ENV: "test" },
    });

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

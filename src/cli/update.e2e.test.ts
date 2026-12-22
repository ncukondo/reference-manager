/**
 * End-to-end tests for update command with --set option
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI_PATH = path.resolve("bin/cli.js");

describe("Update Command E2E --set option", () => {
  let testDir: string;
  let libraryPath: string;

  const runCli = (args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      const proc = spawn("node", [CLI_PATH, "--library", libraryPath, ...args], {
        env: {
          ...process.env,
          NODE_ENV: "test",
          // Some Node versions (22.13.0) print a warning about `punycode`, used by a dependency
          NODE_OPTIONS: "--disable-warning=DEP0040",
        },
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
        resolve({ exitCode: code ?? 0, stdout, stderr });
      });

      proc.stdin.end();
    });

  const readLibrary = async () => {
    const content = await fs.readFile(libraryPath, "utf-8");
    return JSON.parse(content);
  };

  beforeEach(async () => {
    testDir = path.join(os.tmpdir(), `update-e2e-test-${Date.now()}`);
    await fs.mkdir(testDir, { recursive: true });

    libraryPath = path.join(testDir, "library.json");
    const library = [
      {
        id: "Smith-2024",
        type: "article-journal",
        title: "Original Title",
        abstract: "Original abstract",
        author: [{ family: "Smith", given: "John" }],
        issued: { "date-parts": [[2024]] },
        custom: {
          uuid: "123e4567-e89b-12d3-a456-426614174000",
          created_at: "2024-01-01T00:00:00.000Z",
          timestamp: "2024-01-01T00:00:00.000Z",
          tags: ["tag1", "tag2"],
        },
      },
    ];
    await fs.writeFile(libraryPath, JSON.stringify(library, null, 2), "utf-8");
  });

  afterEach(async () => {
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe("basic --set usage", () => {
    it("should update title with --set", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "title=New Title"]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Updated");

      const library = await readLibrary();
      expect(library[0].title).toBe("New Title");
    });

    it("should update multiple fields with multiple --set options", async () => {
      const result = await runCli([
        "update",
        "Smith-2024",
        "--set",
        "title=New Title",
        "--set",
        "DOI=10.1234/test",
      ]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].title).toBe("New Title");
      expect(library[0].DOI).toBe("10.1234/test");
    });

    it("should clear field with empty value", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "abstract="]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].abstract).toBeUndefined();
    });
  });

  describe("array operations", () => {
    it("should replace tags array", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "custom.tags=new1,new2,new3"]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].custom.tags).toEqual(["new1", "new2", "new3"]);
    });

    it("should add to tags array with +=", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "custom.tags+=tag3"]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].custom.tags).toContain("tag3");
      expect(library[0].custom.tags).toContain("tag1");
      expect(library[0].custom.tags).toContain("tag2");
    });

    it("should remove from tags array with -=", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "custom.tags-=tag1"]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].custom.tags).not.toContain("tag1");
      expect(library[0].custom.tags).toContain("tag2");
    });
  });

  describe("author field", () => {
    it("should set single author", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "author=Doe, Jane"]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].author).toEqual([{ family: "Doe", given: "Jane" }]);
    });

    it("should set multiple authors", async () => {
      const result = await runCli([
        "update",
        "Smith-2024",
        "--set",
        "author=Smith, John; Doe, Jane",
      ]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].author).toEqual([
        { family: "Smith", given: "John" },
        { family: "Doe", given: "Jane" },
      ]);
    });
  });

  describe("date fields", () => {
    it("should set issued.raw date", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "issued.raw=2025-06-15"]);

      expect(result.exitCode).toBe(0);

      const library = await readLibrary();
      expect(library[0].issued).toEqual({ raw: "2025-06-15" });
    });
  });

  describe("ID change", () => {
    it("should change citation key", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "id=Smith-2024-updated"]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain("Updated");
      expect(result.stderr).toContain("Smith-2024-updated");

      const library = await readLibrary();
      expect(library[0].id).toBe("Smith-2024-updated");
    });

    // The command passes the id it asked for to the output, which compares it with the one given
    it("should not report a collision for a free id (#160)", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "id=Jones-2024"]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain("collision");
      expect(result.stderr).toContain('id: "Smith-2024" → "Jones-2024"');
    });

    it.each([
      ["--set", (_dir: string) => ["--set", "id=Smith-2024"], ""],
      ["a JSON file", (dir: string) => [path.join(dir, "patch.json")], '{"id":"Smith-2024"}'],
    ])(
      "should name the requested and the given id of a collision, from %s (#160)",
      async (_, args, patch) => {
        const library = await readLibrary();
        library.push({ id: "Other-2024", type: "book", title: "Other" });
        await fs.writeFile(libraryPath, JSON.stringify(library), "utf-8");
        if (patch) await fs.writeFile(path.join(testDir, "patch.json"), patch, "utf-8");

        const result = await runCli(["update", "Other-2024", ...args(testDir)]);

        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain("ID collision resolved: Smith-2024 → Smith-2024a");
      }
    );
  });

  describe("error cases", () => {
    it("should fail when using --set with file argument", async () => {
      const result = await runCli([
        "update",
        "Smith-2024",
        "updates.json",
        "--set",
        "title=New Title",
      ]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Cannot use --set with a file argument");
    });

    it("should fail with invalid --set syntax", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "invalid"]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Invalid --set syntax");
    });

    it("should fail with protected field", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "custom.uuid=new-uuid"]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Cannot set protected field");
    });

    it("should fail with unsupported field", async () => {
      const result = await runCli(["update", "Smith-2024", "--set", "unknown_field=value"]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Unsupported field");
    });

    it("should fail when reference not found", async () => {
      const result = await runCli(["update", "NonExistent", "--set", "title=New Title"]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Reference not found");
    });
  });

  it("should refuse to clear a required field instead of claiming an update (#121)", async () => {
    const result = await runCli(["update", "Smith-2024", "--set", "type="]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Cannot remove "type" of [Smith-2024]');
  });

  describe("null values in a JSON file (#121)", () => {
    // A config of its own keeps the developer's real config out of the test
    const run = async (updates: unknown, ...extra: string[]) => {
      const configPath = path.join(testDir, "config.toml");
      await fs.writeFile(configPath, "", "utf-8");
      const updatesPath = path.join(testDir, "updates.json");
      await fs.writeFile(updatesPath, JSON.stringify(updates), "utf-8");
      const config = ["--config", configPath];
      return {
        update: await runCli([...config, "update", "Smith-2024", updatesPath, ...extra]),
        list: () => runCli([...config, "list"]),
      };
    };

    it("should remove the field and keep the library readable", async () => {
      const { update, list } = await run({ abstract: null, custom: { tags: null } });

      expect(update.exitCode).toBe(0);
      expect(update.stderr).toContain('abstract: "Original abstract" → (removed)');
      const [item] = await readLibrary();
      expect(item).not.toHaveProperty("abstract");
      expect(item.custom).not.toHaveProperty("tags");

      const listed = await list();
      expect(listed.exitCode).toBe(0);
      expect(listed.stdout).toContain("Smith-2024");
    });

    it("should refuse an invalid value once, with exit code 1, and leave the file alone", async () => {
      const before = await fs.readFile(libraryPath, "utf-8");

      const { update } = await run({ volume: 12 });

      expect(update.exitCode).toBe(1);
      expect(update.stderr.match(/\[Smith-2024\] volume/g)).toHaveLength(1);
      expect(update.stderr).toContain('replace it with "12"');
      expect(await fs.readFile(libraryPath, "utf-8")).toBe(before);
    });

    it("should report an invalid value as JSON only with -o json", async () => {
      const { update } = await run({ type: null }, "-o", "json");

      expect(update.exitCode).toBe(1);
      expect(JSON.parse(update.stdout)).toMatchObject({ success: false, id: "Smith-2024" });
      expect(update.stderr).toBe("");
    });
  });

  describe("checks before saving and several --set on one field (#157, #176)", () => {
    const run = async (...args: string[]) => {
      const configPath = path.join(testDir, "config.toml");
      await fs.writeFile(configPath, "", "utf-8");
      return runCli(["--config", configPath, "update", "Smith-2024", ...args]);
    };

    it("should apply -= and += on one field in order", async () => {
      const result = await run("--set", "custom.tags-=tag1", "--set", "custom.tags+=z");

      expect(result.exitCode).toBe(0);
      const [item] = await readLibrary();
      expect(item.custom.tags).toEqual(["tag2", "z"]);
    });

    it("should apply = and += on one field in order", async () => {
      const result = await run(
        "--set",
        "keyword=a; b",
        "--set",
        "keyword+=c",
        "--set",
        "keyword-=a"
      );

      expect(result.exitCode).toBe(0);
      const [item] = await readLibrary();
      expect(item.keyword).toBe("b; c");
    });

    it("should remove a list with an empty value", async () => {
      const result = await run("--set", "custom.tags=", "--set", "author=");

      expect(result.exitCode).toBe(0);
      const [item] = await readLibrary();
      expect(item.custom).not.toHaveProperty("tags");
      expect(item).not.toHaveProperty("author");
    });

    it.each([
      [["--set", "type=nonsense"], '"nonsense" is not a CSL type'],
      [["--set", "issued.raw=2021-13-45"], "month 13 is not between 1 and 12"],
      [["--set", "title+=x"], "only for lists"],
      [["--set", "custom.tags+="], "Nothing to add"],
    ])("should refuse %j with exit code 1 and change nothing", async (args, message) => {
      const before = await fs.readFile(libraryPath, "utf-8");

      const result = await run(...args);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(message);
      expect(await fs.readFile(libraryPath, "utf-8")).toBe(before);
    });

    it.each([
      [{ id: "" }, "[Smith-2024] id: must not be empty"],
      [{ issued: { "date-parts": [[2021, 2, 29]] } }, "day 29 is not in 2021-02"],
    ])("should refuse %j in a JSON file", async (updates, message) => {
      const before = await fs.readFile(libraryPath, "utf-8");
      const updatesPath = path.join(testDir, "updates.json");
      await fs.writeFile(updatesPath, JSON.stringify(updates), "utf-8");

      const result = await run(updatesPath);

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(message);
      expect(await fs.readFile(libraryPath, "utf-8")).toBe(before);
    });
  });
});

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../../config/schema.js";
import { Library } from "../../core/library.js";
import type { ILibraryOperations } from "../../features/operations/library-operations.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import { type RemoveToolParams, registerRemoveTool } from "./remove.js";

describe("MCP remove tool", () => {
  let tempDir: string;
  let libraryPath: string;
  let libraryOperations: ILibraryOperations;
  const getConfig = () =>
    ({
      library: libraryPath,
      attachments: { directory: path.join(tempDir, "attachments") },
      backup: { directory: path.join(tempDir, "backups") },
    }) as Config;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-remove-test-"));
    libraryPath = path.join(tempDir, "references.json");

    // Create library with test references
    const refs = [
      {
        id: "smith2024",
        type: "article-journal",
        title: "Machine Learning Applications",
        author: [{ family: "Smith", given: "John" }],
        issued: { "date-parts": [[2024]] },
      },
      {
        id: "jones2023",
        type: "article-journal",
        title: "Deep Learning in Healthcare",
        author: [{ family: "Jones", given: "Mary" }],
        issued: { "date-parts": [[2023]] },
      },
    ];
    await fs.writeFile(libraryPath, JSON.stringify(refs), "utf-8");
    const library = await Library.load(libraryPath);
    libraryOperations = new OperationsLibrary(library);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe("registerRemoveTool", () => {
    it("should register tool with correct name and description", () => {
      const registeredTools: Array<{
        name: string;
        config: { description?: string };
      }> = [];

      const mockServer = {
        registerTool: (name: string, config: { description?: string }, _cb: unknown) => {
          registeredTools.push({ name, config });
        },
      };

      registerRemoveTool(mockServer as never, () => libraryOperations, getConfig);

      expect(registeredTools).toHaveLength(1);
      expect(registeredTools[0].name).toBe("remove");
      expect(registeredTools[0].config.description).toContain("Remove");
    });
  });

  describe("remove tool callback", () => {
    it("should require force: true to remove", async () => {
      let capturedCallback: (
        args: RemoveToolParams
      ) => Promise<{ content: Array<{ type: string; text: string }> }>;

      const mockServer = {
        registerTool: (_name: string, _config: unknown, cb: typeof capturedCallback) => {
          capturedCallback = cb;
        },
      };

      registerRemoveTool(mockServer as never, () => libraryOperations, getConfig);

      // Try to remove without force
      const result = await capturedCallback?.({ id: "smith2024", force: false });

      const text = result.content.map((c) => c.text).join("\n");
      expect(text).toContain("force");
      expect(text.toLowerCase()).toContain("true");

      // Verify reference still exists
      expect(await libraryOperations.find("smith2024")).toBeDefined();
    });

    it("should remove reference when force is true", async () => {
      let capturedCallback: (
        args: RemoveToolParams
      ) => Promise<{ content: Array<{ type: string; text: string }> }>;

      const mockServer = {
        registerTool: (_name: string, _config: unknown, cb: typeof capturedCallback) => {
          capturedCallback = cb;
        },
      };

      registerRemoveTool(mockServer as never, () => libraryOperations, getConfig);

      // Remove with force
      const result = await capturedCallback?.({ id: "smith2024", force: true });

      const text = result.content.map((c) => c.text).join("\n");
      expect(text).toContain("Removed");
      expect(text).toContain("smith2024");

      // Verify reference is gone
      expect(await libraryOperations.find("smith2024")).toBeUndefined();
    });

    it("should report when reference not found", async () => {
      let capturedCallback: (
        args: RemoveToolParams
      ) => Promise<{ content: Array<{ type: string; text: string }> }>;

      const mockServer = {
        registerTool: (_name: string, _config: unknown, cb: typeof capturedCallback) => {
          capturedCallback = cb;
        },
      };

      registerRemoveTool(mockServer as never, () => libraryOperations, getConfig);

      // Try to remove non-existent reference
      const result = await capturedCallback?.({ id: "nonexistent", force: true });

      const text = result.content.map((c) => c.text).join("\n");
      expect(text.toLowerCase()).toContain("not found");
    });

    it("should include removed reference title in response", async () => {
      let capturedCallback: (
        args: RemoveToolParams
      ) => Promise<{ content: Array<{ type: string; text: string }> }>;

      const mockServer = {
        registerTool: (_name: string, _config: unknown, cb: typeof capturedCallback) => {
          capturedCallback = cb;
        },
      };

      registerRemoveTool(mockServer as never, () => libraryOperations, getConfig);

      const result = await capturedCallback?.({ id: "jones2023", force: true });

      const text = result.content.map((c) => c.text).join("\n");
      expect(text).toContain("Deep Learning in Healthcare");
    });
  });

  describe("attachments", () => {
    let folder: string;
    let remove: (args: RemoveToolParams) => Promise<string>;

    beforeEach(async () => {
      folder = path.join(tempDir, "attachments", "a-aaaaaaaa");
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, "fulltext.pdf"), "pdf");
      await fs.writeFile(path.join(folder, "supplement-data.csv"), "csv");
      const attachments = {
        directory: "a-aaaaaaaa",
        files: [
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "supplement-data.csv", role: "supplement" },
        ],
      };
      await fs.writeFile(
        libraryPath,
        JSON.stringify([{ id: "a", type: "book", title: "A", custom: { attachments } }])
      );
      libraryOperations = new OperationsLibrary(await Library.load(libraryPath));

      const server = {
        registerTool: (
          _name: string,
          _config: unknown,
          callback: (args: RemoveToolParams) => Promise<{ content: Array<{ text: string }> }>
        ) => {
          remove = async (args) => (await callback(args)).content.map((c) => c.text).join("\n");
        },
      };
      registerRemoveTool(server as never, () => libraryOperations, getConfig);
    });

    const reported = () => folder.replace(/\\/g, "/");

    it("keeps the files by default, whatever force is, and tells where they are", async () => {
      const text = await remove({ id: "a", force: true });

      expect(text).toBe(
        `Removed reference: a\nTitle: A\nFiles left in ${reported()}:\n  fulltext.pdf\n  supplement-data.csv`
      );
      expect((await fs.readdir(folder)).sort()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    });

    it("deletes them with deleteAttachments: true", async () => {
      const text = await remove({ id: "a", force: true, deleteAttachments: true });

      expect(text).toBe(
        `Removed reference: a\nTitle: A\nDeleted attachments in ${reported()}:\n  fulltext.pdf\n  supplement-data.csv`
      );
      await expect(fs.stat(folder)).rejects.toThrow("ENOENT");
    });

    it("tells when the attachments cannot be reached", async () => {
      await fs.rename(path.join(tempDir, "attachments"), path.join(tempDir, "unplugged"));

      const text = await remove({ id: "a", force: true, deleteAttachments: true });

      expect(text).toContain(
        `could not be confirmed in ${reported()}:\n  fulltext.pdf (the attachments directory cannot be reached)`
      );
    });

    it("removes nothing if the id occurs twice, and names a way that does not need this tool", async () => {
      const twins = ["Alpha", "Beta"].map((title) => ({ id: "a", type: "book", title }));
      await fs.writeFile(libraryPath, JSON.stringify(twins));
      libraryOperations = new OperationsLibrary(await Library.load(libraryPath));

      await expect(remove({ id: "a", force: true })).rejects.toThrow(
        /"Alpha", "Beta"\. Nothing was removed\. To choose one, run `ref remove` .* in a terminal/
      );
      expect(await libraryOperations.getAll()).toHaveLength(2);
    });

    it("does nothing with deleteAttachments but without force", async () => {
      await remove({ id: "a", force: false, deleteAttachments: true });

      expect(await libraryOperations.find("a")).toBeDefined();
      expect((await fs.readdir(folder)).sort()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    });
  });
});

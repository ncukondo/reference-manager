/**
 * Write tools must reach library.json before they report success (#126).
 * Every assertion here reads the file, never the in-memory library.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import { registerAllTools } from "./index.js";

vi.mock("../../features/check/checker.js", () => ({
  checkReference: vi.fn(async (item: CslItem) => ({
    id: item.id,
    uuid: item.custom?.uuid ?? "",
    status: "ok",
    findings: [],
    checkedAt: "2026-01-01T00:00:00.000Z",
    checkedSources: ["crossref"],
  })),
}));

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}
type ToolCallback = (args: Record<string, unknown>) => Promise<ToolResult>;

describe("MCP write tools persist to the library file", () => {
  let tempDir: string;
  let libraryPath: string;
  let saveSpy: MockInstance<() => Promise<void>>;
  let tools: Map<string, ToolCallback>;

  const createItem = (id: string): CslItem => ({
    id,
    type: "article-journal",
    title: `Title of ${id}`,
    custom: {
      uuid: `uuid-${id}`,
      created_at: "2024-01-01T00:00:00.000Z",
      timestamp: "2024-01-01T00:00:00.000Z",
    },
  });

  const readLibraryFile = async (): Promise<CslItem[]> =>
    JSON.parse(await fs.readFile(libraryPath, "utf-8"));

  const readItem = async (id: string): Promise<CslItem | undefined> =>
    (await readLibraryFile()).find((item) => item.id === id);

  const callTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const callback = tools.get(name);
    if (!callback) throw new Error(`Tool not registered: ${name}`);
    const result = await callback(args);
    const text = result.content.map((c) => c.text).join("\n");
    expect(result.isError, text).toBeFalsy();
    return text;
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-persistence-test-"));
    libraryPath = path.join(tempDir, "references.json");
    await fs.writeFile(
      libraryPath,
      JSON.stringify([createItem("smith2024"), createItem("jones2023")]),
      "utf-8"
    );

    const library = await Library.load(libraryPath);
    saveSpy = vi.spyOn(library, "save");
    const operations = new OperationsLibrary(library);
    const config = {
      library: libraryPath,
      attachments: { directory: path.join(tempDir, "attachments") },
      backup: { directory: path.join(tempDir, "backups") },
      fulltext: {},
    } as Config;

    tools = new Map();
    const server = {
      registerTool: (name: string, _config: unknown, callback: ToolCallback) => {
        tools.set(name, callback);
      },
    };
    registerAllTools(
      server as never,
      () => operations,
      () => config
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("remove deletes the reference from the file with a single save", async () => {
    const text = await callTool("remove", { id: "smith2024", force: true });

    expect(text).toContain("Removed reference: smith2024");
    expect((await readLibraryFile()).map((item) => item.id)).toEqual(["jones2023"]);
    expect(saveSpy).toHaveBeenCalledTimes(1);
  });

  it("remove does not report success when the file cannot be written", async () => {
    saveSpy.mockRejectedValueOnce(new Error("disk full"));

    // The MCP SDK turns a thrown error into an `isError` result
    await expect(callTool("remove", { id: "smith2024", force: true })).rejects.toThrow("disk full");
  });

  it("remove leaves the file untouched without force or when the id is unknown", async () => {
    const before = await fs.readFile(libraryPath, "utf-8");

    await callTool("remove", { id: "smith2024", force: false });
    await callTool("remove", { id: "nonexistent", force: true });

    expect(await fs.readFile(libraryPath, "utf-8")).toBe(before);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("add writes the new reference", async () => {
    await callTool("add", {
      input: JSON.stringify([{ id: "new2024", type: "book", title: "New Book" }]),
    });

    expect(await readItem("new2024")).toMatchObject({ title: "New Book" });
  });

  it("check writes the check result", async () => {
    await callTool("check", { ids: ["smith2024"] });

    expect((await readItem("smith2024"))?.custom?.check?.checked_at).toBe(
      "2026-01-01T00:00:00.000Z"
    );
  });

  it("fulltext_attach and fulltext_detach write the attachment metadata", async () => {
    const sourcePath = path.join(tempDir, "paper.pdf");
    await fs.writeFile(sourcePath, "%PDF-1.4");

    await callTool("fulltext_attach", { id: "smith2024", path: sourcePath });
    const attached = await readItem("smith2024");
    expect(attached?.custom?.attachments?.files).toMatchObject([{ filename: "fulltext.pdf" }]);

    await callTool("fulltext_detach", { id: "smith2024" });
    const detached = await readItem("smith2024");
    expect(detached).toBeDefined();
    expect(detached?.custom?.attachments).toBeUndefined();
  });
});

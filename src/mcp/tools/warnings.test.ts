import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fileUtils from "../../utils/file.js";
import { type McpContext, createMcpContext } from "../context.js";
import { registerAllTools } from "./index.js";

describe("backup warnings in MCP tool results", () => {
  let tempDir: string;
  let attachedFile: string;
  let context: McpContext;
  let client: Client;

  beforeEach(async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-warnings-test-"));
    const libraryPath = path.join(tempDir, "references.json");
    const attachments = {
      directory: "a-1",
      files: [{ filename: "supplement-data.csv", role: "supplement" }],
    };
    const items = [
      { id: "a", type: "book", title: "a", custom: { attachments } },
      { id: "b", type: "book", title: "b" },
    ];
    attachedFile = path.join(tempDir, "attachments", "a-1", "supplement-data.csv");
    await fs.mkdir(path.dirname(attachedFile), { recursive: true });
    await fs.writeFile(attachedFile, "csv");
    await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
    const configPath = path.join(tempDir, "config.toml");
    const toToml = (p: string) => JSON.stringify(p.replace(/\\/g, "/"));
    await fs.writeFile(
      configPath,
      `library = ${toToml(libraryPath)}\n[attachments]\ndirectory = ${toToml(path.join(tempDir, "attachments"))}\n`,
      "utf-8"
    );
    const directory = path.join(tempDir, "blocked");
    await fs.writeFile(directory, "");

    context = await createMcpContext({ configPath, backup: { directory } });
    const server = new McpServer({ name: "test", version: "0" });
    registerAllTools(
      server,
      () => context.libraryOperations,
      () => context.config
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client.close();
    await context.dispose();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return (result.content as { text: string }[]).map((block) => block.text);
  };

  it("adds a warning block to every write that could not be backed up", async () => {
    for (const id of ["a", "b"]) {
      const texts = await call("remove", { id, force: true });
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain(`Removed reference: ${id}`);
      expect(texts[1]).toMatch(/^Warning: Failed to back up /);
    }
  });

  it("keeps the warning next to the deleted attachments", async () => {
    const texts = await call("remove", { id: "a", force: true, deleteAttachments: true });

    expect(texts).toEqual([
      expect.stringMatching(/Deleted attachments in .*\n {2}supplement-data\.csv$/),
      expect.stringMatching(/^Warning: Failed to back up /),
    ]);
    await expect(fs.stat(attachedFile)).rejects.toThrow("ENOENT");
  });

  it("deletes no attachments, and keeps the warning, when saving fails", async () => {
    vi.spyOn(fileUtils, "writeFileAtomic").mockRejectedValue(new Error("EACCES: no write"));
    const result = await client.callTool({
      name: "remove",
      arguments: { id: "a", force: true, deleteAttachments: true },
    });

    expect(result.isError).toBe(true);
    expect(await fs.readFile(attachedFile, "utf-8")).toBe("csv");
    const texts = (result.content as { text: string }[]).map((block) => block.text);
    expect(texts).toEqual([
      "EACCES: no write",
      expect.stringMatching(/^Warning: Failed to back up/),
    ]);
  });

  it("reports a failure without warnings as before", async () => {
    vi.spyOn(context.libraryOperations, "list").mockRejectedValue(new Error("no list"));
    const result = await client.callTool({ name: "list", arguments: {} });
    expect(result).toMatchObject({ isError: true, content: [{ type: "text", text: "no list" }] });
    expect(result.content).toHaveLength(1);
  });

  it("leaves results without warnings unchanged", async () => {
    expect(await call("list", { format: "json" })).toHaveLength(1);
  });
});

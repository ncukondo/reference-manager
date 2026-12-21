import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type McpContext, createMcpContext } from "../context.js";
import { registerAllTools } from "./index.js";

describe("backup warnings in MCP tool results", () => {
  let tempDir: string;
  let context: McpContext;
  let client: Client;

  beforeEach(async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-warnings-test-"));
    const libraryPath = path.join(tempDir, "references.json");
    const items = ["a", "b"].map((id) => ({ id, type: "book", title: id }));
    await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
    const configPath = path.join(tempDir, "config.toml");
    await fs.writeFile(configPath, `library = "${libraryPath.replace(/\\/g, "/")}"\n`, "utf-8");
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

  it("leaves results without warnings unchanged", async () => {
    expect(await call("list", { format: "json" })).toHaveLength(1);
  });
});

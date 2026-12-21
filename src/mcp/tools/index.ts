import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "../../config/schema.js";
import type { ILibraryOperations } from "../../features/operations/library-operations.js";
import { collectWarnings } from "../../utils/warnings.js";
import { registerAddTool } from "./add.js";
import { registerCheckTool } from "./check.js";
import { registerCiteTool } from "./cite.js";
import {
  registerFulltextAttachTool,
  registerFulltextConvertTool,
  registerFulltextDetachTool,
  registerFulltextDiscoverTool,
  registerFulltextFetchTool,
  registerFulltextGetTool,
} from "./fulltext.js";
import { registerListTool } from "./list.js";
import { registerRemoveTool } from "./remove.js";
import { registerSearchTool } from "./search.js";
import { registerShowTool } from "./show.js";

type ToolCallback = (...args: unknown[]) => Promise<CallToolResult>;

/**
 * Wrap a server so that tools registered on it append warnings, such as a failed backup, to
 * their result. The user of an MCP client does not see this process's stderr.
 */
function withWarnings(server: McpServer): McpServer {
  const registerTool = (name: string, config: never, callback: ToolCallback) =>
    server.registerTool(name, config, (async (...args: unknown[]) => {
      const { result, warnings } = await collectWarnings(() => callback(...args));
      if (warnings.length === 0) return result;
      const blocks = warnings.map((text) => ({ type: "text" as const, text: `Warning: ${text}` }));
      return { ...result, content: [...result.content, ...blocks] };
    }) as never);
  return Object.assign(Object.create(server), { registerTool }) as McpServer;
}

/**
 * Register all tools with the MCP server.
 *
 * @param mcpServer - The MCP server instance
 * @param getLibraryOperations - Function to get the current library operations instance
 * @param getConfig - Function to get the current config (required for fulltext tools)
 */
export function registerAllTools(
  mcpServer: McpServer,
  getLibraryOperations: () => ILibraryOperations,
  getConfig: () => Config
): void {
  const server = withWarnings(mcpServer);
  registerSearchTool(server, getLibraryOperations, getConfig);
  registerListTool(server, getLibraryOperations, getConfig);
  registerCiteTool(server, getLibraryOperations);
  registerCheckTool(server, getLibraryOperations);
  registerAddTool(server, getLibraryOperations);
  registerRemoveTool(server, getLibraryOperations);
  registerShowTool(server, getLibraryOperations, getConfig);
  registerFulltextAttachTool(server, getLibraryOperations, getConfig);
  registerFulltextGetTool(server, getLibraryOperations, getConfig);
  registerFulltextDetachTool(server, getLibraryOperations, getConfig);
  registerFulltextDiscoverTool(server, getLibraryOperations, getConfig);
  registerFulltextFetchTool(server, getLibraryOperations, getConfig);
  registerFulltextConvertTool(server, getLibraryOperations, getConfig);
}

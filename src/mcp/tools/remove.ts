import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "../../config/schema.js";
import {
  formatAttachmentCleanup,
  getAttachmentLocations,
} from "../../features/attachments/cleanup.js";
import type { ILibraryOperations } from "../../features/operations/library-operations.js";
import { removeReference } from "../../features/operations/remove.js";

/**
 * Parameters for the remove tool
 */
export interface RemoveToolParams {
  /** Reference ID to remove */
  id: string;
  /** Must be true to actually remove (safety measure) */
  force: boolean;
  /** Also delete the attached files. Separate from `force`, which every removal needs */
  deleteAttachments?: boolean | undefined;
}

/**
 * Register the remove tool with the MCP server.
 *
 * @param server - The MCP server instance
 * @param getLibraryOperations - Function to get the current library operations instance
 * @param getConfig - Function to get the current config
 */
export function registerRemoveTool(
  server: McpServer,
  getLibraryOperations: () => ILibraryOperations,
  getConfig: () => Config
): void {
  server.registerTool(
    "remove",
    {
      description:
        "Remove a reference from the library by ID. Requires force: true to execute (safety measure). Attached files stay on disk and their location is reported, unless deleteAttachments is true.",
      inputSchema: {
        id: z.string().describe("Reference ID to remove"),
        force: z.boolean().describe("Must be true to actually remove the reference"),
        deleteAttachments: z
          .boolean()
          .optional()
          .describe(
            "Also permanently delete the files attached to the reference (default: false). Set it only if the user asked to delete the files."
          ),
      },
    },
    async (args: RemoveToolParams) => {
      // Safety check: require force to be true
      if (!args.force) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Remove operation requires force: true to execute. This is a safety measure to prevent accidental deletions.",
            },
          ],
        };
      }

      const libraryOps = getLibraryOperations();
      // libraryOps.remove() only changes memory; removeReference() also saves
      const result = await removeReference(libraryOps, {
        identifier: args.id,
        locations: getAttachmentLocations(getConfig()),
        deleteAttachments: args.deleteAttachments ?? false,
      });

      if (!result.removed) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Reference not found: ${args.id}`,
            },
          ],
        };
      }

      const title = result.removedItem?.title || "Unknown";
      const attachments = result.attachments
        ? `\n${formatAttachmentCleanup(result.attachments)}`
        : "";
      return {
        content: [
          {
            type: "text" as const,
            text: `Removed reference: ${args.id}\nTitle: ${title}${attachments}`,
          },
        ],
      };
    }
  );
}

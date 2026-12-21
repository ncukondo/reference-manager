/**
 * `ref mcp` - only a notice, as the MCP server was removed (ADR-018).
 */

import type { Command } from "commander";
import { ExitCode, exitWithError } from "../helpers.js";

export const MCP_COMMAND = "mcp";

const NOTICE = `The MCP server was removed. An AI agent that can use a terminal runs \`ref\` directly.
Remove the reference-manager entry or extension from your MCP client.
See https://github.com/ncukondo/reference-manager#moving-from-the-mcp-server`;

/**
 * Register the hidden command. MCP clients that are still configured start it and read stdout as
 * protocol messages, so it writes only to stderr.
 */
export function registerMcpCommand(program: Command): void {
  program
    .command(MCP_COMMAND, { hidden: true })
    .description("Removed. An AI agent that can use a terminal runs `ref` directly")
    .action(() => exitWithError(NOTICE, ExitCode.ERROR));
}

/**
 * Drop everything but the command name, so that the notice does not depend on what a client was
 * once told to pass: Commander would answer `--version` and `--help` on stdout, and refuse others.
 */
export function dropMcpArguments(argv: string[], commandName: string): string[] {
  return commandName === MCP_COMMAND ? [...argv.slice(0, 2), MCP_COMMAND] : argv;
}

/**
 * `ref mcp` as an MCP client starts it: stdin stays open, and stdout is read as protocol messages.
 */
import { spawn } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const CLI_PATH = path.resolve("bin/cli.js");

function runWithOpenStdin(
  args: string[]
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", [CLI_PATH, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });
    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    proc.on("error", reject);
    // The process may be gone before the request is written
    proc.stdin.on("error", () => {});
    proc.on("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    proc.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
  });
}

describe("ref mcp E2E", () => {
  it.each([[["mcp"]], [["mcp", "--config", ""]], [["mcp", "--version"]]])(
    "%j ends by itself with 1 and writes only to stderr",
    async (args) => {
      const result = await runWithOpenStdin(args);

      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("The MCP server was removed");
      expect(result.exitCode).toBe(1);
    }
  );
});

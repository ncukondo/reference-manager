import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram, main } from "../index.js";
import { stopHandlingInterruptions } from "../interruption.js";

/**
 * MCP clients start `ref mcp` with whatever arguments the user once configured, and read stdout as
 * protocol messages. So every form must give the same notice on stderr, and nothing on stdout.
 */
describe("ref mcp (removed)", () => {
  let stdout: string;
  let stderr: string;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    stdout = "";
    stderr = "";
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    // Commander ends the process for --version, --help and parse errors
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`process.exit(${code})`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = savedExitCode;
    stopHandlingInterruptions();
  });

  it.each([
    [["mcp"]],
    [["mcp", "--config", ""]],
    [["mcp", "--config", "/does/not/exist.toml"]],
    [["mcp", "--library", "/does/not/exist.json"]],
    [["--library", "/does/not/exist.json", "--no-backup", "mcp"]],
    [["--config", "", "mcp", "--version"]],
    [["--library", "", "mcp", "--help"]],
    [["mcp", "--library"]],
    [["mcp", "start", "extra"]],
    [["mcp", "--unknown", "-x"]],
    [["mcp", "--help"]],
    [["mcp", "-h"]],
    [["mcp", "--version"]],
    [["mcp", "--quiet"]],
  ])("%j: says what replaces it on stderr, and exits with 1", async (args) => {
    await main(["node", "ref", ...args]);

    expect(stdout).toBe("");
    expect(process.exitCode).toBe(1);
    expect(stderr).toContain("The MCP server was removed");
    expect(stderr).toContain("Remove");
    expect(stderr).toContain("`ref`");
  });

  it("is not listed in the help", () => {
    expect(createProgram().helpInformation()).not.toMatch(/\bmcp\b/i);
  });
});

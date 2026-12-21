import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram, main } from "../index.js";
import { stopHandlingInterruptions } from "../interruption.js";

/** Every form that worked before must give the notice, on stderr only, and fail. */
describe("ref server (removed)", () => {
  let temporaryDirectory: string;
  let stdout: string;
  let stderr: string;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    stdout = "";
    stderr = "";
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
    temporaryDirectory = mkdtempSync(join(tmpdir(), "server-notice-"));
    for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, temporaryDirectory);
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
    vi.unstubAllEnvs();
    rmSync(temporaryDirectory, { recursive: true, force: true });
    process.exitCode = savedExitCode;
    stopHandlingInterruptions();
  });

  /** As a server of an older version leaves it. */
  function writePortfile(content: unknown): void {
    mkdirSync(join(temporaryDirectory, "reference-manager"));
    writeFileSync(
      join(temporaryDirectory, "reference-manager", "server.port"),
      typeof content === "string" ? content : JSON.stringify(content)
    );
  }

  it.each([
    [["server"]],
    [["server", "start"]],
    [["server", "start", "--daemon", "--port", "3000"]],
    [["--library", "/does/not/exist.json", "server", "start"]],
    [["server", "stop"]],
    [["server", "status"]],
    [["--config", "/does/not/exist.toml", "server", "--help"]],
    [["server", "--version"]],
  ])("%j: says on stderr that it was removed, and exits with 1", async (args) => {
    await main(["node", "ref", ...args]);

    expect(stdout).toBe("");
    expect(process.exitCode).toBe(1);
    expect(stderr).toContain("The HTTP server was removed");
    expect(stderr).not.toContain("older version");
  });

  it("names a process of an older version that is still there, and does not end it", async () => {
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    writePortfile({ port: 3000, pid: 4321, library: "/library.json" });

    await main(["node", "ref", "server", "status"]);

    expect(stderr).toContain("may still be running, as process 4321");
    expect(stderr).toMatch(/end it \((kill|taskkill \/F \/PID) 4321\)/);
    expect(kill.mock.calls).toEqual([[4321, 0]]);
    expect(readFileSync(join(temporaryDirectory, "reference-manager", "server.port"))).toBeTruthy();
  });

  it.each([
    ["a process that ended", { port: 3000, pid: 2 ** 30 }],
    ["a damaged portfile", "{"],
    ["a portfile without a process", { port: 3000 }],
    ["a process group", { port: 3000, pid: -1 }],
  ])("does not mention a server for %s", async (_name, content) => {
    writePortfile(content);

    await main(["node", "ref", "server", "status"]);

    expect(stderr).toContain("The HTTP server was removed");
    expect(stderr).not.toContain("older version");
  });

  it("is not listed in the help", () => {
    expect(createProgram().helpInformation()).not.toMatch(/\bserver\b/i);
  });
});

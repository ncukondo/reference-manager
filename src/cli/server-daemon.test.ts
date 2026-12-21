import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isProcessRunning } from "../server/portfile.js";
import { spawnServerDaemon, waitForServerStart } from "./server-daemon.js";
import { getCliSpawnArgs } from "./spawn-args.js";

// Stand-in children: the real CLI would read the developer's own config
vi.mock("./spawn-args.js", () => ({ getCliSpawnArgs: vi.fn() }));

describe("server-daemon", () => {
  let dir: string;
  let portfilePath: string;

  const useScript = (script: string) =>
    vi
      .mocked(getCliSpawnArgs)
      .mockReturnValue({ command: process.execPath, args: ["-e", script, portfilePath] });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "server-daemon-test-"));
    portfilePath = path.join(dir, "run", "server.port");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("should resolve once the portfile appears", async () => {
    useScript('require("fs").writeFileSync(process.argv[1], "{}")');

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);

    expect(getCliSpawnArgs).toHaveBeenCalledWith(["server", "start"]);
    expect(daemon.pid).toBeGreaterThan(0);
    await expect(waitForServerStart(portfilePath, 10000, daemon)).resolves.toBeUndefined();
  });

  it("should fail with the child's own error as soon as it exits", async () => {
    useScript(
      'console.error("Error: Invalid CSL-JSON structure\\n  - [a-2026] page"); process.exitCode = 4'
    );

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);
    const error = await waitForServerStart(portfilePath, 60000, daemon).catch((e) => e);

    expect(error.message).toBe(
      "Server failed to start: Invalid CSL-JSON structure\n  - [a-2026] page"
    );
  });

  it("should report the exit code when the child wrote nothing", async () => {
    useScript("process.exitCode = 7");

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);

    await expect(waitForServerStart(portfilePath, 60000, daemon)).rejects.toThrow(
      "Server failed to start: process exited with code 7"
    );
  });

  it("should not show output left over from an earlier start", async () => {
    await fs.mkdir(path.dirname(portfilePath), { recursive: true });
    await fs.writeFile(path.join(path.dirname(portfilePath), "server.log"), "old error");
    useScript("process.exitCode = 1");

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);

    await expect(waitForServerStart(portfilePath, 60000, daemon)).rejects.toThrow(
      "process exited with code 1"
    );
  });

  it("should report a command that cannot be run", async () => {
    vi.mocked(getCliSpawnArgs).mockReturnValue({ command: path.join(dir, "missing"), args: [] });

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);

    await expect(waitForServerStart(portfilePath, 60000, daemon)).rejects.toThrow(/ENOENT/);
  });

  it("should accept a server that another process started first", async () => {
    useScript('require("fs").writeFileSync(process.argv[1], "{}"); process.exitCode = 4');

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);

    await expect(waitForServerStart(portfilePath, 10000, daemon)).resolves.toBeUndefined();
  });

  it("should stop the child on timeout and include its output and the log path", async () => {
    // Like the real CLI while it loads the library, this child ignores SIGTERM
    useScript(
      'process.on("SIGTERM", () => {}); console.error("still busy"); setTimeout(() => {}, 20000)'
    );

    const daemon = spawnServerDaemon(["server", "start"], portfilePath);
    const error = await waitForServerStart(portfilePath, 1500, daemon).catch((e) => e);

    expect(error.message).toContain("portfile not created within 1500ms");
    expect(error.message).toContain("still busy");
    expect(isProcessRunning(daemon.pid as number)).toBe(false);
    expect(error.message).toContain(path.join(path.dirname(portfilePath), "server.log"));
  });
});

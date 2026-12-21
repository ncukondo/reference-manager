import { spawn } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI_PATH = path.resolve("bin/cli.js");

describe("server start E2E", () => {
  let testDir: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), "server-start-e2e-"));
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it("should report a port in use and exit instead of lingering (#121)", async () => {
    const libraryPath = path.join(testDir, "library.json");
    const configPath = path.join(testDir, "config.toml");
    await fs.writeFile(libraryPath, "[]", "utf-8");
    await fs.writeFile(configPath, "[server]\nauto_start = false\n", "utf-8");
    const blocker = createServer().listen(0, "127.0.0.1");
    await once(blocker, "listening");
    const { port } = blocker.address() as AddressInfo;

    const child = spawn(
      "node",
      [CLI_PATH, "--config", configPath, "--library", libraryPath].concat([
        "server",
        "start",
        "--port",
        String(port),
      ]),
      // A temp directory of its own, so that no portfile is shared with a running server
      { env: { ...process.env, TMPDIR: testDir, TEMP: testDir, TMP: testDir } }
    );
    try {
      let stderr = "";
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      const [code] = await once(child, "close", { signal: AbortSignal.timeout(15000) });

      expect(stderr).toContain("EADDRINUSE");
      expect(code).not.toBe(0);
    } finally {
      child.kill("SIGKILL");
      blocker.close();
    }
  }, 20000);
});

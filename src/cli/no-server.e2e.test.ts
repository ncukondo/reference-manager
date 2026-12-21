/** Commands work on the library file themselves, whatever an older version left (ADR-018). */
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolateFrom, nodeCli, startProcess } from "../../test-fixtures/cli-process.js";

describe("ref without a server", () => {
  let directory: string;
  let library: string;
  let config: string;
  let portfile: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "no-server-e2e-"));
    library = path.join(directory, "library.json");
    config = path.join(directory, "config.toml");
    portfile = path.join(directory, "reference-manager", "server.port");
    fs.writeFileSync(library, JSON.stringify([{ id: "a-1", type: "book", title: "Old" }]));
    // A setting that used to start a server
    fs.writeFileSync(config, "[server]\nauto_start = true\n");
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    startProcess(nodeCli, args, { env: { ...isolateFrom(directory), ...env } }).closed;
  const runCommand = (...args: string[]) =>
    run(["--config", config, "--library", library, ...args]);

  /** Everything that uses the library: reading, writing, and shell completion. */
  async function useLibrary(): Promise<void> {
    const list = await runCommand("list");
    expect(list).toMatchObject({ code: 0, stdout: expect.stringContaining("Old") });
    expect(await runCommand("update", "a-1", "--set", "title=New")).toMatchObject({ code: 0 });
    expect(JSON.parse(fs.readFileSync(library, "utf-8"))[0].title).toBe("New");
    const line = "ref update ";
    const completion = await run([], {
      COMP_LINE: line,
      COMP_POINT: String(line.length),
      COMP_CWORD: "2",
      REFERENCE_MANAGER_CONFIG: config,
      REFERENCE_MANAGER_LIBRARY: library,
    });
    expect(completion.stdout).toContain("a-1");
  }

  it("does not start one, even if auto_start is still set", async () => {
    await useLibrary();
    expect(fs.existsSync(portfile)).toBe(false);
  });

  it("works with old server and watch settings, whatever their value", async () => {
    // Values that version 0.37 refused: then every command failed
    fs.writeFileSync(
      config,
      '[server]\nauto_start = "yes"\nauto_stop_minutes = -1\n[watch]\ndebounce_ms = -1\nuse_polling = 3\n'
    );

    await useLibrary();

    // Writes to the user config in the isolated directory, if anywhere
    const set = await runCommand("config", "set", "server.auto_start", "true");
    expect(set).toMatchObject({ code: 1 });
    expect(set.stderr).toContain("'server.auto_start' was removed");
  });

  it("does not contact one that an older version has started, and tells about it", async () => {
    let requests = 0;
    const server = createServer((_, response) => {
      requests++;
      response.end("{}");
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      fs.mkdirSync(path.dirname(portfile));
      fs.writeFileSync(portfile, JSON.stringify({ port, pid: process.pid, library }));

      await useLibrary();
      const result = await runCommand("server", "start", "--port", "3000");

      expect(requests).toBe(0);
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("The HTTP server was removed");
      expect(result.stderr).toContain(`process ${process.pid}`);
      expect(fs.existsSync(portfile)).toBe(true);
    } finally {
      server.close();
    }
  });
});

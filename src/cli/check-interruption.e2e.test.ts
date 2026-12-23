/**
 * Ctrl+C during `ref check`, and its progress in a terminal (#210). The built CLI runs with
 * test-fixtures/check-network.mjs, so that nothing reaches the network. So does the Bun binary, if
 * REFERENCE_MANAGER_TEST_BUN is set (see cli-process.ts).
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BUN,
  type RunningProcess,
  type Runtime,
  buildBinary,
  isWindows,
  isolateFrom,
  killProcess,
  nodeCli,
  startProcess,
} from "../../test-fixtures/cli-process.js";
import type { CslItem } from "../core/csl-json/types.js";

const NETWORK = path.resolve("test-fixtures/check-network.mjs");

/** Runs its arguments in a pseudo terminal, copies the output, and presses Ctrl+C once at a text. */
const IN_TERMINAL = `
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])
seen, pressed = b"", False
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    seen += data
    if not pressed and sys.argv[1].encode() in seen:
        pressed = True
        os.write(fd, b"\\x03")
sys.stdout.buffer.write(seen)
sys.stdout.flush()
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) & 255)
`;
const hasPseudoTerminal =
  process.platform === "linux" &&
  spawnSync("python3", ["-c", "import os, pty; os.waitstatus_to_exitcode"]).status === 0;

let directory: string;
let library: string;
let config: string;
let running: RunningProcess[];

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "check-interruption-"));
  fs.mkdirSync(path.join(directory, "library"));
  library = path.join(directory, "library", "library.json");
  config = path.join(directory, "config.toml");
  const backups = JSON.stringify(path.join(directory, "backups"));
  fs.writeFileSync(config, `[backup]\ndirectory = ${backups}\n`);
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: `ref-${i}`,
    type: "article-journal",
    title: "Title",
    DOI: `10.1234/${i}`,
  }));
  fs.writeFileSync(library, JSON.stringify(items));
  running = [];
});

afterEach(async () => {
  await Promise.all(running.map(killProcess));
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const readLibrary = (): CslItem[] => JSON.parse(fs.readFileSync(library, "utf-8"));
const checkedIds = () => readLibrary().flatMap(({ id, custom }) => (custom?.check ? [id] : []));

function listBackups(): string[] {
  const backups = path.join(directory, "backups");
  if (!fs.existsSync(backups)) return [];
  const entries = fs.readdirSync(backups, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile() && e.name.endsWith(".json.gz")).map((e) => e.name);
}

/** Start `ref check --all`, whose first requests get an answer; `then` is what the others get */
function startCheck(
  answers: number,
  then: "hang" | "ignore" | "refuse",
  args: string[],
  runtime: Runtime,
  env: NodeJS.ProcessEnv = {},
  references = "--all"
): RunningProcess {
  const options = ["--config", config, "--library", library, "--no-update-check"];
  const started = startProcess(
    runtime,
    [...options, "check", ...(references ? [references] : []), ...args],
    {
      env: {
        ...isolateFrom(directory),
        NODE_OPTIONS: `--import=${pathToFileURL(NETWORK).href}`,
        TERM: "xterm",
        TEST_ANSWERS: String(answers),
        TEST_THEN: then,
        ...env,
      },
    }
  );
  running.push(started);
  return started;
}

function describeInterruption(getCli: () => Runtime) {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("saves the results so far in one write: %s", async (signal, exitCode) => {
    const check = startCheck(7, "hang", [], getCli());
    await check.waitFor("TEST: held");
    check.child.kill(signal);
    const { code, stdout, stderr } = await check.closed;

    expect(stderr).toContain("[OK] ref-6");
    expect(stderr).not.toContain("ref-7");
    expect(stderr).toContain("Summary: 7 checked, 7 ok");
    expect(stderr).toContain("Stopped before the end: 3 references were not checked");
    expect(stderr).not.toContain("Checking ");
    expect(stdout).toBe("");
    expect(code).toBe(exitCode);
    expect(checkedIds()).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => `ref-${i}`));
    expect(listBackups()).toHaveLength(1);
  });

  it("writes JSON, and nothing to the library with --no-save", async () => {
    const before = fs.readFileSync(library, "utf-8");
    const check = startCheck(7, "hang", ["--no-save", "-o", "json"], getCli());
    await check.waitFor("TEST: held");
    check.child.kill("SIGINT");
    const { code, stdout } = await check.closed;

    expect(JSON.parse(stdout)).toMatchObject({ notChecked: 3, summary: { total: 7, ok: 7 } });
    expect(code).toBe(130);
    expect(fs.readFileSync(library, "utf-8")).toBe(before);
    expect(listBackups()).toEqual([]);
  });

  it("ends at once with the second one, and leaves the library as it was", async () => {
    const before = fs.readFileSync(library, "utf-8");
    const check = startCheck(7, "ignore", [], getCli());
    await check.waitFor("TEST: held");
    check.child.kill("SIGINT");
    await check.waitFor("TEST: given up");
    // Longer than the time in which a signal counts as a repetition of the first
    await setTimeout(100);
    check.child.kill("SIGINT");
    await check.closed;

    expect(check.child.signalCode).toBe("SIGINT");
    expect(fs.readFileSync(library, "utf-8")).toBe(before);
    expect(fs.readdirSync(path.dirname(library))).toEqual(["library.json"]);
  });

  // Writing to the disk blocks the process, so that no handler of a signal can run
  it("ends at once with the second one while a slow drive saves", async () => {
    const before = fs.readFileSync(library, "utf-8");
    const slow = { TEST_SLOW_SAVE: "20000" };
    const check = startCheck(7, "hang", [], getCli(), slow);
    await check.waitFor("TEST: held");
    check.child.kill("SIGINT");
    await check.waitFor("TEST: saving");
    check.child.kill("SIGINT");
    await check.closed;

    expect(check.child.signalCode).toBe("SIGINT");
    expect(fs.readFileSync(library, "utf-8")).toBe(before);
  }, 15000);

  it("ends quietly if the reader of its output has ended, too", async () => {
    const check = startCheck(7, "hang", ["-o", "json"], getCli());
    await check.waitFor("TEST: held");
    // As `cat` in a pipeline, which gets the Ctrl+C of the terminal as well
    check.child.stdout?.destroy();
    check.child.kill("SIGINT");
    const { code, stderr } = await check.closed;

    expect(stderr).toBe("TEST: held\nTEST: given up\n");
    expect(code).toBe(130);
    expect(checkedIds()).toHaveLength(7);
  });

  it.each([["json"], ["text"]])(
    "tells on stderr that the results could not be saved, also without a reader: %s",
    async (format) => {
      const before = fs.readFileSync(library, "utf-8");
      // The lock directory cannot be a file
      const env = { REFERENCE_MANAGER_LOCK_DIR: library };
      const check = startCheck(7, "hang", ["-o", format], getCli(), env);
      await check.waitFor("TEST: held");
      check.child.stdout?.destroy();
      check.child.kill("SIGINT");
      const { code, stderr } = await check.closed;

      expect(stderr.match(/^Error: .*lock/gm)).toHaveLength(1);
      expect(stderr).not.toContain("EPIPE");
      expect(code).toBe(1);
      expect(fs.readFileSync(library, "utf-8")).toBe(before);
    }
  );

  it.skipIf(!hasPseudoTerminal)(
    "shows the progress and the wait in a terminal, and ends the wait",
    async () => {
      const terminal: Runtime = ["python3", "-c", IN_TERMINAL, "s for Crossref)", ...getCli()];
      const { code, stdout } = await startCheck(7, "refuse", [], terminal).closed;

      expect(stdout).toMatch(/\rChecking 7\/10 \(waiting \d+ s for Crossref\)/);
      const afterLine = stdout.slice(stdout.lastIndexOf("Checking "));
      expect(afterLine).toContain("Stopped before the end: 3 references were not checked");
      expect(code).toBe(130);
      expect(checkedIds()).toHaveLength(7);
    }
  );

  it.skipIf(!hasPseudoTerminal)("asks no question of --fix after it", async () => {
    const items = readLibrary().map((item) => ({ ...item, title: "Something else entirely" }));
    fs.writeFileSync(library, JSON.stringify(items));
    const terminal: Runtime = ["python3", "-c", IN_TERMINAL, "s for Crossref)", ...getCli()];
    const { code, stdout } = await startCheck(7, "refuse", ["--fix"], terminal).closed;
    expect(stdout).toContain("[MISMATCH] ref-6");
    expect(stdout).not.toContain("Fix summary");
    expect(code).toBe(130);
    expect(checkedIds()).toHaveLength(7);
  });

  // Ink's screen for it listens to the signals, too. Bun stops all listeners when it removes its own
  it.skipIf(!hasPseudoTerminal).each([
    ["saves the results so far", "hang", 130],
    ["ends at once with the second one", "ignore", -2],
  ] as const)("%s after the references were chosen on a screen", async (_, then, exitCode) => {
    const before = fs.readFileSync(library, "utf-8");
    const steps = [
      { wait: "Enter:confirm" },
      ...[1, 2, 3].flatMap(() => [
        { sleep: 0.2 },
        { send: "\t" },
        { sleep: 0.2 },
        { send: "\x1b[B" },
      ]),
      { sleep: 0.3 },
      { send: "\r" },
      { wait: "TEST: held" },
      { signal: "SIGINT" },
      { wait: "TEST: given up" },
      ...(then === "ignore" ? [{ sleep: 0.2 }, { signal: "SIGINT" }] : []),
    ];
    const helper = path.resolve("test-fixtures/pseudo-terminal.py");
    const terminal: Runtime = ["python3", helper, JSON.stringify(steps), ...getCli()];
    const ended = await startCheck(2, then, [], terminal, { CI: "false" }, "").closed;
    const { code, output, error } = JSON.parse(ended.stdout);

    expect(error, output).toBeNull();
    expect(code, output).toBe(exitCode);
    if (then === "hang") {
      expect(output).toContain("Stopped before the end: 1 reference was not checked");
      expect(checkedIds()).toHaveLength(2);
    } else {
      expect(fs.readFileSync(library, "utf-8")).toBe(before);
    }
  });

  it.skipIf(!hasPseudoTerminal)("shows no progress with --quiet", async () => {
    const terminal: Runtime = ["python3", "-c", IN_TERMINAL, "never", ...getCli()];
    const { code, stdout } = await startCheck(10, "hang", ["--quiet"], terminal).closed;
    expect(stdout).toContain("10 ok");
    expect(stdout).not.toContain("Checking ");
    expect(code).toBe(0);
  });
}

// On Windows, a signal sent by another process ends the process at once
describe.skipIf(isWindows)("Ctrl+C during ref check with Node", () => {
  describeInterruption(() => nodeCli);
});

describe.skipIf(isWindows || !BUN)("Ctrl+C during ref check in the Bun binary", () => {
  let buildDirectory: string;
  let binary: Runtime;

  beforeAll(() => {
    // Here the entry finds the packages. The binary has the replaced network built in
    buildDirectory = fs.mkdtempSync(path.resolve("node_modules/.check-interruption-"));
    const entry = path.join(buildDirectory, "entry.ts");
    const imports = [NETWORK, path.resolve("src/cli/entry-bun.ts")];
    fs.writeFileSync(entry, imports.map((file) => `import ${JSON.stringify(file)};\n`).join(""));
    binary = buildBinary(entry, buildDirectory, "ref");
  }, 120000);

  afterAll(() => {
    fs.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  describeInterruption(() => binary);
});

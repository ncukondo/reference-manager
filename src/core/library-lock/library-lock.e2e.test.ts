/**
 * The lock between processes: acceptance tests of ADR-018, step 1.
 *
 * The Bun tests need REFERENCE_MANAGER_TEST_BUN, the path of a `bun` executable. In CI it must be the
 * version that builds the released binaries, as others can behave differently.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "vite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import viteConfig from "../../../vite.config";
import { LibraryLockTimeoutError, withLibraryLock } from "./index";
import { getLockDirectory, getLockFileName } from "./lock-place";

const WORKER = path.resolve("test-fixtures/library-lock-worker.ts");
const BUN = process.env.REFERENCE_MANAGER_TEST_BUN;
const isWindows = process.platform === "win32";
const isRoot = process.getuid?.() === 0;

/** Command line that runs the worker */
type Runtime = [string, ...string[]];
let node: Runtime;
let binary: Runtime;

let buildDirectory: string;
let directory: string;
let library: string;
let children: ChildProcess[];

beforeAll(async () => {
  buildDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "library-lock-build-"));
  // The externals of the real build: a missing one would be replaced by an empty module
  await build({
    configFile: false,
    logLevel: "error",
    build: {
      target: "node22",
      outDir: buildDirectory,
      minify: false,
      lib: { entry: WORKER, formats: ["es"], fileName: () => "worker.mjs" },
      rollupOptions: { external: viteConfig.build?.rollupOptions?.external ?? [] },
    },
  });
  node = [process.execPath, "--expose-gc", path.join(buildDirectory, "worker.mjs")];
  if (BUN) {
    const file = path.join(buildDirectory, isWindows ? "worker.exe" : "worker");
    execFileSync(BUN, ["build", "--compile", WORKER, "--outfile", file], { stdio: "pipe" });
    binary = [file];
  }
}, 120000);

afterAll(() => {
  fs.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "library-lock-e2e-"));
  library = path.join(directory, "library.json");
  fs.writeFileSync(library, "[]");
  children = [];
});

afterEach(async () => {
  for (const child of children) await kill(child);
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "close");
  child.kill("SIGKILL");
  await closed;
}

function start([file, ...args]: Runtime, workerArgs: string[], env = process.env) {
  const child = spawn(file, [...args, ...workerArgs], { env });
  children.push(child);
  const output = { stdout: "", stderr: "" };
  const closed = once(child, "close").then(([code]) => ({ code, ...output }));
  const firstLine = new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (data) => {
      output.stdout += data;
      if (output.stdout.includes("\n")) resolve(output.stdout.trimEnd());
    });
    child.stderr.on("data", (data) => {
      output.stderr += data;
    });
    closed.then(() => reject(new Error(`Worker ended early: ${output.stderr}`)), reject);
  });
  firstLine.catch(() => undefined);
  return { child, firstLine, closed };
}

/** Each round adds one to a counter under the lock. Returns what is left of the evidence. */
async function runTogether(runtimes: Runtime[], rounds: number) {
  const counter = path.join(directory, "counter");
  fs.writeFileSync(counter, "0");
  const workers = runtimes.map((runtime) =>
    start(runtime, ["rounds", library, directory, String(rounds)])
  );
  await Promise.all(workers.map((worker) => worker.firstLine));
  for (const { child } of workers) child.stdin.write("go\n");
  const results = await Promise.all(workers.map((worker) => worker.closed));

  const log = fs.readFileSync(path.join(directory, "log"), "utf-8").trimEnd().split("\n");
  let overlaps = 0;
  for (let i = 0; i < log.length; i += 2) {
    const enter = log[i] ?? "";
    if (!enter.startsWith("+") || log[i + 1] !== enter.replace("+", "-")) overlaps++;
  }
  return {
    // On a slow machine, waiting can take long enough for the notice
    failures: results.filter(
      ({ code, stderr }) => code !== 0 || stderr.replace(/^Waiting for .*\n/gm, "") !== ""
    ),
    entries: log.length / 2,
    overlaps,
    counter: Number(fs.readFileSync(counter, "utf-8")),
  };
}

/** Take and release the lock in this process */
const takeLock = (timeoutMs: number) =>
  withLibraryLock(library, { signal: new AbortController().signal, timeoutMs }, () => undefined);

const PROCESSES = 8;
const ROUNDS = 50;
const ALL_ROUNDS = {
  failures: [],
  entries: PROCESSES * ROUNDS,
  overlaps: 0,
  counter: PROCESSES * ROUNDS,
};

function describeRuntime(getRuntime: () => Runtime) {
  it("should have exactly one holder at a time with 8 processes", async () => {
    const runtimes = Array.from({ length: PROCESSES }, getRuntime);
    expect(await runTogether(runtimes, ROUNDS)).toEqual(ALL_ROUNDS);
  }, 120000);

  // On Windows, processes that only try to take the lock get in each other's way for a moment
  it("should never take 'in use' for 'not usable' while many processes wait", async () => {
    const holder = start(getRuntime(), ["hold", library]);
    await holder.firstLine;
    const waiting = Array.from({ length: 10 }, () => start(getRuntime(), ["once", library]));
    await Promise.all(waiting.map((worker) => worker.firstLine));

    const attempts = Array.from({ length: 5 }, () =>
      start(getRuntime(), ["attempts", library, "200"])
    );
    for (const { closed } of attempts) {
      const { stdout, stderr } = await closed;
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual({ LibraryLockTimeoutError: 200 });
    }

    // Nobody that waited has failed meanwhile
    await kill(holder.child);
    for (const { closed } of waiting) {
      expect(await closed).toMatchObject({ code: 0, stdout: "ready\nlocked\n" });
    }
  }, 60000);

  it("should hold the lock after garbage collection and free it after SIGKILL", async () => {
    const holder = start(getRuntime(), ["hold", library]);
    expect(await holder.firstLine).toBe("held");

    const error = await takeLock(300).catch((caught) => caught);
    expect(error).toBeInstanceOf(LibraryLockTimeoutError);
    expect(error.message).toContain(`process ${holder.child.pid},`);

    await kill(holder.child);
    await takeLock(10000);
  });

  it("should print nothing of its own", async () => {
    const { closed } = start(getRuntime(), ["once", library]);
    expect(await closed).toEqual({ code: 0, stdout: "ready\nlocked\n", stderr: "" });
  });

  it.skipIf(isRoot)(
    "should fail if the lock file can only be read, also while another process has it",
    async () => {
      const holder = start(getRuntime(), ["hold", library]);
      await holder.firstLine;
      const realPath = fs.realpathSync.native(library);
      const lockFile = path.join(getLockDirectory(), getLockFileName(realPath));
      fs.chmodSync(lockFile, 0o444);
      try {
        const { code, stdout, stderr } = await start(getRuntime(), ["once", library]).closed;
        expect({ code, stdout }).toEqual({ code: 1, stdout: "ready\n" });
        expect(stderr).toMatch(/readonly.*REFERENCE_MANAGER_LOCK_DIR/);
      } finally {
        fs.chmodSync(lockFile, 0o644);
      }
    }
  );

  // On Windows, a signal sent by another process ends the process at once
  it.skipIf(isWindows)(
    "should stop waiting on SIGINT and not run the action",
    async () => {
      const holder = start(getRuntime(), ["hold", library]);
      await holder.firstLine;
      const waiting = start(getRuntime(), ["once", library]);
      await waiting.firstLine;
      await new Promise((resolve) => setTimeout(resolve, 200));
      waiting.child.kill("SIGINT");
      const { code, stdout } = await waiting.closed;
      expect({ code, stdout }).toEqual({ code: 130, stdout: "ready\n" });
    },
    15000
  );
}

describe("library lock in Node", () => {
  describeRuntime(() => node);

  it("should fail with an explanation if node:sqlite is missing", async () => {
    // Reading is not affected: only taking the lock loads the module
    const [file, ...args] = node;
    const { closed } = start([file, "--no-experimental-sqlite", ...args], ["once", library]);
    const { code, stdout, stderr } = await closed;
    expect({ code, stdout }).toEqual({ code: 1, stdout: "ready\n" });
    expect(stderr).toContain("node:sqlite");
    expect(stderr).toContain("REFERENCE_MANAGER_LOCK_DIR");
  });
});

it.runIf(process.env.CI)("should be tested with the Bun version of the releases", () => {
  const workflow = fs.readFileSync(".github/workflows/release-binary.yml", "utf-8");
  const released = /bun-version: "(.+?)"/.exec(workflow)?.[1];
  expect(execFileSync(BUN ?? "", ["--version"], { encoding: "utf-8" }).trim()).toBe(released);
});

it("should not advise another directory while an unknown process has the lock", async () => {
  await start(node, ["hold", library]).firstLine;
  const locks = getLockDirectory();
  const lockFile = getLockFileName(fs.realpathSync.native(library));
  fs.rmSync(path.join(locks, lockFile.replace(".sqlite", ".holder.json")));

  const error = await takeLock(100).catch((caught) => caught);
  expect(error).toBeInstanceOf(LibraryLockTimeoutError);
  expect(error.message).toContain("unknown");
  expect(error.message).not.toContain("REFERENCE_MANAGER_LOCK_DIR");
  // The check whether locks work here leaves nothing behind
  expect(fs.readdirSync(locks).filter((name) => name.startsWith("probe-"))).toEqual([]);
});

describe.skipIf(!BUN)("library lock in the Bun binary", () => {
  describeRuntime(() => binary);

  it("should have exactly one holder at a time together with Node", async () => {
    const runtimes = Array.from({ length: PROCESSES }, (_, i) => (i % 2 ? node : binary));
    expect(await runTogether(runtimes, ROUNDS)).toEqual(ALL_ROUNDS);
  }, 120000);
});

describe("default lock directory", () => {
  const names = ["HOME", "USER", "LOGNAME", "USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH"];
  const { REFERENCE_MANAGER_LOCK_DIR: _, ...normal } = process.env;
  const environments = {
    unchanged: normal,
    changed: {
      ...normal,
      ...Object.fromEntries(names.map((name) => [name, os.tmpdir()])),
    },
    // Windows ignores the case of the names
    unset: Object.fromEntries(
      Object.entries(normal).filter(([name]) => !names.includes(name.toUpperCase()))
    ),
  };
  const expected = path.join(os.userInfo().homedir, ".reference-manager", "locks");

  // The worker only prints the path; it reads and writes nothing there
  const runtimes: [string, () => Runtime][] = [["Node", () => node]];
  if (BUN) runtimes.push(["the Bun binary", () => binary]);

  describe.each(runtimes)("in %s", (_name, getRuntime) => {
    it.each(Object.entries(environments))("should be the same with %s names", async (_, env) => {
      const { closed } = start(getRuntime(), ["directory"], env);
      expect(await closed).toEqual({ code: 0, stdout: `${expected}\n`, stderr: "" });
    });
  });
});

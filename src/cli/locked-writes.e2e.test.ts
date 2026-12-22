/**
 * Several `ref` processes and other programs write one library: acceptance tests of ADR-018, step 3a.
 *
 * With Node, and with the Bun binary if REFERENCE_MANAGER_TEST_BUN is set (see cli-process.ts).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "vite";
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
import viteConfig from "../../vite.config.js";
import type { CslItem } from "../core/csl-json/types.js";

const WORKER = "test-fixtures/library-write-worker.ts";

interface Programs {
  cli: Runtime;
  worker: Runtime;
}

let buildDirectory: string;
let node: Programs;
let binary: Programs;

let directory: string;
let library: string;
let config: string;
let running: RunningProcess[];

beforeAll(async () => {
  // Here the worker finds the packages that are not bundled
  buildDirectory = fs.mkdtempSync(path.resolve("node_modules/.locked-writes-"));
  await build({
    configFile: false,
    logLevel: "error",
    build: {
      target: "node22",
      outDir: buildDirectory,
      minify: false,
      lib: { entry: path.resolve(WORKER), formats: ["es"], fileName: () => "worker.mjs" },
      rollupOptions: { external: viteConfig.build?.rollupOptions?.external ?? [] },
    },
  });
  node = { cli: nodeCli, worker: [process.execPath, path.join(buildDirectory, "worker.mjs")] };
  if (BUN) {
    binary = {
      cli: buildBinary("src/cli/entry-bun.ts", buildDirectory, "ref"),
      worker: buildBinary(WORKER, buildDirectory, "worker"),
    };
  }
}, 120000);

afterAll(() => {
  fs.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "locked-writes-"));
  fs.mkdirSync(path.join(directory, "library"));
  library = path.join(directory, "library", "library.json");
  config = path.join(directory, "config.toml");
  const toToml = (name: string) => JSON.stringify(path.join(directory, name));
  fs.writeFileSync(
    config,
    `[backup]\ndirectory = ${toToml("backups")}\n[attachments]\ndirectory = ${toToml("attachments")}\n`
  );
  running = [];
});

afterEach(async () => {
  await Promise.all(running.map(killProcess));
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const books = (count: number): CslItem[] =>
  Array.from({ length: count }, (_, i) => ({ id: `ref-${i}`, type: "book", title: `Old ${i}` }));
const writeLibrary = (items: CslItem[]) => fs.writeFileSync(library, JSON.stringify(items));
const readLibrary = (): CslItem[] => JSON.parse(fs.readFileSync(library, "utf-8"));
const titles = () => readLibrary().map((item) => item.title);

function start(runtime: Runtime, args: string[], options: { detached?: boolean } = {}) {
  const started = startProcess(runtime, args, {
    env: { ...isolateFrom(directory), REF_SKIP_TTY_CHECK: "1" },
    ...options,
  });
  running.push(started);
  return started;
}

const startRef = (cli: Runtime, args: string[], options: { detached?: boolean } = {}) =>
  start(cli, ["--config", config, "--library", library, "--no-update-check", ...args], options);

const setTitle = (cli: Runtime, i: number, title = `New ${i}`) =>
  startRef(cli, ["update", `ref-${i}`, "--set", `title=${title}`]);

function describeSimultaneous(getCli: (i: number) => Runtime) {
  it("keeps 8 of 8 simultaneous updates (#135)", async () => {
    writeLibrary(books(8));

    const results = await Promise.all(books(8).map((_, i) => setTitle(getCli(i), i).closed));

    expect(results.filter(({ code }) => code !== 0)).toEqual([]);
    expect(titles()).toEqual(books(8).map((_, i) => `New ${i}`));
  });

  it("keeps 8 of 8 simultaneous updates of different fields of one reference", async () => {
    const fields = ["title", "note", "volume", "issue", "page", "publisher", "DOI", "URL"];
    writeLibrary(books(1));

    const results = await Promise.all(
      fields.map((name, i) => startRef(getCli(i), ["update", "ref-0", "--set", `${name}=1`]).closed)
    );

    expect(results.filter(({ code }) => code !== 0)).toEqual([]);
    expect(readLibrary()).toMatchObject([Object.fromEntries(fields.map((name) => [name, "1"]))]);
  });

  it("adds one reference with 4 simultaneous `add` of one DOI", async () => {
    writeLibrary(books(1));
    const file = path.join(directory, "import.json");
    fs.writeFileSync(
      file,
      JSON.stringify([{ id: "new", type: "book", title: "New", DOI: "10.1/a" }])
    );

    const results = await Promise.all(
      [0, 1, 2, 3].map((i) => startRef(getCli(i), ["add", file, "-o", "json"]).closed)
    );

    const summaries = results.map(({ stdout }) => JSON.parse(stdout).summary);
    expect(summaries.reduce((sum, { added }) => sum + added, 0)).toBe(1);
    expect(summaries.reduce((sum, { skipped }) => sum + skipped, 0)).toBe(3);
    expect(readLibrary().map((item) => item.id)).toEqual(["ref-0", "new"]);
  });
}

function describeRuntime(getPrograms: () => Programs) {
  describeSimultaneous(() => getPrograms().cli);

  /**
   * Processes write again and again and are killed at any moment. What one of them has reported as
   * saved must be in the file, and the file must be complete, after every kill.
   */
  it("loses nothing that was reported as saved when processes are killed", async () => {
    writeLibrary(books(500));
    const reported: string[] = [];
    const backups = path.join(directory, "backups");

    const runAndKill = async (writer: number) => {
      for (let round = 0; round < 8; round++) {
        const name = `w${writer}-r${round}`;
        const worker = start(getPrograms().worker, ["write", library, backups, name]);
        await worker.waitFor(`${name}-1\n`);
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 100));
        await killProcess(worker);
        // The last line can be cut off
        const lines = worker.output.stdout.split("\n").slice(0, -1);
        reported.push(...lines);
        const saved = new Set(readLibrary().map((item) => item.id));
        expect(lines.filter((id) => !saved.has(id))).toEqual([]);
        expect(worker.output.stderr.replace(/^Waiting for .*\n/gm, "")).toBe("");
      }
    };
    await Promise.all([0, 1, 2].map(runAndKill));

    expect(reported.length).toBeGreaterThanOrEqual(24);
    const saved = new Set(readLibrary().map((item) => item.id));
    expect([...books(500).map(({ id }) => id), ...reported].filter((id) => !saved.has(id))).toEqual(
      []
    );
    // The lock is free, and the next write works
    expect(await setTitle(getPrograms().cli, 0).closed).toMatchObject({ code: 0 });
    expect(titles()[0]).toBe("New 0");
  }, 120000);

  // On Windows, a signal sent by another process ends the process at once
  it.skipIf(isWindows).each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("writes nothing when %s ends the waiting for the lock", async (signal, exitCode) => {
    writeLibrary(books(1));
    const before = fs.readFileSync(library, "utf-8");
    const holder = start(getPrograms().worker, ["hold", library]);
    await holder.waitFor("held");

    const waiting = setTitle(getPrograms().cli, 0);
    await waiting.waitFor("Waiting for");
    waiting.child.kill(signal);
    const { code, stderr } = await waiting.closed;
    await killProcess(holder);

    expect(code).toBe(exitCode);
    expect(stderr).toContain(`Interrupted by ${signal}. The change was not saved`);
    expect(fs.readFileSync(library, "utf-8")).toBe(before);
    expect(fs.readdirSync(path.dirname(library))).toEqual(["library.json"]);
  });

  // As with C-g in a terminal Emacs: the terminal sends SIGINT to the editor and to `ref`
  it.skipIf(isWindows)("saves an edit during which the editor got SIGINT", async () => {
    writeLibrary(books(1));
    const editor = path.join(directory, "editor.mjs");
    fs.writeFileSync(
      editor,
      `import * as fs from "node:fs";
      process.on("SIGINT", () => {
        const file = process.argv.at(-1);
        fs.writeFileSync(file, fs.readFileSync(file, "utf-8").replace("Old 0", "New 0"));
        process.exit(0);
      });
      setTimeout(() => process.kill(0, "SIGINT"), 100); // to the whole process group
      setInterval(() => {}, 1000);`
    );

    // In a process group of its own, as in a terminal. Some shells would end before the editor
    const command = `exec "${process.execPath}" "${editor}"`;
    const args = ["edit", "ref-0", "--editor", command];
    const { code, stderr } = await startRef(getPrograms().cli, args, { detached: true }).closed;

    expect(stderr).toContain("Updated 1 reference");
    expect(code).toBe(0);
    expect(titles()).toEqual(["New 0"]);
  });

  it.skipIf(isWindows)("keeps the symlink and the mode of the library", async () => {
    writeLibrary(books(1));
    const target = path.join(directory, "target.json");
    fs.renameSync(library, target);
    fs.chmodSync(target, 0o640);
    fs.symlinkSync(target, library);

    expect(await setTitle(getPrograms().cli, 0).closed).toMatchObject({ code: 0 });

    expect(fs.lstatSync(library).isSymbolicLink()).toBe(true);
    expect(fs.statSync(target).mode & 0o777).toBe(0o640);
    expect(titles()).toEqual(["New 0"]);
  });

  describe.runIf(isWindows)("while another program has the file open on Windows", () => {
    /** Others may read the file, but neither replace nor delete it, until `release()`. */
    async function openWithoutSharing(): Promise<{ release: () => void }> {
      const releaseFile = path.join(directory, "release");
      const quote = (file: string) => `'${file.replaceAll("'", "''")}'`;
      const script = `$f = [IO.File]::Open(${quote(library)}, 'Open', 'Read', 'Read'); 'open'
        while (!(Test-Path ${quote(releaseFile)})) { Start-Sleep -Milliseconds 20 }; $f.Close()`;
      const reader = start(["powershell"], ["-NoProfile", "-Command", script]);
      await reader.waitFor("open");
      return { release: () => fs.writeFileSync(releaseFile, "") };
    }

    // `ref` gives up after 2 seconds. A slow runner can need them before the file is closed: hence the
    // retry, for this test only
    it("tries again, and saves when the file is closed", { retry: 1 }, async () => {
      writeLibrary(books(1));
      const { release } = await openWithoutSharing();

      const update = setTitle(getPrograms().cli, 0);
      // The temporary file is there, so only the rename is left
      while (fs.readdirSync(path.dirname(library)).length === 1) {
        expect(update.child.exitCode).toBeNull();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      // Time for about 10 attempts. All are refused, and `ref` neither ends nor gives up
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(update.child.exitCode).toBeNull();
      expect(fs.readdirSync(path.dirname(library))).toHaveLength(2);
      expect(titles()).toEqual(["Old 0"]);
      release();

      expect(await update.closed).toMatchObject({ code: 0 });
      expect(titles()).toEqual(["New 0"]);
      expect(fs.readdirSync(path.dirname(library))).toEqual(["library.json"]);
    });

    it("fails after 2 seconds and leaves everything as it was", async () => {
      writeLibrary(books(1));
      const before = fs.readFileSync(library, "utf-8");
      await openWithoutSharing();

      const { code, stderr } = await setTitle(getPrograms().cli, 0).closed;

      expect(code).not.toBe(0);
      expect(stderr).toContain("The library was not changed");
      expect(fs.readFileSync(library, "utf-8")).toBe(before);
      expect(fs.readdirSync(path.dirname(library))).toEqual(["library.json"]);
    });
  });
}

describe("writes of several processes with Node", () => {
  describeRuntime(() => node);
});

describe.skipIf(!BUN)("writes of several processes with the Bun binary", () => {
  describeRuntime(() => binary);
});

describe.skipIf(!BUN)("writes of Node and the Bun binary together", () => {
  describeSimultaneous((i) => (i % 2 ? node : binary).cli);
});

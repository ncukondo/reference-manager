/**
 * Signals after the update check has finished while a question or screen is open (#136). Writing its cache
 * removes a listener for signals, so the handlers are registered again (`renewInterruptionHandlers`).
 * Needs Python 3 for the terminal, and is skipped without it and on Windows.
 *
 * With REFERENCE_MANAGER_TEST_BUN, also as a Bun binary.
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BUN,
  type Runtime,
  buildBinary,
  isWindows,
  isolateFrom,
  nodeCli,
} from "../../test-fixtures/cli-process.js";
import { uuidOf } from "../../test-fixtures/in-memory-library.js";

const hasTerminal = !isWindows && spawnSync("python3", ["--version"]).status === 0;
const NETWORK = path.resolve("test-fixtures/update-check-network.mjs");
const TIME = "2026-01-01T00:00:00.000Z";

let root: string;
let directory: string;
let runtime: Runtime;
let count = 0;

const file = (name: string) => path.join(directory, name);
/** In the data directory of env-paths */
const updateCache = () =>
  file(
    `${process.platform === "darwin" ? "Library/Application Support/" : ""}reference-manager/update-check.json`
  );
const reference = (id: string, title: string) => ({
  id,
  type: "article-journal",
  title,
  DOI: "10.1234/a",
  custom: { uuid: uuidOf(id), created_at: TIME, timestamp: TIME },
});

/** Send the signal once the update check has saved what it found while the text is on the screen */
function signalAfterCheck(signal: "SIGINT" | "SIGTERM", args: string[], text: string) {
  const steps = [
    { wait: text },
    { sleep: 0.3 },
    { touch: file("release") },
    { exists: updateCache() },
    { sleep: 0.3 },
    { signal },
  ];
  const output = execFileSync(
    "python3",
    [
      path.resolve("test-fixtures/pseudo-terminal.py"),
      JSON.stringify(steps),
      ...runtime,
      ...["--config", file("config.toml"), "--library", file("library.json")],
      ...["--backup-dir", file("backups"), ...args],
    ],
    {
      env: {
        ...isolateFrom(directory),
        CI: "false",
        TERM: "xterm-256color",
        NODE_OPTIONS: `--import=${pathToFileURL(NETWORK).href}`,
        TEST_RELEASE: file("release"),
      },
      encoding: "utf-8",
    }
  );
  return JSON.parse(output) as { code: number; output: string; error: string | null };
}

const suite = (name: string, prepare: () => Runtime) =>
  describe(name, { timeout: 120_000 }, () => {
    beforeAll(() => {
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "update-check-signals-")));
      runtime = prepare();
    }, 120_000);
    afterAll(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    beforeEach(() => {
      directory = path.join(root, String(++count));
      fs.mkdirSync(directory);
      fs.writeFileSync(file("config.toml"), "");
      const library = [reference("a", "Title"), reference("b", "Title")];
      fs.writeFileSync(file("library.json"), JSON.stringify(library));
    });

    const writeCopy = () => {
      const copy = [reference("a", "Other"), reference("b", "Title")];
      fs.writeFileSync(file("library-PC.json"), JSON.stringify(copy));
    };

    it("SIGINT at a question of conflicts merge cancels", () => {
      writeCopy();
      const ended = signalAfterCheck("SIGINT", ["conflicts", "merge"], "Esc: cancel");
      expect(ended, ended.output).toMatchObject({ code: 2, error: null });
      expect(ended.output).toContain("Cancelled.");
    });

    it.each([
      ["conflicts merge", ["conflicts", "merge"], "Esc: cancel"],
      ["duplicates --fix", ["duplicates", "--fix"], "Esc: cancel"],
      ["check --fix", ["check", "a", "--fix"], "Esc: cancel"],
      ["search -t", ["search", "-t"], "Title"],
    ])("the first SIGTERM ends %s", (command, args, text) => {
      if (command === "conflicts merge") writeCopy();
      const before = fs.readFileSync(file("library.json"), "utf-8");
      const ended = signalAfterCheck("SIGTERM", args, text);
      expect(ended, ended.output).toMatchObject({
        code: -os.constants.signals.SIGTERM,
        error: null,
      });
      // `ref check` has saved its findings before it asks
      if (command !== "check --fix") {
        expect(fs.readFileSync(file("library.json"), "utf-8")).toBe(before);
      }
    });
  });

describe.skipIf(!hasTerminal)("signals after the update check", () => {
  suite("with Node", () => nodeCli);
  describe.skipIf(!BUN)("binary", () => {
    let buildDirectory: string;
    afterAll(() => {
      fs.rmSync(buildDirectory, { recursive: true, force: true });
    });
    suite("with Bun", () => {
      // Here the entry finds the packages. The binary has the replaced network built in
      buildDirectory = fs.mkdtempSync(path.resolve("node_modules/.update-check-signals-"));
      const entry = path.join(buildDirectory, "entry.ts");
      const imports = [NETWORK, path.resolve("src/cli/entry-bun.ts")];
      fs.writeFileSync(entry, imports.map((name) => `import ${JSON.stringify(name)};\n`).join(""));
      return buildBinary(entry, buildDirectory, "ref");
    });
  });
});

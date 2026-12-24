/**
 * `ref conflicts merge` on the real screen of a pseudo terminal, with real keys (ADR-019, step 3).
 * Needs Python 3 for the terminal, and is skipped without it and on Windows.
 *
 * With REFERENCE_MANAGER_TEST_BUN, also as a Bun binary.
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type TestContext, afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

type Step =
  | { wait: string }
  | { send: string }
  | { hold: string; seconds: number }
  | { signal: "SIGINT" }
  | { sleep: number };
const DOWN = "\x1b[B";
const ENTER = "\r";
const CTRL_C = "\x03";
/** Longer than Enter is ignored after a question has appeared (`ENTER_GUARD`) */
const READ = { sleep: 0.8 };
/** Milliseconds between two repeats of a held key. Shorter than `ENTER_GUARD.afterIgnored`, as `ref` may lag too */
const LONGEST_REPEAT = 100;
/** The question can be read, and Ink has put the terminal into the mode in which it gets each key */
const question = (number: number): Step[] => [
  { wait: `Conflict ${number}/3` },
  { wait: "Esc: cancel" },
  { sleep: 0.3 },
];
const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";

let root: string;
let directory: string;
let runtime: Runtime;
let count = 0;

const reference = (id: string, fields: object = {}, timestamp = T0) => ({
  id,
  type: "book",
  title: `Title ${id}`,
  ...fields,
  custom: { uuid: uuidOf(id), created_at: T0, timestamp },
});
const libraryPath = () => path.join(directory, "library.json");
const copyPath = () => path.join(directory, "library-PC.json");
const titles = () =>
  JSON.parse(fs.readFileSync(libraryPath(), "utf-8")).map((item: { title: string }) => item.title);
const items = (from: string, timestamp?: string) =>
  ["a", "b", "c"].map((id) => reference(id, from ? { title: `${from} ${id}` } : {}, timestamp));

interface Ended {
  code: number;
  output: string;
  /** A text did not appear, or the program did not end */
  error: string | null;
  longestPause: number;
  /** When the longest pause was, and for how long the terminal did not take the key, in seconds */
  pause: { after: number; blocked: number } | null;
}

function run(steps: Step[]): Ended {
  const output = execFileSync(
    "python3",
    [
      path.resolve("test-fixtures/pseudo-terminal.py"),
      JSON.stringify(steps),
      ...runtime,
      ...["conflicts", "merge", "--base", path.join(directory, "base.json")],
      ...["--config", path.join(root, "config.toml"), "--library", libraryPath()],
      ...["--backup-dir", path.join(directory, "backups")],
    ],
    {
      env: {
        ...isolateFrom(directory),
        // Ink draws nothing until the end if it takes the terminal for that of a CI
        CI: "false",
        TERM: "xterm-256color",
        // It asks GitHub. See update-check-signals.e2e.test.ts for signals after it
        REFERENCE_MANAGER_NO_UPDATE_CHECK: "1",
      },
      encoding: "utf-8",
    }
  );
  return JSON.parse(output);
}

function expectNoError(ended: Ended): Ended {
  expect(ended.error, ended.output).toBeNull();
  return ended;
}

const merge = (steps: Step[]) => expectNoError(run(steps));

/** All three titles are conflicts */
function writeFiles(): void {
  directory = path.join(root, String(++count));
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "base.json"), JSON.stringify(items("")));
  fs.writeFileSync(libraryPath(), JSON.stringify(items("A", T1)));
  fs.writeFileSync(copyPath(), JSON.stringify(items("B", T1)));
}

/**
 * On a busy computer the helper can pause for so long between two presses that they are no held key any more
 * (`ENTER_GUARD`), which tells nothing about `ref`. Then it is done again with new files.
 */
function mergeHoldingKey(context: TestContext, steps: Step[]) {
  const pauses: string[] = [];
  while (pauses.length < 5) {
    if (pauses.length > 0) writeFiles();
    const result = run(steps);
    if (result.longestPause * 1000 < LONGEST_REPEAT) return expectNoError(result);
    pauses.push(`${result.longestPause} ${JSON.stringify(result.pause)}`);
  }
  console.warn(`Skipped: too busy to hold a key; longest pauses in s: ${pauses.join(", ")}`);
  return context.skip();
}

const suite = (name: string, prepare: () => Runtime) =>
  describe(name, { timeout: 120_000 }, () => {
    beforeAll(() => {
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "conflicts-terminal-")));
      fs.writeFileSync(path.join(root, "config.toml"), "");
      runtime = prepare();
    }, 120_000);
    afterAll(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    beforeEach(writeFiles);

    it("takes the answers given with the arrow keys, and merges after the confirmation", () => {
      const { code, output } = merge([
        ...question(1),
        { send: DOWN },
        { wait: "❯ The copy's value" },
        READ,
        { send: ENTER },
        ...question(2),
        READ,
        { send: ENTER },
        ...question(3),
        { send: DOWN },
        { wait: "❯ The copy's value" },
        { send: DOWN },
        { wait: "❯ Leave this reference" },
        READ,
        { send: ENTER },
        { wait: "With your answers:" },
        { wait: "Merge as shown? (y/N) " },
        { send: `y${ENTER}` },
      ]);
      expect(code, output).toBe(0);
      expect(titles()).toEqual(["B a", "A b", "A c"]);
      expect(output).toContain("Set aside library-PC.json: ");
      expect(fs.existsSync(copyPath())).toBe(false);
    });

    it("does not take keys that were typed ahead for the confirmation", () => {
      const { code, output } = merge([
        ...question(1),
        ...[1, 2, 3].flatMap((): Step[] => [{ send: DOWN }, { sleep: 0.1 }]),
        { wait: "❯ The library's value, here" },
        READ,
        { send: ENTER },
        // Before there is anything to confirm. Ink would take keys that come together for one
        { sleep: 0.02 },
        { send: `y${ENTER}` },
        { sleep: 0.2 },
        { send: `y${ENTER}` },
        { wait: "Merge as shown? (y/N) " },
        { sleep: 1 },
        { send: `n${ENTER}` },
      ]);
      expect(output.split("(y/N) ")[1]).toMatch(/^n\n/);
      expect(output).toContain("Cancelled.");
      expect(code).toBe(2);
      expect(titles()).toEqual(["A a", "A b", "A c"]);
    });

    it("does not take a held Enter for an answer to the next question", (context) => {
      const { code, output } = mergeHoldingKey(context, [
        ...question(1),
        READ,
        { hold: ENTER, seconds: 2 },
        ...question(2),
        { send: CTRL_C },
      ]);
      expect(output).not.toContain("Conflict 3/3");
      expect(output).toContain("Cancelled.");
      expect(code).toBe(2);
    });

    it("does not take a held Enter for an answer to the confirmation", (context) => {
      const { code, output } = mergeHoldingKey(context, [
        ...question(1),
        ...[1, 2, 3, 4].flatMap((): Step[] => [{ send: DOWN }, { sleep: 0.1 }]),
        { wait: "❯ The copy's value, here" },
        READ,
        { hold: ENTER, seconds: 2 },
        { wait: "Merge as shown? (y/N) " },
        { send: `y${ENTER}` },
      ]);
      expect(code, output).toBe(0);
      expect(titles()).toEqual(["B a", "B b", "B c"]);
    });

    it("does not take keys typed before the plan for the confirmation if there was no question", () => {
      const added = reference("d", {}, T1);
      fs.writeFileSync(copyPath(), JSON.stringify([...items("A", T1), added]));
      const { code, output } = merge([
        { send: `y${ENTER}` },
        { wait: "Merge as shown? (y/N) " },
        { sleep: 1 },
        { send: `n${ENTER}` },
      ]);
      expect(output.split("(y/N) ")[1]).toMatch(/^n\n/);
      expect(output).toContain("Cancelled.");
      expect(code).toBe(2);
      expect(titles()).toEqual(["A a", "A b", "A c"]);
    });

    it.each<[string, Step[]]>([
      // While the merge is planned, or as the question appears
      ["before the first question", [{ wait: "library-PC.json:" }, { signal: "SIGINT" }]],
      ["as the first question appears", [{ wait: "Conflict 1/3" }, { signal: "SIGINT" }]],
      ["at the first question", [...question(1), { signal: "SIGINT" }]],
      ["just after an answer", [...question(1), READ, { send: ENTER }, { signal: "SIGINT" }]],
      [
        "at the second question",
        [...question(1), READ, { send: ENTER }, ...question(2), { signal: "SIGINT" }],
      ],
    ])("cancels on SIGINT %s", (_name, steps) => {
      const { code, output } = merge(steps);
      const isCancelled = output.includes("Cancelled.");
      expect({ code, isCancelled }, output).toEqual({ code: 2, isCancelled: true });
      expect(titles()).toEqual(["A a", "A b", "A c"]);
      expect(fs.existsSync(copyPath())).toBe(true);
    });

    /** Answers the first question, and the others with the library's value */
    const answerAll: Step[] = [
      READ,
      { send: ENTER },
      ...question(2),
      ...[1, 2, 3].flatMap((): Step[] => [{ send: DOWN }, { sleep: 0.1 }]),
      { wait: "❯ The library's value, here" },
      READ,
      { send: ENTER },
    ];
    it.each<[string, Step[]]>([
      ["Ctrl+C at a question", [{ send: CTRL_C }]],
      ["Esc at a question", [{ send: "\x1b" }]],
      [
        "Ctrl+C before the confirmation appears",
        [...answerAll, { wait: "With your answers:" }, { send: CTRL_C }],
      ],
      // Which of the two Ctrl+C is depends on how soon it comes
      [
        "SIGINT before the confirmation appears",
        [...answerAll, { wait: "With your answers:" }, { signal: "SIGINT" }],
      ],
      ["Ctrl+C at the confirmation", [...answerAll, { wait: "(y/N) " }, { send: CTRL_C }]],
      ["SIGINT at the confirmation", [...answerAll, { wait: "(y/N) " }, { signal: "SIGINT" }]],
    ])("writes nothing after %s", (_name, steps) => {
      const { code, output } = merge([...question(1), ...steps]);
      // Together: how the process ended tells why there is no message
      const isCancelled = output.includes("Cancelled.");
      expect({ code, isCancelled }, output).toEqual({ code: 2, isCancelled: true });
      expect(titles()).toEqual(["A a", "A b", "A c"]);
      expect(fs.existsSync(copyPath())).toBe(true);
    });
  });

describe.skipIf(!hasTerminal)("ref conflicts merge in a terminal", () => {
  suite("with Node", () => nodeCli);
  describe.skipIf(!BUN)("binary", () => {
    suite("with Bun", () => buildBinary("src/cli/entry-bun.ts", root, "ref"));
  });
});

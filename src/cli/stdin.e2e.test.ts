/**
 * Standard input given as a file (redirect), a pipe or /dev/null (#158).
 *
 * With Node, and with the Bun binary if REFERENCE_MANAGER_TEST_BUN is set (see cli-process.ts):
 * both must behave the same.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  BUN,
  type ProcessResult,
  type Runtime,
  buildBinary,
  isolateFrom,
  nodeCli,
} from "../../test-fixtures/cli-process.js";
import type { CslItem } from "../core/csl-json/types.js";

/** A process that has not ended by then is killed: it waits for input that will not come */
const PROCESS_TIMEOUT = 15000;

/** How the process gets its standard input */
type Stdin = { file: string } | { pipe: string } | "null";
const KINDS = ["redirect", "pipe"] as const;
const stdinOf = (kind: (typeof KINDS)[number], text: string): Stdin =>
  kind === "redirect" ? { file: text } : { pipe: text };

let buildDirectory: string;
let binary: Runtime;

let directory: string;
let library: string;
let config: string;

beforeAll(() => {
  if (!BUN) return;
  buildDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "stdin-build-"));
  binary = buildBinary("src/cli/entry-bun.ts", buildDirectory, "ref");
}, 120000);

afterAll(() => {
  if (buildDirectory) {
    fs.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "stdin-"));
  library = path.join(directory, "library.json");
  config = path.join(directory, "config.toml");
  const toToml = (name: string) => JSON.stringify(path.join(directory, name));
  fs.writeFileSync(
    config,
    `[backup]\ndirectory = ${toToml("backups")}\n[attachments]\ndirectory = ${toToml("attachments")}\n`
  );
  writeLibrary([reference]);
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const reference: CslItem = {
  id: "smith2020",
  type: "article-journal",
  title: "Original title",
  author: [{ family: "Smith", given: "J" }],
  issued: { "date-parts": [[2020]] },
};
const added: CslItem = { ...reference, id: "jones2021", title: "Added title" };

const writeLibrary = (items: CslItem[]) => fs.writeFileSync(library, JSON.stringify(items));
const readLibrary = (): CslItem[] => JSON.parse(fs.readFileSync(library, "utf-8"));
const titleOf = (id: string) => readLibrary().find((item) => item.id === id)?.title;

/** An environment without the user's files, and without a pretended terminal */
function environment(): NodeJS.ProcessEnv {
  const { REF_SKIP_TTY_CHECK, ...env } = isolateFrom(directory);
  return env;
}

async function runRef(
  [file, ...first]: Runtime,
  args: string[],
  stdin: Stdin
): Promise<ProcessResult & { timedOut: boolean }> {
  let input: "ignore" | "pipe" | number = "ignore"; // /dev/null, or NUL on Windows
  if (typeof stdin === "object" && "file" in stdin) {
    const inputFile = path.join(directory, "input");
    fs.writeFileSync(inputFile, stdin.file);
    input = fs.openSync(inputFile, "r");
  } else if (typeof stdin === "object") {
    input = "pipe";
  }
  const child = spawn(
    file,
    [...first, "--config", config, "--library", library, "--no-update-check", ...args],
    { env: environment(), stdio: [input, "pipe", "pipe"] }
  );
  if (typeof input === "number") fs.closeSync(input);
  if (typeof stdin === "object" && "pipe" in stdin && child.stdin) {
    child.stdin.on("error", () => {}); // it can be gone already
    child.stdin.end(stdin.pipe);
  }
  const output = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const) {
    child[name]?.setEncoding("utf-8").on("data", (text: string) => {
      output[name] += stripVTControlCharacters(text);
    });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, PROCESS_TIMEOUT);
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  clearTimeout(timer);
  return { code, ...output, timedOut };
}

function describeRuntime(getCli: () => Runtime) {
  const ref = (args: string[], stdin: Stdin) => runRef(getCli(), args, stdin);

  describe.each(KINDS)("with stdin as a %s", (kind) => {
    it("update reads the JSON", async () => {
      const result = await ref(["update", "smith2020"], stdinOf(kind, '{"title":"New title"}\n'));
      expect(result.stderr).not.toContain("Empty input");
      expect(result.code).toBe(0);
      expect(titleOf("smith2020")).toBe("New title");
    });

    it("update reads JSON that starts with a byte order mark", async () => {
      const result = await ref(["update", "smith2020"], stdinOf(kind, '\uFEFF{"title":"BOM"}'));
      expect(result.code).toBe(0);
      expect(titleOf("smith2020")).toBe("BOM");
    });

    it("update --set reads the identifier", async () => {
      const result = await ref(
        ["update", "--set", "title=Set title"],
        stdinOf(kind, "smith2020\n")
      );
      expect(result.code).toBe(0);
      expect(titleOf("smith2020")).toBe("Set title");
    });

    it("add reads the references", async () => {
      const result = await ref(["add"], stdinOf(kind, JSON.stringify([added])));
      expect(result.stderr).toContain("Added 1 reference");
      expect(result.code).toBe(0);
      expect(titleOf("jones2021")).toBe("Added title");
    });

    it("remove reads the identifier and does not ask", async () => {
      const result = await ref(["remove"], stdinOf(kind, "smith2020\n"));
      expect(result.code).toBe(0);
      expect(readLibrary()).toEqual([]);
    });

    it("fulltext attach reads the file", async () => {
      const result = await ref(
        ["fulltext", "attach", "smith2020", "--markdown"],
        stdinOf(kind, "# Full text\n")
      );
      expect(result.code).toBe(0);
      const got = await ref(["fulltext", "get", "smith2020", "--markdown", "--stdout"], "null");
      expect(got.stdout).toContain("# Full text");
    });

    it("completion install ends at once and asks nothing", async () => {
      const result = await ref(["completion", "install"], stdinOf(kind, "\ny\n"));
      expect(result.timedOut).toBe(false);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("needs a terminal");
      expect(fs.readdirSync(directory)).not.toContain(".bashrc");
    });
  });

  describe("with stdin from /dev/null", () => {
    it("update fails with Empty input", async () => {
      const result = await ref(["update", "smith2020"], "null");
      expect(result.code).toBe(3);
      expect(result.stderr).toContain("Empty input");
      expect(titleOf("smith2020")).toBe("Original title");
    });

    it("remove with an identifier does not ask", async () => {
      const result = await ref(["remove", "smith2020"], "null");
      expect(result.code).toBe(0);
      expect(readLibrary()).toEqual([]);
    });

    it("completion install ends at once and asks nothing", async () => {
      const result = await ref(["completion", "install"], "null");
      expect(result.timedOut).toBe(false);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Error: ref completion install needs a terminal");
      expect(fs.readdirSync(directory)).not.toContain(".bashrc");
    });

    it("completion without an action names itself so", async () => {
      const result = await ref(["completion"], "null");
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Error: ref completion needs a terminal");
    });
  });
}

describe("standard input with Node", () => {
  describeRuntime(() => nodeCli);
});

describe.skipIf(!BUN)("standard input with the Bun binary", () => {
  describeRuntime(() => binary);
});

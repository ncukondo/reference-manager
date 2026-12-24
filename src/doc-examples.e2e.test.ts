/**
 * Runs the block examples of the documents that users and AI agents copy (#170, #171), each on a
 * fresh copy of a fixture library, so that a change of the CLI that leaves an example behind fails.
 * Which examples run is decided by classify() in test-fixtures/doc-examples.ts; the others are only
 * parsed, by src/doc-examples.test.ts.
 *
 * Nothing is sent over the network: the examples that query a remote service are not run, and the
 * others run with test-fixtures/no-network.mjs, which makes every connection of Node fail, also in the
 * Node processes that they start (see that file for what it does not cover).
 *
 * Besides the exit code, an example is checked for
 * - output: redirected to a .json file, a CSL-JSON array; to a .bib file, BibTeX; piped to jq, JSON;
 *   and the commands that read (READING) must find something, so that a search for a field that does
 *   not exist fails instead of printing nothing;
 * - isolation: an example must not `cd` out of its directory, nor assign the variables that keep `ref`
 *   away from the user's files (isolatedVariables());
 * - change: an `update` must change the reference. Before `--set custom.tags+=x` (`keyword+=x`) the
 *   reference is given no x, before `-=x` an x, so that the example changes it whatever the fixture.
 */
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolateFrom } from "../test-fixtures/cli-process.js";
import {
  DOCUMENTS,
  type DocExample,
  NO_NETWORK_OPTIONS,
  type Segment,
  classify,
  extractExamples,
  isolatedVariables,
  parseArgs,
  resolveDirectory,
} from "../test-fixtures/doc-examples.js";

const CLI = resolve("bin/cli.js");

const ITEMS = [
  {
    id: "smith2024",
    type: "article-journal",
    title: "Machine learning in medical education",
    author: [{ family: "Smith", given: "J." }],
    issued: { "date-parts": [[2024, 3, 15]] },
    abstract: "An abstract.",
    "container-title": "Medical Education",
    DOI: "10.1234/smith2024",
    PMID: "38000001",
    keyword: "machine learning; RNA",
    custom: { tags: ["review", "cited", "screening", "final-included", "done"] },
  },
  {
    id: "jones2023",
    type: "article-journal",
    title: "Deep learning for cancer screening",
    author: [{ family: "Jones", given: "Ann" }],
    issued: { "date-parts": [[2023]] },
    DOI: "10.1234/jones2023",
    custom: { tags: ["cited"] },
  },
  {
    id: "jones2024",
    type: "article-journal",
    title: "Transformers in radiology",
    author: [{ family: "Jones", given: "Ann" }],
    issued: { "date-parts": [[2024]] },
  },
  {
    id: "lee2022",
    type: "book",
    title: "AI therapy: a review",
    author: [{ family: "Lee", given: "Min" }],
    issued: { "date-parts": [[2022]] },
    ISBN: "9784000000000",
  },
  ...["Carless2020-yj", "Carless2023-yt"].map((id) => ({
    id,
    type: "article-journal",
    title: "Feedback loops and the longer-term",
    author: [{ family: "Carless", given: "David" }],
    issued: { "date-parts": [[Number(id.slice(7, 11))]] },
    DOI: "10.1080/13562517.2020.1782372",
  })),
  {
    id: "preprint-2024",
    type: "article",
    title: "A preprint on introduction to review methods",
    author: [{ family: "Smith", given: "John" }],
    issued: { "date-parts": [[2024]] },
  },
  {
    id: "published-2025",
    type: "article-journal",
    title: "Introduction to review methods",
    author: [{ family: "Smith", given: "John" }],
    issued: { "date-parts": [[2025]] },
  },
  // For the pages of `ref list -n 20 --offset 40`
  ...Array.from({ length: 40 }, (_, n) => ({
    id: `filler${n + 1}`,
    type: "article-journal",
    title: `Filler reference ${n + 1}`,
    author: [{ family: "Filler", given: "F." }],
    issued: { "date-parts": [[2000]] },
  })),
];

const PDF = "%PDF-1.4\n%%EOF\n";
const bibtex = (key: string) => `@article{${key},\n  title = {${key}},\n  year = {2020}\n}\n`;
const ris = (title: string) => `TY  - JOUR\nTI  - ${title}\nPY  - 2020\nER  - \n`;
const CSL = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info><title>Custom</title><id>custom</id><updated>2024-01-01T00:00:00+00:00</updated></info>
  <citation><layout><text variable="title"/></layout></citation>
  <bibliography><layout><text variable="title"/></layout></bibliography>
</style>
`;

/** The files that the examples name, in the directory where they run (`~` is that directory) */
const FILES: Record<string, string> = {
  "paper.pdf": PDF,
  "paper.md": "# Paper\n",
  "file.pdf": PDF,
  "supplement.pdf": PDF,
  "supplement.xlsx": "xlsx",
  "notes.md": "# Notes\n",
  "draft-v1.docx": "docx",
  "path/to/paper.pdf": PDF,
  "papers/smith2024.pdf": PDF,
  "notes/smith2024.md": "# Notes\n",
  "custom.csl": CSL,
  "paper.json": JSON.stringify([{ id: "new2020", type: "article", title: "New paper" }]),
  "references.json": JSON.stringify([{ id: "other2020", type: "article", title: "Other" }]),
  "updates.json": JSON.stringify({ title: "Updated title" }),
  "references.bib": bibtex("bib2020"),
  "paper.bib": bibtex("paperbib2020"),
  "wos-results.bib": bibtex("wos2020"),
  "references.ris": ris("RIS paper"),
  "export.ris": ris("Exported paper"),
  "scopus-results.ris": ris("Scopus paper"),
  "pubmed.nbib": readFileSync("test-fixtures/sample.nbib", "utf-8"),
  "pubmed-results.nbib": readFileSync("test-fixtures/sample.nbib", "utf-8"),
  "exported-from-pubmed.nbib": readFileSync("test-fixtures/sample.nbib", "utf-8"),
};

/** Writes the config of a directory: backups and attachments inside it */
function writeConfig(directory: string): string {
  const config = join(directory, "config.toml");
  const backups = JSON.stringify(join(directory, "backups"));
  const attachments = JSON.stringify(join(directory, "attachments"));
  writeFileSync(
    config,
    `[backup]\ndirectory = ${backups}\n\n[attachments]\ndirectory = ${attachments}\n`
  );
  return config;
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** At most this many `ref` at a time: each one takes a second of CPU to start */
const PARALLEL = 4;
let running = 0;
const waiting: (() => void)[] = [];

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((resume) => waiting.push(resume));
  running++;
  try {
    return await task();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Shared by the processes, so that each one starts faster */
const compileCache = mkdtempSync(join(tmpdir(), "doc-examples-cache-"));

interface RunOptions {
  input?: string;
  /** Working directory, if not `directory` */
  cwd?: string;
  /** Variables that the example assigns */
  env?: Record<string, string>;
}

/**
 * Runs `ref` in the directory, with its config and library. An example that chooses its own config
 * (`--config`, `--local`) gets none: the environment keeps it in the directory all the same.
 */
function ref(directory: string, args: string[], options: RunOptions = {}): Promise<Result> {
  const ownConfig = args.includes("--config") || args.includes("--local");
  const fixed = [
    ...(ownConfig ? [] : ["--config", join(directory, "config.toml")]),
    ...["--library", join(directory, "library.json")],
  ];
  return limited(() => spawnRef(directory, [...fixed, ...args], options));
}

function spawnRef(directory: string, args: string[], options: RunOptions): Promise<Result> {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: options.cwd ?? directory,
    env: {
      ...isolateFrom(directory),
      ...options.env,
      REFERENCE_MANAGER_NO_OPEN: "1", // start no viewer, browser or file manager
      REFERENCE_MANAGER_NO_UPDATE_CHECK: "1",
      NODE_OPTIONS: NO_NETWORK_OPTIONS,
      NODE_COMPILE_CACHE: compileCache,
    },
  });
  child.stdin.on("error", () => {});
  child.stdin.end(options.input ?? "");
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (text: string) => {
    stdout += text;
  });
  child.stderr.setEncoding("utf-8").on("data", (text: string) => {
    stderr += text;
  });
  return new Promise((resolvePromise, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

async function runAll(directory: string, commands: string[][]): Promise<void> {
  for (const args of commands) {
    const result = await ref(directory, args);
    if (result.code !== 0) throw new Error(`setting up: ref ${args.join(" ")}\n${result.stderr}`);
  }
}

/**
 * The fixtures: `bare` has the references and the files that the examples name, `full` also
 * attachments: smith2024 a PDF, a Markdown file and supplement-data.xlsx, jones2023 a PDF; and a conflict copy.
 */
async function setUp(bare: string, full: string): Promise<void> {
  for (const [name, content] of Object.entries(FILES)) {
    mkdirSync(join(bare, name, ".."), { recursive: true });
    writeFileSync(join(bare, name), content);
  }
  writeConfig(bare);
  writeFileSync(join(bare, "library.json"), "[]");
  writeFileSync(join(bare, "items.json"), JSON.stringify(ITEMS));
  // The two Carless references are duplicates on purpose, for `duplicates` and `deprecate`: one
  // `add` would skip the second (#156)
  await runAll(bare, [["add", "items.json", "--force"]]);
  rmSync(join(bare, "backups"), { recursive: true, force: true });

  cpSync(bare, full, { recursive: true });
  writeConfig(full);
  writeFileSync(join(full, "supplement.xlsx"), "xlsx");
  await runAll(full, [
    ["fulltext", "attach", "smith2024", "paper.pdf"],
    ["fulltext", "attach", "smith2024", "paper.md"],
    ["fulltext", "attach", "jones2023", "paper.pdf"],
    ["attach", "add", "smith2024", "supplement.xlsx", "--role", "supplement", "--label", "data"],
  ]);
  rmSync(join(full, "backups"), { recursive: true, force: true });
  // The conflict copies that the examples of `conflicts` name: the same as the library
  for (const name of ["library-DESKTOP-1AB2C3D.json", "library (1).json"]) {
    cpSync(join(full, "library.json"), join(full, name));
  }
}

/**
 * The examples that attach files, and `remove` without `--force` (which asks in a terminal before it
 * deletes attached files), run on the library without attachments; the others on the one with.
 */
function needsBare(example: DocExample): boolean {
  const parsed = parseArgs(example.args);
  if (parsed === "help") return false;
  const command = parsed.path.join(" ");
  return (
    ["fulltext attach", "attach add"].includes(command) ||
    (command === "remove" && !parsed.options.force)
  );
}

const expandHome = (word: string, home: string) =>
  word === "~" || word.startsWith("~/") ? join(home, word.slice(1)) : word;

const LIST_SET = /^(custom\.tags|keyword)([+-])=(.*)$/s;

/** Removes the values from the list before they are added, adds them before they are removed */
function prepareList(item: Record<string, unknown>, field: string, adding: boolean, text: string) {
  const isKeyword = field === "keyword";
  const values = text.split(isKeyword ? ";" : ",").map((v) => v.trim());
  const custom = (item.custom ?? {}) as Record<string, unknown>;
  const current = isKeyword
    ? String(item.keyword ?? "")
        .split(";")
        .map((v) => v.trim())
        .filter(Boolean)
    : ((custom.tags ?? []) as string[]);
  const next = adding
    ? current.filter((v) => !values.includes(v))
    : [...current, ...values.filter((v) => !current.includes(v))];
  if (isKeyword) item.keyword = next.join("; ");
  else item.custom = { ...custom, tags: next };
}

/**
 * Before `update <id> --set custom.tags+=x` the reference gets no x, before `-=x` an x (also for
 * `keyword`, whose values are separated by `;`), so that the example changes it
 */
function prepareUpdate(example: DocExample, directory: string): void {
  const parsed = parseArgs(example.args);
  if (parsed === "help" || parsed.path.join(" ") !== "update") return;
  const changes = ((parsed.options.set ?? []) as string[]).flatMap((set) => {
    const match = LIST_SET.exec(set);
    return match ? [match.slice(1) as [string, string, string]] : [];
  });
  if (changes.length === 0) return;
  const file = join(directory, "library.json");
  const items = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>[];
  const item = items.find((i) => i.id === parsed.operands[0]);
  if (!item) return; // the example then fails, as it should
  for (const [field, operation, text] of changes) prepareList(item, field, operation === "+", text);
  writeFileSync(file, JSON.stringify(items, null, 2));
}

/** Commands that print what they find: an example of them must find something */
const READING = [
  "list",
  "search",
  "export",
  "show",
  "cite",
  "url",
  "fulltext get",
  "attach list",
  "attach get",
];

function isReading(example: DocExample): boolean {
  const parsed = parseArgs(example.args);
  return parsed !== "help" && READING.includes(parsed.path.join(" "));
}

/**
 * The directory of the example, inside `directory`, or a problem: an example must not `cd` out of it,
 * nor assign the variables that keep `ref` away from the user's files
 */
function placeOf(example: DocExample, directory: string): { cwd: string } | { problem: string } {
  const segments = example.pipeline.slice(0, example.segment + 1);
  const isolated = segments.flatMap((segment) => isolatedVariables(segment.env));
  if (isolated.length > 0) {
    return { problem: `assigns ${isolated.join(", ")}, which the test sets to isolate ref` };
  }
  try {
    return { cwd: resolveDirectory(directory, example.cwd) };
  } catch (error) {
    return { problem: (error as Error).message };
  }
}

/** Runs the segments of the pipeline up to the example; returns its output, or a problem */
async function runPipeline(
  example: DocExample,
  directory: string
): Promise<{ output: string } | { problem: string }> {
  const place = placeOf(example, directory);
  if ("problem" in place) return place;
  const { cwd } = place;
  mkdirSync(cwd, { recursive: true });
  let output: string | undefined;
  for (const segment of example.pipeline.slice(0, example.segment + 1)) {
    const words = segment.words.map((w) => expandHome(w, directory));
    if (segment.stdin) output = readFileSync(join(cwd, segment.stdin), "utf-8");
    if (segment.ref === undefined) {
      output = textOf(words, cwd);
      continue;
    }
    const args = words.slice(segment.ref + 1);
    const env = expandEnv(segment, directory);
    const result = await ref(directory, args, { input: output, cwd, ...(env && { env }) });
    if (result.code !== 0) {
      return { problem: `ref ${args.join(" ")} exited with ${result.code}: ${result.stderr}` };
    }
    output = result.stdout;
  }
  return { output: output ?? "" };
}

/** What `echo …` or `cat <file>…` prints; classify() lets no other command through */
function textOf([command, ...words]: string[], cwd: string): string {
  if (command === "echo") return `${words.join(" ")}\n`;
  return words.map((file) => readFileSync(join(cwd, file), "utf-8")).join("");
}

function expandEnv(segment: Segment, home: string): Record<string, string> | undefined {
  if (!segment.env) return undefined;
  return Object.fromEntries(
    Object.entries(segment.env).map(([name, value]) => [name, expandHome(value, home)])
  );
}

/**
 * Runs the pipeline up to the example, in a copy of the fixture. Returns what is wrong with it:
 * a ref that does not exit with 0, or output that does not suit where it goes.
 */
async function check(
  example: DocExample,
  fixtures: { bare: string; full: string }
): Promise<string[]> {
  const directory = mkdtempSync(join(tmpdir(), "doc-example-"));
  try {
    cpSync(needsBare(example) ? fixtures.bare : fixtures.full, directory, { recursive: true });
    writeConfig(directory);
    prepareUpdate(example, directory);
    const result = await runPipeline(example, directory);
    if ("problem" in result) return [result.problem];
    const segment = example.pipeline[example.segment] as Segment;
    const next = example.pipeline[example.segment + 1]?.words[0];
    const problems = checkOutput(result.output, segment.stdout, next);
    if (isReading(example) && isEmpty(result.output)) problems.push("found nothing");
    return problems;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** No output, or JSON without items: `[]`, `{ "items": [] }` */
function isEmpty(output: string): boolean {
  if (output.trim() === "") return true;
  try {
    const value = JSON.parse(output) as unknown;
    const items = Array.isArray(value) ? value : (value as { items?: unknown[] })?.items;
    return Array.isArray(items) && items.length === 0;
  } catch {
    return false;
  }
}

/** Output redirected to a .json file must be a CSL-JSON array, to .bib BibTeX; jq reads JSON */
function checkOutput(output: string, file: string | undefined, next: string | undefined): string[] {
  const parse = () => {
    try {
      return JSON.parse(output) as unknown;
    } catch {
      return undefined;
    }
  };
  if (file?.endsWith(".json")) {
    const value = parse();
    const isCsl = Array.isArray(value) && value.every((item) => item?.id && item?.type);
    if (!isCsl || value.length === 0) return [`${file}: not a CSL-JSON array: ${output}`];
  }
  if (file?.endsWith(".bib") && !/^\s*@\w+\{/.test(output))
    return [`${file}: not BibTeX: ${output}`];
  if (next === "jq" && parse() === undefined) return [`jq: not JSON: ${output}`];
  return [];
}

/** Examples that run, with where they are; an example in several places runs once */
function runnableExamples(): { example: DocExample; places: string[] }[] {
  const byPipeline = new Map<string, { example: DocExample; places: string[] }>();
  for (const file of DOCUMENTS) {
    for (const example of extractExamples(readFileSync(file, "utf-8"), file)) {
      if (!classify(example).run) continue;
      const { pipeline, segment } = example;
      const next = pipeline[segment + 1]?.words[0];
      const key = JSON.stringify([pipeline.slice(0, segment + 1), next, example.cwd]);
      const place = `${file}:${example.line}`;
      const known = byPipeline.get(key);
      if (known) known.places.push(place);
      else byPipeline.set(key, { example, places: [place] });
    }
  }
  return [...byPipeline.values()];
}

describe.concurrent("examples in the documents", () => {
  const fixtures = { bare: "", full: "" };
  const examples = runnableExamples();

  beforeAll(async () => {
    fixtures.bare = mkdtempSync(join(tmpdir(), "doc-examples-bare-"));
    fixtures.full = mkdtempSync(join(tmpdir(), "doc-examples-full-"));
    await setUp(fixtures.bare, fixtures.full);
  }, 60000);

  afterAll(() => {
    for (const directory of [fixtures.bare, fixtures.full, compileCache]) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("should run examples of every document", () => {
    const files = new Set(examples.flatMap(({ places }) => places.map((p) => p.split(":")[0])));
    expect([...files].sort()).toEqual(DOCUMENTS.filter((f) => !f.endsWith("SKILL.md")).sort());
  });

  for (const { example, places } of examples) {
    const command = example.pipeline[example.segment]?.words.join(" ");
    it(`${places[0]}: ${command}`, async () => {
      expect({ places, problems: await check(example, fixtures) }).toEqual({
        places,
        problems: [],
      });
    });
  }
});

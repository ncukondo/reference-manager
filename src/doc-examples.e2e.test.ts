/**
 * Runs the block examples of the documents that users and AI agents copy (#170, #171), each on a
 * fresh copy of a fixture library, so that a change of the CLI that leaves an example behind fails.
 * Which examples run is decided by classify() in test-fixtures/doc-examples.ts; the others are only
 * parsed, by src/doc-examples.test.ts.
 *
 * Nothing is sent over the network: the examples that query a remote service are not run, and in the
 * others `fetch` throws.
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
  classify,
  extractExamples,
  parseArgs,
} from "../test-fixtures/doc-examples.js";

const CLI = resolve("bin/cli.js");
const NO_NETWORK = `data:text/javascript,${encodeURIComponent(
  "globalThis.fetch = async () => { throw new Error('doc-examples: no network in this test'); };"
)}`;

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

/**
 * Runs `ref` in the directory, with its config and library. An example that chooses its own config
 * (`--config`, `--local`) gets none: the environment keeps it in the directory all the same.
 */
function ref(directory: string, args: string[], input?: string): Promise<Result> {
  const ownConfig = args.includes("--config") || args.includes("--local");
  const fixed = [
    ...(ownConfig ? [] : ["--config", join(directory, "config.toml")]),
    ...["--library", join(directory, "library.json")],
  ];
  return limited(() => spawnRef(directory, [...fixed, ...args], input));
}

function spawnRef(directory: string, args: string[], input?: string): Promise<Result> {
  const child = spawn(process.execPath, ["--import", NO_NETWORK, CLI, ...args], {
    cwd: directory,
    env: {
      ...isolateFrom(directory),
      REFERENCE_MANAGER_NO_UPDATE_CHECK: "1",
      NODE_COMPILE_CACHE: compileCache,
    },
  });
  child.stdin.on("error", () => {});
  child.stdin.end(input ?? "");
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
 * attachments: smith2024 a PDF, a Markdown file and supplement-data.xlsx, jones2023 a PDF.
 */
async function setUp(bare: string, full: string): Promise<void> {
  for (const [name, content] of Object.entries(FILES)) {
    mkdirSync(join(bare, name, ".."), { recursive: true });
    writeFileSync(join(bare, name), content);
  }
  writeConfig(bare);
  writeFileSync(join(bare, "library.json"), "[]");
  writeFileSync(join(bare, "items.json"), JSON.stringify(ITEMS));
  await runAll(bare, [["add", "items.json"]]);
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

/**
 * `update` exits with 1 when the reference has the values already ("No changes"): the example works,
 * the fixture only happened to have them (e.g. `custom.tags-=x` and `custom.tags+=x` of one tag).
 * The message need not be the first line: Node 22.13 warns about `punycode` before it.
 */
function isUnchanged(args: string[], result: Result): boolean {
  return args.includes("update") && result.code === 1 && /^No changes:/m.test(result.stderr);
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
    const problems: string[] = [];
    let output: string | undefined;
    for (let n = 0; n <= example.segment; n++) {
      const segment = example.pipeline[n] as DocExample["pipeline"][number];
      const [command, ...words] = segment.words.map((w) => expandHome(w, directory));
      if (segment.stdin) output = readFileSync(join(directory, segment.stdin), "utf-8");
      if (command === "echo") {
        output = `${words.join(" ")}\n`;
      } else if (command === "cat") {
        output = words.map((file) => readFileSync(join(directory, file), "utf-8")).join("");
      } else {
        const result = await ref(directory, words, output);
        if (result.code !== 0 && !isUnchanged(words, result)) {
          problems.push(`ref ${words.join(" ")} exited with ${result.code}: ${result.stderr}`);
          return problems;
        }
        output = result.stdout;
      }
    }
    const segment = example.pipeline[example.segment] as DocExample["pipeline"][number];
    const next = example.pipeline[example.segment + 1]?.words[0];
    problems.push(...checkOutput(output ?? "", segment.stdout, next));
    return problems;
  } finally {
    rmSync(directory, { recursive: true, force: true });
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
      const key = JSON.stringify([pipeline.slice(0, segment + 1), pipeline[segment + 1]?.words[0]]);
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

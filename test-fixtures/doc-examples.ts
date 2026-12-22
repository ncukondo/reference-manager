/**
 * The command examples of the documents that users and AI agents copy (#170, #171).
 * Used by src/doc-examples.test.ts (every example is parsed by the CLI) and
 * src/doc-examples.e2e.test.ts (the block examples that can run here are run).
 *
 * Which examples:
 * - Block examples: the lines of fenced code blocks marked bash, sh or shell. A trailing `# comment` is
 *   dropped, and `\` at the end continues a line. Each pipeline segment whose command is `ref`, or
 *   `xargs … ref`, is an example.
 * - Inline examples: inline code spans outside fenced blocks that start with `ref ` (or are `ref`).
 * - Placeholders (`<id>`, `<key>`, ...) are replaced by the values of PLACEHOLDERS; an unknown one is
 *   an error. A line with `<TAB>` shows key presses, and an example whose command name is a
 *   placeholder (`ref <command> --help`) stands for many: both are skipped.
 *
 * Which of them run: see classify().
 */
import type { Command } from "commander";
import { MCP_COMMAND } from "../src/cli/commands/mcp.js";
import { SERVER_COMMAND } from "../src/cli/commands/server-notice.js";
import { createProgram, extractCommandName, rewriteUpgradeVersionFlag } from "../src/cli/index.js";

const SKILLS = "src/cli/commands/install/skill-templates";

/** The documents whose examples are tested, relative to the repository */
export const DOCUMENTS: string[] = [
  `${SKILLS}/SKILL.md`,
  `${SKILLS}/references/fulltext.md`,
  `${SKILLS}/references/manuscript-writing.md`,
  `${SKILLS}/references/systematic-review.md`,
  "README.md",
  "README_ja.md",
  "llms-install.md",
];

/** Sample values of the placeholders. The IDs are those of the fixture library of the e2e test. */
export const PLACEHOLDERS: Record<string, string> = {
  id: "smith2024",
  ID: "smith2024",
  ref: "smith2024",
  id1: "smith2024",
  id2: "jones2023",
  id3: "lee2022",
  key: "citation.default_style",
  value: "apa",
  query: "author:Smith",
  path: "library.json",
  address: "user@example.com",
  アドレス: "user@example.com",
  bibtex: "@article{doe2020, title = {A Title}, year = {2020}}",
  DOI: "10.1234/example",
  PMID: "12345678",
  ISBN: "978-4-00-000000-0",
  "DOI|PMID|ISBN|arXiv|file": "10.1234/example",
};

export type Token = { type: "word" | "op"; value: string };

/** One command of a pipeline */
export interface Segment {
  words: string[];
  /** File that stdout is redirected to */
  stdout?: string;
  /** File that stdin is read from */
  stdin?: string;
}

export interface DocExample {
  file: string;
  /** Line in the file, from 1 */
  line: number;
  /** The line or the inline code */
  source: string;
  kind: "block" | "inline";
  /** The pipeline that contains the example */
  pipeline: Segment[];
  /** Index of the example in the pipeline */
  segment: number;
  /** Arguments of `ref` */
  args: string[];
}

export type Classification = { run: true } | { run: false; reason: string };

const OPERATORS = ["2>&1", "&&", "||", ">>", "2>", "|", ";", "&", ">", "<"];
const PLACEHOLDER = /^<[^\s<>]+>/;

/** Text read from `start`, and the index after it */
type Read = [value: string, next: number];

function readSingleQuoted(line: string, start: number): Read {
  const end = line.indexOf("'", start + 1);
  if (end < 0) throw new Error(`Unterminated quote: ${line}`);
  return [line.slice(start + 1, end), end + 1];
}

function readDoubleQuoted(line: string, start: number): Read {
  let value = "";
  let i = start + 1;
  while (i < line.length && line[i] !== '"') {
    if (line[i] === "\\" && '"\\$`'.includes(line[i + 1] ?? "")) i++;
    value += line[i];
    i++;
  }
  if (i >= line.length) throw new Error(`Unterminated quote: ${line}`);
  return [value, i + 1];
}

/** A part of a word: quoted text, an escaped character, a placeholder or a character */
function readWordPart(line: string, i: number): Read {
  const c = line[i] as string;
  if (c === "'") return readSingleQuoted(line, i);
  if (c === '"') return readDoubleQuoted(line, i);
  if (c === "\\") return [line[i + 1] ?? "", i + 2];
  const placeholder = PLACEHOLDER.exec(line.slice(i))?.[0]; // not a redirection
  if (placeholder) return [placeholder, i + placeholder.length];
  return [c, i + 1];
}

function operatorAt(line: string, i: number, inWord: boolean): string | undefined {
  if (PLACEHOLDER.test(line.slice(i)) || (inWord && line[i] === "2")) return undefined;
  return OPERATORS.find((o) => line.startsWith(o, i));
}

/** Splits a line of shell into words and operators, as far as the documents need it */
export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let current: string | undefined;
  const flush = () => {
    if (current !== undefined) tokens.push({ type: "word", value: current });
    current = undefined;
  };
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === " " || c === "\t") {
      flush();
      i++;
      continue;
    }
    if (c === "#" && current === undefined) break; // a comment
    const operator = operatorAt(line, i, current !== undefined);
    if (operator) {
      flush();
      tokens.push({ type: "op", value: operator });
      i += operator.length;
      continue;
    }
    const [value, next] = readWordPart(line, i);
    current = (current ?? "") + value;
    i = next;
  }
  flush();
  return tokens;
}

const REDIRECTIONS = [">", ">>", "<", "2>"];

/** Splits tokens into pipelines (`&&`, `||`, `;`, `&`) of segments (`|`) */
function toPipelines(tokens: Token[]): Segment[][] {
  const pipelines: Segment[][] = [];
  let pipeline: Segment[] = [];
  let segment: Segment = { words: [] };
  const endSegment = () => {
    if (segment.words.length > 0) pipeline.push(segment);
    segment = { words: [] };
  };
  const endPipeline = () => {
    endSegment();
    if (pipeline.length > 0) pipelines.push(pipeline);
    pipeline = [];
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as Token;
    if (token.type === "word") segment.words.push(token.value);
    else if (token.value === "|") endSegment();
    else if (REDIRECTIONS.includes(token.value)) redirect(segment, token.value, tokens[++i]);
    else if (token.value !== "2>&1") endPipeline();
  }
  endPipeline();
  return pipelines;
}

function redirect(segment: Segment, operator: string, target: Token | undefined): void {
  if (target?.type !== "word") throw new Error(`No file after ${operator}`);
  if (operator === "<") segment.stdin = target.value;
  else if (operator !== "2>") segment.stdout = target.value; // stderr is not looked at
}

/** Index of `ref` in a segment: 0, or after `xargs` and its options */
function refIndex(words: string[]): number {
  if (words[0] === "ref") return 0;
  if (words[0] === "xargs") return words.indexOf("ref");
  return -1;
}

/** `ref <command> …` stands for every command */
function hasCommandPlaceholder(segment: Segment, index: number): boolean {
  const command = segment.words.slice(index + 1).find((w) => !w.startsWith("-")) ?? "";
  return /^<[^<>\s]+>$/.test(command);
}

function substitute(word: string, where: string): string {
  return word.replace(/<([^<>\s]+)>/g, (_, name: string) => {
    const value = PLACEHOLDERS[name];
    if (value === undefined) throw new Error(`${where}: unknown placeholder <${name}>`);
    return value;
  });
}

function substituteSegment(s: Segment, where: string): Segment {
  const segment: Segment = { words: s.words.map((w) => substitute(w, where)) };
  if (s.stdout !== undefined) segment.stdout = substitute(s.stdout, where);
  if (s.stdin !== undefined) segment.stdin = substitute(s.stdin, where);
  return segment;
}

type Source = Pick<DocExample, "source" | "line" | "kind">;

function examplesOf({ source, line, kind }: Source, file: string): DocExample[] {
  if (source.includes("<TAB>")) return [];
  const examples: DocExample[] = [];
  for (const raw of toPipelines(tokenize(source))) {
    const refs = raw.map((s) => refIndex(s.words));
    const isRef = (n: number) => (refs[n] ?? -1) >= 0;
    if (!raw.some((_, n) => isRef(n))) continue;
    if (raw.some((s, n) => isRef(n) && hasCommandPlaceholder(s, refs[n] ?? 0))) continue;
    const pipeline = raw.map((s) => substituteSegment(s, `${file}:${line}`));
    pipeline.forEach((segment, n) => {
      if (!isRef(n)) return;
      const args = segment.words.slice((refs[n] ?? 0) + 1);
      examples.push({ file, line, source, kind, pipeline, segment: n, args });
    });
  }
  return examples;
}

const SHELL_BLOCKS = ["bash", "sh", "shell"];
const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;

/** Inline code that starts with `ref` */
function* inlineCode(text: string, line: number): Generator<Source> {
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    const source = (match[1] as string).trim();
    if (source === "ref" || source.startsWith("ref ")) yield { source, line, kind: "inline" };
  }
}

/** The lines of shell blocks, with continued lines joined, and inline code outside blocks */
function* sourcesOf(lines: string[]): Generator<Source> {
  let fence: { marker: string; shell: boolean } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] as string;
    const opening = FENCE.exec(text);
    if (!fence) {
      if (opening) {
        const info = (opening[2] ?? "").toLowerCase();
        fence = { marker: opening[1] as string, shell: SHELL_BLOCKS.includes(info) };
      } else {
        yield* inlineCode(text, i + 1);
      }
      continue;
    }
    if (opening?.[1]?.startsWith(fence.marker) && !opening[2]) {
      fence = undefined;
      continue;
    }
    if (!fence.shell) continue;
    const line = i + 1;
    let source = text;
    while (source.endsWith("\\") && i + 1 < lines.length) {
      source = `${source.slice(0, -1)} ${(lines[++i] as string).trim()}`;
    }
    if (source.trim() !== "") yield { source: source.trim(), line, kind: "block" };
  }
}

/** The examples of a Markdown document; `file` is used in messages */
export function extractExamples(markdown: string, file: string): DocExample[] {
  return [...sourcesOf(markdown.split(/\r?\n/))].flatMap((source) => examplesOf(source, file));
}

/** What Commander made of the arguments */
export interface Parsed {
  /** Names of the command and its subcommands, e.g. ["fulltext", "get"]; [] for `ref` alone */
  path: string[];
  /** Arguments that are not options */
  operands: string[];
  /** Options of the command */
  options: Record<string, unknown>;
}

const hasAction = (command: Command) =>
  (command as unknown as { _actionHandler?: unknown })._actionHandler != null;

/**
 * Parses the arguments of `ref` with the real program, without running anything: the actions are
 * replaced. Throws the error of Commander, or one for an unknown command.
 */
export function parseArgs(args: string[]): Parsed | "help" {
  const program = createProgram();
  let parsed: Parsed | undefined;
  const prepare = (command: Command, path: string[]) => {
    command.exitOverride();
    command.configureOutput({ writeOut: () => {}, writeErr: () => {}, outputError: () => {} });
    command.allowExcessArguments(path.length === 0); // The program itself checks its operands below
    if (hasAction(command)) {
      command.action((...received: unknown[]) => {
        const self = received[received.length - 1] as Command;
        if (path.length === 0 && self.args.length > 0) {
          throw new Error(`unknown command '${self.args[0]}'`);
        }
        const operands = (self.processedArgs as unknown[])
          .flat()
          .filter((v): v is string => typeof v === "string");
        parsed = { path, operands, options: self.opts() };
      });
    }
    for (const sub of command.commands) prepare(sub, [...path, sub.name()]);
  };
  prepare(program, []);

  let argv = rewriteUpgradeVersionFlag(["node", "ref", ...args]);
  const name = extractCommandName(argv, program);
  if (name === MCP_COMMAND || name === SERVER_COMMAND) argv = ["node", "ref", name]; // as main() does
  try {
    program.parse(argv);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "commander.helpDisplayed" || code === "commander.version") return "help";
    if (code === "commander.help") return "help"; // a group without a subcommand shows its help
    throw error;
  }
  if (!parsed) throw new Error("no action ran");
  return parsed;
}

const MISSING = ["commander.missingArgument", "commander.missingMandatoryOptionValue"];

/**
 * The error that the CLI reports for the arguments of `ref`, or undefined if it accepts them.
 * `partial`: the text names a command without its arguments (inline code), so missing arguments and
 * required options are no error.
 */
export async function checkParse(
  args: string[],
  { partial = false }: { partial?: boolean } = {}
): Promise<string | undefined> {
  try {
    parseArgs(args);
    return undefined;
  } catch (error) {
    if (partial && MISSING.includes((error as { code?: string }).code ?? "")) return undefined;
    return (error as Error).message;
  }
}

/** Commands that select a reference interactively when its ID is omitted */
const SELECTING = [
  "cite",
  "edit",
  "remove",
  "update",
  "show",
  "url",
  "fulltext attach",
  "fulltext get",
  "fulltext open",
  "fulltext detach",
  "attach open",
  "attach add",
  "attach list",
  "attach get",
  "attach detach",
  "attach sync",
];

const IDENTIFIER =
  /^(10\.\d{4,}\/|pmid:|pmcid:|isbn:|arxiv:|https?:\/\/|\d+$|97[89][\d-]+$|\d{4}\.\d{4,5}(v\d+)?$)/i;
const REMOTE_FORMATS = ["pmid", "doi", "isbn", "arxiv"];

/**
 * Whether the e2e test runs a block example, and why not. It does not run what
 * - needs a terminal: `ref` alone, `search -t`, `edit`, `completion`, `config edit`, `--fix`, and a
 *   command that selects a reference interactively because its ID is omitted;
 * - queries a remote service: `check`, `upgrade`, `fulltext fetch|discover`, `--fetch-fulltext`, and
 *   `add` of a DOI, PMID, ISBN, arXiv ID or URL;
 * - needs an external program: `fulltext convert`;
 * - is run by another program (`xargs`), or reads the output of one other than `echo`, `cat` or `ref`.
 * An example that the CLI rejects runs, to fail with its error.
 */
export function classify(example: DocExample): Classification {
  if (example.kind === "inline") return { run: false, reason: "inline" };
  const no = (reason: string): Classification => ({ run: false, reason });
  const segment = example.pipeline[example.segment] as Segment;
  if (segment.words[0] !== "ref") return no(`run by ${segment.words[0]}`);
  const before = example.pipeline.slice(0, example.segment);
  const other = before.find((s) => !["echo", "cat", "ref"].includes(s.words[0] ?? ""));
  if (other) return no(`reads the output of ${other.words[0]}`);

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(example.args);
  } catch {
    return { run: true }; // to fail with the error of the CLI
  }
  if (parsed === "help") return { run: true };
  const { path, operands, options } = parsed;
  const command = path.join(" ");
  const fed = before.length > 0 || segment.stdin !== undefined;

  if (
    path.length === 0 ||
    ["edit", "completion", "config edit"].includes(command) ||
    (command === "search" && options.tui) ||
    options.fix ||
    (SELECTING.includes(command) && operands.length === 0 && !fed)
  ) {
    return no("needs a terminal");
  }

  const echoed = before.flatMap((s) => (s.words[0] === "echo" ? s.words.slice(1) : []));
  if (
    ["check", "upgrade", "fulltext fetch", "fulltext discover"].includes(command) ||
    options.fetchFulltext === true ||
    (command === "add" &&
      (REMOTE_FORMATS.includes(String(options.input)) ||
        [...operands, ...echoed].some((input) => IDENTIFIER.test(input))))
  ) {
    return no("queries a remote service");
  }

  if (command === "fulltext convert") return no("needs a PDF converter");
  return { run: true };
}

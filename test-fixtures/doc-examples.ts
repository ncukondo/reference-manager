/**
 * The command examples of the documents that users and AI agents copy (#170, #171).
 * Used by src/doc-examples.test.ts (every example is parsed by the CLI) and
 * src/doc-examples.e2e.test.ts (the block examples that can run here are run).
 *
 * Which examples:
 * - Block examples: the lines of fenced code blocks marked bash, sh or shell. A trailing `# comment` is
 *   dropped, and `\` at the end continues a line. Each pipeline segment whose command is `ref` is an
 *   example, also after variable assignments (`VAR=value ref …`), `do`, `then`, `else`, `time`, `env`,
 *   `sudo` or `xargs …`, inside `$(…)` and in a subshell `(…)`. A `cd <dir>` before it on the line is
 *   kept as its directory.
 * - Inline examples: inline code spans outside fenced blocks that start with `ref ` (or are `ref`). In a
 *   table row, `\|` is `|`.
 * - Placeholders (`<id>`, `<key>`, ...) are replaced by the values of PLACEHOLDERS; an unknown one is
 *   an error. A line with `<TAB>` shows key presses, and an example whose command name is a
 *   placeholder (`ref <command> --help`) stands for many: both are skipped.
 *
 * Which of them run: see classify().
 */
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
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

/**
 * NODE_OPTIONS for the processes that run examples: test-fixtures/no-network.mjs makes every TCP
 * connection and DNS lookup of Node fail, also in the Node processes that they start
 */
export const NO_NETWORK_OPTIONS = `--import=${pathToFileURL(resolve("test-fixtures/no-network.mjs")).href}`;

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
  path: "~/references/library.json",
  address: "user@example.com",
  アドレス: "user@example.com",
  bibtex: "@article{doe2020, title = {A Title}, year = {2020}}",
  DOI: "10.1234/example",
  PMID: "12345678",
  ISBN: "978-4-00-000000-0",
  "DOI|PMID|ISBN|arXiv|file": "10.1234/example",
  uuid: "11111111-1111-4111-8111-111111111111",
  "new-id": "smith2024-b",
  新しいid: "smith2024-b",
};

export type Token = { type: "word" | "op"; value: string };

/** One command of a pipeline */
export interface Segment {
  words: string[];
  /** Index of `ref` in `words`, if the command is `ref`; the words before it are a prefix */
  ref?: number;
  /** Variables assigned before the command (`VAR=value ref …`) */
  env?: Record<string, string>;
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
  /** Directory of a `cd` before the example on its line, relative to the working directory */
  cwd?: string;
}

export type Classification = { run: true } | { run: false; reason: string };

const OPERATORS = ["2>&1", "&&", "||", ">>", "2>", "|", ";", "&", ">", "<", "(", ")"];
const PLACEHOLDER = /^<[^\s<>]+>/;

/** Text read from `start`, and the index after it */
type Read = [value: string, next: number];

/** Reads a line of shell; the commands of `$(…)` are collected in `substitutions` */
class Scanner {
  readonly substitutions: string[] = [];

  constructor(private readonly line: string) {}

  /** `$(…)`, kept as it is in the word; its command is collected */
  readSubstitution(start: number): Read {
    const { line } = this;
    let depth = 0;
    let quote: string | undefined;
    for (let i = start + 1; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (c === quote) quote = undefined;
      } else if (c === "'" || c === '"') {
        quote = c;
      } else if (c === "(") {
        depth++;
      } else if (c === ")" && --depth === 0) {
        this.substitutions.push(line.slice(start + 2, i).trim());
        return [line.slice(start, i + 1), i + 1];
      }
    }
    throw new Error(`Unterminated $(: ${line}`);
  }

  readSingleQuoted(start: number): Read {
    const end = this.line.indexOf("'", start + 1);
    if (end < 0) throw new Error(`Unterminated quote: ${this.line}`);
    return [this.line.slice(start + 1, end), end + 1];
  }

  readDoubleQuoted(start: number): Read {
    const { line } = this;
    let value = "";
    let i = start + 1;
    while (i < line.length && line[i] !== '"') {
      if (line.startsWith("$(", i)) {
        const [text, next] = this.readSubstitution(i);
        value += text;
        i = next;
        continue;
      }
      if (line[i] === "\\" && '"\\$`'.includes(line[i + 1] ?? "")) i++;
      value += line[i];
      i++;
    }
    if (i >= line.length) throw new Error(`Unterminated quote: ${line}`);
    return [value, i + 1];
  }

  /** A part of a word: quoted text, `$(…)`, an escaped character, a placeholder or a character */
  readWordPart(i: number): Read {
    const { line } = this;
    const c = line[i] as string;
    if (c === "'") return this.readSingleQuoted(i);
    if (c === '"') return this.readDoubleQuoted(i);
    if (line.startsWith("$(", i)) return this.readSubstitution(i);
    if (c === "\\") return [line[i + 1] ?? "", i + 2];
    const placeholder = PLACEHOLDER.exec(line.slice(i))?.[0]; // not a redirection
    if (placeholder) return [placeholder, i + placeholder.length];
    return [c, i + 1];
  }

  operatorAt(i: number, inWord: boolean): string | undefined {
    const { line } = this;
    if (PLACEHOLDER.test(line.slice(i)) || line.startsWith("$(", i)) return undefined;
    if (inWord && line[i] === "2") return undefined;
    return OPERATORS.find((o) => line.startsWith(o, i));
  }

  tokens(): Token[] {
    const { line } = this;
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
      const operator = this.operatorAt(i, current !== undefined);
      if (operator) {
        flush();
        tokens.push({ type: "op", value: operator });
        i += operator.length;
        continue;
      }
      const [value, next] = this.readWordPart(i);
      current = (current ?? "") + value;
      i = next;
    }
    flush();
    return tokens;
  }
}

/** Splits a line of shell into words and operators, as far as the documents need it */
export function tokenize(line: string): Token[] {
  return new Scanner(line).tokens();
}

const REDIRECTIONS = [">", ">>", "<", "2>"];

/** `(` and `)` of a subshell, between the pipelines */
type Subshell = "(" | ")";

/** Splits tokens into pipelines (`&&`, `||`, `;`, `&`) of segments (`|`), and subshells */
function toPipelines(tokens: Token[]): (Segment[] | Subshell)[] {
  const pipelines: (Segment[] | Subshell)[] = [];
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
    else if (token.value === "(" || token.value === ")") {
      endPipeline();
      pipelines.push(token.value);
    } else if (token.value !== "2>&1") endPipeline();
  }
  endPipeline();
  return pipelines;
}

function redirect(segment: Segment, operator: string, target: Token | undefined): void {
  if (target?.type !== "word") throw new Error(`No file after ${operator}`);
  if (operator === "<") segment.stdin = target.value;
  else if (operator !== "2>") segment.stdout = target.value; // stderr is not looked at
}

const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;
const PREFIXES = ["do", "then", "else", "time", "!", "env", "exec", "nohup", "command"];

/**
 * Index of `ref` in a segment, after assignments, PREFIXES, `sudo` and `xargs` with their options, or
 * -1 if the command is not `ref`
 */
function refIndex(words: string[]): number {
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    if (word === "ref") return i;
    if (word === "xargs" || word === "sudo") {
      const next = words.slice(i + 1).findIndex((w) => !w.startsWith("-"));
      return words[i + 1 + next] === "ref" ? i + 1 + next : -1;
    }
    if (!ASSIGNMENT.test(word) && !PREFIXES.includes(word)) return -1;
  }
  return -1;
}

function assignments(words: string[]): Record<string, string> | undefined {
  const pairs = words.flatMap((w) => {
    const match = ASSIGNMENT.exec(w);
    return match ? [[match[1] as string, match[2] as string]] : [];
  });
  return pairs.length > 0 ? Object.fromEntries(pairs) : undefined;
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
  const index = refIndex(segment.words);
  if (index >= 0) {
    segment.ref = index;
    const env = assignments(segment.words.slice(0, index));
    if (env) segment.env = env;
  }
  return segment;
}

/** `cd <dir>`: the directory, relative to the one before; `cd` alone goes home (`~`) */
function changeDirectory(pipeline: Segment[], cwd: string | undefined): string | undefined {
  const words = pipeline.length === 1 ? pipeline[0]?.words : undefined;
  if (words?.[0] !== "cd") return cwd;
  const target = words[1] ?? "~";
  const isAbsolute = target.startsWith("/") || target.startsWith("~") || /^[A-Za-z]:/.test(target);
  return cwd === undefined || isAbsolute ? target : posix.join(cwd, target);
}

/**
 * The directory of an example (`DocExample.cwd`) in the directory where the test runs it, which is
 * also `~`. Throws if it is outside: an example must not work on other files of the computer.
 */
export function resolveDirectory(directory: string, cwd: string | undefined): string {
  if (cwd === undefined) return directory;
  const inside = cwd === "~" || cwd.startsWith("~/") ? cwd.slice(1).replace(/^\//, "") : cwd;
  const resolved = resolve(directory, inside);
  const path = relative(directory, resolved);
  if (cwd === "-" || isAbsolute(inside) || path === ".." || path.startsWith(`..${sep}`)) {
    throw new Error(`cd ${cwd} leaves the directory of the test`);
  }
  return resolved;
}

/**
 * Variables that the test sets to keep `ref` away from the user's files, the network and the
 * system's applications. An example must not assign them (REFERENCE_MANAGER_EMAIL only names a
 * contact address and may be assigned).
 */
export function isolatedVariables(env: Record<string, string> | undefined): string[] {
  const protectedName = (name: string) =>
    /^(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TMPDIR|TEMP|TMP|PATH|XDG_\w+|NODE_\w+)$/i.test(name) ||
    (/^REFERENCE_MANAGER_/.test(name) && name !== "REFERENCE_MANAGER_EMAIL");
  return Object.keys(env ?? {}).filter(protectedName);
}

type Source = Pick<DocExample, "source" | "line" | "kind">;

function examplesOf({ source, line, kind }: Source, file: string): DocExample[] {
  if (source.includes("<TAB>")) return [];
  const scanner = new Scanner(source);
  const examples: DocExample[] = [];
  let cwd: string | undefined;
  const outer: (string | undefined)[] = []; // the directories outside the open subshells
  for (const raw of toPipelines(scanner.tokens())) {
    if (raw === "(") {
      outer.push(cwd);
      continue;
    }
    if (raw === ")") {
      cwd = outer.pop();
      continue;
    }
    cwd = changeDirectory(raw, cwd);
    const refs = raw.map((s) => refIndex(s.words));
    const isRef = (n: number) => (refs[n] ?? -1) >= 0;
    if (!raw.some((_, n) => isRef(n))) continue;
    if (raw.some((s, n) => isRef(n) && hasCommandPlaceholder(s, refs[n] ?? 0))) continue;
    const pipeline = raw.map((s) => substituteSegment(s, `${file}:${line}`));
    pipeline.forEach((segment, n) => {
      if (segment.ref === undefined) return;
      const args = segment.words.slice(segment.ref + 1);
      const example: DocExample = { file, line, source, kind, pipeline, segment: n, args };
      if (cwd !== undefined) example.cwd = cwd;
      examples.push(example);
    });
  }
  // The commands of `$(…)`
  for (const command of scanner.substitutions) {
    examples.push(...examplesOf({ source: command, line, kind }, file));
  }
  return examples;
}

const SHELL_BLOCKS = ["bash", "sh", "shell"];
const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;

/** Inline code that starts with `ref`; in a table row, `\|` is `|` */
function* inlineCode(text: string, line: number): Generator<Source> {
  const inTable = text.trimStart().startsWith("|");
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    const code = (match[1] as string).trim();
    const source = inTable ? code.replaceAll("\\|", "|") : code;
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
const REMOTE = ["check", "upgrade", "fulltext fetch", "fulltext discover"];

/** Options that need a terminal, by command */
const TERMINAL_OPTIONS: [command: string, option: string][] = [
  ["search", "tui"],
  ["duplicates", "fix"],
  ["check", "fix"],
];

/** The program that runs `ref` in the segment (`xargs`, `sudo`), if any */
function runnerOf(segment: Segment): string | undefined {
  if (segment.ref === undefined) return undefined;
  return segment.words.slice(0, segment.ref).find((w) => w === "xargs" || w === "sudo");
}

const isPlainRef = (segment: Segment) => segment.ref !== undefined && !runnerOf(segment);

/**
 * Whether the e2e test runs a block example, and why not. It does not run what
 * - needs a terminal: `ref` alone, `search -t`, `edit`, `completion`, `config edit`,
 *   `duplicates --fix`, `check --fix`, and a command that selects a reference interactively because
 *   its ID is omitted;
 * - queries a remote service: `check`, `upgrade`, `fulltext fetch|discover`, `--fetch-fulltext`, and
 *   `add` of a DOI, PMID, ISBN, arXiv ID or URL;
 * - needs an external program: `fulltext convert`;
 * - is run by another program (`xargs`, `sudo`), or reads the output of one other than `echo`, `cat`
 *   or `ref`;
 * - uses a shell variable or `$(…)` (the command inside is an example of its own).
 * An example that the CLI rejects runs, to fail with its error.
 */
export function classify(example: DocExample): Classification {
  if (example.kind === "inline") return { run: false, reason: "inline" };
  const reason = shellReason(example) ?? commandReason(example);
  return reason === undefined ? { run: true } : { run: false, reason };
}

/** Why the shell around `ref` keeps the example from running here */
function shellReason(example: DocExample): string | undefined {
  const segment = example.pipeline[example.segment] as Segment;
  const runner = runnerOf(segment);
  if (runner) return `run by ${runner}`;
  const before = example.pipeline.slice(0, example.segment);
  const other = before.find((s) => !["echo", "cat"].includes(s.words[0] ?? "") && !isPlainRef(s));
  if (other) return `reads the output of ${runnerOf(other) ?? other.words[0]}`;
  if (example.args.some((word) => /\$[\w({]/.test(word))) return "uses a shell variable or $(…)";
  return undefined;
}

/** Why the command keeps the example from running here */
function commandReason(example: DocExample): string | undefined {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(example.args);
  } catch {
    return undefined; // to fail with the error of the CLI
  }
  if (parsed === "help") return undefined;
  const { path, operands, options } = parsed;
  const command = path.join(" ");
  const before = example.pipeline.slice(0, example.segment);
  const fed = before.length > 0 || example.pipeline[example.segment]?.stdin !== undefined;

  if (
    path.length === 0 ||
    ["edit", "completion", "config edit"].includes(command) ||
    TERMINAL_OPTIONS.some(([name, option]) => command === name && options[option]) ||
    (SELECTING.includes(command) && operands.length === 0 && !fed)
  ) {
    return "needs a terminal";
  }
  const echoed = before.flatMap((s) => (s.words[0] === "echo" ? s.words.slice(1) : []));
  const addsRemote =
    command === "add" &&
    (REMOTE_FORMATS.includes(String(options.input)) ||
      [...operands, ...echoed].some((input) => IDENTIFIER.test(input)));
  if (REMOTE.includes(command) || options.fetchFulltext === true || addsRemote) {
    return "queries a remote service";
  }
  if (command === "fulltext convert") return "needs a PDF converter";
  return undefined;
}

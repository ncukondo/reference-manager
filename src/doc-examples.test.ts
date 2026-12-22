/**
 * The command examples of the documents that users and AI agents copy (#170, #171): the Agent Skills
 * that `ref install skills` writes, the READMEs and llms-install.md. Every example must be a command
 * that the CLI accepts; src/doc-examples.e2e.test.ts also runs them. The rules are in
 * test-fixtures/doc-examples.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DOCUMENTS,
  type DocExample,
  checkParse,
  classify,
  extractExamples,
  tokenize,
} from "../test-fixtures/doc-examples.js";

const fence = "```";
const block = (text: string, info = "bash") => `${fence}${info}\n${text}\n${fence}\n`;
const only = (examples: DocExample[]) => {
  expect(examples).toHaveLength(1);
  return examples[0] as DocExample;
};

describe("tokenize", () => {
  it("should split words and keep quoted text together", () => {
    expect(tokenize(`ref update a --set "title=New Title" --set 'x=y z'`)).toEqual([
      ...["ref", "update", "a", "--set", "title=New Title", "--set", "x=y z"].map(word),
    ]);
  });

  it("should handle escapes in double quotes and outside quotes", () => {
    expect(tokenize(`ref search "title:\\"deep learning\\"" a\\ b`)).toEqual([
      word("ref"),
      word("search"),
      word('title:"deep learning"'),
      word("a b"),
    ]);
  });

  it("should drop a comment", () => {
    expect(tokenize("ref list   # List all")).toEqual([word("ref"), word("list")]);
    expect(tokenize(`ref search "a # b"`)).toEqual([word("ref"), word("search"), word("a # b")]);
  });

  it("should recognize the operators", () => {
    expect(tokenize("echo x | ref add > out.json && ref list; ref list 2>&1")).toEqual([
      word("echo"),
      word("x"),
      op("|"),
      word("ref"),
      word("add"),
      op(">"),
      word("out.json"),
      op("&&"),
      word("ref"),
      word("list"),
      op(";"),
      word("ref"),
      word("list"),
      op("2>&1"),
    ]);
  });

  it("should keep a placeholder in a word", () => {
    expect(tokenize("ref add <DOI|PMID|file> --set x=<value>")).toEqual([
      word("ref"),
      word("add"),
      word("<DOI|PMID|file>"),
      word("--set"),
      word("x=<value>"),
    ]);
  });
});

describe("extractExamples", () => {
  it("should take the ref commands of bash, sh and shell blocks", () => {
    const markdown = [
      block("ref list\nnpm test", "bash"),
      block("ref show a", "sh"),
      block("ref cite a", "shell"),
      block("ref export --all", "powershell"),
      block("ref search x", ""),
      block("[backup]", "toml"),
    ].join("\n");
    const examples = extractExamples(markdown, "doc.md");
    expect(examples.map((e) => e.args)).toEqual([["list"], ["show", "a"], ["cite", "a"]]);
    expect(examples.every((e) => e.kind === "block")).toBe(true);
  });

  it("should record the file and the line", () => {
    const example = only(extractExamples(`# Title\n\n${block("# comment\nref list")}`, "doc.md"));
    expect(example).toMatchObject({ file: "doc.md", line: 5, source: "ref list" });
  });

  it("should join continued lines", () => {
    const example = only(extractExamples(block("ref export \\\n  --all"), "doc.md"));
    expect(example.args).toEqual(["export", "--all"]);
  });

  it("should take every ref of a pipeline, and ref run by xargs", () => {
    const markdown = block("ref search x --ids-only | xargs -I{} ref fulltext open {}");
    const examples = extractExamples(markdown, "doc.md");
    expect(examples.map((e) => e.args)).toEqual([
      ["search", "x", "--ids-only"],
      ["fulltext", "open", "{}"],
    ]);
    expect(examples[1]?.segment).toBe(1);
    expect(examples[1]?.pipeline[1]?.words.slice(0, 3)).toEqual(["xargs", "-I{}", "ref"]);
  });

  it("should take the redirections of a segment", () => {
    const example = only(extractExamples(block("ref export --all > refs.json"), "doc.md"));
    expect(example.args).toEqual(["export", "--all"]);
    expect(example.pipeline[0]?.stdout).toBe("refs.json");
  });

  it("should take inline code that starts with ref, outside blocks", () => {
    const markdown = "| Add | `ref add 10.1234/x` |\nUse `ref`, not `npm test` or `refs`.\n";
    const examples = extractExamples(markdown, "doc.md");
    expect(examples.map((e) => [e.kind, e.args])).toEqual([
      ["inline", ["add", "10.1234/x"]],
      ["inline", []],
    ]);
  });

  it("should replace the placeholders", () => {
    const markdown = block("ref cite <id1> <id2>\nref config set <key> <value>");
    expect(extractExamples(markdown, "doc.md").map((e) => e.args)).toEqual([
      ["cite", "smith2024", "jones2023"],
      ["config", "set", "citation.default_style", "apa"],
    ]);
  });

  it("should fail on an unknown placeholder", () => {
    expect(() => extractExamples(block("ref show <whatever>"), "doc.md")).toThrow(
      /doc\.md:2.*<whatever>/
    );
  });

  it("should skip an example whose command is a placeholder, and key presses", () => {
    const markdown = `\`ref <command> --help\`\n${block("ref list --<TAB>\nref <TAB>")}`;
    expect(extractExamples(markdown, "doc.md")).toEqual([]);
  });
});

describe("classify", () => {
  /** The last ref of the line, or the one of the segment */
  const classifyLine = (line: string, segment?: number) => {
    const examples = extractExamples(block(line), "doc.md");
    const example =
      segment === undefined ? examples.at(-1) : examples.find((e) => e.segment === segment);
    if (!example) throw new Error(`no example in ${line}`);
    return classify(example);
  };
  const reasonOf = (line: string, segment?: number) => {
    const result = classifyLine(line, segment);
    return result.run ? "run" : result.reason;
  };

  it("should run commands that work on the library", () => {
    for (const line of [
      "ref list",
      "ref export --all > refs.json",
      "ref update smith2024 --set custom.tags+=x",
      "ref add references.bib",
      "cat references.json | ref add",
      `echo '{"abstract": null}' | ref update smith2024`,
      "ref search x --ids-only | ref fulltext open",
      "ref config set citation.default_style apa",
    ]) {
      expect([line, reasonOf(line)]).toEqual([line, "run"]);
    }
  });

  it("should not run what needs a terminal", () => {
    for (const line of [
      "ref",
      "ref search -t",
      "ref search --tui x",
      "ref edit smith2024",
      "ref completion install",
      "ref config edit",
      "ref check --all --fix",
      "ref duplicates --fix",
      "ref cite",
      "ref fulltext attach",
      "ref update",
    ]) {
      expect([line, reasonOf(line)]).toEqual([line, "needs a terminal"]);
    }
  });

  it("should not run what queries a remote service", () => {
    for (const line of [
      "ref check smith2024",
      "ref upgrade --check",
      "ref fulltext fetch smith2024",
      "ref fulltext discover smith2024",
      "ref add 10.1038/nature12373",
      "ref add pmid:25056061",
      "ref add 12345678",
      "ref add ISBN:978-4-00-000000-0",
      "ref add 2301.12345",
      "ref add https://example.com/paper",
      'echo "10.1038/nature12373" | ref add',
      'echo "12345678" | ref add -i pmid',
      "ref add references.bib --fetch-fulltext",
    ]) {
      expect([line, reasonOf(line)]).toEqual([line, "queries a remote service"]);
    }
  });

  it("should not run what needs an external program", () => {
    expect(reasonOf("ref fulltext convert smith2024")).toBe("needs a PDF converter");
  });

  it("should not run ref after a command that it cannot run, nor by xargs", () => {
    expect(reasonOf("jq -r '.[]' x.json | ref add", 1)).toMatch(/jq/);
    expect(reasonOf("ref search x --ids-only | xargs ref cite", 1)).toMatch(/xargs/);
  });

  it("should run an example that the CLI rejects, to fail with its error", () => {
    expect(reasonOf("ref list --format json")).toBe("run");
  });

  it("should not run inline examples", () => {
    const example = only(extractExamples("`ref list`", "doc.md"));
    expect(classify(example)).toEqual({ run: false, reason: "inline" });
  });
});

describe("checkParse", () => {
  it("should accept commands, options and arguments of the CLI", async () => {
    for (const args of [
      ["list", "-o", "json"],
      ["export", "--all"],
      ["--config", "x.toml", "config", "set", "email", "user@example.com"],
      ["fulltext", "get", "a", "b", "--markdown", "--stdout"],
      ["install", "skills", "--user"],
      ["list", "--help"],
      ["--version"],
    ]) {
      expect([args, await checkParse(args)]).toEqual([args, undefined]);
    }
  });

  it("should report an unknown command, an unknown option, a bad value or an excess argument", async () => {
    expect(await checkParse(["lst"])).toMatch(/unknown command/);
    expect(await checkParse(["list", "--format", "json"])).toMatch(/unknown option/);
    expect(await checkParse(["add", "x", "--json"])).toMatch(/unknown option/);
    expect(await checkParse(["fulltext", "get", "a", "--md"])).toMatch(/unknown option/);
    expect(await checkParse(["fulltext", "get", "a", "--prefer", "docx"])).toMatch(/invalid/);
    expect(await checkParse(["show", "a", "b"])).toMatch(/too many arguments/);
    expect(await checkParse(["config", "set", "email"])).toMatch(/missing required argument/);
    expect(await checkParse(["attach", "add", "a", "x.pdf"])).toMatch(/required option/);
  });

  it("should accept a command named without its arguments, in text (partial)", async () => {
    expect(await checkParse(["deprecate"], { partial: true })).toBeUndefined();
    expect(await checkParse(["attach", "add"], { partial: true })).toBeUndefined();
    expect(await checkParse(["list", "--format", "json"], { partial: true })).toMatch(/unknown/);
    expect(await checkParse(["lst"], { partial: true })).toMatch(/unknown command/);
  });
});

describe("examples in the documents", () => {
  for (const file of DOCUMENTS) {
    const examples = extractExamples(readFileSync(file, "utf-8"), file);

    it(`${file} should have examples`, () => {
      expect(examples.length).toBeGreaterThan(0);
    });

    it(`${file}: every example should be a command that the CLI accepts`, async () => {
      const failures: string[] = [];
      for (const example of examples) {
        const error = await checkParse(example.args, { partial: example.kind === "inline" });
        if (error) failures.push(`${example.file}:${example.line}: ${example.source}\n  ${error}`);
      }
      expect(failures).toEqual([]);
    });
  }
});

function word(value: string) {
  return { type: "word", value };
}

function op(value: string) {
  return { type: "op", value };
}

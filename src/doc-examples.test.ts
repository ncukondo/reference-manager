/**
 * The command examples of the documents that users and AI agents copy (#170, #171): the Agent Skills
 * that `ref install skills` writes, the READMEs and llms-install.md. Every example must be a command
 * that the CLI accepts; src/doc-examples.e2e.test.ts also runs them. The rules are in
 * test-fixtures/doc-examples.ts.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DOCUMENTS,
  type DocExample,
  NO_NETWORK_OPTIONS,
  checkParse,
  classify,
  extractExamples,
  isolatedVariables,
  resolveDirectory,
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

  it("should take ref after assignments, shell keywords, sudo and time", () => {
    const markdown = block(
      [
        "REFERENCE_MANAGER_EMAIL=user@example.com ref add x.bib",
        "for id in a b; do ref show $id; done",
        "if true; then ref list; else ref list --json; fi",
        "sudo -E ref install skills --user",
        "time ref export --all",
      ].join("\n")
    );
    const examples = extractExamples(markdown, "doc.md");
    expect(examples.map((e) => e.args)).toEqual([
      ["add", "x.bib"],
      ["show", "$id"],
      ["list"],
      ["list", "--json"],
      ["install", "skills", "--user"],
      ["export", "--all"],
    ]);
    expect(examples[0]?.pipeline[0]?.env).toEqual({ REFERENCE_MANAGER_EMAIL: "user@example.com" });
  });

  it("should take ref in $(…), also in double quotes", () => {
    const markdown = block('ref cite $(ref search x --ids-only)\necho "keys: $(ref list -k)"');
    expect(extractExamples(markdown, "doc.md").map((e) => e.args)).toEqual([
      ["cite", "$(ref search x --ids-only)"],
      ["search", "x", "--ids-only"],
      ["list", "-k"],
    ]);
  });

  it("should take ref in a subshell, with the directory of cd there only", () => {
    const examples = extractExamples(
      block("(cd papers && ref fulltext attach a b.pdf) && ref list"),
      "doc.md"
    );
    expect(examples.map((e) => [e.args, e.cwd])).toEqual([
      [["fulltext", "attach", "a", "b.pdf"], "papers"],
      [["list"], undefined],
    ]);
  });

  it("should keep the directory of cd after nested subshells end, and join relative ones", () => {
    const line = "cd a && (cd b && (cd c && ref show x) && ref list) && ref export --all";
    const examples = extractExamples(block(line), "doc.md");
    expect(examples.map((e) => [e.args[0], e.cwd])).toEqual([
      ["show", "a/b/c"],
      ["list", "a/b"],
      ["export", "a"],
    ]);
  });

  it("should take cd alone and cd ~ as home, and an absolute path as it is", () => {
    const examples = extractExamples(
      block("cd x && cd && ref list\ncd x && cd /tmp && ref list"),
      "doc.md"
    );
    expect(examples.map((e) => e.cwd)).toEqual(["~", "/tmp"]);
  });

  it("should read \\| in a table row as |", () => {
    const markdown = "| Pipe | `ref search x --ids-only \\| ref fulltext open` |\n";
    expect(extractExamples(markdown, "doc.md").map((e) => e.args)).toEqual([
      ["search", "x", "--ids-only"],
      ["fulltext", "open"],
    ]);
  });

  it("should skip an example whose command is a placeholder, and key presses", () => {
    const markdown = `\`ref <command> --help\`\n${block("ref list --<TAB>\nref <TAB>")}`;
    expect(extractExamples(markdown, "doc.md")).toEqual([]);
  });
});

describe("resolveDirectory", () => {
  const base = resolve("test-directory");

  it("should resolve a directory inside the one of the test, where ~ is", () => {
    expect(resolveDirectory(base, undefined)).toBe(base);
    expect(resolveDirectory(base, "papers")).toBe(join(base, "papers"));
    expect(resolveDirectory(base, "a/../b")).toBe(join(base, "b"));
    expect(resolveDirectory(base, "~")).toBe(base);
    expect(resolveDirectory(base, "~/projects/x")).toBe(join(base, "projects", "x"));
  });

  it("should throw for a directory outside", () => {
    for (const cwd of ["..", "../x", "a/../../x", "/tmp", "~/..", "-"]) {
      expect(() => resolveDirectory(base, cwd), cwd).toThrow(/leaves the directory of the test/);
    }
  });
});

describe("isolatedVariables", () => {
  it("should name the variables that keep ref away from the user's files", () => {
    const env = {
      HOME: "x",
      XDG_CONFIG_HOME: "x",
      TMPDIR: "x",
      USERPROFILE: "x",
      NODE_OPTIONS: "x",
      REFERENCE_MANAGER_LIBRARY: "x",
      REFERENCE_MANAGER_LOCK_DIR: "x",
      REFERENCE_MANAGER_NO_OPEN: "",
      REFERENCE_MANAGER_EMAIL: "user@example.com",
      PUBMED_API_KEY: "x",
    };
    expect(isolatedVariables(env)).toEqual(Object.keys(env).slice(0, 8));
    expect(isolatedVariables(undefined)).toEqual([]);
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

  it("should run a --fix that needs no terminal", () => {
    expect(reasonOf("ref attach sync smith2024 --fix")).toBe("run");
  });

  it("should run ref after assignments, and not what sudo runs", () => {
    expect(reasonOf("REFERENCE_MANAGER_EMAIL=user@example.com ref list")).toBe("run");
    expect(reasonOf("sudo ref install skills")).toMatch(/sudo/);
  });

  it("should not run an example with a shell variable or $(…), but the command inside", () => {
    expect(reasonOf("for id in a b; do ref show $id; done")).toMatch(/variable/);
    expect(reasonOf("ref cite $(ref search x --ids-only)", 0)).toMatch(/variable/);
    const inner = extractExamples(block("ref cite $(ref search x --ids-only)"), "doc.md")[1];
    expect(inner && classify(inner)).toEqual({ run: true });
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

/**
 * The e2e test runs examples with test-fixtures/no-network.mjs. Tried here with connections to a
 * closed local port: they would fail anyway, but with the message of that file only if it took effect.
 */
describe("test-fixtures/no-network.mjs", () => {
  const probe = `
    import http from "node:http";
    import https from "node:https";
    import net from "node:net";
    import dns from "node:dns";
    import { execFileSync } from "node:child_process";
    import { createRequire } from "node:module";
    const require = createRequire(process.cwd() + "/");
    const url = "http://127.0.0.1:65000/";
    const message = (e) => String(e?.cause?.message ?? e?.message);
    const attempt = (start) => new Promise((done) => {
      try { start(done).on("error", (e) => done(message(e))); } catch (e) { done(message(e)); }
    });
    const syncFetch = () => { try { require("sync-fetch")(url); return "connected"; } catch (e) { return message(e); } };
    const results = {
      fetch: await fetch(url).then(() => "connected", message),
      http: await attempt((done) => http.get(url, () => done("connected"))),
      https: await attempt((done) => https.get("https://localhost:65000/", () => done("connected"))),
      net: await attempt((done) => net.connect(65000, "127.0.0.1", () => done("connected"))),
      dns: await new Promise((done) => dns.lookup("localhost", (e) => done(e ? message(e) : "resolved"))),
      nodeFetch: await require("node-fetch")(url).then(() => "connected", message),
      syncFetch: syncFetch(),
      child: execFileSync(process.execPath, ["-e", "fetch('" + url + "').catch((e) => console.log(e.cause.message))"], { encoding: "utf-8" }).trim(),
    };
    console.log(JSON.stringify(results));
  `;

  it("should make connections and lookups of Node fail, also in child processes", () => {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
      env: { ...process.env, NODE_OPTIONS: NO_NETWORK_OPTIONS },
      encoding: "utf-8",
    });
    const results = JSON.parse(output) as Record<string, string>;
    expect(Object.keys(results)).toHaveLength(8);
    for (const [name, result] of Object.entries(results)) {
      expect([name, result]).toEqual([name, expect.stringContaining("no-network.mjs")]);
    }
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

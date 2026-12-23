import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { TabtabEnv } from "tabtab";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Library } from "../core/library.js";
import {
  MAX_ID_COMPLETIONS,
  OPTION_VALUES,
  extractGlobalOptions,
  extractSubcommands,
  getCompletions,
  getIdCompletions,
  handleCompletion,
  installCompletion,
  needsIdCompletion,
} from "./completion.js";
import { createProgram } from "./index.js";

// Mock tabtab module
vi.mock("tabtab", () => ({
  install: vi.fn().mockResolvedValue(undefined),
  uninstall: vi.fn().mockResolvedValue(undefined),
  parseEnv: vi.fn(),
  log: vi.fn(),
}));
vi.mock("tabtab/lib/installer.js", () => ({
  install: vi.fn().mockResolvedValue(undefined),
  uninstall: vi.fn().mockResolvedValue(undefined),
}));

/** The answers typed at the prompts of `completion install`; undefined is Ctrl+D */
const answers = vi.hoisted(() => ({
  queue: [] as (string | undefined)[],
  prompts: [] as string[],
}));
vi.mock("./helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./helpers.js")>()),
  readAnswer: async (prompt: string) => {
    answers.prompts.push(prompt);
    return answers.queue.shift();
  },
}));

function createEnv(partial: Partial<TabtabEnv>): TabtabEnv {
  return {
    complete: true,
    words: 1,
    point: 0,
    line: "",
    partial: "",
    last: "",
    lastPartial: "",
    prev: "",
    ...partial,
  };
}

describe("completion", () => {
  const program = createProgram();

  describe("extractSubcommands", () => {
    it("extracts all registered subcommands from program", () => {
      const subcommands = extractSubcommands(program);
      const names = subcommands.map((c) => c.name);

      // Verify structure rather than specific commands
      expect(subcommands.length).toBeGreaterThan(0);
      expect(subcommands.every((c) => typeof c.name === "string")).toBe(true);
      expect(subcommands.every((c) => typeof c.description === "string")).toBe(true);

      // Verify some core commands exist (stable across versions)
      expect(names).toContain("list");
      expect(names).toContain("completion");
    });

    it("leaves out hidden commands", () => {
      const names = extractSubcommands(program).map((c) => c.name);

      expect(program.commands.map((c) => c.name())).toContain("mcp");
      expect(names).not.toContain("mcp");
      expect(names).not.toContain("help");
    });

    it.each(["mcp", "server", "watch"])(
      "does not offer the removed settings section %s",
      (section) => {
        expect(OPTION_VALUES["--section"]).not.toContain(section);
      }
    );

    it("offers every section that config show and config keys accept (#160)", () => {
      expect(OPTION_VALUES["--section"]).toEqual([
        "attachments",
        "backup",
        "citation",
        "cli",
        "fulltext",
        "pubmed",
        "url",
      ]);
    });
  });

  describe("extractGlobalOptions", () => {
    it("extracts global options including help and version", () => {
      const options = extractGlobalOptions(program);
      const names = options.map((c) => c.name);

      // Commander auto-adds these
      expect(names).toContain("--help");
      expect(names).toContain("--version");

      // Our global options from createProgram
      expect(names).toContain("--config");
      expect(names).toContain("--library");
    });
  });

  describe("OPTION_VALUES", () => {
    it("has values for --sort option", () => {
      expect(OPTION_VALUES["--sort"]).toBeDefined();
      expect(OPTION_VALUES["--sort"].length).toBeGreaterThan(0);
    });

    it("has values for --order option", () => {
      expect(OPTION_VALUES["--order"]).toBeDefined();
      expect(OPTION_VALUES["--order"]).toContain("asc");
      expect(OPTION_VALUES["--order"]).toContain("desc");
    });

    it("has values for --input option", () => {
      expect(OPTION_VALUES["--input"]).toBeDefined();
      expect(OPTION_VALUES["--input"]).toContain("json");
      expect(OPTION_VALUES["--input"]).toContain("bibtex");
      expect(OPTION_VALUES["--input"]).toContain("auto");
    });

    it("has values for --style option", () => {
      expect(OPTION_VALUES["--style"]).toBeDefined();
      expect(OPTION_VALUES["--style"].length).toBeGreaterThan(0);
    });

    it("has values for --log-level option", () => {
      expect(OPTION_VALUES["--log-level"]).toBeDefined();
      expect(OPTION_VALUES["--log-level"]).toContain("silent");
      expect(OPTION_VALUES["--log-level"]).toContain("info");
      expect(OPTION_VALUES["--log-level"]).toContain("debug");
    });
  });

  describe("getCompletions", () => {
    it("returns subcommands when no arguments", () => {
      const env = createEnv({ line: "ref ", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should return all subcommands
      expect(completions.length).toEqual(extractSubcommands(program).length);
      expect(names).toContain("list");
      expect(names).toContain("completion");
    });

    it("returns filtered subcommands for partial match", () => {
      const env = createEnv({ line: "ref l", last: "l" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should only return commands starting with 'l'
      expect(names).toContain("list");
      expect(completions.every((c) => c.name.startsWith("l"))).toBe(true);
    });

    it("returns options when option prefix is typed after command", () => {
      const env = createEnv({ line: "ref list --", last: "--" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should include global options
      expect(names).toContain("--help");
      expect(names).toContain("--config");

      // Should include command-specific options
      expect(names.some((n) => n.startsWith("--"))).toBe(true);
    });

    it("returns the options and values of a subcommand", () => {
      const complete = (line: string, prev: string, last = "") =>
        getCompletions(createEnv({ line, prev, last }), program).map((c) => c.name);

      expect(complete("ref conflicts ", "conflicts")).toContain("merge");
      const options = complete("ref conflicts merge --", "merge", "--");
      expect(options).toEqual(
        expect.arrayContaining([
          "--dry-run",
          "--prefer",
          "--base",
          "--no-base",
          "--allow-removals",
          "--keep",
          "--output",
        ])
      );
      expect(complete("ref conflicts set-aside --", "set-aside", "--")).toContain("--force");
      expect(complete("ref conflicts merge --prefer ", "--prefer")).toEqual(["library", "copy"]);
      expect(complete("ref conflicts merge -o ", "-o")).toEqual(["text", "json"]);
      expect(complete("ref fulltext open --prefer ", "--prefer")).toEqual(["pdf", "markdown"]);
    });

    it("returns option values for --sort", () => {
      const env = createEnv({ line: "ref list --sort ", prev: "--sort", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should return sort field values
      expect(names).toEqual(expect.arrayContaining(OPTION_VALUES["--sort"] as string[]));
    });

    it("returns option values for --order", () => {
      const env = createEnv({ line: "ref list --order ", prev: "--order", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      expect(names).toContain("asc");
      expect(names).toContain("desc");
    });

    it("returns citation output formats for cite --output", () => {
      const env = createEnv({ line: "ref cite --output ", prev: "--output", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // cite command uses text|html|rtf
      expect(names).toContain("text");
      expect(names).toContain("html");
      expect(names).toContain("rtf");
      expect(names).not.toContain("bibtex");
    });

    it("returns export output formats for export --output", () => {
      const env = createEnv({ line: "ref export --output ", prev: "--output", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // export command uses json|yaml|bibtex
      expect(names).toContain("json");
      expect(names).toContain("yaml");
      expect(names).toContain("bibtex");
      expect(names).not.toContain("html");
    });

    it("returns list output formats for list --output", () => {
      const env = createEnv({ line: "ref list --output ", prev: "--output", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // list command uses pretty|json|bibtex|ids|uuid
      expect(names).toContain("pretty");
      expect(names).toContain("json");
      expect(names).toContain("ids");
      expect(names).toContain("uuid");
    });

    it("returns mutation output formats for add -o", () => {
      const env = createEnv({ line: "ref add -o ", prev: "-o", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // add command uses json|text
      expect(names).toContain("json");
      expect(names).toContain("text");
      expect(names).not.toContain("bibtex");
    });

    it("returns config output formats for config show --output", () => {
      const env = createEnv({ line: "ref config show --output ", prev: "--output", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // config show uses text|json
      expect(names).toContain("text");
      expect(names).toContain("json");
      expect(names).not.toContain("bibtex");
    });

    it("returns option values for --style", () => {
      const env = createEnv({ line: "ref cite --style ", prev: "--style", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      expect(names).toEqual(expect.arrayContaining(OPTION_VALUES["--style"] as string[]));
    });

    it("returns option values for --log-level", () => {
      const env = createEnv({ line: "ref list --log-level ", prev: "--log-level", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      expect(names).toContain("silent");
      expect(names).toContain("info");
      expect(names).toContain("debug");
    });

    it("returns nested subcommands for fulltext command", () => {
      const env = createEnv({ line: "ref fulltext ", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // fulltext has subcommands: attach, get, detach, open
      expect(names).toContain("attach");
      expect(names).toContain("get");
      expect(names).toContain("detach");
      expect(names).toContain("open");
    });

    it("does not offer the removed commands", () => {
      const names = getCompletions(createEnv({ line: "ref ", last: "" }), program).map(
        (completion) => completion.name
      );
      expect(names).toContain("list");
      expect(names).not.toContain("server");
      expect(names).not.toContain("mcp");
    });

    it("returns nested subcommands for completion command", () => {
      const env = createEnv({ line: "ref completion ", last: "" });
      const completions = getCompletions(env, program);

      // completion has no nested subcommands (uses argument instead)
      // So it returns main subcommands
      expect(completions.length).toBeGreaterThan(0);
    });

    it("returns nested subcommands for attach command", () => {
      const env = createEnv({ line: "ref attach ", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // attach has subcommands: open, add, list, get, detach, sync
      expect(names).toContain("open");
      expect(names).toContain("add");
      expect(names).toContain("list");
      expect(names).toContain("get");
      expect(names).toContain("detach");
      expect(names).toContain("sync");
    });

    it("returns role values for attach add --role", () => {
      const env = createEnv({ line: "ref attach add --role ", prev: "--role", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should return reserved roles
      expect(names).toContain("fulltext");
      expect(names).toContain("supplement");
      expect(names).toContain("notes");
      expect(names).toContain("draft");
    });

    it("returns role values for attach list --role", () => {
      const env = createEnv({ line: "ref attach list --role ", prev: "--role", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should return reserved roles
      expect(names).toContain("fulltext");
      expect(names).toContain("supplement");
    });

    it("returns role values for short -r option", () => {
      const env = createEnv({ line: "ref attach add -r ", prev: "-r", last: "" });
      const completions = getCompletions(env, program);
      const names = completions.map((c) => c.name);

      // Should return reserved roles for short option too
      expect(names).toContain("fulltext");
      expect(names).toContain("supplement");
    });
  });

  describe("needsIdCompletion", () => {
    it("returns false when no arguments", () => {
      const env = createEnv({ line: "ref ", prev: "", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(false);
    });

    it("returns true for cite command", () => {
      const env = createEnv({ line: "ref cite ", prev: "cite", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("cite");
    });

    it("returns true for remove command", () => {
      const env = createEnv({ line: "ref remove ", prev: "remove", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("remove");
    });

    it("returns true for update command", () => {
      const env = createEnv({ line: "ref update ", prev: "update", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("update");
    });

    it("returns false for list command", () => {
      const env = createEnv({ line: "ref list ", prev: "list", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(false);
    });

    it("returns true for fulltext get subcommand", () => {
      const env = createEnv({ line: "ref fulltext get ", prev: "get", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("fulltext");
      expect(result.subcommand).toBe("get");
    });

    it("returns true for fulltext attach subcommand", () => {
      const env = createEnv({ line: "ref fulltext attach ", prev: "attach", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("fulltext");
      expect(result.subcommand).toBe("attach");
    });

    it("returns true for fulltext detach subcommand", () => {
      const env = createEnv({ line: "ref fulltext detach ", prev: "detach", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("fulltext");
      expect(result.subcommand).toBe("detach");
    });

    it("returns true for fulltext open subcommand", () => {
      const env = createEnv({ line: "ref fulltext open ", prev: "open", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("fulltext");
      expect(result.subcommand).toBe("open");
    });

    it("returns false when completing option value", () => {
      const env = createEnv({ line: "ref cite --style ", prev: "--style", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(false);
    });

    it("returns true for attach open subcommand", () => {
      const env = createEnv({ line: "ref attach open ", prev: "open", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("attach");
      expect(result.subcommand).toBe("open");
    });

    it("returns true for attach add subcommand", () => {
      const env = createEnv({ line: "ref attach add ", prev: "add", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("attach");
      expect(result.subcommand).toBe("add");
    });

    it("returns true for attach list subcommand", () => {
      const env = createEnv({ line: "ref attach list ", prev: "list", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("attach");
      expect(result.subcommand).toBe("list");
    });

    it("returns true for attach get subcommand", () => {
      const env = createEnv({ line: "ref attach get ", prev: "get", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("attach");
      expect(result.subcommand).toBe("get");
    });

    it("returns true for attach detach subcommand", () => {
      const env = createEnv({ line: "ref attach detach ", prev: "detach", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("attach");
      expect(result.subcommand).toBe("detach");
    });

    it("returns true for attach sync subcommand", () => {
      const env = createEnv({ line: "ref attach sync ", prev: "sync", last: "" });
      const result = needsIdCompletion(env);

      expect(result.needs).toBe(true);
      expect(result.command).toBe("attach");
      expect(result.subcommand).toBe("sync");
    });
  });

  /**
   * tabtab's own prompt (inquirer) never ends at the end of input, and loops in the Bun binary
   * (#158): `completion install` asks with readAnswer, then calls tabtab's installer.
   */
  describe("installCompletion", () => {
    const isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const originalShell = process.env.SHELL;
    let stderr: string;

    function useTerminal(value: boolean): void {
      Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
    }

    async function install(typed: (string | undefined)[]) {
      answers.queue = [...typed];
      await installCompletion();
      const installer = await import("tabtab/lib/installer.js");
      return vi.mocked(installer.install);
    }

    beforeEach(() => {
      vi.clearAllMocks();
      answers.queue = [];
      answers.prompts = [];
      stderr = "";
      process.exitCode = undefined;
      process.env.SHELL = "/bin/bash";
      useTerminal(true);
      vi.spyOn(process.stderr, "write").mockImplementation((text) => {
        stderr += String(text);
        return true;
      });
    });

    afterEach(() => {
      if (isTTY) Object.defineProperty(process.stdin, "isTTY", isTTY);
      else Reflect.deleteProperty(process.stdin, "isTTY");
      if (originalShell === undefined) Reflect.deleteProperty(process.env, "SHELL");
      else process.env.SHELL = originalShell;
      process.exitCode = undefined;
      vi.restoreAllMocks();
    });

    it("fails without asking when stdin is not a terminal", async () => {
      useTerminal(false);
      const installer = await install([]);
      expect(answers.prompts).toEqual([]);
      expect(installer).not.toHaveBeenCalled();
      expect(stderr).toContain("needs a terminal");
      expect(process.exitCode).toBe(1);
    });

    it("does not use tabtab's own prompt", async () => {
      const tabtab = await import("tabtab");
      await install(["", ""]);
      expect(tabtab.install).not.toHaveBeenCalled();
    });

    it("installs for the shell of $SHELL with the default answers", async () => {
      process.env.SHELL = "/usr/bin/zsh";
      const installer = await install(["", ""]);
      expect(stderr).toContain("2) zsh (default)");
      expect(installer).toHaveBeenCalledWith({
        name: "ref",
        completer: "ref",
        location: "~/.zshrc",
      });
      expect(process.exitCode).toBeUndefined();
    });

    it("installs for the shell chosen by number or name", async () => {
      expect(await install(["3", "y"])).toHaveBeenCalledWith(
        expect.objectContaining({ location: "~/.config/fish/config.fish" })
      );
      vi.clearAllMocks();
      expect(await install(["zsh", "yes"])).toHaveBeenCalledWith(
        expect.objectContaining({ location: "~/.zshrc" })
      );
    });

    it("runs tabtab's installer with $SHELL naming the chosen shell, then restores it (#178)", async () => {
      const installer = vi.mocked((await import("tabtab/lib/installer.js")).install);
      let shellDuringInstall: string | undefined;
      installer.mockImplementationOnce(async () => {
        shellDuringInstall = process.env.SHELL;
      });
      await install(["fish", "y"]);
      expect(shellDuringInstall).toBe("fish");
      expect(process.env.SHELL).toBe("/bin/bash");
      expect(stderr).toContain("Installing completion for fish, while $SHELL is bash.");
    });

    it("restores $SHELL when tabtab's installer fails", async () => {
      const installer = vi.mocked((await import("tabtab/lib/installer.js")).install);
      installer.mockRejectedValueOnce(new Error("disk full"));
      await expect(install(["zsh", "y"])).rejects.toThrow("disk full");
      expect(process.env.SHELL).toBe("/bin/bash");
    });

    it("does not mention $SHELL when it is not set", async () => {
      Reflect.deleteProperty(process.env, "SHELL");
      const installer = vi.mocked((await import("tabtab/lib/installer.js")).install);
      let shellDuringInstall: string | undefined;
      installer.mockImplementationOnce(async () => {
        shellDuringInstall = process.env.SHELL;
      });
      await install(["zsh", "y"]);
      expect(shellDuringInstall).toBe("zsh");
      expect(process.env.SHELL).toBeUndefined();
      expect(stderr).not.toContain("while $SHELL");
    });

    it("asks again after an answer it does not know", async () => {
      const installer = await install(["7", "1", "maybe", "y"]);
      expect(answers.prompts).toHaveLength(4);
      expect(installer).toHaveBeenCalledWith(expect.objectContaining({ location: "~/.bashrc" }));
    });

    it("installs to another file when the location is refused", async () => {
      const file = path.resolve(os.tmpdir(), "my-rc");
      const installer = await install(["1", "n", "relative/rc", file]);
      expect(stderr).toContain("absolute");
      expect(installer).toHaveBeenCalledWith(expect.objectContaining({ location: file }));
    });

    it.each([
      ["Ctrl+D at the shell", [undefined]],
      ["Ctrl+D at the location", ["1", undefined]],
      ["Ctrl+D at the other file", ["1", "n", undefined]],
      ["an empty other file", ["1", "n", ""]],
    ])("is cancelled by %s, with the exit code of a cancel", async (_, typed) => {
      const installer = await install(typed);
      expect(installer).not.toHaveBeenCalled();
      expect(stderr).toContain("Cancelled.");
      expect(process.exitCode).toBe(2);
    });

    it("names the command as it was typed when there is no terminal", async () => {
      useTerminal(false);
      await installCompletion("completion");
      expect(stderr).toContain("Error: ref completion needs a terminal");
      stderr = "";
      await installCompletion();
      expect(stderr).toContain("Error: ref completion install needs a terminal");
    });
  });

  // uninstallCompletion: completion.install.test.ts, in a temporary home

  describe("getIdCompletions", () => {
    let tempDir: string;
    let libraryPath: string;

    beforeEach(async () => {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "completion-test-"));
      libraryPath = path.join(tempDir, "references.json");
    });

    afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("returns empty array for empty library", async () => {
      await fs.writeFile(libraryPath, "[]", "utf-8");
      const library = await Library.load(libraryPath);

      const completions = await getIdCompletions(library, "");

      expect(completions).toEqual([]);
    });

    it("returns all IDs when no prefix", async () => {
      const items = [
        { id: "smith2023", type: "article-journal", title: "RNA interference study" },
        { id: "jones2024", type: "article-journal", title: "CRISPR applications" },
      ];
      await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
      const library = await Library.load(libraryPath);

      const completions = await getIdCompletions(library, "");

      expect(completions).toHaveLength(2);
      expect(completions.map((c) => c.name)).toContain("smith2023");
      expect(completions.map((c) => c.name)).toContain("jones2024");
    });

    it("filters IDs by prefix (case-insensitive)", async () => {
      const items = [
        { id: "smith2023", type: "article-journal", title: "RNA study" },
        { id: "jones2024", type: "article-journal", title: "CRISPR" },
        { id: "Smith2024", type: "article-journal", title: "Another study" },
      ];
      await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
      const library = await Library.load(libraryPath);

      const completions = await getIdCompletions(library, "smi");

      expect(completions).toHaveLength(2);
      expect(completions.map((c) => c.name)).toContain("smith2023");
      expect(completions.map((c) => c.name)).toContain("Smith2024");
    });

    it("includes truncated title as description", async () => {
      const longTitle =
        "A very long title that exceeds the maximum length for completion descriptions and needs truncation";
      const items = [{ id: "test2023", type: "article-journal", title: longTitle }];
      await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
      const library = await Library.load(libraryPath);

      const completions = await getIdCompletions(library, "");

      expect(completions).toHaveLength(1);
      expect(completions[0]?.name).toBe("test2023");
      expect(completions[0]?.description).toContain("...");
      expect((completions[0]?.description ?? "").length).toBeLessThanOrEqual(40);
    });

    it("limits completions to MAX_ID_COMPLETIONS", async () => {
      // Create more items than MAX_ID_COMPLETIONS
      const itemCount = MAX_ID_COMPLETIONS + 50;
      const items = Array.from({ length: itemCount }, (_, i) => ({
        id: `ref${String(i).padStart(3, "0")}`,
        type: "article-journal",
        title: `Reference ${i}`,
      }));
      await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
      const library = await Library.load(libraryPath);

      const completions = await getIdCompletions(library, "");

      expect(completions).toHaveLength(MAX_ID_COMPLETIONS);
    });

    it("handles items without title gracefully", async () => {
      const items = [
        { id: "valid2023", type: "article-journal", title: "Valid" },
        { id: "notitle2024", type: "article-journal" }, // No title field
        { id: "another2024", type: "article-journal", title: "Another" },
      ];
      await fs.writeFile(libraryPath, JSON.stringify(items), "utf-8");
      const library = await Library.load(libraryPath);

      const completions = await getIdCompletions(library, "");

      expect(completions).toHaveLength(3);
      const noTitleItem = completions.find((c) => c.name === "notitle2024");
      expect(noTitleItem?.description).toBe("");
    });
  });

  describe("handleCompletion", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("returns early when not in completion mode", async () => {
      const tabtab = await import("tabtab");
      vi.mocked(tabtab.parseEnv).mockReturnValue({
        complete: false,
        words: 0,
        point: 0,
        line: "",
        partial: "",
        last: "",
        lastPartial: "",
        prev: "",
      });

      await handleCompletion(program);

      expect(tabtab.log).not.toHaveBeenCalled();
    });

    it("logs subcommands when in completion mode with no args", async () => {
      const tabtab = await import("tabtab");
      vi.mocked(tabtab.parseEnv).mockReturnValue({
        complete: true,
        words: 1,
        point: 4,
        line: "ref ",
        partial: "ref ",
        last: "",
        lastPartial: "",
        prev: "ref",
      });

      await handleCompletion(program);

      expect(tabtab.log).toHaveBeenCalled();
      const loggedItems = vi.mocked(tabtab.log).mock.calls[0]?.[0];
      expect(loggedItems).toBeDefined();
      const names = loggedItems?.map((item) => (typeof item === "string" ? item : item.name));
      expect(names).toContain("list");
      expect(names).toContain("completion");
    });
  });
});

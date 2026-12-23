/**
 * Tests for CLI helper functions
 */

import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../config/schema.js";
import { AmbiguousReferenceError } from "../core/ambiguous-reference-error.js";
import { TimeLimit } from "../features/attachments/file-steps.js";
import {
  ExitCode,
  PromptCancelledError,
  askChoice,
  askConfirmation,
  endIfFilesDoNotAnswer,
  exitCodeOf,
  getOutputFormat,
  isTTY,
  loadConfigWithOverrides,
  parseJsonInput,
  readChoice,
  readConfirmation,
  readJsonInput,
  readStdinBuffer,
  readStdinContent,
  readStdinInputs,
  readStream,
  resolveClipboardEnabled,
  writeOutputWithClipboard,
} from "./helpers.js";

describe("parseJsonInput with a byte order mark", () => {
  it("should ignore a BOM at the start, as add does", () => {
    expect(parseJsonInput('\uFEFF{"title":"New"}')).toEqual({ title: "New" });
  });

  it("should still find the input empty with only a BOM", () => {
    expect(() => parseJsonInput("\uFEFF")).toThrow("Empty input");
  });
});

describe("readJsonInput", () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(tmpdir(), `reference-manager-test-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
  });

  it("should read JSON from file", async () => {
    const testFile = join(testDir, "test.json");
    const testData = { type: "article", title: "Test" };
    writeFileSync(testFile, JSON.stringify(testData));

    const result = await readJsonInput(testFile);
    expect(result).toBe(JSON.stringify(testData));
  });

  it("should throw error if file does not exist", async () => {
    const nonExistentFile = join(testDir, "nonexistent.json");
    await expect(readJsonInput(nonExistentFile)).rejects.toThrow();
  });

  it("should read from stdin if no file specified (mock)", async () => {
    // Note: This test is a placeholder for stdin reading
    // In practice, stdin reading is tested via integration tests
    expect(true).toBe(true);
  });
});

describe("parseJsonInput", () => {
  it("should parse valid JSON object", () => {
    const input = '{"type":"article","title":"Test"}';
    const result = parseJsonInput(input);
    expect(result).toEqual({ type: "article", title: "Test" });
  });

  it("should parse valid JSON array", () => {
    const input = '[{"type":"article"},{"type":"book"}]';
    const result = parseJsonInput(input);
    expect(result).toEqual([{ type: "article" }, { type: "book" }]);
  });

  it("should throw error for invalid JSON", () => {
    const input = "{invalid json}";
    expect(() => parseJsonInput(input)).toThrow("Parse error");
  });

  it("should throw error for empty input", () => {
    const input = "";
    expect(() => parseJsonInput(input)).toThrow("Parse error");
  });
});

describe("loadConfigWithOverrides", () => {
  it("should load config with no overrides", async () => {
    const options = {};
    const config = await loadConfigWithOverrides(options);
    expect(config).toBeDefined();
    expect(config.library).toBeDefined();
  });

  it("should override library path", async () => {
    const options = { library: "/custom/path.json" };
    const config = await loadConfigWithOverrides(options);
    expect(config.library).toBe("/custom/path.json");
  });

  it("should override log level", async () => {
    const options = { logLevel: "debug" as const };
    const config = await loadConfigWithOverrides(options);
    expect(config.logLevel).toBe("debug");
  });

  it("should handle quiet flag", async () => {
    const options = { quiet: true };
    const config = await loadConfigWithOverrides(options);
    expect(config.logLevel).toBe("silent");
  });

  it("should handle verbose flag", async () => {
    const options = { verbose: true };
    const config = await loadConfigWithOverrides(options);
    expect(config.logLevel).toBe("debug");
  });

  it("should override backup settings", async () => {
    const options = { backup: false, backupDir: "/custom/backup" };
    const config = await loadConfigWithOverrides(options);
    expect(config.backup.enabled).toBe(false);
    expect(config.backup.directory).toBe("/custom/backup");
  });

  it("should mark backup settings as overridden only when a flag is given", async () => {
    // Commander sets `backup: true` when --no-backup is absent
    const none = await loadConfigWithOverrides({ backup: true });
    expect(none.backup.enabled).toBe(true);
    expect(none.backup.overriddenByCli).toBe(false);

    const disabled = await loadConfigWithOverrides({ backup: false });
    expect(disabled.backup.overriddenByCli).toBe(true);

    const directory = await loadConfigWithOverrides({ backup: true, backupDir: "/custom" });
    expect(directory.backup.enabled).toBe(true);
    expect(directory.backup.overriddenByCli).toBe(true);
  });

  it("should expand ~ in --backup-dir, which the shell leaves alone after =", async () => {
    const config = await loadConfigWithOverrides({ backupDir: "~/my-backups" });
    expect(config.backup.directory).toBe(join(homedir(), "my-backups"));
  });

  it("should override attachments directory", async () => {
    const options = { attachmentsDir: "/custom/attachments" };
    const config = await loadConfigWithOverrides(options);
    expect(config.attachments.directory).toBe("/custom/attachments");
  });

  it("should pass config path to loadConfig", async () => {
    const { rmSync } = await import("node:fs");

    const testDir = join(tmpdir(), `helpers-config-test-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    try {
      const configFile = join(testDir, "test-config.toml");
      writeFileSync(configFile, 'library = "/from-config-flag/library.json"\n');

      const options = { config: configFile };
      const config = await loadConfigWithOverrides(options);
      expect(config.library).toBe("/from-config-flag/library.json");
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });
});

describe("getOutputFormat", () => {
  it("should return 'pretty' when no options specified", () => {
    const options = {};
    const format = getOutputFormat(options);
    expect(format).toBe("pretty");
  });

  it("should return 'json' when --json specified", () => {
    const options = { json: true };
    const format = getOutputFormat(options);
    expect(format).toBe("json");
  });

  it("should return 'ids-only' when --ids-only specified", () => {
    const options = { idsOnly: true };
    const format = getOutputFormat(options);
    expect(format).toBe("ids-only");
  });

  it("should return 'uuid' when --uuid specified", () => {
    const options = { uuid: true };
    const format = getOutputFormat(options);
    expect(format).toBe("uuid");
  });

  it("should return 'bibtex' when --bibtex specified", () => {
    const options = { bibtex: true };
    const format = getOutputFormat(options);
    expect(format).toBe("bibtex");
  });

  it("should throw error when multiple formats specified", () => {
    const options = { json: true, bibtex: true };
    expect(() => getOutputFormat(options)).toThrow("Multiple output formats specified");
  });
});

describe("isTTY", () => {
  it("should return a boolean", () => {
    const result = isTTY();
    expect(typeof result).toBe("boolean");
  });

  it("should return false in test environment (non-TTY)", () => {
    const result = isTTY();
    expect(result).toBe(false);
  });
});

describe("readConfirmation", () => {
  it("should be a function", () => {
    expect(typeof readConfirmation).toBe("function");
  });

  // Note: Interactive prompt testing requires mocking stdin/stdout
  // Detailed tests would be added in integration tests
});

/**
 * REF_SKIP_TTY_CHECK=1 pretends to have a terminal. When stdin is then a file, such as /dev/null,
 * Node gives a stream without ref(): the prompts must still read it (#155).
 */
describe("prompts with REF_SKIP_TTY_CHECK and a stdin without ref()", () => {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
  const originalEnv = process.env;

  function useStdin(text: string): void {
    const stream = Readable.from([text]);
    expect("ref" in stream).toBe(false);
    Object.defineProperty(process, "stdin", { value: stream, configurable: true });
  }

  beforeEach(() => {
    process.env = { ...originalEnv, REF_SKIP_TTY_CHECK: "1" };
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    process.env = originalEnv;
    if (stdin) Object.defineProperty(process, "stdin", stdin);
    vi.restoreAllMocks();
  });

  it("readConfirmation should read the answer", async () => {
    useStdin("y\n");
    await expect(readConfirmation("Apply?")).resolves.toBe(true);
  });

  it("readChoice should read the choice", async () => {
    useStdin("2\n");
    const choices = [
      { label: "first", value: "a" },
      { label: "second", value: "b" },
    ];
    await expect(readChoice("Which?", choices, 0)).resolves.toBe("b");
  });

  /** A stdin that has ended (/dev/null, or Ctrl+D at an earlier prompt) gives no more answers */
  async function useEndedStdin(): Promise<void> {
    const stream = Readable.from([]);
    stream.resume();
    await once(stream, "end");
    Object.defineProperty(process, "stdin", { value: stream, configurable: true });
  }

  it("readConfirmation should answer no when stdin has ended", async () => {
    await useEndedStdin();
    await expect(readConfirmation("Apply?")).resolves.toBe(false);
  });

  it("readChoice should answer the default when stdin has ended", async () => {
    await useEndedStdin();
    const choices = [
      { label: "first", value: "a" },
      { label: "second", value: "b" },
    ];
    await expect(readChoice("Which?", choices, 1)).resolves.toBe("b");
  });

  it("askConfirmation and askChoice should read the answers", async () => {
    useStdin("n\n");
    await expect(askConfirmation("Apply?")).resolves.toBe(false);
    useStdin("\n");
    const choices = [
      { label: "first", value: "a" },
      { label: "second", value: "b" },
    ];
    await expect(askChoice("Which?", choices, 1)).resolves.toBe("b");
  });

  it("askConfirmation should end without an answer once its signal is aborted", async () => {
    useStdin("");
    const controller = new AbortController();
    const confirmed = askConfirmation("Apply?", controller.signal);
    controller.abort();
    await expect(confirmed).rejects.toBeInstanceOf(PromptCancelledError);
  });

  it("askConfirmation and askChoice should throw PromptCancelledError without an answer", async () => {
    await useEndedStdin();
    await expect(askConfirmation("Apply?")).rejects.toBeInstanceOf(PromptCancelledError);
    await expect(askChoice("Which?", [{ label: "first", value: "a" }])).rejects.toBeInstanceOf(
      PromptCancelledError
    );
  });
});

describe("askConfirmation and askChoice without a terminal", () => {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
  const originalEnv = process.env;

  beforeEach(() => {
    const { REF_SKIP_TTY_CHECK: _, ...env } = originalEnv;
    process.env = env;
  });

  afterEach(() => {
    process.env = originalEnv;
    if (stdin) Object.defineProperty(process, "stdin", stdin);
  });

  it("should answer yes and the default, as readConfirmation and readChoice", async () => {
    const stream = Readable.from([]);
    Object.defineProperty(process, "stdin", { value: stream, configurable: true });
    await expect(askConfirmation("Apply?")).resolves.toBe(true);
    await expect(askChoice("Which?", [{ label: "first", value: "a" }])).resolves.toBe("a");
  });
});

/**
 * The stdin readers use the events of the stream, not `for await`, which gives nothing in the Bun
 * binary when stdin is a file (#158). The binary itself is tested in stdin.e2e.test.ts.
 */
describe("readStream", () => {
  it("should read every chunk, as Buffer or string", async () => {
    const stream = Readable.from([Buffer.from("ab"), "cd", Buffer.from("é")], {
      objectMode: false,
    });
    await expect(readStream(stream)).resolves.toEqual(Buffer.from("abcdé"));
  });

  it("should not use the async iterator", async () => {
    const stream = Readable.from(["text"]);
    Object.defineProperty(stream, Symbol.asyncIterator, {
      value: () => {
        throw new Error("for await is not to be used");
      },
    });
    await expect(readStream(stream)).resolves.toEqual(Buffer.from("text"));
  });

  it("should give nothing for a stream that has ended", async () => {
    const stream = Readable.from([]);
    stream.resume();
    await once(stream, "end");
    await expect(readStream(stream)).resolves.toEqual(Buffer.alloc(0));
  });

  it("should end with what was read when the stream closes without end", async () => {
    const stream = new Readable({ read() {} });
    const reading = readStream(stream);
    stream.push("partial");
    await new Promise((resolve) => setImmediate(resolve));
    stream.destroy();
    await expect(reading).resolves.toEqual(Buffer.from("partial"));
  });

  it("should give nothing for a stream that was destroyed", async () => {
    const stream = new Readable({ read() {} });
    stream.destroy();
    await once(stream, "close");
    await expect(readStream(stream)).resolves.toEqual(Buffer.alloc(0));
  });

  it("should fail with the error of the stream", async () => {
    const stream = new Readable({ read() {} });
    const reading = readStream(stream);
    stream.destroy(new Error("broken"));
    await expect(reading).rejects.toThrow("broken");
  });
});

describe("stdin readers", () => {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin");

  function useStdin(chunks: string[]): void {
    const stream = Readable.from(chunks);
    Object.defineProperty(stream, Symbol.asyncIterator, {
      value: () => {
        throw new Error("for await is not to be used");
      },
    });
    Object.defineProperty(process, "stdin", { value: stream, configurable: true });
  }

  afterEach(() => {
    if (stdin) Object.defineProperty(process, "stdin", stdin);
  });

  it("readStdinContent should read and trim", async () => {
    useStdin(["  smith2020", "\n"]);
    await expect(readStdinContent()).resolves.toBe("smith2020");
  });

  it("readStdinBuffer should read the bytes", async () => {
    useStdin(["%PDF", "-1.4\n"]);
    await expect(readStdinBuffer()).resolves.toEqual(Buffer.from("%PDF-1.4\n"));
  });

  it("readJsonInput should read stdin without a file", async () => {
    useStdin(['{"title":', '"New"}']);
    await expect(readJsonInput()).resolves.toBe('{"title":"New"}');
  });
});

describe("readStdinInputs", () => {
  it("should be a function", () => {
    expect(typeof readStdinInputs).toBe("function");
  });

  // Note: stdin reading is tested via CLI integration tests
  // The function reads from process.stdin and splits by whitespace
  // See add.e2e.test.ts for actual stdin handling tests
});

describe("resolveClipboardEnabled", () => {
  const originalEnv = process.env;

  const makeConfig = (clipboardAutoCopy: boolean): Config =>
    ({
      cli: { tui: { clipboardAutoCopy } },
    }) as unknown as Config;

  afterEach(() => {
    process.env = originalEnv;
  });

  it("--clipboard flag overrides config and env", () => {
    process.env = { ...originalEnv, REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY: "0" };
    const config = makeConfig(false);
    expect(resolveClipboardEnabled({ clipboard: true }, config, false)).toBe(true);
  });

  it("--no-clipboard flag disables clipboard", () => {
    process.env = { ...originalEnv, REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY: "1" };
    const config = makeConfig(true);
    expect(resolveClipboardEnabled({ clipboard: false }, config, true)).toBe(false);
  });

  it("env var applies when no CLI flag given", () => {
    process.env = { ...originalEnv, REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY: "1" };
    const config = makeConfig(false);
    expect(resolveClipboardEnabled({}, config, false)).toBe(true);
  });

  it("env var '0' disables clipboard", () => {
    process.env = { ...originalEnv, REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY: "0" };
    const config = makeConfig(true);
    expect(resolveClipboardEnabled({}, config, true)).toBe(false);
  });

  it("config clipboardAutoCopy applies only in TUI mode when no CLI flag/env", () => {
    process.env = { ...originalEnv };
    process.env.REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY = undefined;
    const config = makeConfig(true);
    expect(resolveClipboardEnabled({}, config, true)).toBe(true);
    expect(resolveClipboardEnabled({}, config, false)).toBe(false);
  });

  it("returns false by default when nothing is set", () => {
    process.env = { ...originalEnv };
    process.env.REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY = undefined;
    const config = makeConfig(false);
    expect(resolveClipboardEnabled({}, config, false)).toBe(false);
    expect(resolveClipboardEnabled({}, config, true)).toBe(false);
  });
});

vi.mock("../utils/clipboard.js", () => ({
  copyToClipboard: vi.fn(),
}));

describe("writeOutputWithClipboard", () => {
  let stdoutWrite: ReturnType<typeof vi.spyOn>;
  let stderrWrite: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stdoutWrite = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    stdoutWrite.mockRestore();
    stderrWrite.mockRestore();
    vi.clearAllMocks();
  });

  it("writes output to stdout and clipboard when enabled", async () => {
    const { copyToClipboard } = await import("../utils/clipboard.js");
    vi.mocked(copyToClipboard).mockResolvedValue({ success: true });

    await writeOutputWithClipboard("test output", true, false);

    expect(stdoutWrite).toHaveBeenCalledWith("test output\n");
    expect(copyToClipboard).toHaveBeenCalledWith("test output");
    expect(stderrWrite).toHaveBeenCalledWith("Copied to clipboard\n");
  });

  it("shows warning on clipboard failure, stdout still works", async () => {
    const { copyToClipboard } = await import("../utils/clipboard.js");
    vi.mocked(copyToClipboard).mockResolvedValue({ success: false, error: "not found" });

    await writeOutputWithClipboard("test output", true, false);

    expect(stdoutWrite).toHaveBeenCalledWith("test output\n");
    expect(stderrWrite).toHaveBeenCalledWith("Warning: Failed to copy to clipboard: not found\n");
  });

  it("suppresses clipboard notification when quiet", async () => {
    const { copyToClipboard } = await import("../utils/clipboard.js");
    vi.mocked(copyToClipboard).mockResolvedValue({ success: true });

    await writeOutputWithClipboard("test output", true, true);

    expect(stdoutWrite).toHaveBeenCalledWith("test output\n");
    expect(copyToClipboard).toHaveBeenCalledWith("test output");
    expect(stderrWrite).not.toHaveBeenCalled();
  });

  it("does not invoke clipboard when disabled", async () => {
    const { copyToClipboard } = await import("../utils/clipboard.js");

    await writeOutputWithClipboard("test output", false, false);

    expect(stdoutWrite).toHaveBeenCalledWith("test output\n");
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(stderrWrite).not.toHaveBeenCalled();
  });
});

describe("endIfFilesDoNotAnswer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it("should end the process while a file operation that did not answer still runs", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    let answer: () => void = () => {};
    const limit = new TimeLimit("/folder", 10);
    await limit
      .run(
        () =>
          new Promise<void>((resolve) => {
            answer = resolve;
          })
      )
      .catch(() => undefined);
    process.exitCode = 1;

    endIfFilesDoNotAnswer();
    expect(exit).toHaveBeenCalledWith(1);

    answer();
    await new Promise((resolve) => setImmediate(resolve));
    exit.mockClear();
    endIfFilesDoNotAnswer();
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("exitCodeOf", () => {
  it("gives 1 for an identifier that several references have: the user can correct it", () => {
    const error = new AmbiguousReferenceError("a", "id", [{ id: "a" }, { id: "a" }]);
    expect(exitCodeOf(error)).toBe(ExitCode.ERROR);
  });

  it("gives 4 for any other error", () => {
    expect(exitCodeOf(new Error("disk full"))).toBe(ExitCode.INTERNAL_ERROR);
    expect(exitCodeOf("text")).toBe(ExitCode.INTERNAL_ERROR);
  });
});

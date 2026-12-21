/**
 * Resolving two references with the same id through the real selection screen, without a server
 * and through one (#134).
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import { createServer } from "../../server/index.js";
import { ServerClient } from "../server-client.js";
import { handleRemoveAction } from "./remove.js";

const mocks = vi.hoisted(() => {
  process.env.CI = "false";
  return { context: undefined as unknown, config: undefined as unknown };
});
vi.mock("../execution-context.js", () => ({ createExecutionContext: async () => mocks.context }));
vi.mock("../helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../helpers.js")>()),
  isTTY: () => true,
  loadConfigWithOverrides: async () => mocks.config,
}));

describe.each(["local", "server"] as const)("remove with the selection screen (%s)", (mode) => {
  let tempDir: string;
  let libraryPath: string;
  let attachmentsDirectory: string;
  let stderr: string;
  let terminal: FakeTerminal;

  /** What every start of the command does: the file is read again. */
  const run = async (identifier: string | undefined) => {
    const library = await Library.load(libraryPath);
    const config = {
      library: libraryPath,
      attachments: { directory: attachmentsDirectory },
      backup: { directory: path.join(tempDir, "backups") },
      cli: { tui: { limit: 20, debounceMs: 0 } },
    } as Config;
    if (mode === "server") {
      const app = createServer(library, config);
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => app.request(url, init));
    }
    mocks.config = config;
    mocks.context = {
      mode,
      library:
        mode === "server" ? new ServerClient("http://localhost") : new OperationsLibrary(library),
    };
    stderr = "";
    await handleRemoveAction(identifier, { force: true }, {});
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-remove-picker-"));
    libraryPath = path.join(tempDir, "library.json");
    attachmentsDirectory = path.join(tempDir, "attachments");
    // Without uuids, as other programs write them: every start makes up new ones
    const items = ["Alpha", "Beta"].map((title) => ({
      id: "a",
      type: "book",
      title,
      custom: {
        attachments: { directory: title, files: [{ filename: "fulltext.pdf", role: "fulltext" }] },
      },
    }));
    for (const { title } of items) {
      await fs.mkdir(path.join(attachmentsDirectory, title), { recursive: true });
      await fs.writeFile(path.join(attachmentsDirectory, title, "fulltext.pdf"), title);
    }
    await fs.writeFile(libraryPath, JSON.stringify(items));
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      stderr += text;
      return true;
    });
    terminal = new FakeTerminal();
  });

  afterEach(async () => {
    terminal.restore();
    process.exitCode = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it.each([
    ["Alpha", "Beta"],
    ["Beta", "Alpha"],
  ])("removes %s with its files and leaves %s", async (selected, other) => {
    await run("a");
    expect(stderr).toContain("Nothing was removed");
    expect(stderr).toContain("run `ref remove` without an identifier");
    // A made-up uuid would not be found by the next command
    expect(stderr).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

    const removal = run(undefined);
    await terminal.toggle(selected);
    terminal.press("enter");
    await removal;

    expect(stderr).toContain(`Removed: [a] ${selected}`);
    const left: CslItem[] = JSON.parse(await fs.readFile(libraryPath, "utf-8"));
    expect(left.map((item) => item.title)).toEqual([other]);
    expect(await fs.readdir(attachmentsDirectory)).toEqual([other]);
    expect(await fs.readdir(path.join(attachmentsDirectory, other))).toEqual(["fulltext.pdf"]);
  });
});

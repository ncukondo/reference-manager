/**
 * The selection screen of each command chooses one of two references with the same id: it names the
 * chosen one by its uuid, as `ref search -t` does (#156). The library file has no uuids for them, so
 * the uuids are made up when it is read, and still choose within the command.
 */
import { readFileSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import type * as editSession from "../../features/edit/edit-session.js";
import { openEditor } from "../../features/edit/edit-session.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";

const mocks = vi.hoisted(() => {
  process.env.CI = "false";
  return { context: undefined as unknown, config: undefined as unknown, output: "" };
});
vi.mock("../execution-context.js", () => ({ createExecutionContext: async () => mocks.context }));
vi.mock("../helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../helpers.js")>()),
  isTTY: () => true,
  loadConfigWithOverrides: async () => mocks.config,
  resolveClipboardEnabled: () => false,
  // The screen has taken process.stdout
  writeOutputWithClipboard: async (output: string) => {
    mocks.output += output;
  },
}));
vi.mock("../../features/edit/edit-session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof editSession>()),
  openEditor: vi.fn(),
}));
vi.mock("../../features/check/checker.js", () => ({
  checkReference: vi.fn(async (item: CslItem) => ({
    id: item.id,
    uuid: item.custom?.uuid ?? "",
    status: "ok",
    findings: [],
    checkedAt: "2026-01-01T00:00:00.000Z",
    checkedSources: ["crossref"],
  })),
}));

const reference = (title: string): CslItem => ({
  id: "same",
  type: "book",
  title,
  URL: `https://example.com/${title.toLowerCase()}`,
  DOI: `10.1234/${title.toLowerCase()}`,
});

describe("selection screens with two references of one id", () => {
  let tempDir: string;
  let libraryPath: string;
  let stderr: string;
  let terminal: FakeTerminal;

  /** Start a command, choose "Second" on its screen, and wait for the command. */
  const runChoosingSecond = async (command: () => Promise<void>) => {
    const library = await Library.load(libraryPath);
    mocks.config = {
      library: libraryPath,
      attachments: { directory: path.join(tempDir, "attachments") },
      backup: { directory: path.join(tempDir, "backups") },
      cli: { tui: { limit: 20, debounceMs: 0 }, edit: { defaultFormat: "yaml" } },
      citation: { defaultStyle: "apa", cslDirectory: [], defaultKeyFormat: "pandoc" },
      fulltext: {},
      pubmed: {},
      logLevel: "info",
    } as unknown as Config;
    mocks.context = { library: new OperationsLibrary(library) };
    const running = command();
    await terminal.toggle("Second");
    terminal.press("enter");
    await running;
  };
  const inFile = (): CslItem[] => JSON.parse(readFileSync(libraryPath, "utf-8"));
  const second = () => inFile().find((item) => item.title === "Second");
  const first = () => inFile().find((item) => item.title === "First");

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pickers-duplicate-ids-"));
    libraryPath = path.join(tempDir, "library.json");
    writeFileSync(libraryPath, JSON.stringify([reference("First"), reference("Second")]));
    mocks.output = "";
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      stderr += text;
      return true;
    });
    terminal = new FakeTerminal();
  });

  afterEach(async () => {
    terminal.restore();
    process.exitCode = undefined;
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const expectNoAmbiguity = () => {
    expect(stderr).not.toContain("2 references have the id");
    expect(process.exitCode ?? 0).toBe(0);
  };

  it("show", async () => {
    const { handleShowAction } = await import("./show.js");
    await runChoosingSecond(() => handleShowAction(undefined, { output: "json" }, {}));
    expect(JSON.parse(mocks.output).title).toBe("Second");
    expectNoAmbiguity();
  });

  it("update", async () => {
    const { handleUpdateAction } = await import("./update.js");
    await runChoosingSecond(() =>
      handleUpdateAction(undefined, undefined, { set: ["note=chosen"] }, {})
    );
    expect(second()?.note).toBe("chosen");
    expect(first()?.note).toBeUndefined();
    expectNoAmbiguity();
  });

  it("edit", async () => {
    vi.mocked(openEditor).mockImplementation((_editor, file) => {
      writeFileSync(file, readFileSync(file, "utf-8").replace("title: Second", "title: Edited"));
      return 0;
    });
    const { handleEditAction } = await import("./edit.js");
    await runChoosingSecond(() => handleEditAction([], { editor: "editor" }, {}));
    expect(inFile().map((item) => item.title)).toEqual(["First", "Edited"]);
    expectNoAmbiguity();
  });

  it("url", async () => {
    const { handleUrlAction } = await import("./url.js");
    await runChoosingSecond(() => handleUrlAction(undefined, {}, {}));
    expect(mocks.output).toContain("https://example.com/second");
    expect(mocks.output).not.toContain("first");
    expectNoAmbiguity();
  });

  it("cite", async () => {
    const { handleCiteAction } = await import("./cite.js");
    await runChoosingSecond(() => handleCiteAction([], { style: "apa" }, {}));
    expect(mocks.output).toContain("Second");
    expect(mocks.output).not.toContain("First");
    expectNoAmbiguity();
  });

  it("attach add", async () => {
    const file = path.join(tempDir, "notes.txt");
    writeFileSync(file, "notes");
    const { handleAttachAddAction } = await import("./attach.js");
    await runChoosingSecond(() => handleAttachAddAction(undefined, file, { role: "notes" }, {}));
    expect(second()?.custom?.attachments?.files).toHaveLength(1);
    expect(first()?.custom?.attachments).toBeUndefined();
    expectNoAmbiguity();
  });

  it("fulltext attach", async () => {
    const file = path.join(tempDir, "paper.md");
    writeFileSync(file, "# Paper");
    const { handleFulltextAttachAction } = await import("./fulltext.js");
    await runChoosingSecond(() => handleFulltextAttachAction(undefined, file, {}, {}));
    expect(second()?.custom?.attachments?.files).toHaveLength(1);
    expect(first()?.custom?.attachments).toBeUndefined();
    expectNoAmbiguity();
  });

  it("check", async () => {
    const { handleCheckAction } = await import("./check.js");
    await runChoosingSecond(() => handleCheckAction([], { metadata: false }, {}));
    expect(second()?.custom?.check?.status).toBe("ok");
    expect(first()?.custom?.check).toBeUndefined();
    // The id is still listed as one that commands refuse
    expect(stderr).toContain("[OK] same");
    expect(stderr).not.toContain("Error:");
  });
});

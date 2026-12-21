/**
 * Removing a reference with attachments, without a server and through one (#134).
 * Real files, the real routes, and no network.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import type { AttachmentLocations } from "../../features/attachments/cleanup.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import { createServer } from "../../server/index.js";
import * as fileUtils from "../../utils/file.js";
import type { ExecutionContext } from "../execution-context.js";
import { ServerClient } from "../server-client.js";
import { executeRemove, formatRemoveOutput, handleRemoveAction } from "./remove.js";

const mocks = vi.hoisted(() => ({
  context: undefined as unknown,
  config: undefined as unknown,
  isTTY: true,
  questions: [] as string[],
  select: undefined as unknown as (items: unknown[]) => unknown,
}));
vi.mock("../execution-context.js", () => ({ createExecutionContext: async () => mocks.context }));
vi.mock("../helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../helpers.js")>()),
  isTTY: () => mocks.isTTY,
  loadConfigWithOverrides: async () => mocks.config,
  readConfirmation: async (question: string) => mocks.questions.push(question) > 0,
}));
vi.mock("../../features/interactive/alternate-screen.js", () => ({
  withAlternateScreen: (run: () => unknown) => run(),
}));
vi.mock("../../features/interactive/reference-select.js", () => ({
  selectReferenceItemsOrExit: async (items: unknown[]) => [mocks.select(items)],
}));

describe.each(["local", "server"] as const)("remove with attachments (%s)", (mode) => {
  let tempDir: string;
  let libraryPath: string;
  let attachmentsDirectory: string;
  let locations: AttachmentLocations;
  let folder: string;
  let library: Library;
  let context: ExecutionContext;

  const createConfig = (directory: string) =>
    ({
      library: libraryPath,
      attachments: { directory },
      backup: { directory: path.join(tempDir, "backups") },
      cli: { tui: {} },
    }) as Config;

  /** With a backup directory that is a file, every backup fails. */
  const connect = async (backupDirectory?: string) => {
    library = await Library.load(
      libraryPath,
      backupDirectory
        ? { backup: { directory: backupDirectory, maxGenerations: 5, maxAgeDays: 5 } }
        : {}
    );
    if (mode === "local") {
      context = { mode, library: new OperationsLibrary(library) };
      return;
    }
    // The server may have been started with another attachments directory
    const config = createConfig(path.join(tempDir, "other"));
    const app = createServer(library, config);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => app.request(url, init));
    context = { mode, library: new ServerClient("http://localhost") };
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-remove-attachments-"));
    libraryPath = path.join(tempDir, "library.json");
    attachmentsDirectory = path.join(tempDir, "attachments");
    locations = {
      attachmentsDirectory,
      libraryPath,
      backupDirectory: path.join(tempDir, "backups"),
    };
    folder = path.join(attachmentsDirectory, "a-aaaaaaaa");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "fulltext.pdf"), "pdf");
    await fs.writeFile(path.join(folder, "supplement-data.csv"), "csv");
    const attachments = {
      directory: "a-aaaaaaaa",
      files: [
        { filename: "fulltext.pdf", role: "fulltext" },
        { filename: "supplement-data.csv", role: "supplement" },
      ],
    };
    await fs.writeFile(
      libraryPath,
      JSON.stringify([
        { id: "a", type: "book", title: "A", custom: { attachments } },
        { id: "b", type: "book", title: "B" },
      ])
    );
    await connect();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const filesOnDisk = async () => (await fs.readdir(folder)).sort();
  const idsInFile = async () =>
    JSON.parse(await fs.readFile(libraryPath, "utf-8")).map((item: CslItem) => item.id);
  const reported = () => folder.replace(/\\/g, "/");

  it("deletes files of every role and lists them (--force)", async () => {
    const result = await executeRemove(
      { identifier: "a", locations, deleteAttachments: true },
      context
    );

    expect(formatRemoveOutput(result, "a")).toBe(
      `Removed: [a] A\nDeleted attachments in ${reported()}:\n  fulltext.pdf\n  supplement-data.csv`
    );
    expect(await fs.readdir(attachmentsDirectory)).toEqual([]);
    expect(await idsInFile()).toEqual(["b"]);
  });

  it("keeps the files and tells where they are (without --force)", async () => {
    const result = await executeRemove({ identifier: "a", locations }, context);

    expect(formatRemoveOutput(result, "a")).toBe(
      `Removed: [a] A\nFiles left in ${reported()}:\n  fulltext.pdf\n  supplement-data.csv`
    );
    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    expect(await idsInFile()).toEqual(["b"]);
  });

  it("deletes nothing when saving the removal fails", async () => {
    vi.spyOn(library, "save").mockRejectedValue(new Error("disk full"));
    vi.spyOn(console, "error").mockImplementation(() => {}); // Hono logs the error

    await expect(
      executeRemove({ identifier: "a", locations, deleteAttachments: true }, context)
    ).rejects.toThrow();

    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    expect(await idsInFile()).toEqual(["a", "b"]);
  });

  it("deletes nothing when another reference uses the folder", async () => {
    const attachments = { directory: "a-aaaaaaaa", files: [] };
    await library.update("b", { custom: { attachments } } as Partial<CslItem>);

    const result = await executeRemove(
      { identifier: "a", locations, deleteAttachments: true },
      context
    );

    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    expect(formatRemoveOutput(result, "a")).toContain(
      "  fulltext.pdf (the folder is also used by [b])"
    );
  });

  describe("when the backup fails", () => {
    let stderr: string[];

    beforeEach(async () => {
      stderr = [];
      vi.spyOn(process.stderr, "write").mockImplementation((text) => {
        stderr.push(String(text));
        return true;
      });
      const blocked = path.join(tempDir, "blocked");
      await fs.writeFile(blocked, "");
      await connect(blocked);
    });

    it("saves, warns, and then deletes the files", async () => {
      const write = fileUtils.writeFileAtomic;
      const seen: string[][] = [];
      vi.spyOn(fileUtils, "writeFileAtomic").mockImplementation(async (...args) => {
        await write(...args);
        seen.push(await filesOnDisk());
      });

      const result = await executeRemove(
        { identifier: "a", locations, deleteAttachments: true },
        context
      );

      expect(seen).toEqual([["fulltext.pdf", "supplement-data.csv"]]);
      expect(result.attachments?.deleted).toEqual(["fulltext.pdf", "supplement-data.csv"]);
      expect(await fs.readdir(attachmentsDirectory)).toEqual([]);
      expect(await idsInFile()).toEqual(["b"]);
      expect(stderr.join("")).toContain(`Warning: Failed to back up ${libraryPath}`);
    });

    it("deletes nothing when the save fails too", async () => {
      vi.spyOn(fileUtils, "writeFileAtomic").mockRejectedValue(new Error("EACCES: no write"));
      vi.spyOn(console, "error").mockImplementation(() => {}); // Hono logs the error

      await expect(
        executeRemove({ identifier: "a", locations, deleteAttachments: true }, context)
      ).rejects.toThrow();

      expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
      expect(await idsInFile()).toEqual(["a", "b"]);
      expect(stderr.join("")).toContain("Warning: Failed to back up");
    });
  });

  describe("command", () => {
    const ALPHA = "11111111-1111-4111-8111-111111111111";
    const BETA = "22222222-2222-4222-8222-222222222222";
    let stdout: string;
    let stderr: string;

    /** Two references with the id "a", each with its own full text. */
    const setUpTwins = async (betaUuid = BETA) => {
      const items = [
        { title: "Alpha", uuid: ALPHA, directory: "alpha-1" },
        { title: "Beta", uuid: betaUuid, directory: "beta-1" },
      ].map(({ title, uuid, directory }) => ({
        id: "a",
        type: "book",
        title,
        custom: {
          uuid,
          attachments: { directory, files: [{ filename: "fulltext.pdf", role: "fulltext" }] },
        },
      }));
      for (const { custom } of items) {
        const own = path.join(attachmentsDirectory, custom.attachments.directory);
        await fs.mkdir(own);
        await fs.writeFile(path.join(own, "fulltext.pdf"), "pdf");
      }
      await fs.writeFile(libraryPath, JSON.stringify(items));
      await connect();
    };
    const titlesInFile = async () =>
      JSON.parse(await fs.readFile(libraryPath, "utf-8")).map((item: CslItem) => item.title);
    const folders = async () => (await fs.readdir(attachmentsDirectory)).sort();

    const run = async (identifier: string | undefined, options = {}) => {
      mocks.context = context;
      mocks.config = createConfig(attachmentsDirectory);
      await handleRemoveAction(identifier, options, {});
    };

    beforeEach(() => {
      stdout = "";
      stderr = "";
      mocks.isTTY = true;
      mocks.questions = [];
      vi.spyOn(process.stdout, "write").mockImplementation((text) => {
        stdout += text;
        return true;
      });
      vi.spyOn(process.stderr, "write").mockImplementation((text) => {
        stderr += text;
        return true;
      });
    });

    afterEach(() => {
      process.exitCode = undefined;
    });

    it.each([
      ["Alpha", "Beta", ["a-aaaaaaaa", "beta-1"]],
      ["Beta", "Alpha", ["a-aaaaaaaa", "alpha-1"]],
    ])("removes the selected one of two with the same id: %s", async (selected, other, left) => {
      await setUpTwins();
      mocks.select = (items) => (items as CslItem[]).find((item) => item.title === selected);

      await run(undefined, { force: true });

      expect(stderr).toContain(`Removed: [a] ${selected}`);
      expect(await titlesInFile()).toEqual([other]);
      expect(await folders()).toEqual(left);
    });

    it.each([
      ["a typed id that occurs twice", "a", BETA],
      ["a selected one whose uuid occurs twice", undefined, ALPHA],
    ])("removes nothing for %s", async (_name, identifier, betaUuid) => {
      await setUpTwins(betaUuid);
      mocks.select = (items) => items[0];

      await run(identifier, { force: true, output: "json" });

      expect(JSON.parse(stdout)).toMatchObject({
        success: false,
        error: expect.stringContaining("Nothing was removed"),
      });
      expect(process.exitCode).toBe(1);
      expect(await titlesInFile()).toEqual(["Alpha", "Beta"]);
      expect(await folders()).toEqual(["a-aaaaaaaa", "alpha-1", "beta-1"]);
    });

    it.each([
      ["asking in a terminal", true],
      ["suggesting --force elsewhere", false],
    ])("refuses an id that occurs twice before %s", async (_name, terminal) => {
      await setUpTwins();
      mocks.isTTY = terminal;

      await run("a");

      expect(stderr).toMatch(/^Error: 2 references have the id "a"/);
      expect(mocks.questions).toEqual([]);
      expect(stderr).not.toContain("--force");
      expect(process.exitCode).toBe(1);
    });

    it.runIf(mode === "server")("explains a refusal that only the server saw", async () => {
      await setUpTwins();
      // The second reference was added after the CLI had read the list
      const [alpha] = await context.library.getAll();
      vi.spyOn(context.library, "getAll").mockResolvedValue([alpha as CslItem]);

      await run("a", { force: true });

      expect(stderr).toMatch(/^Error: 2 references have the id "a".*Nothing was removed/);
      expect(process.exitCode).toBe(1);
      expect(await titlesInFile()).toEqual(["Alpha", "Beta"]);
    });

    it("tells when the attachments cannot be reached, also in JSON", async () => {
      await fs.rename(attachmentsDirectory, path.join(tempDir, "unplugged"));

      await run("a", { force: true, output: "json" });

      const reason = "the attachments directory cannot be reached";
      expect(JSON.parse(stdout)).toMatchObject({
        success: true,
        attachments: {
          directory: reported(),
          deleted: [],
          kept: [],
          unverified: [
            { filename: "fulltext.pdf", reason },
            { filename: "supplement-data.csv", reason },
          ],
        },
      });
    });

    it("explains the refusal outside a terminal", async () => {
      mocks.isTTY = false;

      await run("a");

      expect(stderr).toContain("[a] was not removed");
      expect(stderr).toContain("fulltext.pdf, supplement-data.csv");
      expect(stderr).not.toContain("kept");
      expect(process.exitCode).toBe(1);
      expect(await idsInFile()).toEqual(["a", "b"]);
    });
  });
});

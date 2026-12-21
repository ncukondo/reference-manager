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
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import { createServer } from "../../server/index.js";
import * as fileUtils from "../../utils/file.js";
import type { ExecutionContext } from "../execution-context.js";
import { ServerClient } from "../server-client.js";
import { executeRemove, formatRemoveOutput } from "./remove.js";

describe.each(["local", "server"] as const)("remove with attachments (%s)", (mode) => {
  let tempDir: string;
  let libraryPath: string;
  let attachmentsDirectory: string;
  let folder: string;
  let library: Library;
  let context: ExecutionContext;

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
    const config = { attachments: { directory: path.join(tempDir, "other") } } as Config;
    const app = createServer(library, config);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => app.request(url, init));
    context = { mode, library: new ServerClient("http://localhost") };
  };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-remove-attachments-"));
    libraryPath = path.join(tempDir, "library.json");
    attachmentsDirectory = path.join(tempDir, "attachments");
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
      { identifier: "a", attachmentsDirectory, deleteAttachments: true },
      context
    );

    expect(formatRemoveOutput(result, "a")).toBe(
      `Removed: [a] A\nDeleted attachments in ${reported()}:\n  fulltext.pdf\n  supplement-data.csv`
    );
    expect(await fs.readdir(attachmentsDirectory)).toEqual([]);
    expect(await idsInFile()).toEqual(["b"]);
  });

  it("keeps the files and tells where they are (without --force)", async () => {
    const result = await executeRemove({ identifier: "a", attachmentsDirectory }, context);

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
      executeRemove({ identifier: "a", attachmentsDirectory, deleteAttachments: true }, context)
    ).rejects.toThrow();

    expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
    expect(await idsInFile()).toEqual(["a", "b"]);
  });

  it("deletes nothing when another reference uses the folder", async () => {
    const attachments = { directory: "a-aaaaaaaa", files: [] };
    await library.update("b", { custom: { attachments } } as Partial<CslItem>);

    const result = await executeRemove(
      { identifier: "a", attachmentsDirectory, deleteAttachments: true },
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
        { identifier: "a", attachmentsDirectory, deleteAttachments: true },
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
        executeRemove({ identifier: "a", attachmentsDirectory, deleteAttachments: true }, context)
      ).rejects.toThrow();

      expect(await filesOnDisk()).toEqual(["fulltext.pdf", "supplement-data.csv"]);
      expect(await idsInFile()).toEqual(["a", "b"]);
      expect(stderr.join("")).toContain("Warning: Failed to back up");
    });
  });
});

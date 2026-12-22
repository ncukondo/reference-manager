/**
 * `ref attach sync --yes` with the real operation: what the user sees when another command records
 * a fulltext between the dry run and the change (#154).
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { LibraryDraft } from "../../core/library-interface.js";
import { handleAttachSyncAction } from "./attach.js";

const mockLoadConfig = vi.fn();
const mockSetExitCode = vi.fn();
const mockCreateExecutionContext = vi.fn();

vi.mock("../helpers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../helpers.js")>();
  return {
    ...actual,
    loadConfigWithOverrides: (...args: unknown[]) => mockLoadConfig(...args),
    isTTY: () => false,
    setExitCode: (...args: unknown[]) => mockSetExitCode(...args),
  };
});

vi.mock("../execution-context.js", () => ({
  createExecutionContext: (...args: unknown[]) => mockCreateExecutionContext(...args),
}));

const DIRECTORY = "a-dir";

let base: string;
let library: InMemoryLibrary;
let stderr: string;

const list = (files: { filename: string; role: string }[]) =>
  ({
    custom: { uuid: uuidOf("a"), attachments: { directory: DIRECTORY, files } },
  }) as Partial<CslItem>;
const filenames = () => library.items[0]?.custom?.attachments?.files.map((f) => f.filename);

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "attach-sync-cli-"));
  await mkdir(join(base, DIRECTORY));
  await writeFile(join(base, DIRECTORY, "mmc1.pdf"), "ours");
  library = new InMemoryLibrary([{ id: "a", type: "book", ...list([]) }]);
  mockLoadConfig.mockResolvedValue({ attachments: { directory: base } });
  mockCreateExecutionContext.mockResolvedValue({ library });
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  mockSetExitCode.mockReset();
  await rm(base, { recursive: true, force: true });
});

describe("attach sync --yes and a fulltext recorded meanwhile", () => {
  it("changes nothing and says to run the command again", async () => {
    // Nothing after the dry run; after the reading of the change, another command records a fulltext
    library.changeAfterFind(() => {});
    library.changeAfterFind((draft: LibraryDraft) =>
      draft.update("a", list([{ filename: "fulltext-theirs.pdf", role: "fulltext" }]))
    );

    await handleAttachSyncAction("a", { yes: true }, {});

    expect(stderr).toContain(
      "Error: fulltext-theirs.pdf was changed meanwhile by another command. Nothing was changed: run the command again"
    );
    expect(mockSetExitCode).toHaveBeenCalledWith(1);
    expect(filenames()).toEqual(["fulltext-theirs.pdf"]);
    expect(await readdir(join(base, DIRECTORY))).toEqual(["mmc1.pdf"]);
  });

  it("records the file as fulltext when nothing changed meanwhile", async () => {
    await handleAttachSyncAction("a", { yes: true }, {});

    expect(stderr).toContain("fulltext-mmc1.pdf (renamed from mmc1.pdf) → role: fulltext");
    expect(filenames()).toEqual(["fulltext-mmc1.pdf"]);
  });
});

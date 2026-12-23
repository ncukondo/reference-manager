/**
 * `ref attach sync` with the real operation: what the user sees when another command records a
 * fulltext between the dry run and the change (#154), and when the name of a file changed only in
 * case (#188).
 */

import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { LibraryDraft } from "../../core/library-interface.js";
import {
  formatAttachSyncOutput,
  handleAttachSyncAction,
  syncNewFilesWithRolePrompt,
} from "./attach.js";

const mockLoadConfig = vi.fn();
const mockIsTTY = vi.fn(() => false);
const mockAskConfirmation = vi.fn();
const mockSetExitCode = vi.fn();
const mockCreateExecutionContext = vi.fn();

vi.mock("../helpers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../helpers.js")>();
  return {
    ...actual,
    loadConfigWithOverrides: (...args: unknown[]) => mockLoadConfig(...args),
    isTTY: () => mockIsTTY(),
    askConfirmation: (...args: unknown[]) => mockAskConfirmation(...args),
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
  mockIsTTY.mockReset().mockReturnValue(false);
  mockAskConfirmation.mockReset();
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

describe("attach sync and a name that changed only in case", () => {
  const folder = () => join(base, DIRECTORY);
  const CHANGED =
    "Changed 1 name (only in letter case or Unicode form):\n  fulltext.pdf → Fulltext.pdf";
  const UPDATED = "Updated 1 name in metadata:\n  fulltext.pdf → Fulltext.pdf";
  const FULLTEXT = { filename: "fulltext.pdf", role: "fulltext" };
  const asked = () => mockAskConfirmation.mock.calls.map(([question]) => String(question).trim());

  beforeEach(async () => {
    await rename(join(folder(), "mmc1.pdf"), join(folder(), "Fulltext.pdf"));
    library = new InMemoryLibrary([{ id: "a", type: "book", ...list([FULLTEXT]) }]);
    mockCreateExecutionContext.mockResolvedValue({ library });
  });

  it("shows it in the dry run, neither as new nor as missing", async () => {
    await handleAttachSyncAction("a", {}, {});
    expect(stderr).toBe(`Sync preview for a:\n${CHANGED}\n\nTo apply: ref attach sync a --yes\n`);
    expect(filenames()).toEqual(["fulltext.pdf"]);
  });

  it.each([{ yes: true }, { yes: true, rename: false }, { yes: true, fix: true }])(
    "records the name of the file with %o",
    async (options) => {
      await handleAttachSyncAction("a", options, {});
      expect(stderr).toBe(`${UPDATED}\n\nChanges applied.\n`);
      expect(library.items[0]?.custom?.attachments?.files).toEqual([
        { filename: "Fulltext.pdf", role: "fulltext" },
      ]);
      expect(await readdir(folder())).toEqual(["Fulltext.pdf"]);
      expect(mockSetExitCode).toHaveBeenCalledWith(0);
    }
  );

  it("suggests no second fulltext for a new PDF", async () => {
    await writeFile(join(folder(), "mmc1.pdf"), "new");
    await handleAttachSyncAction("a", { yes: true }, {});
    expect(stderr).toContain("supplement-mmc1.pdf (renamed from mmc1.pdf) → role: supplement");
    expect(stderr).toContain(UPDATED);
    expect(filenames()).toEqual(["Fulltext.pdf", "supplement-mmc1.pdf"]);
  });

  it("keeps the entry with --fix alone, and names --yes", async () => {
    await handleAttachSyncAction("a", { fix: true }, {});
    expect(stderr).toBe(
      `${CHANGED}\n\nNo changes made.\nRun with --yes to update the names in metadata\n`
    );
    expect(filenames()).toEqual(["fulltext.pdf"]);
    expect(mockSetExitCode).toHaveBeenCalledWith(0);
  });

  it("asks before it records the name in a terminal", async () => {
    mockIsTTY.mockReturnValue(true);
    mockAskConfirmation.mockResolvedValue(true);
    await handleAttachSyncAction("a", {}, {});
    expect(asked()).toEqual(["Update these names in metadata?"]);
    expect(stderr).toBe(`${CHANGED}\n${UPDATED}\n\nChanges applied.\n`);
    expect(filenames()).toEqual(["Fulltext.pdf"]);
  });

  it("changes nothing in a terminal if the answer is no", async () => {
    mockIsTTY.mockReturnValue(true);
    mockAskConfirmation.mockResolvedValue(false);
    await handleAttachSyncAction("a", {}, {});
    expect(stderr).toBe(`${CHANGED}\nNo changes made.\n`);
    expect(filenames()).toEqual(["fulltext.pdf"]);
  });

  it("applies only what was accepted in a terminal", async () => {
    await writeFile(join(folder(), "notes.md"), "new");
    mockIsTTY.mockReturnValue(true);
    mockAskConfirmation.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await handleAttachSyncAction("a", {}, {});
    expect(asked()).toEqual(["Update these names in metadata?", "Add new files to metadata?"]);
    expect(filenames()).toEqual(["fulltext.pdf", "notes.md"]);
  });

  it("names --yes once for new files and changed names", async () => {
    await writeFile(join(folder(), "notes.md"), "new");
    await handleAttachSyncAction("a", { fix: true }, {});
    expect(stderr.match(/Run with/g)).toHaveLength(1);
    expect(stderr).toContain("Run with --yes to add new files and update the names in metadata\n");
  });

  describe("if a file is renamed while a question is open", () => {
    beforeEach(async () => {
      await rename(join(folder(), "Fulltext.pdf"), join(folder(), "fulltext.pdf"));
      await writeFile(join(folder(), "notes.md"), "new");
      mockAskConfirmation.mockImplementation(async () => {
        await rename(join(folder(), "fulltext.pdf"), join(folder(), "Fulltext.pdf"));
        return true;
      });
    });

    it("does not correct the name without asking (attach sync)", async () => {
      mockIsTTY.mockReturnValue(true);
      await handleAttachSyncAction("a", {}, {});
      expect(asked()).toEqual(["Add new files to metadata?"]);
      expect(filenames()).toEqual(["fulltext.pdf", "notes.md"]);
    });

    it("does not correct the name without asking (attach open)", async () => {
      await syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);
      expect(asked()).toEqual(["Add new files to metadata?"]);
      expect(filenames()).toEqual(["fulltext.pdf", "notes.md"]);
    });
  });

  describe("if another entry has the name of the file", () => {
    const NOTE =
      "  fulltext.pdf (the folder has Fulltext.pdf, which differs only in letter case or Unicode form)\n";

    beforeEach(() => {
      const files = [FULLTEXT, { filename: "Fulltext.pdf", role: "supplement" }];
      library = new InMemoryLibrary([{ id: "a", type: "book", ...list(files) }]);
      mockCreateExecutionContext.mockResolvedValue({ library });
    });

    it("says so in the dry run", async () => {
      await handleAttachSyncAction("a", {}, {});
      expect(stderr).toContain(`Missing 1 file (in metadata but not on disk):\n${NOTE}`);
    });

    it("says so before the question in a terminal", async () => {
      mockIsTTY.mockReturnValue(true);
      mockAskConfirmation.mockResolvedValue(false);
      await handleAttachSyncAction("a", {}, {});
      expect(asked()).toEqual(["Remove missing files from metadata?"]);
      expect(stderr).toContain(NOTE);
    });

    it.each([{ fix: true }, { yes: true, fix: true }])(
      "says so when the entry is removed with %o",
      async (options) => {
        await handleAttachSyncAction("a", options, {});
        expect(stderr).toContain(`Removed 1 missing file from metadata:\n${NOTE}`);
        expect(filenames()).toEqual(["Fulltext.pdf"]);
      }
    );
  });

  it("names several similar files, and none for a really missing file", () => {
    const output = formatAttachSyncOutput({
      success: true,
      applied: false,
      newFiles: [],
      missingFiles: ["fulltext.pdf", "notes.md"],
      similarFiles: ["FULLTEXT.pdf", "Fulltext.pdf"].map((filename) => ({
        recordedAs: "fulltext.pdf",
        filename,
      })),
    });
    expect(output).toContain(
      "  fulltext.pdf (the folder has FULLTEXT.pdf, Fulltext.pdf, which differ only in letter case or Unicode form)\n  notes.md\n"
    );
  });

  it("tells of a similar file that it renamed itself", async () => {
    const files = [FULLTEXT, { filename: "FULLTEXT.pdf", role: "other" }];
    library = new InMemoryLibrary([{ id: "a", type: "book", ...list(files) }]);
    mockCreateExecutionContext.mockResolvedValue({ library });
    await handleAttachSyncAction("a", { yes: true }, {});
    expect(stderr).toContain("supplement-Fulltext.pdf (renamed from Fulltext.pdf)");
    expect(stderr).toContain("  fulltext.pdf (the folder had Fulltext.pdf, which differs only");
  });

  describe("after `attach open`", () => {
    const open = () => syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);

    it("asks before it records the name", async () => {
      mockAskConfirmation.mockResolvedValue(true);
      await open();
      expect(asked()).toEqual(["Update these names in metadata?"]);
      expect(stderr).toBe(`${CHANGED}\n\nUpdated metadata for a.\n`);
      expect(filenames()).toEqual(["Fulltext.pdf"]);
    });

    it("changes nothing if the answer is no", async () => {
      mockAskConfirmation.mockResolvedValue(false);
      await open();
      expect(stderr).toBe(`${CHANGED}\nNo changes made.\n`);
      expect(filenames()).toEqual(["fulltext.pdf"]);
    });

    it("records the name and not the new file if only that was accepted", async () => {
      await writeFile(join(folder(), "notes.md"), "new");
      mockAskConfirmation.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await open();
      expect(asked()).toEqual(["Update these names in metadata?", "Add new files to metadata?"]);
      expect(filenames()).toEqual(["Fulltext.pdf"]);
    });
  });
});

describe("attach sync and a name that changed only in Unicode form", () => {
  it("says so, as the names look the same", async () => {
    await writeFile(join(base, DIRECTORY, "notes-e\u0301.md"), "x");
    const name = (await readdir(join(base, DIRECTORY))).find((n) => n.startsWith("n")) as string;
    const other = name.normalize("NFC") === name ? name.normalize("NFD") : name.normalize("NFC");
    library = new InMemoryLibrary([
      { id: "a", type: "book", ...list([{ filename: other, role: "notes" }]) },
    ]);
    mockCreateExecutionContext.mockResolvedValue({ library });

    await handleAttachSyncAction("a", {}, {});

    expect(stderr).toContain(`  ${other} → ${name} (Unicode form)`);
  });
});

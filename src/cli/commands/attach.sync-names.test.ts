/**
 * What `ref attach sync` says about names that are taken or recorded more than once, and about what it
 * cannot read (#200). With the real operation.
 */

import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { AttachmentFile } from "../../features/attachments/types.js";
import { handleAttachSyncAction, syncNewFilesWithRolePrompt } from "./attach.js";
import { formatFileArgument } from "./conflicts.js";

const mockLoadConfig = vi.fn();
const mockIsTTY = vi.fn(() => false);
const mockAskConfirmation = vi.fn();
const mockAskChoice = vi.fn();
const mockSetExitCode = vi.fn();
const mockCreateExecutionContext = vi.fn();

vi.mock("../helpers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../helpers.js")>();
  return {
    ...actual,
    loadConfigWithOverrides: (...args: unknown[]) => mockLoadConfig(...args),
    isTTY: () => mockIsTTY(),
    askConfirmation: (...args: unknown[]) => mockAskConfirmation(...args),
    askChoice: (...args: unknown[]) => mockAskChoice(...args),
    setExitCode: (...args: unknown[]) => mockSetExitCode(...args),
  };
});

vi.mock("../execution-context.js", () => ({
  createExecutionContext: (...args: unknown[]) => mockCreateExecutionContext(...args),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, stat: vi.fn(original.stat) };
});

const DIRECTORY = "a-dir";
const FULLTEXT = { filename: "fulltext.pdf", role: "fulltext" };
const MMC1 = { filename: "supplement-mmc1.pdf", role: "supplement" };
const LABELLED = { ...MMC1, label: "Table 1" };

let base: string;
let library: InMemoryLibrary;
let stderr: string;

const files = () => library.items[0]?.custom?.attachments?.files;
const names = () => files()?.map((f) => f.filename);
const inFolder = () => fs.readdirSync(join(base, DIRECTORY)).sort();
const put = (...list: string[]) => {
  for (const name of list) fs.writeFileSync(join(base, DIRECTORY, name), name);
};
const asked = () => mockAskConfirmation.mock.calls.map(([question]) => String(question).trim());

function record(...list: AttachmentFile[]) {
  const custom = { uuid: uuidOf("a"), attachments: { directory: DIRECTORY, files: list } };
  library = new InMemoryLibrary([{ id: "a", type: "book", custom }]);
  mockCreateExecutionContext.mockResolvedValue({ library });
}

async function sync(options = {}) {
  stderr = "";
  await handleAttachSyncAction("a", options, {});
  return stderr;
}

beforeEach(() => {
  base = fs.mkdtempSync(join(tmpdir(), "attach-sync-names-cli-"));
  fs.mkdirSync(join(base, DIRECTORY));
  put("fulltext.pdf");
  record(FULLTEXT);
  mockLoadConfig.mockResolvedValue({ attachments: { directory: base } });
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

/** The n-th time that `stat` looks at the file, the drive reports an error */
async function failOnce(name: string, n: number) {
  const { stat } = await vi.importActual<typeof fsPromises>("node:fs/promises");
  let calls = 0;
  vi.mocked(fsPromises.stat).mockImplementation((async (path: string, options?: never) => {
    if (path.endsWith(name) && ++calls === n) {
      throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    }
    return stat(path, options);
  }) as never);
}

afterEach(async () => {
  const { stat } = await vi.importActual<typeof fsPromises>("node:fs/promises");
  vi.restoreAllMocks();
  vi.mocked(fsPromises.stat).mockImplementation(stat);
  mockSetExitCode.mockReset();
  mockIsTTY.mockReset().mockReturnValue(false);
  mockAskConfirmation.mockReset();
  mockAskChoice.mockReset();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("a new name that is taken", () => {
  beforeEach(() => put("mmc1.pdf"));

  it("gets a number if the list has the name of a missing file, in preview and result", async () => {
    record(FULLTEXT, LABELLED);
    expect(await sync()).toContain("rename: supplement-mmc1-2.pdf");
    const output = await sync({ yes: true });
    expect(output).toContain("supplement-mmc1-2.pdf (renamed from mmc1.pdf) → role: supplement\n");
    expect(output).toContain(
      "Missing 1 file (in metadata but not on disk):\n  supplement-mmc1.pdf"
    );
    expect(files()).toEqual([
      FULLTEXT,
      LABELLED,
      { filename: "supplement-mmc1-2.pdf", role: "supplement" },
    ]);
    expect(inFolder()).toEqual(["fulltext.pdf", "supplement-mmc1-2.pdf"]);
  });

  it("is free if --fix removes the entry of the missing file", async () => {
    record(FULLTEXT, LABELLED);
    await sync({ yes: true, fix: true });
    expect(files()).toEqual([FULLTEXT, MMC1]);
  });

  it("gets a number if a folder or a file in another case has the name", async () => {
    put("Supplement-MMC1.pdf");
    fs.mkdirSync(join(base, DIRECTORY, "supplement-mmc1-2.pdf"));
    await sync({ yes: true });
    expect(names()).toEqual(["fulltext.pdf", "Supplement-MMC1.pdf", "supplement-mmc1-3.pdf"]);
  });

  it("gets a number for the second of two new files, and keeps the label", async () => {
    // Labels that give the same name
    put("fulltext-v 2.pdf", "fulltext-v_2.pdf");
    fs.rmSync(join(base, DIRECTORY, "mmc1.pdf"));
    await sync({ yes: true });
    expect(files()).toEqual([
      FULLTEXT,
      { filename: "supplement-v-2.pdf", role: "supplement", label: "v 2" },
      { filename: "supplement-v-2-2.pdf", role: "supplement", label: "v_2" },
    ]);
  });

  it("is shown with its number in the questions of a terminal", async () => {
    record(FULLTEXT, LABELLED);
    mockIsTTY.mockReturnValue(true);
    mockAskChoice.mockResolvedValue("supplement");
    mockAskConfirmation.mockImplementation(async (q) => !String(q).startsWith("Remove"));
    await sync();
    expect(asked()).toEqual([
      "Remove missing files from metadata?",
      "Rename mmc1.pdf → supplement-mmc1-2.pdf?",
      "Add new files to metadata?",
    ]);
    expect(names()).toContain("supplement-mmc1-2.pdf");
  });

  it("is the free one after the missing file was removed in a terminal", async () => {
    record(FULLTEXT, LABELLED);
    mockIsTTY.mockReturnValue(true);
    mockAskChoice.mockResolvedValue("supplement");
    mockAskConfirmation.mockResolvedValue(true);
    await sync();
    expect(asked()[1]).toBe("Rename mmc1.pdf → supplement-mmc1.pdf?");
    expect(files()).toEqual([FULLTEXT, MMC1]);
  });
});

describe("a name recorded more than once", () => {
  beforeEach(() => put(MMC1.filename));

  it("is shown, and has one entry after --yes or --fix", async () => {
    record(FULLTEXT, MMC1, MMC1);
    expect(await sync()).toBe(
      "Sync preview for a:\nRecorded more than once, with equal entries: 1 file\n  supplement-mmc1.pdf\n\nTo apply: ref attach sync a --yes\n"
    );
    expect(await sync({ yes: true })).toBe(
      "Kept one of the equal entries of 1 file in metadata:\n  supplement-mmc1.pdf\n\nChanges applied.\n"
    );
    expect(files()).toEqual([FULLTEXT, MMC1]);
    expect(await sync()).toBe("Already in sync.\n");

    record(FULLTEXT, MMC1, MMC1);
    expect(await sync({ fix: true })).toContain("Kept one of the equal entries of 1 file");
    expect(files()).toEqual([FULLTEXT, MMC1]);
  });

  it.each([true, false])("is asked about in a terminal (answer: %s)", async (answer) => {
    record(FULLTEXT, MMC1, MMC1);
    mockIsTTY.mockReturnValue(true);
    mockAskConfirmation.mockResolvedValue(answer);
    expect(await sync()).toContain(answer ? "Changes applied." : "No changes made.");
    expect(asked()).toEqual(["Keep only one entry of each?"]);
    expect(files()).toHaveLength(answer ? 2 : 3);
  });

  it.each([true, false])("is asked about after `attach open` (answer: %s)", async (answer) => {
    record(FULLTEXT, MMC1, MMC1);
    mockAskConfirmation.mockResolvedValue(answer);
    await syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);
    expect(asked()).toEqual(["Keep only one entry of each?"]);
    expect(files()).toHaveLength(answer ? 2 : 3);
  });

  it("is reported with a way out if the entries differ, and not changed", async () => {
    record(FULLTEXT, MMC1, LABELLED);
    const notice = [
      "Recorded 2 times with different entries, left as they are: supplement-mmc1.pdf",
      "  role: supplement",
      '  role: supplement, label: "Table 1"',
    ].join("\n");
    for (const options of [{}, { yes: true }, { fix: true }, { yes: true, fix: true }]) {
      const output = await sync(options);
      expect(output).toContain(notice);
      expect(output).toContain("ref attach detach a supplement-mmc1.pdf\n");
      expect(output).toContain("No changes made.");
    }
    expect(files()).toEqual([FULLTEXT, MMC1, LABELLED]);
    expect(await sync({ uuid: true })).toContain(
      "Error: Reference 'a' not found" // The identifier is no uuid here
    );
  });

  it("says that --fix removes differing entries of a missing file", async () => {
    fs.rmSync(join(base, DIRECTORY, MMC1.filename));
    record(FULLTEXT, MMC1, LABELLED);
    expect(await sync()).toContain("The file is missing: --fix removes these entries");
    expect(await sync({ fix: true })).toBe(
      "Removed 1 missing file from metadata:\n  supplement-mmc1.pdf\n\nChanges applied.\n"
    );
    expect(files()).toEqual([FULLTEXT]);
  });
});

describe("what cannot be read", () => {
  const putBrokenLink = (name: string) =>
    fs.symlinkSync(join(base, "gone"), join(base, DIRECTORY, name), "junction");

  it("is named, and its entry is kept", async () => {
    putBrokenLink(MMC1.filename);
    putBrokenLink("other.pdf");
    record(FULLTEXT, MMC1);
    const notice =
      "Cannot read 2 entries of the folder:\n  other.pdf (a broken link)\n  supplement-mmc1.pdf (a broken link, its entry in metadata is kept)\n";
    expect(await sync()).toBe(`${notice}\nNo changes made.\n`);
    expect(await sync({ yes: true, fix: true })).toBe(`${notice}\nNo changes made.\n`);
    expect(files()).toEqual([FULLTEXT, MMC1]);
    expect(mockSetExitCode).toHaveBeenLastCalledWith(0);
  });

  it("is named once in a terminal, beside the changes", async () => {
    putBrokenLink("other.pdf");
    put("notes.md");
    mockIsTTY.mockReturnValue(true);
    mockAskConfirmation.mockResolvedValue(true);
    expect((await sync()).match(/Cannot read/g)).toHaveLength(1);
    expect(names()).toEqual(["fulltext.pdf", "notes.md"]);
  });

  it("is an error with exit code 1 if it is the folder", async () => {
    fs.rmSync(join(base, DIRECTORY), { recursive: true });
    putBrokenLink("");
    expect(await sync({ fix: true })).toBe(
      `Error: Cannot read the attachments directory ${DIRECTORY}: a broken link\n`
    );
    expect(mockSetExitCode).toHaveBeenCalledWith(1);
    expect(files()).toEqual([FULLTEXT]);
  });
});

describe("a file that cannot be read in only one of the two looks at the folder", () => {
  const LEFT_OUT =
    "Left out 1 file, which changed while sync ran. Run the command again:\n  mmc1.pdf";
  beforeEach(() => {
    put("mmc1.pdf", "supplement-z.csv");
    record(FULLTEXT, MMC1);
    mockAskChoice.mockResolvedValue("supplement");
    mockAskConfirmation.mockImplementation(async (q) => !String(q).startsWith("Remove"));
  });

  it.each([
    [1, false],
    [2, false],
    [2, true],
  ])(
    "is left as it is, which output and exit code tell (look %i, terminal: %s)",
    async (n, tty) => {
      mockIsTTY.mockReturnValue(tty);
      await failOnce("mmc1.pdf", n);
      const output = await sync(tty ? {} : { yes: true });
      expect(output).toContain(LEFT_OUT);
      expect(mockSetExitCode).toHaveBeenLastCalledWith(1);
      expect(names()).toEqual(["fulltext.pdf", MMC1.filename, "supplement-z.csv"]);
      expect(inFolder()).toEqual(["fulltext.pdf", "mmc1.pdf", "supplement-z.csv"]);

      // The next run offers the right name
      mockAskConfirmation.mockClear();
      expect(await sync(tty ? {} : { yes: true })).toContain("supplement-mmc1-2.pdf");
      expect(mockSetExitCode).toHaveBeenLastCalledWith(0);
    }
  );

  it("is named after the questions of `attach open`", async () => {
    await failOnce("mmc1.pdf", 2);
    const exitCode = await syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);
    expect(stderr).toContain("Updated metadata for a.");
    expect(stderr).toContain(LEFT_OUT);
    expect(exitCode).toBe(1);
  });

  it("does not claim an update if it was the only file", async () => {
    fs.rmSync(join(base, DIRECTORY, "supplement-z.csv"));
    await failOnce("mmc1.pdf", 2);
    await syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);
    expect(stderr).not.toContain("Updated metadata");
    expect(stderr).toContain(LEFT_OUT);
  });
});

describe("the way out for entries that differ", () => {
  const commands = (output: string) =>
    output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("ref attach"));
  const target = (name: string) =>
    formatFileArgument(`${base}/${DIRECTORY}/${name}`.replaceAll("\\", "/"));

  it("is not given while the file cannot be read", async () => {
    fs.symlinkSync(join(base, "gone"), join(base, DIRECTORY, MMC1.filename), "junction");
    record(FULLTEXT, MMC1, LABELLED);
    const output = await sync();
    expect(output).toContain("Make the file readable first");
    expect(commands(output)).toEqual([]);
  });

  it("offers each entry under a free name, and --force only for the file itself", async () => {
    const other = { filename: "supplement-table-1.pdf", role: "supplement" };
    put(MMC1.filename, other.filename, "notes.pdf");
    record(FULLTEXT, other, { ...MMC1, label: "mmc1" }, LABELLED, { ...MMC1, role: "notes" });
    const file = target(MMC1.filename);
    expect(commands(await sync())).toEqual([
      "ref attach detach a supplement-mmc1.pdf",
      `ref attach add a ${file} --role supplement --label mmc1 --move --force`,
      `ref attach add a ${file} --role supplement --label "Table 1 2" --move`,
      `ref attach add a ${file} --role notes --label 2 --move`,
    ]);
  });

  it("offers no second fulltext, which --force would replace", async () => {
    put("x.pdf");
    record(FULLTEXT, { filename: "x.pdf", role: "fulltext" }, { filename: "x.pdf", role: "notes" });
    const output = await sync();
    expect(commands(output)).toEqual([
      "ref attach detach a x.pdf",
      `ref attach add a ${target("x.pdf")} --role notes --move`,
    ]);
    expect(output).toContain("not as fulltext: fulltext.pdf is the fulltext PDF");
  });

  describe("with a new file that the same run renames", () => {
    const TWICE = [
      { filename: "t.pdf", role: "supplement", label: "one" },
      { filename: "t.pdf", role: "supplement", label: "two" },
    ];
    const adds = () => [
      "ref attach detach a t.pdf",
      `ref attach add a ${target("t.pdf")} --role supplement --label one --move`,
      `ref attach add a ${target("t.pdf")} --role supplement --label "two 2" --move`,
    ];
    beforeEach(() => {
      put("t.pdf", "two.pdf");
      record(FULLTEXT, ...TWICE);
      mockAskChoice.mockResolvedValue("supplement");
      mockAskConfirmation.mockResolvedValue(true);
    });

    it.each([{}, { yes: true }])("avoids its new name (%o)", async (options) => {
      expect(commands(await sync(options))).toEqual(adds());
    });

    it("avoids it in a terminal, where the commands follow the change", async () => {
      mockIsTTY.mockReturnValue(true);
      const output = await sync();
      expect(names()).toContain("supplement-two.pdf");
      expect(commands(output)).toEqual(adds());
      expect(output.indexOf("ref attach detach")).toBeGreaterThan(output.indexOf("Added 1 file"));
    });

    it("avoids it after `attach open`", async () => {
      await syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);
      expect(commands(stderr)).toEqual(adds());
    });

    it("shows the commands also if the answer is no", async () => {
      mockAskConfirmation.mockResolvedValue(false);
      mockIsTTY.mockReturnValue(true);
      const free = adds().map((line) => line.replace('"two 2"', "two"));
      expect(commands(await sync())).toEqual(free);
      stderr = "";
      await syncNewFilesWithRolePrompt("a", base, undefined, { library } as never);
      expect(commands(stderr)).toEqual(free);
    });
  });

  it("offers a .markdown file as fulltext, as `attach add` accepts it", async () => {
    put("p.markdown");
    const entry = { filename: "p.markdown", role: "fulltext" };
    record(FULLTEXT, entry, { ...entry, role: "notes" });
    const add = `ref attach add a ${target("p.markdown")} --role`;
    expect(commands(await sync())).toEqual([
      "ref attach detach a p.markdown",
      `${add} fulltext --move`,
      `${add} notes --move`,
    ]);

    put("fulltext.md");
    record(entry, { ...entry, role: "notes" }, { filename: "fulltext.md", role: "fulltext" });
    expect(await sync()).toContain("not as fulltext: fulltext.md is the fulltext MD");
  });

  it("works for a name that starts with a hyphen", async () => {
    put("-a b.pdf");
    record(FULLTEXT, { filename: "-a b.pdf", role: "other" }, { filename: "-a b.pdf", role: "x" });
    expect(commands(await sync())[0]).toBe('ref attach detach a -- "-a b.pdf"');
  });
});

describe("files that another command recorded between the two looks", () => {
  /** The process keeps the list that it loaded, until it writes */
  function changeAfterFirstLook(meanwhile: () => void) {
    const loaded = structuredClone(library.items[0]);
    let looks = 0;
    library.find = async () => {
      if (++looks === 2) meanwhile();
      return loaded;
    };
  }
  const recordNow = (...list: AttachmentFile[]) =>
    library.changeExternally((draft) =>
      draft.update("a", {
        custom: { uuid: uuidOf("a"), attachments: { directory: DIRECTORY, files: list } },
      } as never)
    );
  const rename = (from: string, to: string) =>
    fs.renameSync(join(base, DIRECTORY, from), join(base, DIRECTORY, to));
  const DATA = { filename: "supplement-data.csv", role: "supplement" };

  beforeEach(() => {
    put("mmc1.pdf", "data.csv");
    mockAskChoice.mockResolvedValue("supplement");
    mockAskConfirmation.mockResolvedValue(true);
  });

  it.each([false, true])("are not left out if a sync renamed them (terminal: %s)", async (tty) => {
    mockIsTTY.mockReturnValue(tty);
    changeAfterFirstLook(() => {
      rename("mmc1.pdf", MMC1.filename);
      rename("data.csv", DATA.filename);
      recordNow(FULLTEXT, MMC1, DATA);
    });
    const output = await sync(tty ? {} : { yes: true });
    expect(output).not.toContain("Left out");
    expect(mockSetExitCode).toHaveBeenLastCalledWith(0);
    expect(files()).toEqual([FULLTEXT, MMC1, DATA]);
  });

  it("are not left out if `attach add` added them, and the others are recorded", async () => {
    changeAfterFirstLook(() => {
      put("notes.md");
      recordNow(FULLTEXT, { filename: "notes.md", role: "notes" });
    });
    expect(await sync({ yes: true })).not.toContain("Left out");
    expect(mockSetExitCode).toHaveBeenLastCalledWith(0);
    expect(names()).toEqual(["fulltext.pdf", "notes.md", DATA.filename, MMC1.filename]);
  });

  it("do not hide a file that is really gone, nor one that nobody recorded", async () => {
    changeAfterFirstLook(() => {
      rename("mmc1.pdf", MMC1.filename);
      fs.rmSync(join(base, DIRECTORY, "data.csv"));
      put("late.md");
      recordNow(FULLTEXT, MMC1);
    });
    const output = await sync({ yes: true });
    expect(output).toContain("Left out 2 files");
    expect(output).toContain("  data.csv (it is not in the folder any more)\n  late.md (");
    expect(mockSetExitCode).toHaveBeenLastCalledWith(1);
  });

  it("are left out if only a file was renamed, but not recorded", async () => {
    changeAfterFirstLook(() => rename("mmc1.pdf", MMC1.filename));
    expect(await sync({ yes: true })).toContain("Left out 2 files");
    expect(mockSetExitCode).toHaveBeenLastCalledWith(1);
  });

  it("are not left out with --fix if their entries were removed", async () => {
    record(FULLTEXT, { filename: "notes.md", role: "notes" });
    put("notes.md");
    changeAfterFirstLook(() => {
      fs.rmSync(join(base, DIRECTORY, "notes.md"));
      recordNow(FULLTEXT);
    });
    expect(await sync({ yes: true, fix: true })).not.toContain("Left out");
    expect(mockSetExitCode).toHaveBeenLastCalledWith(0);
  });
});

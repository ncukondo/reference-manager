/**
 * `attach sync` records no name twice, merges equal entries of a name, and tells what it cannot read
 * from what is missing (#200).
 */

import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { AttachmentFile } from "../../attachments/types.js";
import { type SyncAttachmentOptions, syncAttachments } from "./sync.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    stat: vi.fn(original.stat),
    lstat: vi.fn(original.lstat),
    readdir: vi.fn(original.readdir),
  };
});

const DIRECTORY = "a-dir";
const FULLTEXT: AttachmentFile = { filename: "fulltext.pdf", role: "fulltext" };
const MMC1: AttachmentFile = { filename: "supplement-mmc1.pdf", role: "supplement" };
const RENAMING = {
  yes: true,
  roleOverrides: { "mmc1.pdf": { role: "supplement" } },
  renames: { "mmc1.pdf": "supplement-mmc1.pdf" },
};

let base: string;
let folder: string;
let library: InMemoryLibrary;
let actual: typeof fsPromises;

const files = () => library.items[0]?.custom?.attachments?.files;
const inFolder = () => fs.readdirSync(folder).sort();
const put = (name: string) => fs.writeFileSync(join(folder, name), name);
/** A link that leads nowhere; a junction needs no privilege on Windows */
const putBrokenLink = (name: string) =>
  fs.symlinkSync(join(base, "gone"), join(folder, name), "junction");
const withFiles = (list: AttachmentFile[]) =>
  ({
    custom: { uuid: uuidOf("a"), attachments: { directory: DIRECTORY, files: list } },
  }) as Partial<CslItem>;

function record(...list: AttachmentFile[]) {
  library = new InMemoryLibrary([{ id: "a", type: "book", ...withFiles(list) }]);
}

function sync(options: Partial<SyncAttachmentOptions> = {}) {
  return syncAttachments(library, { identifier: "a", attachmentsDirectory: base, ...options });
}

/** Another command changes the list after sync has read it */
const recordMeanwhile = (list: AttachmentFile[]) =>
  library.changeAfterFind((draft) => draft.update("a", withFiles(list)));

/** Something happens after the checks of sync, before it takes the lock */
function beforeTheLock(meanwhile: () => void) {
  const write = library.write.bind(library);
  library.write = ((change, steps) => {
    meanwhile();
    return write(change, steps);
  }) as typeof library.write;
}

function failing(name: string, code: string) {
  vi.mocked(fsPromises.stat).mockImplementation((async (path: string, options?: never) => {
    if (String(path).endsWith(name)) throw Object.assign(new Error(`${code}: refused`), { code });
    return actual.stat(path, options);
  }) as never);
}

beforeEach(async () => {
  actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
  base = fs.mkdtempSync(join(tmpdir(), "attach-sync-names-"));
  folder = join(base, DIRECTORY);
  fs.mkdirSync(folder);
  put("fulltext.pdf");
  record(FULLTEXT);
});

afterEach(() => {
  vi.mocked(fsPromises.stat).mockImplementation(actual.stat);
  vi.mocked(fsPromises.lstat).mockImplementation(actual.lstat);
  vi.mocked(fsPromises.readdir).mockImplementation(actual.readdir);
  fs.rmSync(base, { recursive: true, force: true });
});

describe("attach sync and a new name that is taken", () => {
  beforeEach(() => put("mmc1.pdf"));

  async function expectUnchanged(result: Awaited<ReturnType<typeof sync>>, list: AttachmentFile[]) {
    expect(result.success).toBe(false);
    expect(result.error).toContain("Nothing was changed: run the command again");
    expect(files()).toEqual(list);
    expect(fs.readFileSync(join(folder, "mmc1.pdf"), "utf-8")).toBe("mmc1.pdf");
    expect(inFolder().filter((name) => name.startsWith(".refmgr-"))).toEqual([]);
  }

  it.each(["supplement-mmc1.pdf", "Supplement-MMC1.pdf"])(
    "should change nothing if the list has %s, whose file is missing",
    async (filename) => {
      record(FULLTEXT, { ...MMC1, filename });
      await expectUnchanged(await sync(RENAMING), [FULLTEXT, { ...MMC1, filename }]);
    }
  );

  it("should give the name of a missing file whose entry the same run removes", async () => {
    record(FULLTEXT, { ...MMC1, label: "old" });
    expect(await sync({ ...RENAMING, fix: true })).toMatchObject({
      success: true,
      removedFiles: [MMC1.filename],
    });
    expect(files()).toEqual([FULLTEXT, MMC1]);
    expect(inFolder()).toEqual(["fulltext.pdf", "supplement-mmc1.pdf"]);
  });

  it("should change nothing if a name in the folder differs only in case", async () => {
    put("Supplement-MMC1.pdf");
    await expectUnchanged(await sync(RENAMING), [FULLTEXT]);
  });

  it("should change nothing if two files would get one name", async () => {
    put("mmc2.pdf");
    const renames = { "mmc1.pdf": "supplement-x.pdf", "mmc2.pdf": "Supplement-X.pdf" };
    await expectUnchanged(await sync({ yes: true, renames }), [FULLTEXT]);
  });

  it.each(["supplement-mmc1.pdf", "Supplement-MMC1.pdf"])(
    "should change nothing if another command recorded %s meanwhile",
    async (filename) => {
      const list = [FULLTEXT, { ...MMC1, filename }];
      recordMeanwhile(list);
      await expectUnchanged(await sync(RENAMING), list);
    }
  );

  it("should change nothing if a file with a name in another case was put there meanwhile", async () => {
    beforeTheLock(() => put("Supplement-MMC1.pdf"));
    await expectUnchanged(await sync(RENAMING), [FULLTEXT]);
  });
});

describe("attach sync and a name recorded more than once", () => {
  const LABELLED = { ...MMC1, label: "Table 1" };
  beforeEach(() => put(MMC1.filename));

  it("should report equal entries in a dry run, and change nothing", async () => {
    record(FULLTEXT, MMC1, MMC1);
    const result = await sync();
    expect(result).toMatchObject({ applied: false, duplicateNames: [MMC1.filename] });
    expect(result).toMatchObject({ newFiles: [], missingFiles: [], differingEntries: [] });
    expect(result.mergedNames).toBeUndefined();
    expect(files()).toHaveLength(3);
  });

  it.each([{ yes: true }, { fix: true }, { mergeEntries: true }])(
    "should keep one of the equal entries with %o",
    async (options) => {
      record(LABELLED, FULLTEXT, { label: "Table 1", ...MMC1 }, LABELLED);
      expect(await sync(options)).toMatchObject({ applied: true, mergedNames: [MMC1.filename] });
      expect(files()).toEqual([LABELLED, FULLTEXT]);
    }
  );

  it("should not merge them if that is declined", async () => {
    record(FULLTEXT, MMC1, MMC1);
    expect(await sync({ yes: true, mergeEntries: false })).toMatchObject({ applied: false });
    expect(files()).toHaveLength(3);
  });

  it.each([
    ["role", { ...MMC1, role: "notes" }],
    ["label", LABELLED],
    ["another field", { ...MMC1, note: "x" }],
  ])("should keep entries that differ in %s, also equal ones among them", async (_, other) => {
    record(FULLTEXT, MMC1, other, MMC1);
    const result = await sync({ yes: true, fix: true });
    expect(result).toMatchObject({
      applied: false,
      duplicateNames: [],
      differingEntries: [{ filename: MMC1.filename, entries: [MMC1, other, MMC1] }],
    });
    expect(files()).toEqual([FULLTEXT, MMC1, other, MMC1]);
  });

  it("should not merge entries if another command changed one meanwhile", async () => {
    record(FULLTEXT, MMC1, MMC1);
    recordMeanwhile([FULLTEXT, MMC1, LABELLED]);
    expect(await sync({ yes: true })).toMatchObject({ success: true, mergedNames: [] });
    expect(files()).toEqual([FULLTEXT, MMC1, LABELLED]);
  });

  it("should name a missing file once, and remove all of its entries with --fix", async () => {
    fs.unlinkSync(join(folder, MMC1.filename));
    record(FULLTEXT, MMC1, MMC1);
    expect(await sync({ yes: true })).toMatchObject({
      missingFiles: [MMC1.filename],
      mergedNames: [MMC1.filename],
    });
    record(FULLTEXT, MMC1, LABELLED);
    expect(await sync({ fix: true })).toMatchObject({ removedFiles: [MMC1.filename] });
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should take a file whose name changed only in case for the file of equal entries", async () => {
    fs.renameSync(join(folder, MMC1.filename), join(folder, "Supplement-mmc1.pdf"));
    record(FULLTEXT, MMC1, MMC1);
    expect(await sync()).toMatchObject({ newFiles: [], missingFiles: [] });
    expect(await sync({ yes: true })).toMatchObject({
      correctedNames: [{ recordedAs: MMC1.filename, filename: "Supplement-mmc1.pdf" }],
    });
    expect(files()).toEqual([FULLTEXT, { ...MMC1, filename: "Supplement-mmc1.pdf" }]);
  });
});

describe("attach sync and entries of the folder that cannot be read", () => {
  it("should still find the other files, new and recorded", async () => {
    putBrokenLink("link.pdf");
    put("notes.md");
    expect(await sync()).toMatchObject({
      success: true,
      newFiles: [{ filename: "notes.md" }],
      missingFiles: [],
      unreadable: [{ filename: "link.pdf", reason: "a broken link" }],
    });
    await sync({ yes: true, fix: true });
    expect(files()?.map((f) => f.filename)).toEqual(["fulltext.pdf", "notes.md"]);
  });

  it.each([["supplement-mmc1.pdf"], ["Supplement-MMC1.pdf"]])(
    "should keep the entry of supplement-mmc1.pdf if %s cannot be read",
    async (name) => {
      putBrokenLink(name);
      record(FULLTEXT, MMC1);
      expect(await sync({ yes: true, fix: true })).toMatchObject({
        applied: false,
        missingFiles: [],
        changedNames: [],
        unreadable: [{ filename: name }],
      });
      expect(files()).toEqual([FULLTEXT, MMC1]);
    }
  );

  it("should not give its name to a new file", async () => {
    putBrokenLink(MMC1.filename);
    put("mmc1.pdf");
    expect((await sync(RENAMING)).error).toContain("the name is taken now");
  });

  it("should say why a file cannot be read", async () => {
    failing("fulltext.pdf", "EACCES");
    expect(await sync({ fix: true })).toMatchObject({
      missingFiles: [],
      unreadable: [{ filename: "fulltext.pdf", reason: "permission denied" }],
    });
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should take a file that was deleted since the folder was listed for missing", async () => {
    vi.mocked(fsPromises.stat).mockImplementation((async (path: string, options?: never) => {
      if (String(path).endsWith("fulltext.pdf")) fs.rmSync(path, { force: true });
      return actual.stat(path, options);
    }) as never);
    const result = await sync();
    expect(result).toMatchObject({ missingFiles: ["fulltext.pdf"], unreadable: [] });
    expect(result.folderNames).toEqual([]);
  });

  it("should not remove an entry whose file appeared meanwhile, though it cannot be read", async () => {
    record(FULLTEXT, MMC1);
    beforeTheLock(() => putBrokenLink("Supplement-MMC1.pdf"));
    const result = await sync({ fix: true });
    expect(result.error).toContain("changed meanwhile");
    expect(files()).toEqual([FULLTEXT, MMC1]);
  });
});

describe("attach sync and a folder that cannot be read", () => {
  const refuse = () =>
    vi
      .mocked(fsPromises.readdir)
      .mockRejectedValue(Object.assign(new Error("EIO: i/o error"), { code: "EIO" }));

  it("should name the folder and the reason, and change nothing", async () => {
    refuse();
    expect(await sync({ yes: true, fix: true })).toMatchObject({
      success: false,
      missingFiles: [],
      error: `Cannot read the attachments directory ${DIRECTORY}: the drive reported an error`,
    });
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should change nothing if it cannot be read under the lock", async () => {
    record(FULLTEXT, MMC1);
    beforeTheLock(refuse);
    const result = await sync({ fix: true });
    expect(result.error).toBe(
      `Cannot read the attachments directory ${DIRECTORY}: the drive reported an error. Nothing was changed`
    );
    expect(files()).toEqual([FULLTEXT, MMC1]);
  });

  it("should not call a broken link or a file a folder that does not exist", async () => {
    fs.rmSync(folder, { recursive: true });
    expect((await sync()).error).toBe(`Attachments directory does not exist: ${DIRECTORY}`);
    fs.symlinkSync(join(base, "gone"), folder, "junction");
    expect((await sync()).error).toContain(`${DIRECTORY}: a broken link`);
    fs.unlinkSync(folder);
    fs.writeFileSync(folder, "");
    expect((await sync()).error).toContain(`${DIRECTORY}: it is not a folder`);
  });
});

describe("attach sync and what the caller saw before (`seen`)", () => {
  const OPTIONS = { ...RENAMING, fix: true };
  beforeEach(() => put("mmc1.pdf"));

  it.each([true, false])(
    "should neither rename nor record a new file that cannot be read now (seen: %s)",
    async (isSeenGiven) => {
      put("supplement-z.csv");
      const seen = await sync();
      failing("mmc1.pdf", "EIO");
      const result = await sync({ ...OPTIONS, ...(isSeenGiven && { seen }) });
      expect(result).toMatchObject({ success: true, unreadable: [{ filename: "mmc1.pdf" }] });
      expect(inFolder()).toEqual(["fulltext.pdf", "mmc1.pdf", "supplement-z.csv"]);
      expect(files()?.map((f) => f.filename)).toEqual(["fulltext.pdf", "supplement-z.csv"]);
      if (!isSeenGiven) return;
      expect(result.leftOut).toEqual([
        { filename: "mmc1.pdf", reason: "it cannot be read now: the drive reported an error" },
      ]);
    }
  );

  it("should not record a new file that was not seen, nor remove such an entry", async () => {
    record(FULLTEXT, MMC1);
    put(MMC1.filename);
    const seen = await sync();
    put("late.pdf");
    fs.unlinkSync(join(folder, MMC1.filename));
    const result = await sync({ yes: true, fix: true, seen });
    expect(result.leftOut?.map((f) => f.filename)).toEqual(["late.pdf", MMC1.filename]);
    expect(files()?.map((f) => f.filename)).toEqual(["fulltext.pdf", MMC1.filename, "mmc1.pdf"]);
  });

  it("should say that a missing file is there again, and that a new one is gone", async () => {
    record(FULLTEXT, MMC1);
    const seen = await sync();
    put(MMC1.filename);
    fs.unlinkSync(join(folder, "mmc1.pdf"));
    const result = await sync({ yes: true, fix: true, seen });
    expect(result).toMatchObject({
      applied: false,
      leftOut: [
        { filename: "mmc1.pdf", reason: "it is not in the folder any more" },
        { filename: MMC1.filename, reason: "its file is there now, so its entry is kept" },
      ],
    });
  });

  it("should leave out a changed name that was not seen", async () => {
    const seen = await sync();
    fs.renameSync(join(folder, "fulltext.pdf"), join(folder, "Fulltext.pdf"));
    const result = await sync({ yes: true, seen });
    expect(result.leftOut?.map((f) => f.filename)).toEqual(["Fulltext.pdf"]);
    expect(files()?.[0]).toEqual(FULLTEXT);
  });

  it("should not complain about files that another command recorded or corrected", async () => {
    const seen = await sync();
    record(FULLTEXT, { filename: "mmc1.pdf", role: "supplement" });
    expect(await sync({ ...OPTIONS, seen })).toMatchObject({ applied: false, leftOut: [] });
  });
});

describe("attach sync and a file that cannot be checked while renames are prepared", () => {
  beforeEach(() => put("mmc1.pdf"));

  it.each([1, 2])("should change nothing and leave no copies (lstat %i of the file)", async (n) => {
    put("a.csv");
    let calls = 0;
    vi.mocked(fsPromises.lstat).mockImplementation((async (path: string, options?: never) => {
      if (String(path).endsWith("mmc1.pdf") && ++calls === n) {
        throw Object.assign(new Error("EIO: i/o error, lstat"), { code: "EIO" });
      }
      return actual.lstat(path, options);
    }) as never);
    const renames = { "a.csv": "supplement-a.csv", ...RENAMING.renames };
    expect(await sync({ yes: true, renames })).toMatchObject({
      success: false,
      error: "Cannot check mmc1.pdf: the drive reported an error. Nothing was changed",
    });
    expect(inFolder()).toEqual(["a.csv", "fulltext.pdf", "mmc1.pdf"]);
    expect(files()).toEqual([FULLTEXT]);
  });
});

describe("attach sync --fix and special missing files", () => {
  it("should remove the entry of a missing file if a folder has its name", async () => {
    record(FULLTEXT, MMC1);
    fs.mkdirSync(join(folder, MMC1.filename));
    expect(await sync({ fix: true })).toMatchObject({ removedFiles: [MMC1.filename] });
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should keep differing entries if an unreadable entry may be their file", async () => {
    const list = [FULLTEXT, MMC1, { ...MMC1, label: "x" }];
    record(...list);
    putBrokenLink("Supplement-MMC1.pdf");
    expect(await sync({ fix: true })).toMatchObject({ missingFiles: [], applied: false });
    expect(files()).toEqual(list);
  });
});

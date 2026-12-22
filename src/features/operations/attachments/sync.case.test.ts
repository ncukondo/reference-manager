/**
 * `attach sync` and a file whose name changed only in letter case or Unicode form (#188). The files
 * are renamed in a real folder, so on macOS and Windows (in CI) the file system ignores case.
 */

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { AttachmentFile } from "../../attachments/types.js";
import { type SyncAttachmentOptions, syncAttachments } from "./sync.js";

const DIRECTORY = "a-dir";

/** Whether the temporary folder tells names apart that differ only in case */
const isCaseSensitive = (() => {
  const dir = fs.mkdtempSync(join(tmpdir(), "attach-sync-case-"));
  fs.writeFileSync(join(dir, "a"), "");
  const result = !fs.existsSync(join(dir, "A"));
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
})();

let base: string;
let folder: string;
let library: InMemoryLibrary;

const files = () => library.items[0]?.custom?.attachments?.files ?? [];
const inFolder = () => fs.readdirSync(folder).sort();
const put = (name: string) => fs.writeFileSync(join(folder, name), name);
const move = (from: string, to: string) => fs.renameSync(join(folder, from), join(folder, to));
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

/** Run `meanwhile` after the checks of sync, before it takes the lock. */
function beforeTheLock(meanwhile: () => Promise<void> | void) {
  const write = library.write.bind(library);
  let done = false;
  library.write = (async (change, steps) => {
    if (!done) {
      done = true;
      await meanwhile();
    }
    return write(change, steps);
  }) as typeof library.write;
}

/** Another command changes the list */
const recordMeanwhile = (list: AttachmentFile[]) =>
  library.changeAfterFind((draft) => draft.update("a", withFiles(list)));

const FULLTEXT: AttachmentFile = { filename: "fulltext.pdf", role: "fulltext" };
const TABLE: AttachmentFile = {
  filename: "supplement-table.csv",
  role: "supplement",
  label: "Table S1",
};
const CHANGED = { recordedAs: "fulltext.pdf", filename: "Fulltext.pdf" };

beforeEach(() => {
  base = fs.mkdtempSync(join(tmpdir(), "attach-sync-case-"));
  folder = join(base, DIRECTORY);
  fs.mkdirSync(folder);
  put("fulltext.pdf");
  record(FULLTEXT);
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

it.runIf(process.env.CI && ["darwin", "win32"].includes(process.platform))(
  "should run on a file system that ignores case in CI on macOS and Windows",
  () => {
    expect(isCaseSensitive).toBe(false);
  }
);

describe("attach sync and a name that changed only in case", () => {
  beforeEach(() => move("fulltext.pdf", "Fulltext.pdf"));

  it("should report it as neither new nor missing, and change nothing in a dry run", async () => {
    const result = await sync();
    expect(result).toMatchObject({
      success: true,
      applied: false,
      newFiles: [],
      missingFiles: [],
      changedNames: [CHANGED],
    });
    expect(result).not.toHaveProperty("correctedNames");
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should record the name of the file with --yes, and keep the file", async () => {
    const result = await sync({ yes: true });
    expect(result).toMatchObject({
      success: true,
      applied: true,
      addedFiles: [],
      correctedNames: [CHANGED],
    });
    expect(files()).toEqual([{ filename: "Fulltext.pdf", role: "fulltext" }]);
    expect(inFolder()).toEqual(["Fulltext.pdf"]);
    expect(await sync()).toMatchObject({ newFiles: [], missingFiles: [], changedNames: [] });
  });

  it("should keep label, order and the other entries, and add new files too", async () => {
    put("supplement-table.csv");
    move("supplement-table.csv", "Supplement-Table.csv");
    put("notes.md");
    put("draft-v1.pdf");
    record(TABLE, FULLTEXT, { filename: "notes.md", role: "notes" });

    const result = await sync({ yes: true });

    expect(result.success).toBe(true);
    expect(files()).toEqual([
      { ...TABLE, filename: "Supplement-Table.csv" },
      { filename: "Fulltext.pdf", role: "fulltext" },
      { filename: "notes.md", role: "notes" },
      { filename: "draft-v1.pdf", role: "draft", label: "v1" },
    ]);
  });

  it("should neither remove nor correct the entry with --fix alone", async () => {
    const result = await sync({ fix: true });
    expect(result).toMatchObject({ success: true, applied: false, changedNames: [CHANGED] });
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should remove only the missing entries with --fix", async () => {
    record(FULLTEXT, TABLE);
    const result = await sync({ fix: true });
    expect(result).toMatchObject({ success: true, removedFiles: ["supplement-table.csv"] });
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should do both with --yes --fix", async () => {
    record(FULLTEXT, TABLE);
    const result = await sync({ yes: true, fix: true });
    expect(result).toMatchObject({
      removedFiles: ["supplement-table.csv"],
      correctedNames: [CHANGED],
    });
    expect(files()).toEqual([{ filename: "Fulltext.pdf", role: "fulltext" }]);
  });

  it("should correct names and add files separately on request", async () => {
    put("notes.md");
    await sync({ yes: true, correctNames: false });
    expect(files().map((f) => f.filename)).toEqual(["fulltext.pdf", "notes.md"]);

    put("draft-v1.pdf");
    await sync({ correctNames: true });
    expect(files().map((f) => f.filename)).toEqual(["Fulltext.pdf", "notes.md"]);
  });

  it("should not rename the file, whatever `renames` says", async () => {
    // The caller saw a new file: the recorded name disappeared only after that
    await sync({
      yes: true,
      renames: { "Fulltext.pdf": "supplement-Fulltext.pdf" },
      roleOverrides: { "Fulltext.pdf": { role: "supplement" } },
    });
    expect(files()).toEqual([{ filename: "Fulltext.pdf", role: "fulltext" }]);
    expect(inFolder()).toEqual(["Fulltext.pdf"]);
  });

  it("should refuse a second fulltext, naming the file as it is now", async () => {
    put("fulltext-v2.pdf");
    const result = await sync({ yes: true });
    expect(result.error).toBe(
      "Cannot record fulltext-v2.pdf as fulltext: a fulltext PDF is already recorded (Fulltext.pdf). Nothing was changed"
    );
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should remove a missing entry although another entry has the file (left by 0.39.0)", async () => {
    // The name is found on a file system that ignores case, but the folder does not list it
    const supplement = { filename: "Fulltext.pdf", role: "supplement" };
    record(FULLTEXT, supplement);
    const result = await sync({ yes: true, fix: true });
    expect(result).toMatchObject({ success: true, removedFiles: ["fulltext.pdf"] });
    expect(files()).toEqual([supplement]);
    expect(inFolder()).toEqual(["Fulltext.pdf"]);
  });
});

describe("attach sync and a name that changed only in Unicode form", () => {
  it("should record the name that the folder gives", async () => {
    put("notes-e\u0301.md");
    // Some file systems normalize names themselves
    const name = inFolder().find((n) => n.startsWith("notes-")) as string;
    const other = name.normalize("NFC") === name ? name.normalize("NFD") : name.normalize("NFC");
    record(FULLTEXT, { filename: other, role: "notes", label: "x" });

    const result = await sync({ yes: true, fix: true });

    expect(result).toMatchObject({ success: true, newFiles: [], missingFiles: [] });
    expect(files()).toEqual([FULLTEXT, { filename: name, role: "notes", label: "x" }]);
  });
});

describe("attach sync and names that fit more than once", () => {
  it.runIf(isCaseSensitive)("should take two files for different files", async () => {
    put("Fulltext.pdf");
    expect(await sync()).toMatchObject({
      newFiles: [{ filename: "Fulltext.pdf" }],
      missingFiles: [],
      changedNames: [],
    });

    record({ filename: "FULLTEXT.pdf", role: "fulltext" });
    const result = await sync();
    expect(result).toMatchObject({ missingFiles: ["FULLTEXT.pdf"], changedNames: [] });
    expect(result.newFiles).toHaveLength(2);
  });

  it("should give the files that are similar to missing ones, not for really missing ones", async () => {
    move("fulltext.pdf", "Fulltext.pdf");
    record(FULLTEXT, { filename: "Fulltext.pdf", role: "supplement" }, TABLE);
    const similarFiles = [CHANGED];
    expect(await sync()).toMatchObject({
      missingFiles: ["fulltext.pdf", "supplement-table.csv"],
      similarFiles,
    });
    expect(await sync({ fix: true })).toMatchObject({
      removedFiles: ["fulltext.pdf", "supplement-table.csv"],
      similarFiles,
    });
    expect((await sync()).similarFiles).toEqual([]);
  });

  it("should give no similar file for one that is taken for the same file", async () => {
    move("fulltext.pdf", "Fulltext.pdf");
    expect(await sync()).toMatchObject({ changedNames: [CHANGED], similarFiles: [] });
  });

  it.runIf(isCaseSensitive)("should give several similar files", async () => {
    move("fulltext.pdf", "Fulltext.pdf");
    put("FULLTEXT.pdf");
    expect((await sync()).similarFiles).toEqual([
      { recordedAs: "fulltext.pdf", filename: "FULLTEXT.pdf" },
      CHANGED,
    ]);
  });

  it("should take the file for a new one if two entries fit, and remove these with --fix", async () => {
    move("fulltext.pdf", "Fulltext.pdf");
    record(FULLTEXT, { filename: "FULLTEXT.pdf", role: "supplement" });
    const result = await sync({ yes: true, fix: true });
    expect(result).toMatchObject({
      success: true,
      missingFiles: ["fulltext.pdf", "FULLTEXT.pdf"],
      changedNames: [],
    });
    expect(files()).toEqual([{ filename: "Fulltext.pdf", role: "fulltext" }]);
  });
});

describe("attach sync and a changed name, with changes made meanwhile", () => {
  beforeEach(() => move("fulltext.pdf", "Fulltext.pdf"));

  async function expectChangedMeanwhile(options: Partial<SyncAttachmentOptions> = { yes: true }) {
    const before = inFolder();
    const result = await sync(options);
    expect(result.success).toBe(false);
    expect(result.error).toContain("changed meanwhile");
    return before;
  }

  it.each([
    ["renamed back", () => move("Fulltext.pdf", "fulltext.pdf")],
    ["renamed again", () => move("Fulltext.pdf", "FULLTEXT.pdf")],
    ["deleted", () => fs.unlinkSync(join(folder, "Fulltext.pdf"))],
  ])("should change nothing if the file was %s", async (_, meanwhile) => {
    beforeTheLock(meanwhile);
    await expectChangedMeanwhile();
    expect(files()).toEqual([FULLTEXT]);
  });

  it.runIf(isCaseSensitive)("should change nothing if another file fits now", async () => {
    beforeTheLock(() => put("FULLTEXT.pdf"));
    await expectChangedMeanwhile();
    expect(files()).toEqual([FULLTEXT]);
  });

  it("should change nothing if the entry was removed", async () => {
    recordMeanwhile([TABLE]);
    await expectChangedMeanwhile();
    expect(files()).toEqual([TABLE]);
  });

  it("should change nothing if another entry fits now", async () => {
    const list = [FULLTEXT, { filename: "FULLTEXT.pdf", role: "supplement" }];
    recordMeanwhile(list);
    await expectChangedMeanwhile();
    expect(files()).toEqual(list);
  });

  it("should succeed if another sync corrected the name, and keep the new role", async () => {
    const corrected = { filename: "Fulltext.pdf", role: "fulltext", label: "theirs" };
    recordMeanwhile([corrected]);
    const result = await sync({ yes: true });
    expect(result).toMatchObject({ success: true, correctedNames: [] });
    expect(files()).toEqual([corrected]);
  });

  it("should not remove a missing entry whose file came back under a changed name", async () => {
    record({ filename: "Fulltext.pdf", role: "fulltext" }, TABLE);
    beforeTheLock(() => put("Supplement-Table.csv"));
    await expectChangedMeanwhile({ fix: true });
    expect(files()).toHaveLength(2);
  });

  it("should not record a new file that is the file of an entry added meanwhile", async () => {
    record();
    recordMeanwhile([FULLTEXT]);
    await expectChangedMeanwhile({
      yes: true,
      roleOverrides: { "Fulltext.pdf": { role: "supplement" } },
    });
    expect(files()).toEqual([FULLTEXT]);
    expect(inFolder()).toEqual(["Fulltext.pdf"]);
  });
});

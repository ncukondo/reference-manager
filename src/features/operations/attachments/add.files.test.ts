/**
 * The order of the file operations of `attach add` (ADR-018, section 4): whatever fails, no file is
 * lost, and a file that is not recorded is not left behind.
 */

import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { AttachmentFile } from "../../attachments/types.js";
import { type AddAttachmentOptions, addAttachment } from "./add.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, rename: vi.fn(original.rename), unlink: vi.fn(original.unlink) };
});

// A folder that does not answer gets 0.3 s here instead of 5 s
vi.mock("../../attachments/file-steps.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../attachments/file-steps.js")>();
  class TimeLimit extends original.TimeLimit {
    constructor(folder: string) {
      super(folder, 300);
    }
  }
  return { ...original, TimeLimit };
});

const UUID = uuidOf("a");
const DIRECTORY = "a-dir";

let base: string;
let folder: string;
let source: string;
let library: InMemoryLibrary;
let actualRename: typeof fsPromises.rename;
let actualUnlink: typeof fsPromises.unlink;

const files = (...list: AttachmentFile[]) => ({ directory: DIRECTORY, files: list });
const reference = (list: AttachmentFile[] = []): CslItem => ({
  id: "a",
  type: "book",
  custom: { uuid: UUID, ...(list.length > 0 && { attachments: files(...list) }) },
});
const recorded = () => library.items[0]?.custom?.attachments?.files.map((f) => f.filename) ?? [];
const inFolder = () => (fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []);
const content = (name: string) => fs.readFileSync(join(folder, name), "utf-8");

function add(options: Partial<AddAttachmentOptions> = {}) {
  return addAttachment(library, {
    identifier: "a",
    filePath: source,
    role: "supplement",
    attachmentsDirectory: base,
    ...options,
  });
}

/** Make the next rename to this name fail, or do something else instead */
function onRenameTo(name: string, action: () => Promise<void>) {
  vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
    if (String(to).endsWith(name)) {
      vi.mocked(fsPromises.rename).mockImplementation(actualRename);
      return action();
    }
    return actualRename(from, to);
  });
}

const failure = (code: string) => Object.assign(new Error(`${code}: refused`), { code });

beforeEach(async () => {
  const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
  actualRename = actual.rename;
  actualUnlink = actual.unlink;
  base = fs.mkdtempSync(join(tmpdir(), "attach-add-files-"));
  folder = join(base, DIRECTORY);
  source = join(base, "source.pdf");
  fs.writeFileSync(source, "new");
  library = new InMemoryLibrary([reference()]);
});

afterEach(() => {
  vi.mocked(fsPromises.rename).mockImplementation(actualRename);
  vi.mocked(fsPromises.unlink).mockImplementation(actualUnlink);
  fs.rmSync(base, { recursive: true, force: true });
});

describe("attach add: a new file", () => {
  beforeEach(() => {
    library = new InMemoryLibrary([
      { ...reference(), custom: { uuid: UUID, attachments: files() } },
    ]);
    fs.mkdirSync(folder);
  });

  it("should record it and leave no temporary file", async () => {
    const result = await add();
    expect(result).toMatchObject({ success: true, filename: "supplement.pdf" });
    expect(recorded()).toEqual(["supplement.pdf"]);
    expect(inFolder()).toEqual(["supplement.pdf"]);
    expect(content("supplement.pdf")).toBe("new");
  });

  it("should remove the new file if saving fails, and keep the source of --move", async () => {
    library.saveError = new Error("ENOSPC: no space left on device");
    await expect(add({ move: true })).rejects.toThrow("ENOSPC");
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual([]);
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });

  it("should save nothing if the rename fails, and keep the source of --move", async () => {
    onRenameTo("supplement.pdf", () => Promise.reject(failure("EACCES")));
    const result = await add({ move: true });
    expect(result).toMatchObject({ success: false });
    expect(result.error).toContain("EACCES");
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual([]);
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });

  it("should refuse an unrecorded file of that name without --force", async () => {
    fs.writeFileSync(join(folder, "supplement.pdf"), "theirs");
    const result = await add();
    expect(result).toMatchObject({
      success: false,
      requiresConfirmation: true,
      existingFile: "supplement.pdf",
      isUnrecorded: true,
    });
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual(["supplement.pdf"]);
    expect(content("supplement.pdf")).toBe("theirs");
  });

  it("should refuse a file of that name that appears during the copy", async () => {
    onRenameTo("supplement.pdf", async () => {
      throw failure("EEXIST");
    });
    const result = await add();
    expect(result).toMatchObject({
      success: false,
      requiresConfirmation: true,
      isUnrecorded: true,
    });
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual([]);
  });

  it("should replace an unrecorded file of that name with --force", async () => {
    fs.writeFileSync(join(folder, "supplement.pdf"), "theirs");
    const result = await add({ force: true });
    expect(result).toMatchObject({ success: true, filename: "supplement.pdf", overwritten: true });
    expect(recorded()).toEqual(["supplement.pdf"]);
    expect(inFolder()).toEqual(["supplement.pdf"]);
    expect(content("supplement.pdf")).toBe("new");
  });

  it("should delete the source of --move last", async () => {
    const result = await add({ move: true });
    expect(result).toMatchObject({ success: true });
    expect(fs.existsSync(source)).toBe(false);
    expect(content("supplement.pdf")).toBe("new");
  });

  it("should say so if the source of --move cannot be deleted", async () => {
    vi.mocked(fsPromises.unlink).mockImplementation(async (path) => {
      if (String(path) === source) throw failure("EBUSY");
      return actualUnlink(path);
    });
    const result = await add({ move: true });
    expect(result).toMatchObject({ success: true, filename: "supplement.pdf" });
    expect(result.warning).toBe(`The source ${source} was not deleted: EBUSY: refused`);
    expect(recorded()).toEqual(["supplement.pdf"]);
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });
});

describe("attach add --force: replacing a recorded file", () => {
  const old: AttachmentFile = { filename: "supplement.pdf", role: "supplement" };

  beforeEach(() => {
    library = new InMemoryLibrary([reference([old])]);
    fs.mkdirSync(folder);
    fs.writeFileSync(join(folder, "supplement.pdf"), "old");
  });

  it("should replace it", async () => {
    const result = await add({ force: true, label: undefined });
    expect(result).toMatchObject({ success: true, overwritten: true });
    expect(inFolder()).toEqual(["supplement.pdf"]);
    expect(content("supplement.pdf")).toBe("new");
  });

  it("should keep the old file if saving fails", async () => {
    // Saved only if the entry changes
    library = new InMemoryLibrary([reference([{ ...old, label: "Old" }])]);
    library.saveError = new Error("ENOSPC: no space left on device");
    await expect(add({ force: true, move: true })).rejects.toThrow("ENOSPC");
    expect(inFolder()).toEqual(["supplement.pdf"]);
    expect(content("supplement.pdf")).toBe("old");
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });

  it("should keep the old file and the new one beside it if the rename fails", async () => {
    // As on Windows while a viewer has the old file open
    onRenameTo("supplement.pdf", () => Promise.reject(failure("EBUSY")));
    const result = await add({ force: true, move: true });
    expect(result.success).toBe(false);
    expect(content("supplement.pdf")).toBe("old");
    const kept = inFolder().filter((name) => name !== "supplement.pdf");
    expect(kept).toHaveLength(1);
    expect(content(kept[0] as string)).toBe("new");
    expect(result.error).toContain(join(folder, kept[0] as string));
    expect(result.error).toContain("EBUSY");
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });

  it("should leave the file itself unchanged with --move", async () => {
    const itself = join(folder, "supplement.pdf");
    const result = await add({ filePath: itself, force: true, move: true });
    expect(result).toMatchObject({ success: true });
    expect(inFolder()).toEqual(["supplement.pdf"]);
    expect(content("supplement.pdf")).toBe("old");
    expect(recorded()).toEqual(["supplement.pdf"]);
  });
});

describe("attach add when the file cannot be recorded", () => {
  // Without a list, the folder is created for the file
  const entriesOfBase = () => fs.readdirSync(base);

  it("should leave no copy and no folder if the reference was removed meanwhile", async () => {
    library.changeAfterFind((draft) => draft.remove("a"));
    const result = await add({ move: true });
    expect(result).toMatchObject({ success: false });
    expect(result.error).toContain("removed");
    expect(entriesOfBase()).toEqual(["source.pdf"]);
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });

  it("should leave no copy if the reference is ambiguous", async () => {
    // As in a hand-edited library
    library = new InMemoryLibrary([reference(), { id: "b", type: "book", custom: { uuid: UUID } }]);
    const result = await add({ identifier: "b" });
    expect(result).toMatchObject({ success: false });
    expect(entriesOfBase()).toEqual(["source.pdf"]);
  });

  it("should leave no copy if waiting for the lock is interrupted", async () => {
    library.write = async () => {
      throw new Error("Interrupted by SIGINT. The change was not saved");
    };
    await expect(add({ move: true })).rejects.toThrow("Interrupted");
    expect(entriesOfBase()).toEqual(["source.pdf"]);
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
  });
});

describe("attach add with a folder that does not answer", () => {
  it("should end with an unknown result and touch no more files", async () => {
    library = new InMemoryLibrary([
      { ...reference(), custom: { uuid: UUID, attachments: files() } },
    ]);
    let answer: () => void = () => {};
    onRenameTo(
      "supplement.pdf",
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        })
    );
    const result = await add({ move: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain("did not answer within 0.3 s. The result is unknown");
    expect(recorded()).toEqual([]);
    expect(fs.readFileSync(source, "utf-8")).toBe("new");
    answer();
  });
});

/**
 * Attachment operations change the list of the reference as it is when they write, not as they read
 * it: another command may have changed it in between (ADR-018, section 3).
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../../core/csl-json/types.js";
import type { LibraryDraft } from "../../../core/library-interface.js";
import type { AttachmentFile, Attachments } from "../../attachments/types.js";
import { addAttachment } from "./add.js";
import { detachAttachment } from "./detach.js";
import { openAttachment } from "./open.js";
import { syncAttachments } from "./sync.js";

const UUID = uuidOf("a");
const DIRECTORY = "a-dir";

let base: string;
let library: InMemoryLibrary;

const file = (filename: string, role = "notes"): AttachmentFile => ({ filename, role });
const listOf = (...files: AttachmentFile[]): Attachments => ({ directory: DIRECTORY, files });
const filenames = () => library.items[0]?.custom?.attachments?.files.map((f) => f.filename);

/** Set the list as another command would */
const setList = (attachments: Attachments | undefined) => (draft: LibraryDraft) =>
  draft.update("a", { custom: { attachments } } as Partial<CslItem>);

async function createFiles(...names: string[]) {
  for (const name of names) await writeFile(join(base, DIRECTORY, name), name);
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "attachments-concurrent-"));
  library = new InMemoryLibrary([
    { id: "a", type: "book", custom: { uuid: UUID, attachments: listOf(file("notes-old.md")) } },
  ]);
  await mkdir(join(base, DIRECTORY));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("attachment operations after another command has changed the list", () => {
  it("add keeps a file that was added meanwhile", async () => {
    const source = join(base, "source.md");
    await writeFile(source, "x");
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-theirs.md"))));

    const result = await addAttachment(library, {
      identifier: "a",
      filePath: source,
      role: "notes",
      label: "ours",
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(true);
    expect(filenames()).toEqual(["notes-old.md", "notes-theirs.md", "notes-ours.md"]);
  });

  it("add replaces an entry of the same name that was added meanwhile", async () => {
    const source = join(base, "source.md");
    await writeFile(source, "x");
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-ours.md"))));

    const result = await addAttachment(library, {
      identifier: "a",
      filePath: source,
      role: "notes",
      label: "ours",
      attachmentsDirectory: base,
    });

    expect(result).toMatchObject({ success: true, overwritten: true });
    expect(filenames()).toEqual(["notes-old.md", "notes-ours.md"]);
  });

  it("add starts a list again if all entries were detached meanwhile", async () => {
    const source = join(base, "source.md");
    await writeFile(source, "x");
    library.changeAfterFind(setList(undefined));

    const result = await addAttachment(library, {
      identifier: "a",
      filePath: source,
      role: "notes",
      label: "ours",
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(true);
    expect(library.items[0]?.custom?.attachments).toEqual(
      listOf({ ...file("notes-ours.md"), label: "ours" })
    );
  });

  it("add refuses a second fulltext of one format that was added meanwhile, and leaves no copy", async () => {
    const source = join(base, "source.pdf");
    await writeFile(source, "x");
    library.changeAfterFind(setList(listOf(file("fulltext-other.pdf", "fulltext"))));

    const result = await addAttachment(library, {
      identifier: "a",
      filePath: source,
      role: "fulltext",
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe("A fulltext PDF already exists. Nothing was added.");
    expect(filenames()).toEqual(["fulltext-other.pdf"]);
    expect(await readdir(join(base, DIRECTORY))).toEqual([]);
  });

  it("add says so if the reference was removed meanwhile", async () => {
    const source = join(base, "source.md");
    await writeFile(source, "x");
    library.changeAfterFind((draft) => draft.remove("a"));

    const result = await addAttachment(library, {
      identifier: "a",
      filePath: source,
      role: "notes",
      attachmentsDirectory: base,
    });

    expect(result).toMatchObject({ success: false, error: expect.stringContaining("removed") });
  });

  it("add ends each sentence once when the reference is ambiguous", async () => {
    const source = join(base, "source.md");
    await writeFile(source, "x");
    // A library that has the uuid twice, as `ref add` of an export did before
    library = new InMemoryLibrary([
      ...library.items,
      { id: "copy", type: "book", custom: { uuid: UUID } },
    ]);

    const result = await addAttachment(library, {
      identifier: "a",
      filePath: source,
      role: "notes",
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("References a, copy have the same uuid");
    expect(result.error).toContain("it gets a new uuid. Nothing was added.");
    expect(result.error).not.toContain("..");
  });

  it("detach keeps a file that was added meanwhile", async () => {
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-theirs.md"))));

    const result = await detachAttachment(library, {
      identifier: "a",
      filename: "notes-old.md",
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(true);
    expect(filenames()).toEqual(["notes-theirs.md"]);
  });

  it("detach of the last entry keeps a file that was added meanwhile", async () => {
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-theirs.md"))));

    await detachAttachment(library, {
      identifier: "a",
      filename: "notes-old.md",
      removeFiles: true,
      attachmentsDirectory: base,
    });

    expect(filenames()).toEqual(["notes-theirs.md"]);
  });

  it("detach removes the entry if nothing is left", async () => {
    library.changeExternally(setList(listOf(file("notes-old.md"), file("notes-gone.md"))));
    library.changeAfterFind(setList(listOf(file("notes-old.md"))));

    await detachAttachment(library, {
      identifier: "a",
      role: "notes",
      all: true,
      attachmentsDirectory: base,
    });

    expect(library.items[0]?.custom).not.toHaveProperty("attachments");
  });

  it("sync keeps a file that was added meanwhile", async () => {
    await createFiles("notes-old.md", "notes-new.md");
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-theirs.md"))));

    const result = await syncAttachments(library, {
      identifier: "a",
      yes: true,
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(true);
    expect(filenames()).toEqual(["notes-old.md", "notes-theirs.md", "notes-new.md"]);
  });

  it("sync does not add a file twice that was recorded meanwhile", async () => {
    await createFiles("notes-old.md", "notes-new.md");
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-new.md"))));

    const result = await syncAttachments(library, {
      identifier: "a",
      yes: true,
      attachmentsDirectory: base,
    });

    expect(filenames()).toEqual(["notes-old.md", "notes-new.md"]);
    // Recorded by the other command, not by sync
    expect(result.addedFiles).toEqual([]);
  });

  it("sync --fix removes only the missing files from the current list", async () => {
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-theirs.md"))));

    await syncAttachments(library, { identifier: "a", fix: true, attachmentsDirectory: base });

    expect(filenames()).toEqual(["notes-theirs.md"]);
  });

  it("sync with renames renames the entry in the current list", async () => {
    await createFiles("notes-old.md", "Paper.md");
    library.changeAfterFind(setList(listOf(file("notes-old.md"), file("notes-theirs.md"))));

    await syncAttachments(library, {
      identifier: "a",
      yes: true,
      attachmentsDirectory: base,
      renames: { "Paper.md": "notes-paper.md" },
    });

    expect(filenames()).toEqual(["notes-old.md", "notes-theirs.md", "notes-paper.md"]);
    expect((await readdir(join(base, DIRECTORY))).sort()).toEqual([
      "notes-old.md",
      "notes-paper.md",
    ]);
  });

  it("sync records no second fulltext of a format that was recorded meanwhile (#154)", async () => {
    await createFiles("notes-old.md", "mmc1.pdf");
    library.changeAfterFind(
      setList(listOf(file("notes-old.md"), file("fulltext-theirs.pdf", "fulltext")))
    );

    const result = await syncAttachments(library, {
      identifier: "a",
      yes: true,
      attachmentsDirectory: base,
      roleOverrides: { "mmc1.pdf": { role: "fulltext" } },
      renames: { "mmc1.pdf": "fulltext-mmc1.pdf" },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("fulltext-theirs.pdf was changed meanwhile");
    expect(result.error).toContain("Nothing was changed");
    expect(filenames()).toEqual(["notes-old.md", "fulltext-theirs.pdf"]);
    expect((await readdir(join(base, DIRECTORY))).sort()).toEqual(["mmc1.pdf", "notes-old.md"]);
  });

  it("open keeps a list that was created meanwhile", async () => {
    library = new InMemoryLibrary([{ id: "a", type: "book", custom: { uuid: UUID } }]);
    library.changeAfterFind(setList(listOf(file("notes-theirs.md"))));

    const result = await openAttachment(library, {
      identifier: "a",
      print: true,
      attachmentsDirectory: base,
    });

    expect(result.success).toBe(true);
    expect(filenames()).toEqual(["notes-theirs.md"]);
  });
});

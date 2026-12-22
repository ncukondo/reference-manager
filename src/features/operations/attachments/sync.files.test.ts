/**
 * The order of the file operations of `attach sync` (ADR-018, section 4): a renamed file exists under
 * the name that the library records, whatever fails.
 */

import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import * as fileSteps from "../../attachments/file-steps.js";
import { asideName, temporaryName } from "../../attachments/file-steps.js";
import { addAttachment } from "./add.js";
import { type SyncAttachmentOptions, syncAttachments } from "./sync.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, rename: vi.fn(original.rename) };
});

vi.mock("../../attachments/file-steps.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../attachments/file-steps.js")>();
  return { ...original, deleteStaleWorkingFiles: vi.fn(original.deleteStaleWorkingFiles) };
});

const DIRECTORY = "a-dir";

let base: string;
let folder: string;
let library: InMemoryLibrary;
let actualRename: typeof fsPromises.rename;

const recorded = () => library.items[0]?.custom?.attachments?.files.map((f) => f.filename) ?? [];
const inFolder = () => fs.readdirSync(folder).sort();

function sync(options: Partial<SyncAttachmentOptions> = {}) {
  return syncAttachments(library, {
    identifier: "a",
    yes: true,
    attachmentsDirectory: base,
    roleOverrides: { "mmc1.pdf": { role: "supplement" } },
    renames: { "mmc1.pdf": "supplement.pdf" },
    ...options,
  });
}

beforeEach(async () => {
  actualRename = (await vi.importActual<typeof fsPromises>("node:fs/promises")).rename;
  base = fs.mkdtempSync(join(tmpdir(), "attach-sync-files-"));
  folder = join(base, DIRECTORY);
  fs.mkdirSync(folder);
  fs.writeFileSync(join(folder, "mmc1.pdf"), "content");
  library = new InMemoryLibrary([
    {
      id: "a",
      type: "book",
      custom: { uuid: uuidOf("a"), attachments: { directory: DIRECTORY, files: [] } },
    },
  ]);
});

afterEach(() => {
  vi.mocked(fsPromises.rename).mockImplementation(actualRename);
  fs.rmSync(base, { recursive: true, force: true });
});

describe("attach sync --yes with renames", () => {
  it("should record the new name and remove the old one", async () => {
    const result = await sync();
    expect(result).toMatchObject({ success: true, applied: true });
    expect(recorded()).toEqual(["supplement.pdf"]);
    expect(inFolder()).toEqual(["supplement.pdf"]);
  });

  it("should keep the old name if saving fails", async () => {
    library.saveError = new Error("ENOSPC: no space left on device");
    await expect(sync()).rejects.toThrow("ENOSPC");
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual(["mmc1.pdf"]);
    expect(fs.readFileSync(join(folder, "mmc1.pdf"), "utf-8")).toBe("content");
  });

  it("should keep the old name and save nothing if the new name cannot be created", async () => {
    vi.mocked(fsPromises.rename).mockImplementation(async (from, to) => {
      if (String(to).endsWith("supplement.pdf")) {
        throw Object.assign(new Error("EACCES: refused"), { code: "EACCES" });
      }
      return actualRename(from, to);
    });
    const result = await sync();
    expect(result.success).toBe(false);
    expect(result.error).toContain("EACCES");
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual(["mmc1.pdf"]);
  });

  it("should not replace a file that takes the new name meanwhile", async () => {
    // After the checks, before the lock
    const write = library.write.bind(library);
    library.write = ((change, steps) => {
      fs.writeFileSync(join(folder, "supplement.pdf"), "theirs");
      return write(change, steps);
    }) as typeof library.write;
    const result = await sync();
    expect(result.success).toBe(false);
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual(["mmc1.pdf", "supplement.pdf"]);
    expect(fs.readFileSync(join(folder, "supplement.pdf"), "utf-8")).toBe("theirs");
  });

  it("should rename a name that differs only in case", async () => {
    const result = await sync({
      roleOverrides: { "mmc1.pdf": { role: "other", label: "MMC1" } },
      renames: { "mmc1.pdf": "MMC1.pdf" },
    });
    expect(result).toMatchObject({ success: true });
    expect(recorded()).toEqual(["MMC1.pdf"]);
    expect(inFolder()).toEqual(["MMC1.pdf"]);
  });
});

describe("attach sync and the names of files that are being added or deleted", () => {
  it("should ignore them, and delete those older than a day", async () => {
    const names = [temporaryName(), asideName()];
    for (const name of names) fs.writeFileSync(join(folder, name), name);

    const result = await sync({ renames: {}, roleOverrides: {} });

    expect(result.newFiles.map((f) => f.filename)).toEqual(["mmc1.pdf"]);
    expect(recorded()).toEqual(["mmc1.pdf"]);
    expect(inFolder()).toEqual([...names, "mmc1.pdf"].sort());
    expect(fileSteps.deleteStaleWorkingFiles).toHaveBeenCalledWith(folder);
  });
});

describe("attach sync and changes made meanwhile by other commands", () => {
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
  const content = (name: string) => fs.readFileSync(join(folder, name), "utf-8");

  it("should not rename or delete a file that `attach add --force` recorded meanwhile", async () => {
    const source = join(base, "new.pdf");
    fs.writeFileSync(source, "new");
    beforeTheLock(async () => {
      const added = await addAttachment(library, {
        identifier: "a",
        filePath: source,
        role: "mmc1",
        force: true,
        attachmentsDirectory: base,
      });
      expect(added.success).toBe(true);
    });

    const result = await sync();

    expect(result.success).toBe(false);
    expect(result.error).toContain("changed meanwhile");
    expect(recorded()).toEqual(["mmc1.pdf"]);
    expect(inFolder()).toEqual(["mmc1.pdf"]);
    expect(content("mmc1.pdf")).toBe("new");
  });

  it("should not delete the old name if another file took it meanwhile", async () => {
    beforeTheLock(() => {
      fs.writeFileSync(join(base, "theirs.pdf"), "theirs");
      fs.renameSync(join(base, "theirs.pdf"), join(folder, "mmc1.pdf"));
    });

    const result = await sync();

    expect(result.success).toBe(false);
    expect(result.error).toContain("changed meanwhile");
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual(["mmc1.pdf"]);
    expect(content("mmc1.pdf")).toBe("theirs");
  });

  it("should not record a file that was deleted meanwhile", async () => {
    beforeTheLock(() => fs.unlinkSync(join(folder, "mmc1.pdf")));

    const result = await sync({ renames: {}, roleOverrides: {} });

    expect(result.success).toBe(false);
    expect(result.error).toContain("changed meanwhile");
    expect(recorded()).toEqual([]);
  });

  it("should not record a renamed file that was deleted meanwhile", async () => {
    beforeTheLock(() => fs.unlinkSync(join(folder, "mmc1.pdf")));

    const result = await sync();

    expect(result.success).toBe(false);
    expect(recorded()).toEqual([]);
    expect(inFolder()).toEqual([]);
  });

  it("should not drop the record of a missing file that was put back meanwhile", async () => {
    fs.unlinkSync(join(folder, "mmc1.pdf"));
    library = new InMemoryLibrary([
      {
        id: "a",
        type: "book",
        custom: {
          uuid: uuidOf("a"),
          attachments: { directory: DIRECTORY, files: [{ filename: "mmc1.pdf", role: "mmc1" }] },
        },
      },
    ]);
    beforeTheLock(() => fs.writeFileSync(join(folder, "mmc1.pdf"), "back"));

    const result = await sync({ yes: false, fix: true });

    expect(result.success).toBe(false);
    expect(result.error).toContain("changed meanwhile");
    expect(recorded()).toEqual(["mmc1.pdf"]);
  });
});

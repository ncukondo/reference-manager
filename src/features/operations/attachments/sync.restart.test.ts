/**
 * `Library.write()` runs the change again when another program changed the file under the lock
 * (ADR-018, section 1). The check for a second fulltext of a format runs with every run (#154).
 */

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uuidOf } from "../../../../test-fixtures/in-memory-library.js";
import { Library } from "../../../core/library.js";
import { syncAttachments } from "./sync.js";

const DIRECTORY = "a-dir";

let base: string;
let folder: string;
let libraryPath: string;

const reference = (files: { filename: string; role: string }[]) => ({
  id: "a",
  type: "book",
  custom: {
    uuid: uuidOf("a"),
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
    attachments: { directory: DIRECTORY, files },
  },
});
const recorded = () =>
  JSON.parse(fs.readFileSync(libraryPath, "utf-8"))[0].custom.attachments.files.map(
    (f: { filename: string }) => f.filename
  );

beforeEach(() => {
  base = fs.mkdtempSync(join(tmpdir(), "attach-sync-restart-"));
  folder = join(base, DIRECTORY);
  fs.mkdirSync(folder);
  fs.writeFileSync(join(folder, "mmc1.pdf"), "ours");
  libraryPath = join(base, "library.json");
  fs.writeFileSync(libraryPath, JSON.stringify([reference([])], null, 2));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe("attach sync when the change runs again under the lock", () => {
  it("records no second fulltext that another program recorded after the first run", async () => {
    const library = await Library.load(libraryPath);
    const write = library.write.bind(library);
    // After the first run of the change and its renames, before the save: the file changes
    library.write = ((change, steps = {}) =>
      write(change, {
        ...steps,
        beforeSave: async (result) => {
          await steps.beforeSave?.(result);
          const theirs = reference([{ filename: "fulltext-theirs.pdf", role: "fulltext" }]);
          fs.writeFileSync(libraryPath, JSON.stringify([theirs], null, 2));
        },
      })) as typeof library.write;

    const result = await syncAttachments(library, {
      identifier: "a",
      yes: true,
      attachmentsDirectory: base,
      roleOverrides: { "mmc1.pdf": { role: "fulltext" } },
      renames: { "mmc1.pdf": "fulltext-mmc1.pdf" },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("fulltext-theirs.pdf was changed meanwhile");
    expect(recorded()).toEqual(["fulltext-theirs.pdf"]);
    // The rename was taken back
    expect(fs.readdirSync(folder)).toEqual(["mmc1.pdf"]);
  });
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../config/defaults.js";
import { Library } from "../../core/library.js";
import { ReferenceCollection } from "../../core/reference-collection.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import type { ExecutionContext } from "../execution-context.js";
import { executeAdd, formatAddOutput } from "./add.js";

/** What the user reads when some entries of a file are invalid, with the real import code. */
describe("ref add text output for invalid entries", () => {
  let dir: string;
  let library: Library;

  const addAndFormat = async (input: string) => {
    const context: ExecutionContext = {
      mode: "local",
      library: new OperationsLibrary(library, defaultConfig.citation),
    };
    return formatAddOutput(await executeAdd({ inputs: [input], force: false }, context), false);
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "add-output-test-"));
    library = await Library.load(join(dir, "library.json"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it("should explain every problem", async () => {
    const file = join(dir, "refs.json");
    const entries = [
      { id: "good", type: "book", title: "Good" },
      { id: "bad", type: "book", volume: 12, page: null },
    ];
    await writeFile(file, JSON.stringify(entries), "utf-8");

    const output = await addAndFormat(file);

    expect(output).toContain('- good: "Good"');
    expect(output).toContain(
      '[bad] volume: expected string, received number → replace it with "12"'
    );
    expect(output).toContain(
      "[bad] page: expected string, received null → remove it or replace it with a string"
    );
    expect((await library.getAll()).map((i) => i.id)).toEqual(["good"]);
  });

  it("should explain an entry that the library rejects", async () => {
    const file = join(dir, "refs.bib");
    await writeFile(file, "@book{good, title={Good}}\n@book{bad, title={Bad}}", "utf-8");
    // BibTeX entries are not checked during import, so they reach the library
    const add = ReferenceCollection.prototype.add;
    vi.spyOn(ReferenceCollection.prototype, "add").mockImplementation(function (
      this: ReferenceCollection,
      item
    ) {
      const isBad = item.title === "Bad";
      return add.call(this, isBad ? { ...item, volume: 12 as unknown as string } : item);
    });

    const output = await addAndFormat(file);

    expect(output).toContain('"Good"');
    expect(output).toContain(
      '[bad] volume: expected string, received number → replace it with "12"'
    );
  });
});

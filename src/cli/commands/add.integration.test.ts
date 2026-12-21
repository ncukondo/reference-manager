import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../config/defaults.js";
import type { Config } from "../../config/schema.js";
import { Library } from "../../core/library.js";
import type { ILibraryOperations } from "../../features/operations/library-operations.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import { createAddRoute } from "../../server/routes/add.js";
import type { ExecutionContext } from "../execution-context.js";
import { ServerClient } from "../server-client.js";
import { executeAdd, formatAddOutput } from "./add.js";

/** What the user reads when some entries of a file are invalid, with the real import code. */
describe("ref add text output for invalid entries", () => {
  let dir: string;
  let library: Library;

  const contexts: Record<ExecutionContext["mode"], () => ILibraryOperations> = {
    local: () => new OperationsLibrary(library, defaultConfig.citation),
    server: () => {
      const config: Config = {
        ...defaultConfig,
        attachments: { ...defaultConfig.attachments, directory: join(dir, "attachments") },
      };
      const route = createAddRoute(library, config);
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
        route.fetch(new Request(url.replace("/api/add", ""), init))
      );
      return new ServerClient("http://localhost");
    },
  };

  const add = async (mode: ExecutionContext["mode"], input: string) => {
    const context = { mode, library: contexts[mode]() };
    return formatAddOutput(await executeAdd({ inputs: [input], force: false }, context), false);
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "add-output-test-"));
    library = await Library.load(join(dir, "library.json"));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  it.each(["local", "server"] as const)("should explain every problem (%s)", async (mode) => {
    const file = join(dir, "refs.json");
    const entries = [
      { id: "good", type: "book", title: "Good" },
      { id: "bad", type: "book", volume: 12, page: null },
    ];
    await writeFile(file, JSON.stringify(entries), "utf-8");

    const output = await add(mode, file);

    expect(output).toContain('- good: "Good"');
    expect(output).toContain(
      '[bad] volume: expected string, received number → replace it with "12"'
    );
    expect(output).toContain(
      "[bad] page: expected string, received null → remove it or replace it with a string"
    );
    expect((await library.getAll()).map((i) => i.id)).toEqual(["good"]);
  });

  it.each(["local", "server"] as const)(
    "should explain an entry that the library rejects (%s)",
    async (mode) => {
      const file = join(dir, "refs.bib");
      await writeFile(file, "@book{good, title={Good}}\n@book{bad, title={Bad}}", "utf-8");
      // BibTeX entries are not checked during import, so they reach Library.add
      const originalAdd = library.add.bind(library);
      vi.spyOn(library, "add").mockImplementation((item) =>
        originalAdd(item.title === "Bad" ? { ...item, volume: 12 as unknown as string } : item)
      );

      const output = await add(mode, file);

      expect(output).toContain('"Good"');
      expect(output).toContain(
        '[bad] volume: expected string, received number → replace it with "12"'
      );
    }
  );
});

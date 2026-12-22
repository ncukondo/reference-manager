/**
 * The actions of `ref search -t` on references whose id, or id and uuid, another one has (#156).
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { OperationsLibrary } from "../../features/operations/operations-library.js";
import type { ExecutionContext } from "../execution-context.js";
import { executeSideEffectAction } from "./search.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";

const reference = (id: string, title: string, uuid?: string): CslItem => ({
  id,
  type: "book",
  title,
  ...(uuid && { custom: { uuid, created_at: "", timestamp: "" } }),
});

describe("search -t actions on references with the same id", () => {
  let tempDir: string;
  let libraryPath: string;
  let stderr: string;

  /** As the TUI does: the selected items come from the library that the command has read. */
  const removeSelected = async (titles: string[]) => {
    const library = await Library.load(libraryPath);
    const config = {
      attachments: { directory: path.join(tempDir, "attachments") },
      backup: { directory: path.join(tempDir, "backups") },
    } as Config;
    const items = (await library.getAll()).filter((item) => titles.includes(item.title ?? ""));
    const context = { library: new OperationsLibrary(library) } as unknown as ExecutionContext;
    await executeSideEffectAction("remove", items, context, config);
  };
  const titlesInFile = async () =>
    (JSON.parse(await fs.readFile(libraryPath, "utf-8")) as CslItem[]).map(({ title }) => title);

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "search-duplicate-ids-"));
    libraryPath = path.join(tempDir, "library.json");
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      stderr += text;
      return true;
    });
  });

  afterEach(async () => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("reports one whose id and uuid another has, removes the others, and fails", async () => {
    const twins = [reference("twin", "Twin one", U1), reference("twin", "Twin two", U1)];
    await fs.writeFile(libraryPath, JSON.stringify([...twins, reference("solo", "Solo", U2)]));

    await removeSelected(["Twin two", "Solo"]);

    expect(stderr).toMatch(/Error: 2 references have the uuid .*same id.*text editor/);
    expect(stderr).toContain("Removed");
    expect(await titlesInFile()).toEqual(["Twin one", "Twin two"]);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ["with uuids in the file", [U1, U3]],
    ["without uuids in the file", [undefined, undefined]],
  ])("removes exactly the selected one of two with the same id, %s", async (_, uuids) => {
    const items = [reference("same", "First", uuids[0]), reference("same", "Second", uuids[1])];
    await fs.writeFile(libraryPath, JSON.stringify(items));

    await removeSelected(["Second"]);

    expect(await titlesInFile()).toEqual(["First"]);
    expect(process.exitCode).toBeUndefined();
  });
});

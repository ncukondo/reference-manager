/**
 * `ref edit` while another command changes the library: only the fields that the user edited are
 * written, computed with the real serializers (ADR-018, step 3a).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { LibraryDraft } from "../../core/library-interface.js";
import type * as editSession from "../../features/edit/edit-session.js";
import { openEditor } from "../../features/edit/edit-session.js";
import { runValidationPrompt } from "../../features/edit/validation-prompt.js";
import type { ExecutionContext } from "../execution-context.js";
import { executeEditCommand } from "./edit.js";
import { executeSideEffectAction } from "./search.js";

vi.mock("../../features/edit/edit-session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof editSession>()),
  openEditor: vi.fn(),
}));

vi.mock("../../features/edit/validation-prompt.js", () => ({ runValidationPrompt: vi.fn() }));

const FILE = { filename: "fulltext.pdf", role: "fulltext" } as const;

const SUPPLEMENT = { filename: "supplement-data.csv", role: "supplement" } as const;

const createItem = (id: string, custom: Record<string, unknown> = {}): CslItem => ({
  id,
  type: "article-journal",
  title: `Title of ${id}`,
  volume: "1",
  author: [{ family: "Mao", given: "Zedong" }],
  // What the editor cannot show, or shows in another form
  issued: { "date-parts": [[2020, 3]], season: "spring" },
  accessed: { "date-parts": [[2021], [2022]] },
  abstract: "First line\n# second line\n---\n  third: line \n",
  note: "2024-01-01",
  custom: {
    uuid: uuidOf(id),
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
    tags: ["old"],
    "x-tool": { date: "2024-01-01", none: null },
    ...custom,
  },
});

describe.each(["yaml", "json"] as const)("edit (%s) while the library changes", (format) => {
  let library: InMemoryLibrary;
  let edits: [from: string, to: string][];
  let changeElsewhere: (draft: LibraryDraft) => void;
  const context = () => ({ mode: "local", library }) as unknown as ExecutionContext;

  const editAll = (...identifiers: string[]) =>
    executeEditCommand({ identifiers, format, editor: "editor" }, context());
  const find = (id: string) => library.items.find((item) => item.id === id) as CslItem;

  beforeEach(() => {
    library = new InMemoryLibrary([
      createItem("a", {
        superseded_by: uuidOf("b"),
        superseded_reason: "duplicate",
        attachments: { directory: "d", files: [FILE] },
      }),
      createItem("b"),
      createItem("c"),
    ]);
    edits = [];
    changeElsewhere = () => {};
    // An answer that ends the command, so that a test cannot run forever
    vi.mocked(runValidationPrompt).mockImplementation(async ({ errors }) => {
      console.error("Invalid text:", JSON.stringify([...errors]));
      return "abort";
    });
    vi.mocked(openEditor).mockImplementation((_editor, file) => {
      let text = readFileSync(file, "utf-8");
      for (const [from, to] of edits) {
        expect(text).toContain(from);
        text = text.replace(from, to);
      }
      writeFileSync(file, text);
      library.changeExternally(changeElsewhere);
      return 0;
    });
  });

  afterEach(() => {
    vi.mocked(openEditor).mockReset();
    vi.mocked(runValidationPrompt).mockReset();
  });

  const changes: [string, Partial<CslItem>][] = [
    ["title", { title: "Changed elsewhere" }],
    ["attachment", { custom: { attachments: { directory: "d", files: [FILE, SUPPLEMENT] } } }],
    ["tag", { custom: { tags: ["old", "new"] } }],
    ["removed pointer", { custom: { superseded_by: undefined, superseded_reason: undefined } }],
    ["new pointer", { custom: { superseded_by: uuidOf("c") } }],
    ["id", { id: "renamed" }],
    ["date", { issued: { "date-parts": [[1999]] } }],
  ];

  const routes: [string, () => Promise<unknown>][] = [
    ["ref edit", () => editAll("a")],
    [
      "ref search -t",
      () =>
        executeSideEffectAction("edit", [find("a")], context(), {
          cli: { edit: { defaultFormat: format } },
        } as unknown as Config),
    ],
  ];

  describe.each(routes)("%s", (_name, edit) => {
    it.each(changes)("keeps the %s changed elsewhere if nothing is edited", async (_, change) => {
      let expected: CslItem[] = [];
      changeElsewhere = (draft) => {
        draft.update("a", change);
        expected = draft.getAll();
      };

      await edit();

      expect(library.items).toEqual(expected);
      expect(library.saves).toBe(0);
    });

    it.each(changes)("keeps the %s changed elsewhere if another field is", async (_, change) => {
      let expected = {} as CslItem;
      changeElsewhere = (draft) => {
        expected = draft.update("a", change).item as CslItem;
      };
      edits =
        format === "yaml" ? [['volume: "1"', 'volume: "2"']] : [['"volume": "1"', '"volume": "2"']];

      await edit();

      const { timestamp } = (library.items[0] as CslItem).custom ?? {};
      expect(library.items[0]).toEqual({
        ...expected,
        volume: "2",
        custom: { ...expected.custom, timestamp },
      });
      expect(library.saves).toBe(1);
    });
  });

  it("changes only the references that are edited", async () => {
    changeElsewhere = (draft) => {
      draft.update("a", { title: "A elsewhere" });
      draft.update("c", { custom: { tags: [] } });
    };
    edits = [["Title of b", "B edited"]];

    const result = await editAll("a", "b", "c");

    expect(result.results.map(({ id, state }) => [id, state])).toEqual([
      ["a", "unchanged"],
      ["b", "updated"],
      ["c", "unchanged"],
    ]);
    expect(library.items.map(({ title }) => title)).toEqual([
      "A elsewhere",
      "B edited",
      "Title of c",
    ]);
    expect(find("c").custom?.tags).toEqual([]);
  });

  it("lets the later change win if both change the same field", async () => {
    changeElsewhere = (draft) => draft.update("a", { title: "Elsewhere", volume: "9" });
    edits = [["Title of a", "Edited"]];

    const { results } = await editAll("a");

    expect(find("a")).toMatchObject({ title: "Edited", volume: "9" });
    // So that the summary names only what this command changed
    expect(results[0]?.oldItem).toMatchObject({ title: "Elsewhere", volume: "9" });
  });

  it("keeps the other custom fields if one is edited", async () => {
    changeElsewhere = (draft) => draft.update("a", { custom: { "x-tool": "elsewhere" } });
    edits = [["old", "edited"]];

    await editAll("a");

    expect(find("a").custom).toMatchObject({ tags: ["edited"], "x-tool": "elsewhere" });
  });

  it("keeps the other fields after invalid text was edited again", async () => {
    changeElsewhere = (draft) => draft.update("a", { issued: { "date-parts": [[1999]] } });
    vi.mocked(runValidationPrompt).mockImplementationOnce(async () => {
      changeElsewhere = () => {};
      edits = [["nonsense", "2022-05"]];
      return "re-edit";
    });
    edits = [["2021", "nonsense"]];

    await editAll("a");

    expect(find("a").issued).toEqual({ "date-parts": [[1999]] });
    expect(find("a").accessed).toEqual({ "date-parts": [[2022, 5]] });
    expect(find("a").abstract).toBe(createItem("a").abstract);
  });

  it.runIf(format === "yaml")("reads unquoted dates like quoted ones (#142)", async () => {
    changeElsewhere = (draft) => draft.update("a", { title: "Changed elsewhere" });
    edits = [
      ['accessed: "2021"', "accessed: 2021-01-02"],
      // The same value as before, so not a change
      ['note: "2024-01-01"', "note: 2024-01-01"],
    ];

    const { results } = await editAll("a");

    expect(results[0]?.state).toBe("updated");
    expect(find("a")).toMatchObject({
      title: "Changed elsewhere",
      accessed: { "date-parts": [[2021, 1, 2]] },
      note: "2024-01-01",
    });
  });

  it("does not wait for the lock if nothing is edited", async () => {
    const write = vi.spyOn(library, "write");

    const result = await editAll("a", "b");

    expect(result.results.map(({ state }) => state)).toEqual(["unchanged", "unchanged"]);
    expect(write).not.toHaveBeenCalled();
  });

  it("does not take over managed fields from the text", async () => {
    edits =
      format === "yaml"
        ? [["    tags:", "    uuid: x\n    superseded_reason: other\n    tags:"]]
        : [['"tags":', '"uuid": "x", "superseded_reason": "other", "tags":']];

    const { results } = await editAll("b");

    expect(results[0]?.state).toBe("unchanged");
    expect(find("b")).toEqual(createItem("b"));
  });
});

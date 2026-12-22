/**
 * `ref edit` while another command changes the library: only the fields that the user edited are
 * written, computed with the real serializers (ADR-018, step 3a).
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { LibraryDraft } from "../../core/library-interface.js";
import type * as editSession from "../../features/edit/edit-session.js";
import { openEditor } from "../../features/edit/edit-session.js";
import { runValidationPrompt } from "../../features/edit/validation-prompt.js";
import type { ExecutionContext } from "../execution-context.js";
import { ExitCode } from "../helpers.js";
import { executeEditCommand, formatEditOutput, getEditExitCode } from "./edit.js";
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
  const context = () => ({ library }) as unknown as ExecutionContext;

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
    // Removed elsewhere (an emptied list is no field) and not brought back
    expect(find("c").custom).not.toHaveProperty("tags");
  });

  it("names only what this command changed in the summary", async () => {
    changeElsewhere = (draft) => draft.update("a", { title: "Elsewhere", volume: "9" });
    edits = [["Title of b", "Edited"]];

    const { results } = await editAll("a", "b");

    expect(find("b")).toMatchObject({ title: "Edited" });
    expect(results[1]?.oldItem).toMatchObject({ title: "Title of b" });
  });

  describe("if another command has changed a field that the user has edited", () => {
    beforeEach(() => {
      changeElsewhere = (draft) => draft.update("a", { title: "Elsewhere", volume: "9" });
      edits = [["Title of a", "Edited"]];
    });

    it("leaves that reference alone, saves the others, and says so", async () => {
      edits.push(["Title of b", "B edited"]);

      const result = await editAll("a", "b");

      expect(result.results.map(({ id, state }) => [id, state])).toEqual([
        ["a", "conflict"],
        ["b", "updated"],
      ]);
      expect(result.results[0]?.conflicts).toEqual(["title"]);
      expect(find("a")).toMatchObject({ title: "Elsewhere", volume: "9" });
      expect(find("b").title).toBe("B edited");
      const output = formatEditOutput(result);
      expect(output).toContain("Updated 1 of 2 references");
      expect(output).toMatch(/- a \(Not saved: title was changed by another command meanwhile\)/);
      expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
      rmSync(result.keptText as string);
    });

    // #157: a deleted line is a removal, which is a change like any other
    it("does not remove a field that another command has changed meanwhile", async () => {
      edits = [format === "yaml" ? ['  volume: "1"\n', ""] : ['    "volume": "1",\n', ""]];

      const result = await editAll("a");

      expect(result.results[0]).toMatchObject({ state: "conflict", conflicts: ["volume"] });
      expect(find("a").volume).toBe("9");
      rmSync(result.keptText as string);
    });

    it("keeps the edited text and prints its path", async () => {
      const result = await editAll("a");

      expect(result.keptText).toBeDefined();
      expect(readFileSync(result.keptText as string, "utf-8")).toContain("Edited");
      expect(formatEditOutput(result)).toContain(
        `The edited text is kept in ${result.keptText}\nref edit deletes it after 7 days.`
      );
      rmSync(result.keptText as string);
    });
  });

  it("keeps the edited text if the library cannot be saved", async () => {
    library.saveError = new Error("disk full");
    edits = [["Title of a", "Edited"]];

    const result = await editAll("a");

    expect(result).toMatchObject({ success: false, error: "disk full" });
    expect(readFileSync(result.keptText as string, "utf-8")).toContain("Edited");
    expect(formatEditOutput(result)).toBe(
      `Error: disk full\nThe edited text is kept in ${result.keptText}\nref edit deletes it after 7 days.`
    );
    rmSync(result.keptText as string);
  });

  it("deletes the edited text when all is saved", async () => {
    let file = "";
    edits = [["Title of a", "Edited"]];
    vi.mocked(openEditor).mockImplementationOnce((_editor, path) => {
      file = path;
      writeFileSync(path, readFileSync(path, "utf-8").replace("Title of a", "Edited"));
      return 0;
    });

    const result = await editAll("a");

    expect(result.keptText).toBeUndefined();
    expect(existsSync(file)).toBe(false);
  });

  it("adds to tags and notes that another command has changed", async () => {
    changeElsewhere = (draft) =>
      draft.update("a", { note: "2024-01-01\n\nElsewhere", custom: { tags: ["old", "theirs"] } });
    edits =
      format === "yaml"
        ? [
            ['note: "2024-01-01"', 'note: "2024-01-01\\n\\nOurs"'],
            ["- old", "- old\n      - ours"],
          ]
        : [
            ['"note": "2024-01-01"', '"note": "2024-01-01\\n\\nOurs"'],
            ['"old"', '"old", "ours"'],
          ];

    const { results } = await editAll("a");

    expect(results[0]?.state).toBe("updated");
    expect(find("a").note).toBe("2024-01-01\n\nElsewhere\n\nOurs");
    expect(find("a").custom?.tags).toEqual(["old", "theirs", "ours"]);
  });

  it("shows the id that another command has given the reference meanwhile", async () => {
    changeElsewhere = (draft) => draft.update("a", { id: "renamed" });
    edits = [["Title of a", "Edited"]];

    const result = await editAll("a");

    expect(result.results.map(({ id, state }) => [id, state])).toEqual([["renamed", "updated"]]);
    expect(result.updatedIds).toEqual(["renamed"]);
    expect(find("renamed").title).toBe("Edited");
  });

  it("keeps the other custom fields if one is edited", async () => {
    changeElsewhere = (draft) => draft.update("a", { custom: { "x-tool": "elsewhere" } });
    edits = [["old", "edited"]];

    await editAll("a");

    expect(find("a").custom).toMatchObject({ tags: ["edited"], "x-tool": "elsewhere" });
  });

  it("keeps the other fields after invalid text was edited again", async () => {
    changeElsewhere = (draft) => draft.update("a", { issued: { "date-parts": [[1999]] } });
    const type = (value: string) => (format === "yaml" ? `type: ${value}` : `"type": "${value}"`);
    vi.mocked(runValidationPrompt).mockImplementationOnce(async () => {
      changeElsewhere = () => {};
      edits = [[type("nonsense"), type("book")]];
      return "re-edit";
    });
    edits = [[type("article-journal"), type("nonsense")]];

    await editAll("a");

    expect(find("a").type).toBe("book");
    expect(find("a").issued).toEqual({ "date-parts": [[1999]] });
    expect(find("a").accessed).toEqual(createItem("a").accessed);
    expect(find("a").abstract).toBe(createItem("a").abstract);
  });

  it.runIf(format === "yaml")("reads unquoted dates like quoted ones (#142)", async () => {
    changeElsewhere = (draft) => draft.update("a", { title: "Changed elsewhere" });
    edits = [
      [
        "  accessed:\n    date-parts:\n      - - 2021\n      - - 2022\n",
        "  accessed: 2021-01-02\n",
      ],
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

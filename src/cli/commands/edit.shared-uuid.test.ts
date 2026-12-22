/**
 * `ref edit` of references that share a uuid, as can happen in a hand-edited or merged library.
 * Which one is meant would be a guess, so nothing is written to them, and the command says so
 * (ADR-018, section 3).
 */

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type * as editSession from "../../features/edit/edit-session.js";
import { openEditor } from "../../features/edit/edit-session.js";
import type { ExecutionContext } from "../execution-context.js";
import { ExitCode } from "../helpers.js";
import { executeEditCommand, formatEditOutput, getEditExitCode } from "./edit.js";

vi.mock("../../features/edit/edit-session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof editSession>()),
  openEditor: vi.fn(),
}));

const createItem = (id: string, title: string, uuid = uuidOf("shared")): CslItem => ({
  id,
  type: "book",
  title,
  DOI: `10.1/${title.toLowerCase()}`,
  custom: { uuid, created_at: "2024-01-01T00:00:00.000Z", timestamp: "2024-01-01T00:00:00.000Z" },
});

describe.each(["yaml", "json"] as const)("edit (%s) of references with one uuid", (format) => {
  let library: InMemoryLibrary;

  /** `edit` with an editor that changes the text, while another command can change the library */
  async function edit(ids: string[], change: (text: string) => string, elsewhere = () => {}) {
    vi.mocked(openEditor).mockImplementation((_editor, file) => {
      writeFileSync(file, change(readFileSync(file, "utf-8")));
      elsewhere();
      return 0;
    });
    const result = await executeEditCommand({ identifiers: ids, format, editor: "editor" }, {
      library,
    } as unknown as ExecutionContext);
    // The text that was not saved is kept
    expect(!!result.keptText).toBe(getEditExitCode(result) !== ExitCode.SUCCESS);
    if (result.keptText) rmSync(result.keptText);
    return { result, states: result.results.map(({ id, state }) => [id, state]) };
  }

  const summary = () => library.items.map(({ id, title, DOI }) => [id, title, DOI]);
  const ORIG = ["orig", "Work", "10.1/work"];
  const COPY = ["copy", "Other", "10.1/other"];

  /** The text with its items in another order, or without some of them */
  const arrange = (text: string, ...order: number[]) => {
    if (format === "json") {
      const items = JSON.parse(text);
      return JSON.stringify(order.map((i) => items[i]));
    }
    const sections = text.split(/^---$/m);
    return order.map((i) => sections[i]).join("\n---\n");
  };
  const renameTo = (id: string) => (text: string) => text.replace(/\bcopy\b/, id);

  beforeEach(() => {
    library = new InMemoryLibrary([createItem("orig", "Work"), createItem("copy", "Other")]);
  });

  it.each([[["orig", "copy"]], [["copy", "orig"]], [["copy"]], [["copy", "copy"]]])(
    "changes nothing if %j are opened and nothing is edited",
    async (ids) => {
      const { states } = await edit(ids, (text) => text);
      expect(states).toEqual(ids.map((id) => [id, "unchanged"]));
      expect(summary()).toEqual([ORIG, COPY]);
      expect(library.saves).toBe(0);
    }
  );

  it.each([
    ["one of them", ["orig", "copy"], (text: string) => text.replace("Other", "New")],
    [
      "both",
      ["orig", "copy"],
      (text: string) => text.replace("Other", "New").replace("Work", "Old"),
    ],
    ["the id of one", ["orig", "copy"], renameTo("new-id")],
    ["one that was opened alone", ["copy"], (text: string) => text.replace("Other", "New")],
  ])("changes nothing and says so if %s is edited", async (_, ids, change) => {
    const { result, states } = await edit(ids, change);
    expect(states.filter(([, state]) => state !== "unchanged").map(([, state]) => state)).toEqual(
      expect.arrayContaining(["ambiguous"])
    );
    expect(states.every(([, state]) => ["ambiguous", "unchanged"].includes(state as string))).toBe(
      true
    );
    expect(summary()).toEqual([ORIG, COPY]);
    expect(library.saves).toBe(0);
    expect(formatEditOutput(result)).toMatch(/Failed: \d\n.*uuid/);
    expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
  });

  it.each<[string, (text: string) => string]>([
    ["one was deleted and the other got a new id", (text) => arrange(renameTo("x")(text), 1)],
    ["both got a new id", (text) => renameTo("x")(text).replace(/\borig\b/, "y")],
    ["both have one id now", renameTo("orig")],
  ])("changes nothing and says so if %s", async (_, change) => {
    const { result, states } = await edit(["orig", "copy"], change);
    expect(new Set(states.map(([, state]) => state))).toEqual(new Set(["ambiguous"]));
    expect(summary()).toEqual([ORIG, COPY]);
    expect(library.saves).toBe(0);
    expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
  });

  it("does not guess between two with the same id and uuid", async () => {
    library = new InMemoryLibrary([createItem("x", "Work"), createItem("x", "Other")]);
    vi.mocked(openEditor).mockClear();

    const result = await executeEditCommand({ identifiers: ["x"], format, editor: "editor" }, {
      library,
    } as unknown as ExecutionContext);
    expect(result.results).toEqual([]);
    expect(result.error).toMatch(/^2 references have the id "x".*same uuid.*text editor/);
    expect(openEditor).not.toHaveBeenCalled();
    expect(summary().map(([, title]) => title)).toEqual(["Work", "Other"]);
    expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
  });

  it.each<[string, () => void, string[][]]>([
    ["is removed", () => library.changeExternally((draft) => draft.remove("copy")), [ORIG]],
    [
      "gets a new id",
      () => library.changeExternally((draft) => draft.update("copy", { id: "renamed" })),
      [ORIG, ["renamed", "Other", "10.1/other"]],
    ],
  ])(
    "does not write to another one if the edited one %s meanwhile",
    async (_, elsewhere, after) => {
      const { result, states } = await edit(
        ["copy"],
        (text) => text.replace("Other", "New"),
        elsewhere
      );
      expect(states).toEqual([["copy", "ambiguous"]]);
      expect(summary()).toEqual(after);
      expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
    }
  );

  it("names the references with the uuid and says how to tell them apart", async () => {
    const { result } = await edit(["copy"], (text) => text.replace("Other", "New"));
    expect(formatEditOutput(result)).toContain(
      "  - copy (Not saved: References orig, copy have the same uuid"
    );
    expect(formatEditOutput(result)).toContain('delete the "uuid" line of one of them');
  });

  it("saves the others, which have a uuid of their own", async () => {
    library = new InMemoryLibrary([
      createItem("orig", "Work"),
      createItem("copy", "Other"),
      createItem("own", "Own", uuidOf("own")),
    ]);
    const { states } = await edit(["copy", "own"], (text) =>
      text.replace("Other", "New").replace("Own", "Changed")
    );
    expect(states).toEqual([
      ["copy", "ambiguous"],
      ["own", "updated"],
    ]);
    expect(summary().map(([, title]) => title)).toEqual(["Work", "Other", "Changed"]);
  });

  it("finds the edited one if another reference has its id but not its uuid", async () => {
    library = new InMemoryLibrary([
      createItem("copy", "Other", uuidOf("copy")),
      createItem("copy", "Third", uuidOf("third")),
      createItem("orig", "Work"),
    ]);
    const { states } = await edit(["orig"], (text) => text.replace("Work", "Old"));
    expect(states).toEqual([["orig", "updated"]]);
    expect(summary().map(([, title]) => title)).toEqual(["Other", "Third", "Old"]);
  });
});

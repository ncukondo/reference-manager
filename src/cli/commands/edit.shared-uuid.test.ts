/**
 * `ref edit` of references that share a uuid, as can happen in a hand-edited or merged library.
 * The id decides which one is meant. If it does not, nothing is written, and the command says so.
 */

import { readFileSync, writeFileSync } from "node:fs";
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
      mode: "local",
      library,
    } as unknown as ExecutionContext);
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

  it("changes only the one that is edited", async () => {
    await edit(["orig", "copy"], (text) => text.replace("Other", "New"));
    expect(summary()).toEqual([ORIG, ["copy", "New", "10.1/other"]]);
  });

  it("changes both if both are edited, also in another order", async () => {
    await edit(["orig", "copy"], (text) =>
      arrange(text.replace("Other", "New").replace("Work", "Old"), 1, 0)
    );
    expect(summary()).toEqual([
      ["orig", "Old", "10.1/work"],
      ["copy", "New", "10.1/other"],
    ]);
  });

  it("changes an id if the other reference is still in the text", async () => {
    const { states } = await edit(["orig", "copy"], (text) =>
      arrange(renameTo("new-id")(text).replace("Work", "Old"), 1, 0)
    );
    expect(states).toEqual([
      ["new-id", "updated"],
      ["orig", "updated"],
    ]);
    expect(summary()).toEqual([
      ["orig", "Old", "10.1/work"],
      ["new-id", "Other", "10.1/other"],
    ]);
  });

  it("leaves a reference alone that was deleted from the text", async () => {
    await edit(["orig", "copy"], (text) => arrange(text.replace("Other", "New"), 1));
    expect(summary()).toEqual([ORIG, ["copy", "New", "10.1/other"]]);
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
    expect(formatEditOutput(result)).toMatch(/Failed: \d\n.*uuid/);
    expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
  });

  it("does not guess between two with the same id and uuid", async () => {
    library = new InMemoryLibrary([createItem("x", "Work"), createItem("x", "Other")]);
    expect((await edit(["x"], (text) => text)).states).toEqual([["x", "unchanged"]]);

    const { result, states } = await edit(["x"], (text) => text.replace("Other", "New"));
    expect(states).toEqual([["x", "ambiguous"]]);
    expect(summary().map(([, title]) => title)).toEqual(["Work", "Other"]);
    expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
  });

  it("does not write to the other one if the edited one is removed meanwhile", async () => {
    const { result, states } = await edit(
      ["copy"],
      (text) => text.replace("Other", "New"),
      () => library.changeExternally((draft) => draft.remove("copy"))
    );
    expect(states).toEqual([["copy", "not_found"]]);
    expect(summary()).toEqual([ORIG]);
    expect(getEditExitCode(result)).toBe(ExitCode.ERROR);
  });

  it("does not write to another one if the edited one gets a new id meanwhile", async () => {
    const { states } = await edit(
      ["copy"],
      (text) => text.replace("Other", "New"),
      () => library.changeExternally((draft) => draft.update("copy", { id: "renamed" }))
    );
    expect(states).toEqual([["copy", "ambiguous"]]);
    expect(summary()).toEqual([ORIG, ["renamed", "Other", "10.1/other"]]);
  });

  it("finds the edited one if another reference has its id but not its uuid", async () => {
    library = new InMemoryLibrary([
      createItem("copy", "Other"),
      createItem("copy", "Third", uuidOf("third")),
      createItem("orig", "Work"),
    ]);
    const { states } = await edit(["orig"], (text) => text.replace("Work", "Old"));
    expect(states).toEqual([["orig", "updated"]]);
    expect(summary().map(([, title]) => title)).toEqual(["Other", "Third", "Old"]);
  });

  it("succeeds if some are changed and none failed", async () => {
    const { result } = await edit(["orig", "copy"], (text) => text.replace("Other", "New"));
    expect(getEditExitCode(result)).toBe(ExitCode.SUCCESS);
  });
});

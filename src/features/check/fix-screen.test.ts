/** `ref check --fix` with the real screen and the real fixes (#204). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { runFixInteraction } from "./fix-interaction.js";
import type { CheckFinding, CheckResult } from "./types.js";

vi.hoisted(() => {
  process.env.CI = "false";
});

const retracted: CheckFinding = { type: "retracted", message: "This article was retracted" };
const concern: CheckFinding = { type: "concern", message: "Concern was expressed" };
const ADD_RETRACTED = 'Add tag "retracted"';
const ADD_CONCERN = 'Add tag "expression-of-concern"';
const REMOVE = "Remove from library";

const createItem = (id: string): CslItem => ({ id, type: "book", custom: { uuid: uuidOf(id) } });
const createResult = (id: string, findings: CheckFinding[]): CheckResult => ({
  id,
  uuid: uuidOf(id),
  status: "warning",
  findings,
  checkedAt: "2026-02-15T10:00:00.000Z",
  checkedSources: ["crossref"],
});

describe("check --fix in a terminal", () => {
  let terminal: FakeTerminal;
  let library: InMemoryLibrary;

  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    terminal = new FakeTerminal();
    library = new InMemoryLibrary([createItem("a"), createItem("b")]);
  });

  afterEach(() => {
    terminal.restore();
    vi.restoreAllMocks();
  });

  const run = (results: CheckResult[]) => {
    const items = library.items;
    return runFixInteraction(results, library, ({ id }) => items.find((item) => item.id === id));
  };
  const tags = (id: string) => library.items.find((item) => item.id === id)?.custom?.tags;
  const shown = (text: string) => terminal.waitFor((screen) => screen.includes(text), text);
  const both = [createResult("a", [retracted, concern]), createResult("b", [retracted])];

  it("applies the choice on Enter and goes on to the next finding", async () => {
    const running = run(both);
    await terminal.choose("[RETRACTED] a:", ADD_RETRACTED);
    await terminal.choose("[CONCERN] a:", ADD_CONCERN);
    await terminal.choose("[RETRACTED] b:", "Skip");

    expect(await running).toEqual({ totalFindings: 3, applied: 2, skipped: 1, removed: [] });
    expect(tags("a")).toEqual(["retracted", "expression-of-concern"]);
    expect(tags("b")).toBeUndefined();
    expect(terminal.isUsable()).toBe(true);
  });

  it("skips only the current finding on Esc", async () => {
    const running = run(both);
    await shown("[RETRACTED] a:");
    terminal.press("escape");
    await terminal.choose("[CONCERN] a:", ADD_CONCERN);
    await shown("[RETRACTED] b:");
    terminal.press("escape");

    expect(await running).toEqual({ totalFindings: 3, applied: 1, skipped: 2, removed: [] });
    expect(tags("a")).toEqual(["expression-of-concern"]);
    expect(terminal.isUsable()).toBe(true);
  });

  it("ends on Ctrl-C, and keeps what was applied before", async () => {
    const running = run(both);
    await terminal.choose("[RETRACTED] a:", ADD_RETRACTED);
    await shown("[CONCERN] a:");
    terminal.press("ctrlC");

    expect(await running).toMatchObject({ applied: 1, skipped: 0, interrupted: true });
    expect(tags("a")).toEqual(["retracted"]);
    expect(tags("b")).toBeUndefined();
    expect(terminal.isUsable()).toBe(true);
  });

  it("does not ask about the other findings of a removed reference", async () => {
    // The same reference twice, as with `ref check a a`
    const running = run([both[0], both[0], both[1]] as CheckResult[]);
    await terminal.choose("[RETRACTED] a:", REMOVE);
    await terminal.choose("[RETRACTED] b:", ADD_RETRACTED);

    expect(await running).toEqual({ totalFindings: 2, applied: 2, skipped: 0, removed: ["a"] });
    expect(library.items.map((item) => item.id)).toEqual(["b"]);
    expect(tags("b")).toEqual(["retracted"]);
  });
});

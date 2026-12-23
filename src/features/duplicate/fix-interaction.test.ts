/** `ref duplicates --fix` with the real screen (#204). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { runDuplicateFixInteraction } from "./fix-interaction.js";
import { scanDuplicates } from "./scanner.js";

vi.hoisted(() => {
  process.env.CI = "false";
});

const createItem = (id: string, DOI: string): CslItem => ({
  id,
  type: "article-journal",
  DOI,
  custom: { uuid: uuidOf(id) },
});

describe("duplicates --fix in a terminal", () => {
  let terminal: FakeTerminal;
  let library: InMemoryLibrary;

  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    terminal = new FakeTerminal();
    library = new InMemoryLibrary([
      createItem("a1", "10.1234/a"),
      createItem("a2", "10.1234/a"),
      createItem("b1", "10.1234/b"),
      createItem("b2", "10.1234/b"),
    ]);
  });

  afterEach(() => {
    terminal.restore();
    vi.restoreAllMocks();
  });

  const run = () => runDuplicateFixInteraction(scanDuplicates(library.items), library);
  const shown = (text: string) => terminal.waitFor((screen) => screen.includes(text), text);
  const superseded = () =>
    library.items.filter((item) => item.custom?.superseded_by).map((item) => item.id);

  it("marks the others on Enter and goes on to the next group", async () => {
    const running = run();
    await terminal.choose("doi=10.1234/a", "Keep a2");
    await terminal.choose("doi=10.1234/b", "Skip this group");

    expect(await running).toEqual({ groups: 2, fixed: 1, skipped: 1, marked: ["a1"], failed: [] });
    expect(superseded()).toEqual(["a1"]);
    expect(terminal.isUsable()).toBe(true);
  });

  it("skips only the current group on Esc", async () => {
    const running = run();
    await shown("doi=10.1234/a");
    terminal.press("escape");
    await terminal.choose("doi=10.1234/b", "Keep b2");

    expect(await running).toMatchObject({ fixed: 1, skipped: 1, marked: ["b1"] });
  });

  it("ends on Ctrl-C without marking anything more", async () => {
    const running = run();
    await shown("doi=10.1234/a");
    terminal.press("ctrlC");

    expect(await running).toMatchObject({ fixed: 0, skipped: 0, marked: [], interrupted: true });
    expect(superseded()).toEqual([]);
    expect(terminal.isUsable()).toBe(true);
  });
});

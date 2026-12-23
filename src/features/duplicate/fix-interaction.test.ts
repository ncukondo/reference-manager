/** `ref duplicates --fix` with the real screen (#204). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { ENTER_GUARD } from "../interactive/select-prompt.js";
import { runDuplicateFixInteraction } from "./fix-interaction.js";
import { scanDuplicates } from "./scanner.js";

vi.hoisted(() => {
  process.env.CI = "false";
});

Object.assign(ENTER_GUARD, { afterQuestion: 0 });

const createItem = (id: string, DOI: string): CslItem => ({
  id,
  type: "article-journal",
  DOI,
  custom: { uuid: uuidOf(id) },
});

describe("duplicates --fix in a terminal", () => {
  let terminal: FakeTerminal;
  let library: InMemoryLibrary;
  let stderr: string;

  beforeEach(() => {
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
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

  it("keeps the chosen reference if another one has the same id", async () => {
    const sparse = {
      ...createItem("x", "10.1234/x"),
      title: "Sparse",
      custom: { uuid: uuidOf("1") },
    };
    const full = {
      ...sparse,
      title: "Full",
      volume: "3",
      page: "1-9",
      custom: { uuid: uuidOf("2") },
    };
    library = new InMemoryLibrary([sparse, full]);
    const running = run();
    await terminal.choose("doi=10.1234/x", 'Keep x "Full" · 3 · 1-9  [suggested]');

    expect(await running).toMatchObject({ fixed: 1, failed: [] });
    const [first, second] = library.items;
    expect(first?.custom?.superseded_by).toBe(uuidOf("2"));
    expect(second?.custom?.superseded_by).toBeUndefined();
    expect(stderr).toContain('Marked x "Sparse" as superseded by x "Full"');
  });

  it("marks nothing if the keeper and the other one have the same uuid", async () => {
    const one = { ...createItem("x", "10.1234/x"), title: "One" };
    library = new InMemoryLibrary([one, { ...one, title: "Two" }]);
    const running = run();
    await terminal.choose("doi=10.1234/x", 'Keep x "Two"');

    const { fixed, failed } = await running;
    expect(fixed).toBe(0);
    expect(failed).toEqual([
      { id: 'x "One"', error: expect.stringContaining("have the same uuid") },
    ]);
    expect(superseded()).toEqual([]);
  });

  it("does not mark a reference that got the id of a member meanwhile", async () => {
    const running = run();
    await shown("doi=10.1234/a");
    library.changeExternally((draft) => {
      draft.remove("a1");
      draft.add({ id: "a1", type: "book", title: "Other" });
    });
    await terminal.choose("doi=10.1234/a", "Keep a2");
    await terminal.choose("doi=10.1234/b", "Skip this group");

    expect(await running).toMatchObject({ fixed: 0, failed: [{ id: "a1" }] });
    expect(stderr).toContain("  Error: could not mark a1: Reference not found: a1\n");
    expect(superseded()).toEqual([]);
  });

  it("stops at a group that cannot be saved, and says what was done before", async () => {
    const running = run();
    await terminal.choose("doi=10.1234/a", "Keep a2");
    await shown("doi=10.1234/b");
    library.saveError = new Error("The lock was not free");
    await terminal.choose("doi=10.1234/b", "Keep b2");

    expect(await running).toMatchObject({
      fixed: 1,
      marked: ["a1"],
      error: "The lock was not free",
    });
    expect(superseded()).toEqual(["a1"]);
  });
});

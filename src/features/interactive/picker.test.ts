/** The real selection screen, with references that cannot be told apart by their id (#134). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { search } from "../search/matcher.js";
import { tokenize } from "../search/tokenizer.js";
import { runCiteFlow } from "./apps/runCiteFlow.js";
import { runSearchFlow } from "./apps/runSearchFlow.js";
import { selectReferenceItemsOrExit, selectReferencesOrExit } from "./reference-select.js";

vi.hoisted(() => {
  process.env.CI = "false";
});

const UUID = "11111111-1111-4111-8111-111111111111";
const createItem = (id: string, title: string): CslItem => ({
  id,
  type: "book",
  title,
  // Even the uuids can be the same in a library that was merged by hand
  custom: { uuid: UUID },
});
const alpha = createItem("a", "Alpha twin");
const beta = createItem("a", "Beta twin");
const gamma = createItem("g", "Gamma");
const items = [alpha, beta, gamma];
const config = { limit: 20, debounceMs: 0 };
const searchFn = (query: string) => search(items, tokenize(query).tokens);

describe("selection screen", () => {
  let terminal: FakeTerminal;

  beforeEach(() => {
    terminal = new FakeTerminal();
  });

  afterEach(() => {
    terminal.restore();
  });

  it.each([alpha, beta, gamma])("returns only the marked reference: $title", async (item) => {
    const selection = selectReferenceItemsOrExit(items, { multiSelect: true }, config);
    await terminal.toggle(item.title as string);
    expect(terminal.marked()).toEqual([item.title]);
    terminal.press("enter");

    const selected = await selection;
    expect(selected).toHaveLength(1);
    expect(selected[0]).toBe(item);
  });

  it("returns all marked references", async () => {
    const selection = selectReferenceItemsOrExit(items, { multiSelect: true }, config);
    await terminal.toggle("Gamma");
    await terminal.toggle("Beta twin");
    await terminal.toggle("Alpha twin");
    expect(terminal.marked()).toEqual(["Alpha twin", "Beta twin", "Gamma"]);
    await terminal.toggle("Alpha twin");
    terminal.press("enter");

    expect(await selection).toEqual([beta, gamma]);
  });

  it("keeps marks while the list is filtered", async () => {
    const selection = selectReferenceItemsOrExit(items, { multiSelect: true }, config);
    await terminal.toggle("Gamma");
    await terminal.type("beta");
    await terminal.waitFor(() => terminal.titles().length === 1, "one result");
    await terminal.toggle("Beta twin");
    terminal.press("enter");

    expect(await selection).toEqual([beta, gamma]);
  });

  it.each([
    [beta, alpha],
    [alpha, beta],
  ])("moves the mark if only one can be selected: $title", async (first, second) => {
    const selection = selectReferenceItemsOrExit(items, { multiSelect: false }, config);
    await terminal.toggle(first.title as string);
    await terminal.toggle(second.title as string);
    expect(terminal.marked()).toEqual([second.title]);
    terminal.press("enter");

    const selected = await selection;
    expect(selected).toHaveLength(1);
    expect(selected[0]).toBe(second);
  });

  it("gives the uuids to commands if another reference has one of the ids (#156)", async () => {
    const withUuid = (item: CslItem, n: number) => ({ ...item, custom: { uuid: `uuid-${n}` } });
    const own = items.map(withUuid);
    const selection = selectReferencesOrExit(own, { multiSelect: true }, config);
    await terminal.toggle("Beta twin");
    await terminal.toggle("Gamma");
    terminal.press("enter");

    expect(await selection).toEqual({ identifiers: ["uuid-1", "uuid-2"], byUuid: true });
  });

  it("gives the ids to commands if no other reference has them", async () => {
    const selection = selectReferencesOrExit(items, { multiSelect: true }, config);
    await terminal.toggle("Gamma");
    terminal.press("enter");

    expect(await selection).toEqual({ identifiers: [gamma.id], byUuid: false });
  });

  it.each([alpha, beta])("ref search -t acts on the marked reference: $title", async (item) => {
    const flow = runSearchFlow(items, searchFn, config);
    await terminal.type("twin");
    await terminal.waitFor(() => terminal.titles().length === 2, "two results");
    expect(terminal.titles()).toEqual(["Alpha twin", "Beta twin"]);
    await terminal.toggle(item.title as string);
    terminal.press("enter");
    await terminal.waitFor((screen) => screen.includes("Action for 1 selected"), "the menu");
    terminal.press("enter"); // The first action needs the selected references

    const { selectedItems } = await flow;
    expect(selectedItems).toHaveLength(1);
    expect(selectedItems?.[0]).toBe(item);
  });

  it.each([alpha, beta])("ref cite cites the marked reference once: $title", async (item) => {
    const flow = runCiteFlow({
      allReferences: items,
      searchFn,
      config,
      styleOptions: [],
      showStyleSelect: false,
    });
    await terminal.toggle(item.title as string);
    terminal.press("enter");

    // The uuid, which these share; commands refuse it then
    expect(await flow).toEqual({ identifiers: [UUID], cancelled: false });
  });
});

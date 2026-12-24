/** `ref check --fix` with the real screen and the real fixes (#204). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import { itemOfResult } from "../../cli/commands/check.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { fetchDoi, fetchJalcRecord } from "../import/fetcher.js";
import { ENTER_GUARD } from "../interactive/select-prompt.js";
import { runFixInteraction } from "./fix-interaction.js";
import type { CheckFinding, CheckResult } from "./types.js";
import { otherAgency } from "./unverified.js";

vi.mock("../import/fetcher.js", () => ({ fetchDoi: vi.fn(), fetchJalcRecord: vi.fn() }));

vi.hoisted(() => {
  process.env.CI = "false";
});

Object.assign(ENTER_GUARD, { afterQuestion: 0 });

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
    return runFixInteraction(results, library, (result) => itemOfResult(items, result), items);
  };
  const tags = (id: string) => library.items.find((item) => item.id === id)?.custom?.tags;
  const shown = (text: string) => terminal.waitFor((screen) => screen.includes(text), text);
  const both = [createResult("a", [retracted, concern]), createResult("b", [retracted])];

  it("applies the choice on Enter and goes on to the next finding", async () => {
    const running = run(both);
    await terminal.choose("[RETRACTED] a:", ADD_RETRACTED);
    await terminal.choose("[CONCERN] a:", ADD_CONCERN);
    await terminal.choose("[RETRACTED] b:", "Skip");

    expect(await running).toEqual({
      totalFindings: 3,
      applied: 2,
      skipped: 1,
      notApplied: 0,
      removed: [],
    });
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

    expect(await running).toEqual({
      totalFindings: 3,
      applied: 1,
      skipped: 2,
      notApplied: 0,
      removed: [],
    });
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

    expect(await running).toEqual({
      totalFindings: 2,
      applied: 2,
      skipped: 0,
      notApplied: 0,
      removed: ["a"],
    });
    expect(library.items.map((item) => item.id)).toEqual(["b"]);
    expect(tags("b")).toEqual(["retracted"]);
  });

  it("asks about each reference once, also if it was given twice", async () => {
    const running = run([both[1], both[1]] as CheckResult[]);
    await terminal.choose("[RETRACTED] b:", "Skip");

    expect(await running).toMatchObject({ totalFindings: 1, skipped: 1 });
  });

  it("does not ask about the other findings of a reference that another process removed", async () => {
    const running = run(both);
    await shown("[RETRACTED] a:");
    library.changeExternally((draft) => draft.remove("a"));
    await terminal.choose("[RETRACTED] a:", ADD_RETRACTED);
    await terminal.choose("[RETRACTED] b:", ADD_RETRACTED);

    expect(await running).toEqual({
      totalFindings: 3,
      applied: 1,
      skipped: 0,
      notApplied: 2,
      removed: [],
    });
  });

  it("tells references with the same id apart, and changes the one it names", async () => {
    const twins = ["First", "Second"].map((title) => ({
      ...createItem("a"),
      title,
      custom: { uuid: uuidOf(title) },
    })) as CslItem[];
    library = new InMemoryLibrary(twins);
    const results = ["First", "Second"].map((title) => ({
      ...createResult("a", [retracted]),
      uuid: uuidOf(title),
    }));
    const running = run(results);
    await terminal.choose('[RETRACTED] a "First":', "Skip");
    await terminal.choose('[RETRACTED] a "Second":', REMOVE);

    expect(await running).toMatchObject({ applied: 1, removed: ["a"] });
    expect(library.items.map((item) => item.title)).toEqual(["First"]);
  });

  it("names a reference by its title if another one without findings has its id", async () => {
    const twins = ["First", "Second"].map((title) => ({
      ...createItem("a"),
      title,
      custom: { uuid: uuidOf(title) },
    })) as CslItem[];
    library = new InMemoryLibrary(twins);
    const running = run([{ ...createResult("a", [retracted]), uuid: uuidOf("Second") }]);
    await terminal.choose('[RETRACTED] a "Second":', "Skip");

    expect(await running).toMatchObject({ skipped: 1 });
  });

  describe("of metadata (#209)", () => {
    const stored = {
      ...createItem("a"),
      DOI: "10.1234/a",
      "container-title": "Med. Teach.",
      volume: "12",
    } as CslItem;
    const outdated: CheckFinding = {
      type: "metadata_outdated",
      message: "Updated",
      details: {
        updatedFields: ["page", "volume"],
        fieldDiffs: [
          { field: "page", local: null, remote: "1-2" },
          { field: "volume", local: "12", remote: "13" },
        ],
      },
    };
    const notationDiffs = [
      { field: "container-title", local: "Med. Teach.", remote: "Medical Teacher" },
    ];
    const UPDATE = "Update all changed fields from remote";

    beforeEach(() => {
      library = new InMemoryLibrary([stored]);
      vi.mocked(fetchDoi).mockResolvedValue({
        success: true,
        item: {
          id: "r",
          type: "book",
          page: "1-2",
          volume: "13",
          "container-title": "Medical Teacher",
        },
      });
    });

    it("shows what the fix changes, also what differs only in notation, and changes that", async () => {
      const running = run([{ ...createResult("a", [outdated]), notationDiffs }]);
      await shown("[OUTDATED] a: Updated");
      await shown('page: (none) → "1-2"');
      await shown('volume: "12" → "13"');
      await shown("An update also changes how these are written:");
      await terminal.choose('container-title: "Med. Teach." → "Medical Teacher"', UPDATE);

      expect(await running).toMatchObject({ applied: 1 });
      expect(library.items[0]).toMatchObject({
        page: "1-2",
        volume: "13",
        "container-title": "Medical Teacher",
      });
    });

    it("does not change the notation if it is not known and shown, as of a kept finding", async () => {
      const kept = { ...outdated, keptFrom: "2026-02-14T10:00:00.000Z" };
      const running = run([createResult("a", [kept])]);
      await terminal.choose("[OUTDATED] a: Updated", UPDATE);

      expect(await running).toMatchObject({ applied: 1 });
      expect(library.items[0]).toMatchObject({ page: "1-2", "container-title": "Med. Teach." });
    });

    it("takes the record of the agency for a DOI that Crossref does not hold (#194)", async () => {
      const title = "A study of imaginary educations";
      library = new InMemoryLibrary([{ ...stored, title } as CslItem]);
      const title_list = [{ title: "架空の研究" }, { title: "A study of imaginary education" }];
      const record = { title_list, volume: "12" };
      vi.mocked(fetchJalcRecord).mockResolvedValue({ success: true, record });
      vi.mocked(fetchDoi).mockClear();
      const fieldDiffs = [
        { field: "title", local: title, remote: "A study of imaginary education" },
      ];
      // The finding is one of an earlier version: only this check knows the agency
      const finding = { ...outdated, details: { updatedFields: ["title"], fieldDiffs } };
      const unverified = [otherAgency(["updates"], "JaLC")];
      const running = run([{ ...createResult("a", [finding]), unverified }]);
      await terminal.choose('→ "A study of imaginary education"', UPDATE);

      expect(await running).toMatchObject({ applied: 1 });
      expect(library.items[0]?.title).toBe("A study of imaginary education");
      expect(fetchDoi).not.toHaveBeenCalled();
    });

    it("shows of a long value the part that differs, and characters that are not visible", async () => {
      const start = "Same, A.; ".repeat(100);
      const details = {
        updatedFields: ["author"],
        fieldDiffs: [
          { field: "author", local: `${start}Old\u00ad, B.`, remote: `${start}New, B.` },
        ],
      };
      const running = run([createResult("a", [{ ...outdated, details }])]);
      await shown("Old<U+00AD>, B.");
      await shown("New, B.");
      await shown('author: "…');
      await terminal.choose("[OUTDATED] a: Updated", "Skip");
      await running;
    });

    it("shows no notation for another finding", async () => {
      const running = run([{ ...createResult("a", [retracted]), notationDiffs }]);
      const isAlone = (screen: string) =>
        screen.includes("[RETRACTED] a:") && !screen.includes("container-title");
      await terminal.waitFor(isAlone, "the finding without notation");
      await terminal.choose("[RETRACTED] a:", "Skip");
      await running;
    });
  });
});

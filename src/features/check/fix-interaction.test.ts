import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal } from "../../../test-fixtures/fake-terminal.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import { ENTER_GUARD } from "../interactive/select-prompt.js";
import type { FixInteractionResult } from "./fix-interaction.js";
import type { CheckResult } from "./types.js";

// Mock fix-actions
vi.mock("./fix-actions.js", () => ({
  getFixActionsForFinding: vi.fn(),
  applyFixAction: vi.fn(),
}));

// The real screen is used, so Ink must draw also in CI
vi.hoisted(() => {
  process.env.CI = "false";
});

Object.assign(ENTER_GUARD, { afterQuestion: 0 });

describe("fix-interaction", () => {
  let mockLibrary: {
    update: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    find: ReturnType<typeof vi.fn>;
    getAll: ReturnType<typeof vi.fn>;
  };

  const items: CslItem[] = [
    {
      id: "retracted-2024",
      type: "article-journal",
      DOI: "10.1234/test",
      custom: { uuid: "uuid-1" },
    },
    {
      id: "ok-2024",
      type: "article-journal",
      DOI: "10.5678/ok",
      custom: { uuid: "uuid-2" },
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockLibrary = {
      update: vi.fn().mockResolvedValue({ updated: true }),
      remove: vi.fn().mockResolvedValue({ removed: true }),
      save: vi.fn().mockResolvedValue(undefined),
      find: vi.fn(),
      getAll: vi.fn().mockResolvedValue(items),
    };
  });

  it("should skip results with ok status", async () => {
    const { runFixInteraction } = await import("./fix-interaction.js");

    const results: CheckResult[] = [
      {
        id: "ok-2024",
        uuid: "uuid-2",
        status: "ok",
        findings: [],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      },
    ];

    const findItem = ({ uuid }: CheckResult): CslItem | undefined =>
      items.find((i) => i.custom?.uuid === uuid);

    const result: FixInteractionResult = await runFixInteraction(
      results,
      mockLibrary as never,
      findItem,
      items
    );

    expect(result.totalFindings).toBe(0);
    expect(result.applied).toBe(0);
    expect(result.skipped).toBe(0);
  });

  it("should offer nothing for an unverified result (#192)", async () => {
    const { runFixInteraction } = await import("./fix-interaction.js");
    const unverified: CheckResult = {
      id: "ok-2024",
      uuid: "uuid-2",
      status: "unverified",
      findings: [],
      unverified: [
        {
          source: "crossref",
          parts: ["updates"],
          reason: "other_agency",
          agency: "JaLC",
          message: "Not covered",
        },
      ],
      checkedAt: "2026-02-15T10:00:00.000Z",
      checkedSources: [],
    };

    const result = await runFixInteraction(
      [unverified],
      mockLibrary as never,
      () => items[1],
      items
    );

    expect(result).toEqual({
      totalFindings: 0,
      applied: 0,
      skipped: 0,
      notApplied: 0,
      removed: [],
    });
  });

  it("should skip results with skipped status", async () => {
    const { runFixInteraction } = await import("./fix-interaction.js");

    const results: CheckResult[] = [
      {
        id: "skipped-2024",
        uuid: "uuid-3",
        status: "skipped",
        findings: [],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: [],
      },
    ];

    const findItem = ({ uuid }: CheckResult): CslItem | undefined =>
      items.find((i) => i.custom?.uuid === uuid);

    const result = await runFixInteraction(results, mockLibrary as never, findItem, items);

    expect(result.totalFindings).toBe(0);
  });

  it("should count findings for warning results", async () => {
    const { getFixActionsForFinding } = await import("./fix-actions.js");
    const mockGetActions = vi.mocked(getFixActionsForFinding);
    mockGetActions.mockReturnValue([]);

    const { runFixInteraction } = await import("./fix-interaction.js");

    const results: CheckResult[] = [
      {
        id: "retracted-2024",
        uuid: "uuid-1",
        status: "warning",
        findings: [
          {
            type: "retracted",
            message: "Retracted",
            details: { retractionDoi: "10.1234/retraction" },
          },
        ],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      },
    ];

    const findItem = ({ uuid }: CheckResult): CslItem | undefined =>
      items.find((i) => i.custom?.uuid === uuid);

    const result = await runFixInteraction(results, mockLibrary as never, findItem, items);

    expect(result.totalFindings).toBe(1);
    expect(mockGetActions).toHaveBeenCalledWith(results[0].findings[0]);
  });

  it("should look up the reference of a result by the result, not by its id alone", async () => {
    const { runFixInteraction } = await import("./fix-interaction.js");
    const results: CheckResult[] = [
      {
        id: "same-id",
        uuid: "uuid-2",
        status: "warning",
        findings: [],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      },
    ];
    const findItem = vi.fn((_result: CheckResult): CslItem | undefined => undefined);

    await runFixInteraction(results, mockLibrary as never, findItem, items);

    expect(findItem).toHaveBeenCalledWith(results[0]);
  });

  it("should skip if item not found", async () => {
    const { runFixInteraction } = await import("./fix-interaction.js");

    const results: CheckResult[] = [
      {
        id: "nonexistent-2024",
        uuid: "uuid-99",
        status: "warning",
        findings: [{ type: "retracted", message: "Retracted" }],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      },
    ];

    const findItem = (_result: CheckResult): CslItem | undefined => undefined;

    const result = await runFixInteraction(results, mockLibrary as never, findItem, items);

    expect(result.totalFindings).toBe(0);
  });

  describe("applying fixes", () => {
    const item = items[0] as CslItem;
    const finding = (type: "retracted" | "concern", message: string) => ({ type, message });
    const messages = ["First finding", "Second finding", "Third finding"] as const;
    const results: CheckResult[] = [
      {
        id: "retracted-2024",
        uuid: "uuid-1",
        status: "warning",
        findings: [
          finding("retracted", messages[0]),
          finding("concern", messages[1]),
          finding("retracted", messages[2]),
        ],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      },
    ];
    let stderr: string;
    let terminal: FakeTerminal;

    /** Choose the only action for these findings, one after the other */
    const fix = async (asked: readonly string[]) => {
      for (const message of asked) await terminal.choose(message, "Tag");
    };

    afterEach(() => {
      terminal.restore();
      vi.restoreAllMocks();
    });

    beforeEach(async () => {
      terminal = new FakeTerminal();
      const { getFixActionsForFinding } = await import("./fix-actions.js");
      vi.mocked(getFixActionsForFinding).mockReturnValue([
        { type: "add_retracted_tag", label: "Tag" },
      ]);
      stderr = "";
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        stderr += String(chunk);
        return true;
      });
    });

    it("should give each fix the reference as the previous one has left it", async () => {
      const { applyFixAction } = await import("./fix-actions.js");
      const changed = (n: number) => ({ ...item, note: `fix ${n}` });
      vi.mocked(applyFixAction)
        .mockResolvedValueOnce({ applied: true, message: "one", item: changed(1) })
        .mockResolvedValueOnce({ applied: false, message: "two" })
        .mockResolvedValueOnce({ applied: true, message: "three", item: changed(3) });
      const { runFixInteraction } = await import("./fix-interaction.js");

      const running = runFixInteraction(results, mockLibrary as never, () => item, items);
      await fix(messages);
      const result = await running;

      const given = vi.mocked(applyFixAction).mock.calls.map(([, reference]) => reference);
      expect(given).toEqual([item, changed(1), changed(1)]);
      expect(result).toMatchObject({ applied: 2, totalFindings: 3 });
    });

    it("should pass the user's contact address to each fix (#162)", async () => {
      const { applyFixAction } = await import("./fix-actions.js");
      vi.mocked(applyFixAction).mockResolvedValue({ applied: true, message: "ok", item });
      const { runFixInteraction } = await import("./fix-interaction.js");
      const contact = { email: "user@example.com" };

      const running = runFixInteraction(
        results,
        mockLibrary as never,
        () => item,
        items,
        undefined,
        contact
      );
      await fix(messages);
      await running;

      for (const call of vi.mocked(applyFixAction).mock.calls) {
        expect(call[5]).toEqual(contact);
      }
    });

    // #157: the value is wrong, not the library; the next findings can still be fixed
    it("should go on after a fix whose value is refused", async () => {
      const { applyFixAction } = await import("./fix-actions.js");
      const message =
        'Cannot update with an invalid value:\n  - [retracted-2024] type: "x" is not a CSL type';
      vi.mocked(applyFixAction)
        .mockRejectedValueOnce(new CslValidationError(message, []))
        .mockResolvedValue({ applied: true, message: "Added tag", item });
      const { runFixInteraction } = await import("./fix-interaction.js");

      const running = runFixInteraction(results, mockLibrary as never, () => item, items);
      await fix(messages);
      const result = await running;

      expect(applyFixAction).toHaveBeenCalledTimes(3);
      expect(result).toMatchObject({ applied: 2, totalFindings: 3 });
      expect(result.error).toBeUndefined();
      expect(stderr).toContain(
        '  Not applied: Cannot update with an invalid value:\n    - [retracted-2024] type: "x" is not a CSL type\n'
      );
    });

    it("should show the texts of a service without control characters", async () => {
      const { applyFixAction } = await import("./fix-actions.js");
      vi.mocked(applyFixAction).mockResolvedValue({
        applied: true,
        message: "Added note: a\u001b[2Jb\nKept",
        item,
      });
      const { runFixInteraction } = await import("./fix-interaction.js");

      const running = runFixInteraction(results, mockLibrary as never, () => item, items);
      await fix(messages);
      await running;

      expect(stderr).toContain("  Added note: a[2Jb\nKept\n");
    });

    it("should stop at a fix that cannot be saved, and say what was saved", async () => {
      const { applyFixAction } = await import("./fix-actions.js");
      vi.mocked(applyFixAction)
        .mockResolvedValueOnce({ applied: true, message: "Added tag", item })
        .mockRejectedValueOnce(new Error("The lock was not free"));
      const { runFixInteraction } = await import("./fix-interaction.js");

      const running = runFixInteraction(results, mockLibrary as never, () => item, items);
      await fix(messages.slice(0, 2));
      const result = await running;

      expect(applyFixAction).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ applied: 1, error: "The lock was not free" });
      expect(stderr).toContain("  Error: The lock was not free. Not saved\n");
    });
  });
});

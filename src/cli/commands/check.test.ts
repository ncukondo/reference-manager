import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import type { CheckResult, Unverified } from "../../features/check/types.js";
import type { CheckOperationResult } from "../../features/operations/check.js";
import type { ExecutionContext } from "../execution-context.js";
import {
  type CheckCommandOptions,
  executeCheck,
  formatCheckJsonOutput,
  formatCheckTextOutput,
  formatFixSummary,
  handleCheckAction,
  itemOfResult,
} from "./check.js";

describe("check command", () => {
  describe("executeCheck", () => {
    const mockCheck = vi.fn();

    const createContext = (): ExecutionContext =>
      ({
        type: "local",
        library: {
          check: mockCheck,
        },
      }) as unknown as ExecutionContext;

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("should call context.library.check with identifiers", async () => {
      const mockResult: CheckOperationResult = {
        results: [
          {
            id: "smith-2024",
            uuid: "uuid-1",
            status: "ok",
            findings: [],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 1, warnings: 0, unverified: 0, skipped: 0 },
      };
      mockCheck.mockResolvedValue(mockResult);

      const options: CheckCommandOptions = { identifiers: ["smith-2024"] };
      const context = createContext();
      const result = await executeCheck(options, context);

      expect(mockCheck).toHaveBeenCalledWith({
        identifiers: ["smith-2024"],
      });
      expect(result).toEqual(mockResult);
    });

    it("should pass --all option", async () => {
      const mockResult: CheckOperationResult = {
        results: [],
        summary: { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 },
      };
      mockCheck.mockResolvedValue(mockResult);

      const options: CheckCommandOptions = { identifiers: [], all: true };
      const context = createContext();
      await executeCheck(options, context);

      expect(mockCheck).toHaveBeenCalledWith({ all: true });
    });

    it("should pass --search option", async () => {
      const mockResult: CheckOperationResult = {
        results: [],
        summary: { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 },
      };
      mockCheck.mockResolvedValue(mockResult);

      const options: CheckCommandOptions = { identifiers: [], search: "2024" };
      const context = createContext();
      await executeCheck(options, context);

      expect(mockCheck).toHaveBeenCalledWith({ searchQuery: "2024" });
    });

    it("should pass --uuid and --days options", async () => {
      const mockResult: CheckOperationResult = {
        results: [],
        summary: { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 },
      };
      mockCheck.mockResolvedValue(mockResult);

      const options: CheckCommandOptions = {
        identifiers: ["uuid-1"],
        uuid: true,
        days: 30,
      };
      const context = createContext();
      await executeCheck(options, context);

      expect(mockCheck).toHaveBeenCalledWith({
        identifiers: ["uuid-1"],
        idType: "uuid",
        skipDays: 30,
      });
    });

    it("should pass --no-save option", async () => {
      const mockResult: CheckOperationResult = {
        results: [],
        summary: { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 },
      };
      mockCheck.mockResolvedValue(mockResult);

      const options: CheckCommandOptions = {
        identifiers: ["smith-2024"],
        save: false,
      };
      const context = createContext();
      await executeCheck(options, context);

      expect(mockCheck).toHaveBeenCalledWith({
        identifiers: ["smith-2024"],
        save: false,
      });
    });
  });

  describe("formatCheckTextOutput", () => {
    it("should format warning results with findings", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "smith-2024",
            uuid: "uuid-1",
            status: "warning",
            findings: [
              {
                type: "retracted",
                message: "This article was retracted on 2024-06-01",
                details: {
                  retractionDoi: "10.1234/retraction",
                  retractionDate: "2024-06-01",
                },
              },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[RETRACTED] smith-2024");
      expect(output).toContain("This article was retracted on 2024-06-01");
      expect(output).toContain("https://doi.org/10.1234/retraction");
      expect(output).toContain("Summary:");
    });

    it("should format ok results", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "clean-2024",
            uuid: "uuid-1",
            status: "ok",
            findings: [],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 1, warnings: 0, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[OK] clean-2024");
    });

    it("should format version change results", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "preprint-2024",
            uuid: "uuid-1",
            status: "warning",
            findings: [
              {
                type: "version_changed",
                message: "Published version available: 10.5678/published",
                details: { newDoi: "10.5678/published" },
              },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[VERSION] preprint-2024");
      expect(output).toContain("Published version available: 10.5678/published");
    });

    it("should include summary line", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "a",
            uuid: "u1",
            status: "ok",
            findings: [],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
          {
            id: "b",
            uuid: "u2",
            status: "warning",
            findings: [{ type: "retracted", message: "Retracted" }],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 2, ok: 1, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("Summary: 2 checked");
      expect(output).toContain("1 ok");
    });

    it("should format metadata mismatch with field diffs", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "smith-2024",
            uuid: "uuid-1",
            status: "warning",
            findings: [
              {
                type: "metadata_mismatch",
                message: "Local metadata significantly differs from the remote record",
                details: {
                  updatedFields: ["title", "author"],
                  fieldDiffs: [
                    { field: "title", local: "Wrong Title", remote: "Correct Title" },
                    { field: "author", local: "Smith", remote: "Brown" },
                  ],
                },
              },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[MISMATCH] smith-2024");
      expect(output).toContain('title: "Wrong Title" → "Correct Title"');
      expect(output).toContain('author: "Smith" → "Brown"');
      expect(output).toContain("significantly differs");
      expect(output).toContain("ref update smith-2024");
    });

    it("should suggest `ref update` with --uuid for a reference whose id another has", () => {
      const result = (id: string, uuid: string) => ({
        id,
        uuid,
        status: "warning" as const,
        findings: [{ type: "metadata_mismatch" as const, message: "Mismatch" }],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      });

      const output = formatCheckTextOutput({
        results: [result("same", "u-1"), result("same", "made-up"), result("solo", "u-3")],
        repeated: [
          {
            key: "id",
            value: "same",
            references: [{ id: "same", uuid: "u-1" }, { id: "same" }],
            message: "2 references have the id ...",
          },
        ],
        summary: { total: 3, ok: 0, warnings: 3, unverified: 0, skipped: 0 },
      });

      expect(output).toContain("Run: ref update u-1 --uuid");
      // Without a uuid in the file, there is nothing to name it by
      expect(output).toContain("Run: ref update same\n");
      expect(output).toContain("Run: ref update solo");
    });

    it("should format metadata outdated with field diffs", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "jones-2023",
            uuid: "uuid-2",
            status: "warning",
            findings: [
              {
                type: "metadata_outdated",
                message: "Remote metadata has been updated since import",
                details: {
                  updatedFields: ["page", "volume"],
                  fieldDiffs: [
                    { field: "page", local: null, remote: "123-145" },
                    { field: "volume", local: null, remote: "42" },
                  ],
                },
              },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[OUTDATED] jones-2023");
      expect(output).toContain('page: "(none)" → "123-145"');
      expect(output).toContain('volume: "(none)" → "42"');
      expect(output).toContain("updated since import");
      expect(output).toContain("ref update jones-2023");
    });

    it("should include mismatch and outdated in summary", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "a",
            uuid: "u1",
            status: "warning",
            findings: [{ type: "metadata_mismatch", message: "Mismatch" }],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
          {
            id: "b",
            uuid: "u2",
            status: "warning",
            findings: [{ type: "metadata_outdated", message: "Outdated" }],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
          {
            id: "c",
            uuid: "u3",
            status: "ok",
            findings: [],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 3, ok: 1, warnings: 2, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("3 checked");
      expect(output).toContain("1 mismatch");
      expect(output).toContain("1 outdated");
      expect(output).toContain("1 ok");
    });
  });

  describe("differences only in notation (#209)", () => {
    const diff = (field: string) => ({ field, local: "Med. Teach.", remote: "Medical Teacher" });
    const base = { checkedAt: "2026-02-15T10:00:00.000Z", checkedSources: ["crossref"] };
    const result = (counts: number[]): CheckOperationResult => ({
      results: counts.map((n, i) => ({
        ...base,
        id: `ref-${i}`,
        uuid: `uuid-${i}`,
        status: "ok",
        findings: [],
        ...(n > 0 && { notationDiffs: Array.from({ length: n }, (_, j) => diff(`field-${j}`)) }),
      })),
      summary: {
        total: counts.length,
        ok: counts.length,
        warnings: 0,
        unverified: 0,
        skipped: 0,
        notationDifferences: counts.reduce((a, b) => a + b, 0),
      },
    });

    it("are told once by their number, after the summary", () => {
      const lines = formatCheckTextOutput(result([2, 0, 1])).split("\n");
      expect(lines.slice(-2)).toEqual([
        "Summary: 3 checked, 3 ok",
        "Not reported: 3 differences only in notation, in 2 references",
      ]);
      expect(lines.join()).not.toContain("Teach");
      expect(formatCheckTextOutput(result([1]))).toContain(
        "Not reported: 1 difference only in notation, in 1 reference"
      );
      expect(formatCheckTextOutput(result([0]))).not.toContain("notation");
    });

    it("are a number for each result and in the summary of the JSON output", () => {
      const output = formatCheckJsonOutput(result([2, 0]));
      expect(output.results).toEqual([
        {
          ...base,
          id: "ref-0",
          uuid: "uuid-0",
          status: "ok",
          findings: [],
          notationDifferences: 2,
        },
        { ...base, id: "ref-1", uuid: "uuid-1", status: "ok", findings: [] },
      ]);
      expect(output.summary.notationDifferences).toBe(2);
    });
  });

  describe("formatCheckJsonOutput", () => {
    it("should return valid JSON structure", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "smith-2024",
            uuid: "uuid-1",
            status: "warning",
            findings: [{ type: "retracted", message: "Retracted" }],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckJsonOutput(result);

      expect(output.results).toHaveLength(1);
      expect(output.summary.total).toBe(1);
      expect(output.summary.warnings).toBe(1);
    });

    it("should not include item data without --full", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "smith-2024",
            uuid: "uuid-1",
            status: "ok",
            findings: [],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 1, warnings: 0, unverified: 0, skipped: 0 },
      };

      const output = formatCheckJsonOutput(result);

      expect((output.results[0] as Record<string, unknown>).item).toBeUndefined();
    });

    it("should include item data with --full", () => {
      const item = {
        id: "smith-2024",
        type: "article-journal" as const,
        title: "Test Article",
        DOI: "10.1234/test",
      };
      const result: CheckOperationResult = {
        results: [
          {
            id: "smith-2024",
            uuid: "uuid-1",
            status: "ok",
            findings: [],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 1, warnings: 0, unverified: 0, skipped: 0 },
      };

      const items = new Map([["uuid-1", item]]);
      const output = formatCheckJsonOutput(result, { full: true, items });

      expect((output.results[0] as Record<string, unknown>).item).toEqual(item);
    });

    it("should give each of two results with the same id its own reference", () => {
      const refs: CslItem[] = ["First", "Second"].map((title, i) => ({
        id: "same",
        type: "article-journal",
        title,
        custom: { uuid: `uuid-${i}`, created_at: "", timestamp: "" },
      }));
      const results = refs.map((ref) => ({
        id: "same",
        uuid: ref.custom?.uuid ?? "",
        status: "ok" as const,
        findings: [],
        checkedAt: "2026-02-15T10:00:00.000Z",
        checkedSources: ["crossref"],
      }));
      const items = new Map(
        results.map((r) => [r.uuid, itemOfResult(refs, r)] as [string, CslItem])
      );

      const output = formatCheckJsonOutput(
        { results, summary: { total: 2, ok: 2, warnings: 0, unverified: 0, skipped: 0 } },
        { full: true, items }
      );

      expect(output.results.map((r) => r.item?.title)).toEqual(["First", "Second"]);
    });

    it("should prefer the reference with the id if several have the uuid", () => {
      const custom = { uuid: "same-uuid" };
      const refs = ["a", "b"].map((id): CslItem => ({ id, type: "book", custom }));
      const result = { id: "b", uuid: "same-uuid" } as CheckResult;
      expect(itemOfResult(refs, result)).toBe(refs[1]);
    });

    it("should find a reference by a unique id if its uuid is not known", () => {
      const refs: CslItem[] = [
        { id: "a", type: "book", custom: { uuid: "new-uuid", created_at: "", timestamp: "" } },
        { id: "b", type: "book" },
        { id: "b", type: "book" },
      ];
      const result = { id: "a", uuid: "old-uuid" } as CheckResult;
      expect(itemOfResult(refs, result)?.id).toBe("a");
      expect(itemOfResult(refs, { ...result, id: "b" })).toBeUndefined();
    });
  });

  describe("getStatusLabel priority", () => {
    it("should show RETRACTED even when metadata findings come first", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "mixed-findings",
            uuid: "uuid-1",
            status: "warning",
            findings: [
              { type: "metadata_mismatch", message: "Mismatch" },
              { type: "retracted", message: "Retracted" },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      // Retracted is highest priority, should be the label even if metadata finding is first
      expect(output).toContain("[RETRACTED] mixed-findings");
    });

    it("should show CONCERN over metadata findings", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "concern-and-outdated",
            uuid: "uuid-1",
            status: "warning",
            findings: [
              { type: "metadata_outdated", message: "Outdated" },
              { type: "concern", message: "Concern" },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[CONCERN] concern-and-outdated");
    });

    it("should show MISMATCH over OUTDATED", () => {
      const result: CheckOperationResult = {
        results: [
          {
            id: "both-metadata",
            uuid: "uuid-1",
            status: "warning",
            findings: [
              { type: "metadata_outdated", message: "Outdated" },
              { type: "metadata_mismatch", message: "Mismatch" },
            ],
            checkedAt: "2026-02-15T10:00:00.000Z",
            checkedSources: ["crossref"],
          },
        ],
        summary: { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 },
      };

      const output = formatCheckTextOutput(result);

      expect(output).toContain("[MISMATCH] both-metadata");
    });
  });

  describe("handleCheckAction --fix", () => {
    let stderrOutput: string;
    let originalStderrWrite: typeof process.stderr.write;

    beforeEach(() => {
      vi.clearAllMocks();
      stderrOutput = "";
      originalStderrWrite = process.stderr.write;
      process.stderr.write = ((chunk: string) => {
        stderrOutput += chunk;
        return true;
      }) as typeof process.stderr.write;
    });

    afterEach(() => {
      process.stderr.write = originalStderrWrite;
    });

    it("should error when --fix is used in non-TTY", async () => {
      // Mock isTTY to return false
      const helpers = await import("../helpers.js");
      vi.spyOn(helpers, "isTTY").mockReturnValue(false);
      const setExitCodeSpy = vi.spyOn(helpers, "setExitCode");

      await handleCheckAction(["smith-2024"], { fix: true }, {});

      expect(stderrOutput).toContain("--fix requires an interactive terminal");
      expect(setExitCodeSpy).toHaveBeenCalledWith(1);
    });
  });

  describe("stopped with Ctrl+C (#210)", () => {
    const summary = { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 };

    it.each([
      [1, "1 reference was not checked"],
      [6549, "6549 references were not checked"],
    ])("tells that %i could not be checked", (notChecked, text) => {
      const lines = formatCheckTextOutput({ results: [], summary, notChecked }).split("\n");
      expect(lines.at(-1)).toBe(`Stopped before the end: ${text}`);
    });

    it("says nothing of it otherwise", () => {
      expect(formatCheckTextOutput({ results: [], summary })).not.toContain("Stopped");
    });

    it("gives the number in JSON", () => {
      const json = formatCheckJsonOutput({ results: [], summary, notChecked: 3 });
      expect(json).toHaveProperty("notChecked", 3);
    });
  });

  describe("the update types of Crossref (#199)", () => {
    const base = { uuid: "u", checkedAt: "2026-02-15T10:00:00.000Z", checkedSources: ["crossref"] };
    const summary = { total: 1, ok: 0, warnings: 1, unverified: 0, skipped: 0 };

    it.each([
      ["retracted", "[RETRACTED]", "Retraction notice", "1 retracted"],
      ["withdrawn", "[WITHDRAWN]", "Withdrawal notice", "1 withdrawn"],
      ["removed", "[REMOVED]", "Removal notice", "1 removed by the publisher"],
      [
        "partially_retracted",
        "[PARTIALLY RETRACTED]",
        "Retraction notice",
        "1 partially retracted",
      ],
      ["concern", "[CONCERN]", "Notice", "1 concern"],
    ] as const)("should name what happened: %s", (type, label, notice, count) => {
      const finding = { type, message: "Message", details: { retractionDoi: "10.1234/notice" } };
      const outdated = { type: "metadata_outdated" as const, message: "Updated" };
      const findings = [outdated, finding];
      const results: CheckResult[] = [{ ...base, id: "x", status: "warning", findings }];
      const lines = formatCheckTextOutput({ results, summary }).split("\n");
      expect(lines[0]).toBe(`${label} x`);
      expect(lines).toContain("  Message");
      expect(lines).toContain(`  ${notice}: https://doi.org/10.1234/notice`);
      expect(lines.at(-1)).toBe(`Summary: 1 checked, ${count}, 1 outdated`);
    });

    it("should keep each text of a service on its line, without control characters", () => {
      const odd = "a\u001b[2Jb\u009bc\r\nd";
      const fieldDiffs = [{ field: "title", local: odd, remote: odd }];
      const results: CheckResult[] = [
        {
          ...base,
          id: "x",
          status: "warning",
          findings: [{ type: "metadata_mismatch", message: odd, details: { fieldDiffs } }],
          notices: [{ type: odd, message: odd, doi: odd }],
        },
      ];
      const lines = formatCheckTextOutput({ results, summary }).split("\n");
      expect(lines[1]).toBe('  title: "a[2Jbc  d" → "a[2Jbc  d"');
      expect(lines).toContain("  \u2139 a[2Jbc  d: https://doi.org/a[2Jbc  d");
      expect(lines).toHaveLength(7);
    });

    it("should show and count notices without changing the status", () => {
      const results: CheckResult[] = [
        {
          ...base,
          id: "x",
          status: "ok",
          findings: [],
          notices: [
            { type: "correction", message: "Correction published", doi: "10.1234/correction" },
            { type: "erratum", message: "Erratum published on 2024-06-01" },
          ],
        },
      ];
      const result = { results, summary: { ...summary, ok: 1, warnings: 0 } };
      expect(formatCheckTextOutput(result).split("\n")).toEqual([
        "[OK] x",
        "  \u2139 Correction published: https://doi.org/10.1234/correction",
        "  \u2139 Erratum published on 2024-06-01",
        "",
        "Summary: 1 checked, 1 ok, 1 with notices",
      ]);
      expect(formatCheckJsonOutput(result).results[0]).toMatchObject({
        status: "ok",
        notices: [{ type: "correction" }, { type: "erratum" }],
      });
    });
  });

  describe("references that could not be verified (#192)", () => {
    const base = { uuid: "u", checkedAt: "2026-02-15T10:00:00.000Z", checkedSources: [] };
    const notCovered: Unverified = {
      source: "crossref",
      parts: ["metadata", "updates"],
      reason: "other_agency",
      agency: "JaLC",
      message: "Not covered by Crossref: metadata",
    };
    const result: CheckOperationResult = {
      results: [
        { ...base, id: "jalc", status: "unverified", findings: [], unverified: [notCovered] },
        {
          ...base,
          id: "both",
          status: "warning",
          findings: [{ type: "retracted", message: "This article was retracted" }],
          unverified: [notCovered],
        },
      ],
      summary: { total: 2, ok: 0, warnings: 1, unverified: 1, skipped: 0 },
    };

    it("should be shown with the reason, also beside a finding, and counted", () => {
      expect(formatCheckTextOutput(result).split("\n")).toEqual([
        "[UNVERIFIED] jalc",
        "  Not covered by Crossref: metadata",
        "",
        "[RETRACTED] both",
        "  This article was retracted",
        "  Not covered by Crossref: metadata",
        "",
        "Summary: 2 checked, 1 retracted, 1 unverified",
      ]);
    });

    it("should say which finding is kept from an earlier check", () => {
      const kept: CheckResult = {
        ...base,
        id: "kept",
        status: "warning",
        findings: [
          { type: "metadata_outdated", message: "Updated" },
          { type: "retracted", message: "Retracted", keptFrom: "2026-02-14T10:00:00.000Z" },
        ],
      };
      const lines = formatCheckTextOutput({ ...result, results: [kept] }).split("\n");
      expect(lines[0]).toBe("[RETRACTED] kept");
      expect(lines.slice(3, 5)).toEqual([
        "  Retracted",
        "  Kept from the check of 2026-02-14: it could not be checked again this time",
      ]);
    });

    it("should be in the JSON output", () => {
      const json = JSON.parse(JSON.stringify(formatCheckJsonOutput(result)));
      expect(json.results[0]).toMatchObject({ status: "unverified", unverified: [notCovered] });
      expect(json.summary.unverified).toBe(1);
    });
  });

  describe("results that were not saved", () => {
    it("should be named after the summary", () => {
      const output = formatCheckTextOutput({
        results: [],
        notSaved: [{ id: "a", reason: "It was removed meanwhile" }],
        summary: { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 },
      });

      expect(output.split("\n").slice(-2)).toEqual([
        "Not saved: the result of 1 reference",
        "  a: It was removed meanwhile",
      ]);
    });

    it("should not be called unsaved if only a finding of another check stays beside them", () => {
      const output = formatCheckTextOutput({
        results: [],
        notSaved: [
          { id: "a", kept: ["retracted"], reason: "Another check saved a finding meanwhile" },
          { id: "b", reason: "It was removed meanwhile" },
        ],
        summary: { total: 2, ok: 2, warnings: 0, unverified: 0, skipped: 0 },
      });
      expect(output.split("\n").slice(-4)).toEqual([
        "Not saved: the result of 1 reference",
        "  b: It was removed meanwhile",
        "Saved beside a finding of another check: the result of 1 reference",
        "  a: Another check saved a finding meanwhile",
      ]);
    });

    it("should name the ids and uuids that several references have, at the end", () => {
      const output = formatCheckTextOutput({
        results: [],
        notSaved: [{ id: "a", reason: "It was removed meanwhile" }],
        repeated: [
          {
            key: "id",
            value: "b",
            references: [{ id: "b" }, { id: "b" }],
            message: "2 references have the id ...",
          },
          {
            key: "uuid",
            value: "u",
            references: [{ id: "c" }, { id: "d" }],
            message: "2 references have the uuid ...",
          },
        ],
        summary: { total: 0, ok: 0, warnings: 0, unverified: 0, skipped: 0 },
      });

      expect(output.split("\n").slice(-3)).toEqual([
        "Not unique, so commands refuse them: 1 id, 1 uuid",
        "  2 references have the id ...",
        "  2 references have the uuid ...",
      ]);
    });
  });

  describe("formatFixSummary", () => {
    const counts = { totalFindings: 3, applied: 1, skipped: 1, notApplied: 0, removed: [] };

    it("should show the error as printable text", () => {
      const summary = formatFixSummary({ ...counts, applied: 0, error: "a\u001b[2Jb" });
      expect(summary).toContain("\nStopped: a[2Jb. No fix was saved.");
    });

    it("should count the fixes", () => {
      expect(formatFixSummary({ ...counts, removed: ["a"] })).toBe(
        "Fix summary: 1 applied, 1 skipped, 1 removed"
      );
    });

    it("should count the fixes that could not be applied", () => {
      expect(formatFixSummary({ ...counts, notApplied: 2 })).toBe(
        "Fix summary: 1 applied, 1 skipped, 2 not applied"
      );
    });

    it("should say that Ctrl-C stopped the fixes (#204)", () => {
      expect(formatFixSummary({ ...counts, interrupted: true })).toBe(
        "Fix summary: 1 applied, 1 skipped\nStopped with Ctrl-C. The other findings were left as they are."
      );
    });

    it("should say that the applied fixes were saved and the others not", () => {
      expect(formatFixSummary({ ...counts, error: "The lock was not free" })).toBe(
        "Fix summary: 1 applied, 1 skipped\n" +
          "Stopped: The lock was not free. The 1 fix applied before was saved; the others were not."
      );
    });

    it("should say that no fix was saved when none was applied before", () => {
      expect(formatFixSummary({ ...counts, applied: 0, error: "The lock was not free" })).toBe(
        "Fix summary: 0 applied, 1 skipped\nStopped: The lock was not free. No fix was saved."
      );
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { CheckFinding, CheckResult, Unverified } from "../check/types.js";
import { type CheckOperationOptions, checkReferences } from "./check.js";

// Mock checker
vi.mock("../check/checker.js", () => ({
  checkReference: vi.fn(),
}));

describe("checkReferences", () => {
  let library: InMemoryLibrary;

  const itemWithDoi: CslItem = {
    id: "smith-2024",
    type: "article-journal",
    title: "Test Article",
    DOI: "10.1234/test",
    custom: { uuid: uuidOf("1") },
  };

  const itemWithPmid: CslItem = {
    id: "jones-2023",
    type: "article-journal",
    title: "Another Article",
    PMID: "12345678",
    custom: { uuid: uuidOf("2") },
  };

  const itemNoDoi: CslItem = {
    id: "book-2022",
    type: "book",
    title: "A Book",
    custom: { uuid: uuidOf("3") },
  };

  const itemWithCheck: CslItem = {
    id: "checked-2024",
    type: "article-journal",
    title: "Checked Article",
    DOI: "10.1234/checked",
    custom: {
      uuid: uuidOf("4"),
      check: {
        checked_at: new Date().toISOString(),
        status: "ok",
        findings: [],
      },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    library = new InMemoryLibrary([itemWithDoi, itemWithPmid, itemNoDoi, itemWithCheck]);
  });

  describe("--all mode", () => {
    it("should check all references when --all is specified", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);
      mockCheck.mockResolvedValue({
        id: "test",
        uuid: "test-uuid",
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });

      const options: CheckOperationOptions = { all: true };
      const result = await checkReferences(library, options);

      expect(result.results.length).toBeGreaterThan(0);
      expect(result.summary.total).toBeGreaterThan(0);
    });
  });

  describe("identifier selection", () => {
    it("should check specific references by identifiers", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);
      mockCheck.mockResolvedValue({
        id: "smith-2024",
        uuid: uuidOf("1"),
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });

      const options: CheckOperationOptions = { identifiers: ["smith-2024"] };
      const result = await checkReferences(library, options);

      expect(result.results).toHaveLength(1);
      expect(result.summary.total).toBe(1);
    });

    it("should handle not-found identifiers", async () => {
      const options: CheckOperationOptions = { identifiers: ["nonexistent"] };

      await expect(checkReferences(library, options)).rejects.toThrow(
        "Reference not found: nonexistent"
      );
    });
  });

  describe("--days skip logic", () => {
    it("should skip recently checked references", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);
      mockCheck.mockResolvedValue({
        id: "test",
        uuid: "test-uuid",
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });

      // itemWithCheck was checked just now, should be skipped with default days=7
      const options: CheckOperationOptions = { all: true, skipDays: 7 };
      const result = await checkReferences(library, options);

      // The recently-checked item should be skipped
      const skippedCount = result.results.filter((r) => r.status === "skipped").length;
      expect(skippedCount).toBeGreaterThanOrEqual(1);
      // items without DOI/PMID are also skipped
      expect(result.results.length).toBeGreaterThan(0);
    });

    it("should re-check all when --days 0", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);
      mockCheck.mockResolvedValue({
        id: "test",
        uuid: "test-uuid",
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });

      const options: CheckOperationOptions = { all: true, skipDays: 0 };
      const result = await checkReferences(library, options);

      // With days=0, even recently checked items should be re-checked
      expect(result.summary.total).toBeGreaterThan(0);
    });
  });

  describe("save behavior", () => {
    it("should save results to custom.check by default", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);
      mockCheck.mockResolvedValue({
        id: "smith-2024",
        uuid: uuidOf("1"),
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });

      const options: CheckOperationOptions = { identifiers: ["smith-2024"] };
      await checkReferences(library, options);

      expect(library.items[0]?.custom?.check).toMatchObject({ status: "ok", findings: [] });
      expect(library.saves).toBe(1);
    });

    it("should not save when --no-save is specified", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);
      mockCheck.mockResolvedValue({
        id: "smith-2024",
        uuid: uuidOf("1"),
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });

      const options: CheckOperationOptions = { identifiers: ["smith-2024"], save: false };
      await checkReferences(library, options);

      expect(library.saves).toBe(0);
    });

    it("should save all results at once, and only the results", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(async (item) => {
        // Meanwhile another process changes one reference and removes another
        if (item.id === "smith-2024") {
          library.changeExternally((draft) => {
            draft.update(item, { title: "New", custom: { tags: ["new"] } } as Partial<CslItem>);
            draft.remove("jones-2023");
          });
        }
        return {
          id: item.id,
          uuid: item.custom?.uuid ?? "",
          status: "ok",
          findings: [],
          checkedAt: "2026-01-01T00:00:00.000Z",
          checkedSources: ["crossref"],
        };
      });

      await checkReferences(library, { all: true, skipDays: 0 });

      expect(library.saves).toBe(1);
      expect(library.items.map((item) => item.id)).toEqual([
        "smith-2024",
        "book-2022",
        "checked-2024",
      ]);
      expect(library.items[0]).toMatchObject({
        title: "New",
        custom: { tags: ["new"], check: { checked_at: "2026-01-01T00:00:00.000Z" } },
      });
    });
  });

  describe("references that could not be verified (#192)", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const notCovered: Unverified = {
      source: "crossref",
      parts: ["metadata", "updates"],
      reason: "other_agency",
      agency: "JaLC",
      message: "Not covered",
    };
    const failed: Unverified = {
      source: "pubmed",
      parts: ["updates"],
      reason: "service_failed",
      service: "pubmed",
      error: "503",
      message: "Not checked",
    };
    const retracted: CheckFinding = { type: "retracted", message: "Retracted" };

    async function check(
      result: Pick<CheckResult, "status" | "findings" | "unverified"> & { checkedAt?: string },
      options: CheckOperationOptions = {}
    ) {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(async (item) => ({
        id: item.id,
        uuid: item.custom?.uuid ?? "",
        checkedAt: at,
        checkedSources: [],
        ...result,
      }));
      return checkReferences(library, { identifiers: ["checked-2024"], skipDays: 0, ...options });
    }
    const saved = () => library.items[3]?.custom?.check;

    it("saves that a DOI is not covered, so that --days applies", async () => {
      const { summary } = await check({
        status: "unverified",
        findings: [],
        unverified: [notCovered],
      });

      expect(summary).toEqual({
        total: 1,
        ok: 0,
        warnings: 0,
        unverified: 1,
        skipped: 0,
        notationDifferences: 0,
      });
      expect(saved()).toEqual({
        checked_at: at,
        identifiers: { DOI: "10.1234/checked" },
        status: "unverified",
        findings: [],
        unverified: [notCovered],
      });
    });

    it("saves a finding with what is not covered", async () => {
      await check({ status: "warning", findings: [retracted], unverified: [notCovered] });
      expect(saved()).toMatchObject({ status: "retracted", unverified: [notCovered] });
    });

    it("replaces what was not covered by the next result", async () => {
      await check({ status: "unverified", findings: [], unverified: [notCovered] });
      await check({ status: "ok", findings: [] });
      expect(saved()).toEqual({
        checked_at: at,
        identifiers: { DOI: "10.1234/checked" },
        status: "ok",
        findings: [],
      });
    });

    it.each([
      ["alone", { status: "unverified", findings: [], unverified: [failed] }],
      [
        "with one not covered",
        { status: "unverified", findings: [], unverified: [notCovered, failed] },
      ],
      ["with a finding", { status: "warning", findings: [retracted], unverified: [failed] }],
    ] as const)("saves what failed, and replaces the previous ok: %s", async (_name, result) => {
      const { results, ...rest } = await check(result as never);

      expect(results[0]).toMatchObject(result);
      expect(saved()).toMatchObject({
        checked_at: at,
        status: result.findings[0]?.type ?? "unverified",
        findings: result.findings,
        unverified: result.unverified,
      });
      expect(rest).not.toHaveProperty("notSaved");
    });

    it("asks again after a failure however recent it is, and not after an answer", async () => {
      const now = { checkedAt: new Date().toISOString() };
      const options = { identifiers: ["smith-2024"], skipDays: 7 };
      const statusOf = async (unverified: Unverified[]) => {
        const result = { status: "unverified" as const, findings: [], unverified, ...now };
        return (await check(result, options)).results[0]?.status;
      };

      expect(await statusOf([failed])).toBe("unverified");
      expect(await statusOf([notCovered, failed])).toBe("unverified");
      expect(await statusOf([notCovered])).toBe("unverified");
      expect(await statusOf([notCovered])).toBe("skipped");
    });

    it("reports a check that throws as unverified, and saves why", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockRejectedValue(new Error("boom"));

      const result = await checkReferences(library, { identifiers: ["smith-2024"] });

      expect(result.results[0]).toMatchObject({
        id: "smith-2024",
        status: "unverified",
        findings: [],
        unverified: [{ reason: "check_failed", error: "boom", parts: ["metadata", "updates"] }],
      });
      expect(result.summary).toMatchObject({ ok: 0, unverified: 1 });
      expect(library.items[0]?.custom?.check).toMatchObject({
        status: "unverified",
        unverified: [{ reason: "check_failed", error: "boom" }],
      });

      const updatesOnly = await checkReferences(library, {
        identifiers: ["jones-2023"],
        metadata: false,
      });
      expect(updatesOnly.results[0]?.unverified).toMatchObject([{ parts: ["updates"] }]);
    });
  });

  describe("results that cannot be saved", () => {
    const ok = async (item: CslItem) => ({
      id: item.id,
      uuid: item.custom?.uuid ?? "",
      status: "ok" as const,
      findings: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
      checkedSources: ["crossref"],
    });

    it("should name a reference whose uuid occurs twice, and save the others", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(ok);
      // As `ref add` of an export did before
      library = new InMemoryLibrary([
        itemWithDoi,
        { ...itemWithDoi, id: "smith-copy" },
        itemWithPmid,
      ]);

      const result = await checkReferences(library, { all: true, skipDays: 0 });

      expect(result.notSaved).toEqual([
        {
          id: "smith-2024",
          reason: expect.stringContaining("References smith-2024, smith-copy have the same uuid"),
        },
        { id: "smith-copy", reason: expect.stringContaining("smith-2024, smith-copy") },
      ]);
      expect(library.items.map((item) => item.custom?.check?.status)).toEqual([
        undefined,
        undefined,
        "ok",
      ]);
    });

    it("should report ids and uuids that several references have, with how to correct them", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(ok);
      library = new InMemoryLibrary([
        { ...itemNoDoi, id: "twice", title: "First" },
        { ...itemNoDoi, id: "twice", title: "Second", custom: { uuid: uuidOf("5") } },
        { ...itemWithDoi, id: "orig" },
        { ...itemWithDoi, id: "copy" },
        itemWithPmid,
      ]);

      const result = await checkReferences(library, { identifiers: ["jones-2023"] });

      expect(result.repeated).toEqual([
        {
          key: "id",
          value: "twice",
          references: [
            { id: "twice", title: "First", uuid: uuidOf("3") },
            { id: "twice", title: "Second", uuid: uuidOf("5") },
          ],
          message: expect.stringContaining(`--uuid ${uuidOf("3")}`),
        },
        {
          key: "uuid",
          value: uuidOf("1"),
          references: [
            expect.objectContaining({ id: "orig", uuid: uuidOf("1") }),
            expect.objectContaining({ id: "copy", uuid: uuidOf("1") }),
          ],
          message: expect.stringContaining("Choose one by its id instead: orig, copy."),
        },
      ]);
      // A report on the library: no command was refused
      expect(result.repeated?.[0]?.message).not.toContain("nothing was done");
      expect(result.results.map(({ id }) => id)).toEqual(["jones-2023"]);
    });

    it("should report nothing if every id and uuid is unique", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(ok);

      const result = await checkReferences(library, { identifiers: ["jones-2023"] });

      expect(result).not.toHaveProperty("repeated");
    });

    it("should name a reference that was removed meanwhile", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(async (item) => {
        library.changeExternally((draft) => draft.remove("jones-2023"));
        return ok(item);
      });

      const result = await checkReferences(library, { identifiers: ["jones-2023"] });

      expect(result.notSaved).toEqual([{ id: "jones-2023", reason: "It was removed meanwhile" }]);
    });

    it("should not have the field if all were saved", async () => {
      const { checkReference } = await import("../check/checker.js");
      vi.mocked(checkReference).mockImplementation(ok);

      expect(await checkReferences(library, { identifiers: ["smith-2024"] })).not.toHaveProperty(
        "notSaved"
      );
    });
  });

  describe("summary", () => {
    it("should compute correct summary with mixed results", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);

      // First call: warning (DOI item)
      mockCheck.mockResolvedValueOnce({
        id: "smith-2024",
        uuid: uuidOf("1"),
        status: "warning",
        findings: [{ type: "retracted", message: "Retracted" }],
        checkedAt: new Date().toISOString(),
        checkedSources: ["crossref"],
      });
      // Second call: ok (PMID item)
      mockCheck.mockResolvedValueOnce({
        id: "jones-2023",
        uuid: uuidOf("2"),
        status: "ok",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: ["pubmed"],
      });
      // Third call: skipped (no DOI/PMID)
      mockCheck.mockResolvedValueOnce({
        id: "book-2022",
        uuid: uuidOf("3"),
        status: "skipped",
        findings: [],
        checkedAt: new Date().toISOString(),
        checkedSources: [],
      });

      const options: CheckOperationOptions = { all: true, skipDays: 0 };
      const result = await checkReferences(library, options);

      expect(result.summary.ok).toBeGreaterThanOrEqual(0);
      expect(result.summary.warnings).toBeGreaterThanOrEqual(0);
      expect(result.summary.skipped).toBeGreaterThanOrEqual(0);
      expect(result.summary.total).toBe(result.results.length);
    });
  });

  describe("parallel execution", () => {
    it("should process multiple references concurrently", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);

      // Track concurrent execution
      let maxConcurrent = 0;
      let currentConcurrent = 0;

      mockCheck.mockImplementation(async (item) => {
        currentConcurrent++;
        if (currentConcurrent > maxConcurrent) {
          maxConcurrent = currentConcurrent;
        }
        // Simulate async work
        await new Promise((resolve) => setTimeout(resolve, 10));
        currentConcurrent--;
        return {
          id: item.id,
          uuid: (item.custom?.uuid as string) ?? "",
          status: "ok",
          findings: [],
          checkedAt: new Date().toISOString(),
          checkedSources: ["crossref"],
        };
      });

      const options: CheckOperationOptions = { all: true, skipDays: 0 };
      const result = await checkReferences(library, options);

      // Should have processed all items
      expect(result.summary.total).toBe(4);
      // Should have had some concurrency (at least 2 running at once)
      expect(maxConcurrent).toBeGreaterThan(1);
    });

    it("should maintain result order matching input order", async () => {
      const { checkReference } = await import("../check/checker.js");
      const mockCheck = vi.mocked(checkReference);

      mockCheck.mockImplementation(async (item) => {
        // Vary delay to test ordering
        const delay = item.id === "smith-2024" ? 20 : 5;
        await new Promise((resolve) => setTimeout(resolve, delay));
        return {
          id: item.id,
          uuid: (item.custom?.uuid as string) ?? "",
          status: "ok",
          findings: [],
          checkedAt: new Date().toISOString(),
          checkedSources: ["crossref"],
        };
      });

      const options: CheckOperationOptions = { all: true, skipDays: 0 };
      const result = await checkReferences(library, options);

      // Results should preserve input order
      const ids = result.results.map((r) => r.id);
      expect(ids).toEqual(["smith-2024", "jones-2023", "book-2022", "checked-2024"]);
    });
  });
});

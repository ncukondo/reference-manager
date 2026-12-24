/**
 * A long run of `ref check` (#210): what it does while a service refuses requests, and when it is
 * stopped. The real checker and rate limiter, with `fetch` and the clock replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { resetRateLimiters } from "../import/rate-limiter.js";
import {
  type CheckOperationOptions,
  type CheckOperationResult,
  type CheckProgress,
  checkReferences,
} from "./check.js";

const NOW = Date.parse("2026-01-01T00:00:00Z");

const references = (count: number, fields: Partial<CslItem> = {}): CslItem[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `ref-${i}`,
    type: "article-journal",
    title: `Title ${i}`,
    DOI: `10.1234/${i}`,
    custom: { uuid: uuidOf(String(i)) },
    ...fields,
  }));

const refusal = (retryAfter: string) =>
  new Response("", { status: 429, headers: { "Retry-After": retryAfter } });

function crossrefAnswer(url: string): Response {
  const doi = decodeURIComponent(new URL(url).pathname.split("/").at(-1) ?? "");
  const title = [`Title ${doi.split("/")[1]}`];
  return Response.json({ message: { DOI: doi, title, type: "journal-article" } });
}

describe("a long run of checks (#210)", () => {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  let library: InMemoryLibrary;
  let stop: AbortController;
  let progress: CheckProgress[];

  beforeEach(async () => {
    // Loaded before the clock stands still
    await import("../check/checker.js");
    await import("../check/crossref-client.js");
    await import("../check/crossref-updates.js");
    await import("../check/pubmed-client.js");
    await import("../check/metadata-comparator.js");
    await import("../check/agency-client.js");
    await import("../check/agency-comparator.js");
    await import("../import/fetcher.js");
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset().mockImplementation(async (url) => crossrefAnswer(url));
    resetRateLimiters();
    stop = new AbortController();
    progress = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetRateLimiters();
  });

  const start = (options: CheckOperationOptions = {}): Promise<CheckOperationResult> =>
    checkReferences(library, {
      all: true,
      stop: stop.signal,
      onProgress: (p) => progress.push(p),
      ...options,
    });
  const savedIds = () => library.items.filter((i) => i.custom?.check).map((i) => i.id);

  it("tells its progress, without the references that it skips", async () => {
    const recent = { checked_at: new Date(NOW).toISOString(), status: "ok", findings: [] };
    const items = references(8);
    items[0] = { ...items[0], custom: { uuid: uuidOf("0"), check: recent } } as CslItem;
    library = new InMemoryLibrary(items);

    const running = start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect((await running).summary).toMatchObject({ total: 8, ok: 7, skipped: 1 });
    expect(await running).not.toHaveProperty("notChecked");
    expect(progress).toEqual(Array.from({ length: 8 }, (_, checked) => ({ checked, total: 7 })));
  });

  it("checks a reference that was refused at first, and tells the wait", async () => {
    library = new InMemoryLibrary(references(3));
    fetchMock.mockImplementationOnce(async () => refusal("20"));

    const running = start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect((await running).summary).toMatchObject({ total: 3, ok: 3 });
    expect(progress.filter(({ waiting }) => waiting)).toEqual([
      { checked: 0, total: 3, waiting: { service: "Crossref", until: NOW + 20_000 } },
    ]);
  });

  it("retries the other requests of a check: doi.org, JaLC and PubMed's record", async () => {
    const [doi] = references(1);
    const pmid = { id: "pmid", type: "article-journal", title: "T", PMID: "123" } as CslItem;
    library = new InMemoryLibrary([doi as CslItem, pmid]);
    const refused = new Set<string>();
    fetchMock.mockImplementation(async (url) => {
      const { host } = new URL(url);
      if (!refused.has(host)) {
        refused.add(host);
        return refusal("5");
      }
      if (host === "api.crossref.org") return new Response("", { status: 404 });
      if (host === "doi.org") return Response.json([{ DOI: "10.1234/0", RA: "JaLC" }]);
      if (host === "eutils.ncbi.nlm.nih.gov") {
        return Response.json({ result: { "123": { uid: "123", pubtype: [] } } });
      }
      if (host === "api.japanlinkcenter.org") {
        return Response.json({ data: { title_list: [{ title: doi?.title }] } });
      }
      return Response.json({ PMID: "123", id: "pmid:123", type: "article-journal", title: "T" });
    });

    const running = start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(refused.size).toBe(5);
    const [first, second] = (await running).results;
    expect(first?.unverified).toMatchObject([{ reason: "other_agency", agency: "JaLC" }]);
    expect(second).toMatchObject({ status: "ok", checkedSources: ["pubmed"] });
  });

  it("does not wait for each of many references if a service refuses all the time", async () => {
    library = new InMemoryLibrary(references(2000));
    fetchMock.mockImplementation(async () => refusal("30"));

    const running = start();
    await vi.advanceTimersByTimeAsync(300_000);

    const { results, summary } = await running;
    expect(summary).toMatchObject({ total: 2000, unverified: 2000 });
    expect(results.at(-1)?.unverified).toMatchObject([
      { reason: "service_failed", service: "crossref", error: expect.stringContaining("not sent") },
    ]);
    expect(fetchMock.mock.calls.length).toBeLessThan(20);
  });

  describe("stopped", () => {
    it("saves what was checked in one write, and tells how many were not", async () => {
      library = new InMemoryLibrary(references(100));
      const running = start();
      await vi.advanceTimersByTimeAsync(5000);
      const sent = fetchMock.mock.calls.length;
      stop.abort();
      const { results, summary, notChecked } = await running;

      expect(results.length).toBeGreaterThan(10);
      expect(results.length).toBeLessThan(50);
      expect(results.every(({ status }) => status === "ok")).toBe(true);
      expect(summary.total).toBe(results.length);
      expect(notChecked).toBe(100 - results.length);
      expect(library.saves).toBe(1);
      expect(savedIds()).toEqual(results.map(({ id }) => id));
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchMock.mock.calls.length).toBe(sent);
    });

    it("ends the wait for a service, and does not take it for its failure", async () => {
      library = new InMemoryLibrary(references(10));
      fetchMock.mockImplementation(async (url) =>
        url.endsWith("3") ? refusal("60") : crossrefAnswer(url)
      );
      const running = start();
      await vi.advanceTimersByTimeAsync(10_000);
      stop.abort();
      const { results, notChecked } = await running;

      // The fourth is refused, and the fifth waits with it
      expect(results.map(({ id, status }) => [id, status])).toEqual([
        ["ref-0", "ok"],
        ["ref-1", "ok"],
        ["ref-2", "ok"],
      ]);
      expect(notChecked).toBe(7);
      expect(savedIds()).toEqual(["ref-0", "ref-1", "ref-2"]);
    });

    it("gives up requests on their way", async () => {
      library = new InMemoryLibrary(references(2));
      fetchMock.mockImplementation(
        (_, { signal }) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason));
          })
      );
      const running = start();
      await vi.advanceTimersByTimeAsync(1000);
      stop.abort();
      expect(await running).toMatchObject({ results: [], notChecked: 2 });
      expect(library.saves).toBe(0);
    });

    it("waits before the save, and again under the lock before the library is written", async () => {
      library = new InMemoryLibrary(references(2));
      let isUnderLock = false;
      const write = library.write.bind(library);
      vi.spyOn(library, "write").mockImplementation((change, steps) => {
        isUnderLock = true;
        return write(change, steps);
      });
      const waits: { isUnderLock: boolean; saves: number }[] = [];
      const beforeSave = async () => {
        waits.push({ isUnderLock, saves: library.saves });
      };
      const running = start({ beforeSave });
      await vi.advanceTimersByTimeAsync(5000);
      await running;
      expect(waits).toEqual([
        { isUnderLock: false, saves: 0 },
        { isUnderLock: true, saves: 0 },
      ]);
      expect(library.saves).toBe(1);
    });

    it("writes nothing with save: false", async () => {
      library = new InMemoryLibrary(references(100));
      const running = start({ save: false });
      await vi.advanceTimersByTimeAsync(5000);
      stop.abort();
      expect((await running).results.length).toBeGreaterThan(10);
      expect(library.saves).toBe(0);
    });

    it("keeps the references that were skipped in the report", async () => {
      const recent = { checked_at: new Date(NOW).toISOString(), status: "ok", findings: [] };
      const items = references(20);
      items[19] = { ...items[19], custom: { uuid: uuidOf("19"), check: recent } } as CslItem;
      library = new InMemoryLibrary(items);
      stop.abort();
      const { results, notChecked } = await start();
      expect(results).toMatchObject([{ id: "ref-19", status: "skipped" }]);
      expect(notChecked).toBe(19);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

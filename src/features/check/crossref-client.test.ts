import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildUserAgent } from "../import/contact.js";
import { queryCrossref } from "./crossref-client.js";

// Mock rate limiter
const mockGetRateLimiter = vi.hoisted(() =>
  vi.fn((_api: string, _config: object) => ({ acquire: () => Promise.resolve() }))
);
vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: mockGetRateLimiter,
}));

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("queryCrossref", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The polite pool allows twice the public one's rate (#162)
  it("should ask for the polite pool's rate limit with a contact address", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ message: {} }) });

    await queryCrossref("10.1234/test", { email: "user@example.com" });

    expect(mockGetRateLimiter).toHaveBeenCalledWith("crossref", { crossrefContact: true });
    expect(String(mockFetch.mock.calls[0]?.[0])).toContain("mailto=user%40example.com");
  });

  it("should name the tool in the User-Agent, with the address when set", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ message: {} }) });

    await queryCrossref("10.1234/test", { email: "user@example.com" });
    await queryCrossref("10.1234/test");

    const headers = (call: number) =>
      (mockFetch.mock.calls[call]?.[1] as { headers?: Record<string, string> } | undefined)
        ?.headers ?? {};
    expect(headers(0)["User-Agent"]).toBe(buildUserAgent("user@example.com"));
    expect(headers(1)["User-Agent"]).toBe(buildUserAgent());
  });

  it("should treat a blank address as none", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ message: {} }) });

    await queryCrossref("10.1234/test", { email: "  " });

    expect(mockGetRateLimiter).toHaveBeenCalledWith("crossref", {});
    expect(String(mockFetch.mock.calls[0]?.[0])).not.toContain("mailto");
  });

  it("should ask for the public pool's rate limit without a contact address", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ message: {} }) });

    await queryCrossref("10.1234/test");

    expect(mockGetRateLimiter).toHaveBeenCalledWith("crossref", {});
    expect(String(mockFetch.mock.calls[0]?.[0])).not.toContain("mailto");
  });

  it("should return updates when article has retraction", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          title: ["Test Article"],
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction-notice",
              label: "Retraction",
              updated: { "date-parts": [[2024, 6, 1]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].type).toBe("retraction");
    expect(result.updates[0].doi).toBe("10.1234/retraction-notice");
    expect(result.updates[0].date).toBe("2024-06-01");
  });

  it("should return updates when article has expression of concern", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          "updated-by": [
            {
              type: "expression-of-concern",
              DOI: "10.1234/concern-notice",
              label: "Expression of Concern",
              updated: { "date-parts": [[2024, 3, 15]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].type).toBe("expression_of_concern");
  });

  it("should return updates when preprint has new version", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/preprint",
          "updated-by": [
            {
              type: "new_version",
              DOI: "10.5678/published",
              label: "New version",
              updated: { "date-parts": [[2024, 9, 1]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/preprint");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].type).toBe("new_version");
    expect(result.updates[0].doi).toBe("10.5678/published");
  });

  it("should return empty updates when no updated-by field", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/clean",
          title: ["Clean Article"],
        },
      }),
    });

    const result = await queryCrossref("10.1234/clean");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(0);
  });

  it("should handle fetch errors", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Network error"));

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain("Network error");
  });

  it("should handle non-ok HTTP responses", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: "Not Found",
    });

    const result = await queryCrossref("10.1234/nonexistent");

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain("404");
  });

  it("should tell a DOI that Crossref does not hold from other failures (#192)", async () => {
    const answer = (status: number) => ({ ok: false, status, statusText: "Status text" });
    for (const [status, reason] of [
      [404, "not_found"],
      [429, "fetch_error"],
      [503, "fetch_error"],
    ] as const) {
      mockFetch.mockResolvedValueOnce(answer(status));
      expect(await queryCrossref("10.1234/test")).toMatchObject({ success: false, reason });
    }
    mockFetch.mockRejectedValueOnce(new Error("Network error"));
    expect(await queryCrossref("10.1234/test")).toMatchObject({ reason: "fetch_error" });
  });

  it("should fail when the answer has no record (#192)", async () => {
    for (const body of [{}, null, { message: "text" }, { message: {} }, { message: { a: 1 } }]) {
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => body });
      expect(await queryCrossref("10.1234/test")).toMatchObject({
        success: false,
        reason: "fetch_error",
      });
    }
  });

  it("should say that the updates cannot be read, and keep those that can (#192)", async () => {
    const retraction = { type: "retraction", DOI: "10.1234/notice" };
    for (const [fields, updates] of [
      [{ "updated-by": "retraction" }, []],
      [{ "updated-by": { type: "retraction" } }, []],
      [{ relation: "text", "updated-by": [retraction] }, ["retraction"]],
      [{ "updated-by": [null, retraction, { DOI: "10.1234/other" }] }, ["retraction"]],
    ] as const) {
      const message = { title: ["Title"], ...fields };
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ message }) });
      const result = await queryCrossref("10.1234/test");
      expect(result).toMatchObject({
        success: true,
        metadata: { title: "Title" },
        updatesError: "Crossref API returned unreadable updates for DOI 10.1234/test",
      });
      expect(result.success && result.updates.map(({ type }) => type)).toEqual(updates);
    }
  });

  it("should give up after 10 seconds, and say so (#192)", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    mockFetch.mockRejectedValueOnce(new DOMException("aborted", "TimeoutError"));

    const result = await queryCrossref("10.1234/test");

    expect(timeout).toHaveBeenCalledWith(10000);
    expect(mockFetch.mock.calls[0]?.[1]?.signal).toBe(timeout.mock.results[0]?.value);
    expect(result).toEqual({
      success: false,
      reason: "fetch_error",
      error: "Crossref did not answer within 10 seconds for DOI 10.1234/test",
    });
  });

  it("should handle multiple updates", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction",
              label: "Retraction",
              updated: { "date-parts": [[2024, 6, 1]] },
            },
            {
              type: "expression-of-concern",
              DOI: "10.1234/concern",
              label: "Expression of Concern",
              updated: { "date-parts": [[2024, 3, 1]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(2);
  });

  it("should format date correctly from date-parts", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction",
              updated: { "date-parts": [[2024, 1, 5]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates[0].date).toBe("2024-01-05");
  });

  it("should include mailto query parameter when email is provided", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: { DOI: "10.1234/test" },
      }),
    });

    await queryCrossref("10.1234/test", { email: "user@example.com" });

    const calledUrl = mockFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("mailto=user%40example.com");
  });

  it("should not include mailto when no email is provided", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: { DOI: "10.1234/test" },
      }),
    });

    await queryCrossref("10.1234/test");

    const calledUrl = mockFetch.mock.calls[0][0] as string;
    expect(calledUrl).not.toContain("mailto");
  });

  describe("metadata extraction", () => {
    it("should extract metadata from Crossref response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "ok",
          message: {
            DOI: "10.1234/test",
            title: ["A Study of Machine Learning"],
            author: [
              { family: "Smith", given: "John" },
              { family: "Jones", given: "Alice" },
            ],
            "container-title": ["Journal of AI"],
            type: "journal-article",
            page: "123-145",
            volume: "42",
            issue: "3",
            issued: { "date-parts": [[2024, 6, 15]] },
          },
        }),
      });

      const result = await queryCrossref("10.1234/test");

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.metadata).toBeDefined();
      expect(result.metadata?.title).toBe("A Study of Machine Learning");
      expect(result.metadata?.author).toEqual([
        { family: "Smith", given: "John" },
        { family: "Jones", given: "Alice" },
      ]);
      expect(result.metadata?.containerTitle).toBe("Journal of AI");
      expect(result.metadata?.type).toBe("journal-article");
      expect(result.metadata?.page).toBe("123-145");
      expect(result.metadata?.volume).toBe("42");
      expect(result.metadata?.issue).toBe("3");
      expect(result.metadata?.issued).toEqual({ "date-parts": [[2024, 6, 15]] });
    });

    it("should handle missing metadata fields gracefully", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "ok",
          message: {
            DOI: "10.1234/test",
            title: ["Minimal Article"],
          },
        }),
      });

      const result = await queryCrossref("10.1234/test");

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.metadata).toBeDefined();
      expect(result.metadata?.title).toBe("Minimal Article");
      expect(result.metadata?.author).toBeUndefined();
      expect(result.metadata?.containerTitle).toBeUndefined();
      expect(result.metadata?.page).toBeUndefined();
    });

    it("should handle empty title array", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "ok",
          message: {
            DOI: "10.1234/test",
            title: [],
          },
        }),
      });

      const result = await queryCrossref("10.1234/test");

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.metadata?.title).toBeUndefined();
    });

    it("should extract first title from title array", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "ok",
          message: {
            DOI: "10.1234/test",
            title: ["Primary Title", "Subtitle"],
          },
        }),
      });

      const result = await queryCrossref("10.1234/test");

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.metadata?.title).toBe("Primary Title");
    });

    it("should return undefined metadata when message has no recognized fields", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "ok",
          message: {
            DOI: "10.1234/test",
            "some-unknown-field": "value",
          },
        }),
      });

      const result = await queryCrossref("10.1234/test");

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.metadata).toBeUndefined();
    });

    it("should extract first container-title from array", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "ok",
          message: {
            DOI: "10.1234/test",
            title: ["Test"],
            "container-title": ["Journal of Science", "J. Sci."],
          },
        }),
      });

      const result = await queryCrossref("10.1234/test");

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.metadata?.containerTitle).toBe("Journal of Science");
    });
  });

  it("should detect retraction from updated-by field", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/retracted-article",
          title: ["Retracted Article"],
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction-notice",
              label: "Retraction",
              updated: { "date-parts": [[2024, 6, 1]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/retracted-article");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].type).toBe("retraction");
    expect(result.updates[0].doi).toBe("10.1234/retraction-notice");
    expect(result.updates[0].date).toBe("2024-06-01");
  });

  describe("direction and spelling (#199)", () => {
    const query = async (fields: object) => {
      const message = { DOI: "10.1234/test", ...fields };
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ message }) });
      const result = await queryCrossref("10.1234/test");
      if (!result.success) throw new Error(result.error);
      return result;
    };

    it("should not take what the work updates for updates of the work itself", async () => {
      const updated = { type: "retraction", DOI: "10.1234/retracted-article" };
      expect(await query({ "update-to": [updated] })).toEqual({ success: true, updates: [] });

      const correction = { type: "correction", DOI: "10.1234/correction" };
      const { updates } = await query({ "update-to": [updated], "updated-by": [correction] });
      expect(updates).toEqual([{ type: "correction", doi: "10.1234/correction" }]);
    });

    it.each([
      ["expression_of_concern", "expression_of_concern"],
      ["expression-of-concern", "expression_of_concern"],
      ["Expression of Concern", "expression_of_concern"],
      ["Partial-Retraction", "partial_retraction"],
      [" WITHDRAWAL ", "withdrawal"],
    ])("should read the type %s as %s", async (type, expected) => {
      const { updates } = await query({ "updated-by": [{ type }] });
      expect(updates).toEqual([{ type: expected }]);
    });

    it("should take spellings of one type and DOI for one update", async () => {
      const { updates } = await query({
        "updated-by": [
          { type: "expression_of_concern", DOI: "10.1234/Notice", source: "publisher" },
          { type: "expression-of-concern", DOI: "10.1234/notice", source: "retraction-watch" },
        ],
      });
      expect(updates).toEqual([{ type: "expression_of_concern", doi: "10.1234/Notice" }]);
    });

    it.each([
      ["the same DOI", "10.1234/test"],
      ["the DOI in another case", "10.1234/TEST"],
      ["the DOI as a URL", "https://doi.org/10.1234/test"],
      ["the DOI with a scheme", "doi:10.1234/test"],
    ])("should read an update of the work under its own DOI: %s", async (_name, doi) => {
      const own = { type: "retraction", DOI: doi };
      const other = { type: "retraction", DOI: "10.1234/other" };
      const updates = [{ type: "retraction", doi, isInPlace: true }];
      expect((await query({ "update-to": [other, own] })).updates).toEqual(updates);

      const both = { "updated-by": [own], "update-to": [{ ...own, DOI: "10.1234/test" }] };
      expect((await query(both)).updates).toEqual(updates);
    });

    it("should know its own DOI if the record has another one than was asked for", async () => {
      const own = { type: "withdrawal", DOI: "10.1234/primary" };
      const { updates } = await query({ DOI: "10.1234/primary", "update-to": [own] });
      expect(updates).toHaveLength(1);
    });

    it("should not guess whom an update is about that names no DOI", async () => {
      for (const field of ["text", [{ type: "retraction" }], [null], [{ DOI: "10.1234/test" }]]) {
        const result = await query({ "update-to": field });
        expect(result.updates).toEqual([]);
        expect(result.updatesError).toContain("unreadable updates");
      }
    });

    it.each([
      "",
      "  ",
      "n/a",
      "doi.org/10.1234/test",
      "https://www.doi.org/10.1234/test",
      "https://doi.org/10.1234%2Ftest",
      "10.1234/a%2Fb",
      ["10.1234/test"],
      123,
      { id: "10.1234/test" },
    ])("should neither ignore nor take for its own the unreadable DOI %j", async (doi) => {
      for (const DOI of ["10.1234/test", undefined]) {
        const fields = { DOI, title: ["Title"], "update-to": [{ type: "retraction", DOI: doi }] };
        const result = await query(fields);
        expect(result.updates).toEqual([]);
        expect(result.updatesError).toContain("unreadable updates");
      }
    });

    it("should take the more precise of two dates of one update", async () => {
      const entry = (...parts: number[]) => ({
        type: "retraction",
        updated: { "date-parts": [parts] },
      });
      for (const entries of [
        [entry(2024), entry(2024, 6, 1)],
        [entry(2024, 6, 1), entry(2024)],
      ]) {
        const { updates } = await query({ "updated-by": entries });
        expect(updates).toEqual([{ type: "retraction", date: "2024-06-01" }]);
      }
    });

    it("should take the date from whichever of two entries of one update has it", async () => {
      const entry = { type: "retraction", DOI: "10.1234/notice" };
      const dated = { ...entry, updated: { "date-parts": [[2024, 6, 1]] } };
      for (const entries of [
        [entry, dated],
        [dated, entry],
      ]) {
        const { updates } = await query({ "updated-by": entries });
        expect(updates).toEqual([
          { type: "retraction", doi: "10.1234/notice", date: "2024-06-01" },
        ]);
      }
    });

    it.each([
      [[[2024]], "2024"],
      [[[2024, 6]], "2024-06"],
      [[[2024, null, 3]], "2024"],
      [[[null]], undefined],
      [[["2024"]], undefined],
      [[[]], undefined],
      [[null], undefined],
    ])("should read the date-parts %j as %s", async (parts, date) => {
      const update = { type: "retraction", updated: { "date-parts": parts } };
      expect((await query({ "updated-by": [update] })).updates[0]?.date).toBe(date);
    });

    it("should not read an update with an empty type", async () => {
      const result = await query({ "updated-by": [{ type: " ", DOI: "10.1234/x" }] });
      expect(result.updates).toEqual([]);
      expect(result.updatesError).toContain("unreadable updates");
    });
  });

  describe("published version of a preprint (#199)", () => {
    const published = (id: unknown) => ({ "id-type": "doi", id, "asserted-by": "subject" });
    const query = async (relation: unknown) => {
      const message = { DOI: "10.1234/preprint", type: "posted-content", relation };
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ message }) });
      const result = await queryCrossref("10.1234/preprint");
      if (!result.success) throw new Error(result.error);
      return result;
    };

    it.each([
      ["a list", { "is-preprint-of": [published("10.5678/published")] }],
      ["one object", { "is-preprint-of": published("10.5678/published") }],
      ["a DOI as a URL", { "is-preprint-of": [published("https://doi.org/10.5678/published")] }],
      [
        "an id-type in another case",
        { "is-preprint-of": [{ "id-type": "DOI", id: "10.5678/published" }] },
      ],
      ["a DOI without an id-type", { "is-preprint-of": [{ id: "10.5678/published" }] }],
      [
        "the same DOI twice",
        { "is-preprint-of": [published("10.5678/published"), published("10.5678/PUBLISHED")] },
      ],
    ])("should be read from %s", async (_name, relation) => {
      const result = await query(relation);
      expect(result.publishedDois).toEqual(["10.5678/published"]);
      expect(result).not.toHaveProperty("updatesError");
    });

    it.each([
      ["no relation", undefined],
      ["an empty relation", {}],
      [
        "other relations",
        { "has-preprint": [published("10.1/a")], "is-version-of": [published("10.1/b")] },
      ],
      [
        "a relation without a DOI",
        { "is-preprint-of": [{ "id-type": "uri", id: "https://example.com" }] },
      ],
    ])("should be absent with %s", async (_name, relation) => {
      const result = await query(relation);
      expect(result).not.toHaveProperty("publishedDois");
      expect(result).not.toHaveProperty("updatesError");
    });

    it.each([
      ["a text", "text"],
      ["a relation that is a text", { "is-preprint-of": "10.5678/published" }],
      ["neither an id-type nor a DOI", { "is-preprint-of": [{ id: "example" }] }],
      ["a DOI that is not a text", { "is-preprint-of": [published(1)] }],
    ])("should be unreadable from %s", async (_name, relation) => {
      expect((await query(relation)).updatesError).toContain("unreadable updates");
    });
  });

  it("should deduplicate updates with same type and DOI from different sources", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/retracted-article",
          title: ["Retracted Article"],
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction-notice",
              label: "Retraction",
              source: "retraction-watch",
              updated: { "date-parts": [[2024, 6, 1]] },
            },
            {
              type: "retraction",
              DOI: "10.1234/retraction-notice",
              label: "Retraction",
              source: "publisher",
              updated: { "date-parts": [[2024, 6, 1]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/retracted-article");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(1);
    expect(result.updates[0].type).toBe("retraction");
  });

  it("should handle missing date in updated-by entry", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction",
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates[0].date).toBeUndefined();
  });
});

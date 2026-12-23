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
          "update-to": [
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
          "update-to": [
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
    expect(result.updates[0].type).toBe("expression-of-concern");
  });

  it("should return updates when preprint has new version", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/preprint",
          "update-to": [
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

  it("should return empty updates when no update-to field", async () => {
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
      [{ "update-to": "retraction" }, []],
      [{ "updated-by": { type: "retraction" } }, []],
      [{ "update-to": "text", "updated-by": [retraction] }, ["retraction"]],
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
          "update-to": [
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
          "update-to": [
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

  it("should combine update-to and updated-by entries", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          "update-to": [
            {
              type: "correction",
              DOI: "10.1234/correction",
              updated: { "date-parts": [[2024, 1, 1]] },
            },
          ],
          "updated-by": [
            {
              type: "retraction",
              DOI: "10.1234/retraction",
              updated: { "date-parts": [[2024, 6, 1]] },
            },
          ],
        },
      }),
    });

    const result = await queryCrossref("10.1234/test");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.updates).toHaveLength(2);
    expect(result.updates.map((u) => u.type)).toContain("correction");
    expect(result.updates.map((u) => u.type)).toContain("retraction");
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

  it("should handle missing date in update-to entry", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "ok",
        message: {
          DOI: "10.1234/test",
          "update-to": [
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryPubmed } from "./pubmed-client.js";

// Mock rate limiter
vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({ acquire: vi.fn().mockResolvedValue(undefined) }),
}));

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("queryPubmed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should send no email parameter for a blank address (#162)", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ result: {} }) });

    await queryPubmed("12345678", { email: "  " });

    expect(String(mockFetch.mock.calls[0]?.[0])).not.toContain("email=");
  });

  it("should detect retraction via PubMed", async () => {
    // esummary returns article info
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        result: {
          "12345678": {
            uid: "12345678",
            pubtype: ["Journal Article", "Retracted Publication"],
            title: "Retracted Article Title",
          },
        },
      }),
    });

    const result = await queryPubmed("12345678");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.isRetracted).toBe(true);
  });

  it("should detect non-retracted article", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        result: {
          "12345678": {
            uid: "12345678",
            pubtype: ["Journal Article"],
            title: "Normal Article",
          },
        },
      }),
    });

    const result = await queryPubmed("12345678");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.isRetracted).toBe(false);
  });

  it("should detect retraction notice", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        result: {
          "12345678": {
            uid: "12345678",
            pubtype: ["Retraction of Publication"],
            title: "Retraction: Some Article",
          },
        },
      }),
    });

    const result = await queryPubmed("12345678");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.isRetracted).toBe(true);
  });

  it("should handle fetch errors", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Network error"));

    const result = await queryPubmed("12345678");

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain("Network error");
  });

  it("should handle non-ok HTTP responses", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    });

    const result = await queryPubmed("12345678");

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain("500");
  });

  it("should fail when the answer does not have the PMID (#192)", async () => {
    const record = (fields: object) => ({ result: { "99999999": fields } });
    for (const body of [
      record({}),
      record({ uid: "99999999", title: "No pubtype" }),
      record({ pubtype: "Retracted Publication" }),
      record({ pubtype: [null] }),
      { result: {} },
      { error: "API rate limit exceeded" },
      {},
      null,
    ]) {
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => body });
      expect(await queryPubmed("99999999")).toMatchObject({
        success: false,
        reason: "fetch_error",
      });
    }
  });

  it("should tell a PMID that PubMed does not have from other failures (#192)", async () => {
    const answer = (error: string) => ({
      ok: true,
      json: async () => ({
        result: { uids: ["99999999"], "99999999": { uid: "99999999", error } },
      }),
    });
    mockFetch.mockResolvedValueOnce(answer("cannot get document summary"));
    expect(await queryPubmed("99999999")).toMatchObject({ success: false, reason: "not_found" });

    mockFetch.mockResolvedValueOnce(answer("backend failure"));
    expect(await queryPubmed("99999999")).toMatchObject({
      success: false,
      reason: "fetch_error",
      error: expect.stringContaining("backend failure"),
    });
  });

  it("should give up after 10 seconds, and say so (#192)", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    mockFetch.mockRejectedValueOnce(new DOMException("aborted", "TimeoutError"));

    const result = await queryPubmed("12345678");

    expect(timeout).toHaveBeenCalledWith(10000);
    expect(mockFetch.mock.calls[0]?.[1]?.signal).toBe(timeout.mock.results[0]?.value);
    expect(result).toEqual({
      success: false,
      reason: "timeout",
      error: "PubMed did not answer within 10 seconds for PMID 12345678",
    });
  });

  it("should send no request for a malformed PMID (#192)", async () => {
    for (const pmid of ["PMC123", "PMID: 123", "12345678 ", "0", "1,2"]) {
      expect(await queryPubmed(pmid)).toEqual({
        success: false,
        reason: "invalid_identifier",
        error: `"${pmid}" is not a PMID (a number such as 12345678)`,
      });
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("should take a record without publication types as neither retracted nor of concern", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { "12345678": { uid: "12345678", pubtype: [] } } }),
    });
    expect(await queryPubmed("12345678")).toEqual({
      success: true,
      isRetracted: false,
      hasConcern: false,
    });
  });

  it("should detect expression of concern via pubtype", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        result: {
          "12345678": {
            uid: "12345678",
            pubtype: ["Journal Article", "Expression of Concern"],
            title: "Article with Concern",
          },
        },
      }),
    });

    const result = await queryPubmed("12345678");

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.hasConcern).toBe(true);
  });
});

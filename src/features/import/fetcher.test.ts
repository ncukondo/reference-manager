import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";

// Mock global fetch for PMID tests
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Mock Cite.async for DOI tests
const mockCiteAsync = vi.fn();
vi.mock("@citation-js/core", () => {
  return {
    Cite: {
      async: (input: string) => mockCiteAsync(input),
    },
    util: {
      setUserAgent: vi.fn(),
    },
    // citation-js logs every request it sends: [scope, [method, url, options]]
    logger: { _log: mockCitationLog },
  };
});
const mockCitationLog = vi.hoisted((): unknown[] => []);

/** Record a request in citation-js's log, as fetchFileAsync does */
function logCitationRequest(url: string): void {
  mockCitationLog.push("[core]", ["GET", url, {}], "[core]", ["Some debug message", "text"]);
}

import { util } from "@citation-js/core";
import {
  CROSSREF_API_URL,
  DOI_RA_URL,
  type MockResponse,
  doiRaResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import {
  type FetchResult,
  type FetchResults,
  type PubmedConfig,
  buildUserAgent,
  fetchArxiv,
  fetchDoi,
  fetchIsbn,
  fetchPmids,
} from "./fetcher.js";
import { getRateLimiter, resetRateLimiters } from "./rate-limiter.js";

/**
 * doi.org says the DOI is Crossref's, and the Crossref REST API answers with the response (the
 * fallback when content negotiation fails, #118)
 */
function crossrefFallback(response: Partial<MockResponse> | Error): void {
  mockFetch.mockImplementation(
    routeFetch({
      [DOI_RA_URL]: {
        ok: true,
        status: 200,
        json: async () => doiRaResponse("10.1000/xyz", "Crossref"),
      },
      [CROSSREF_API_URL]:
        response instanceof Error
          ? response
          : { ok: true, status: 200, json: async () => ({}), ...response },
    })
  );
}

// The contact address is the user's (#162): the source holds none, and without one the requests
// carry none.
describe("contact address", () => {
  const email = "user@example.com";
  const setUserAgent = vi.mocked(util.setUserAgent);

  /** The User-Agent that citation-js had when Cite.async was called */
  function userAgentAtCiteCall(): string | undefined {
    const citeOrder = mockCiteAsync.mock.invocationCallOrder[0];
    if (citeOrder === undefined) return undefined;
    const before = setUserAgent.mock.invocationCallOrder
      .map((order, index) => ({ order, index }))
      .filter(({ order }) => order < citeOrder);
    const last = before[before.length - 1];
    return last ? (setUserAgent.mock.calls[last.index]?.[0] as string) : undefined;
  }

  function crossrefRequest(): unknown[] | undefined {
    return mockFetch.mock.calls.find(([url]) => String(url).startsWith(CROSSREF_API_URL));
  }

  function crossrefRequestHeaders(): Record<string, string> {
    const init = crossrefRequest()?.[1] as { headers?: Record<string, string> } | undefined;
    return init?.headers ?? {};
  }

  const doiItem: CslItem = { id: "10.1000/xyz", type: "article-journal", title: "T" };

  beforeEach(() => {
    mockCitationLog.length = 0;
    resetRateLimiters();
    mockCiteAsync.mockReset();
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("buildUserAgent", () => {
    it("names the tool and its project page, with no contact when none is given", () => {
      const ua = buildUserAgent();
      expect(ua).toMatch(
        /^reference-manager\/\S+ \(https:\/\/github\.com\/ncukondo\/reference-manager\)$/
      );
      expect(ua).not.toContain("mailto");
    });

    it("adds the given address as mailto", () => {
      expect(buildUserAgent(email)).toMatch(
        /^reference-manager\/\S+ \(https:\/\/github\.com\/ncukondo\/reference-manager; mailto:user@example\.com\)$/
      );
    });

    it("treats an empty or blank address as none", () => {
      expect(buildUserAgent("")).not.toContain("mailto");
      expect(buildUserAgent("  ")).not.toContain("mailto");
    });
  });

  describe("fetchDoi", () => {
    it("asks citation-js with the user's address", async () => {
      mockCiteAsync.mockResolvedValueOnce({ data: [doiItem], get: () => [doiItem] });

      await fetchDoi("10.1000/xyz", { email });

      expect(userAgentAtCiteCall()).toBe(buildUserAgent(email));
    });

    it("asks citation-js with no address when none is set", async () => {
      mockCiteAsync.mockResolvedValueOnce({ data: [doiItem], get: () => [doiItem] });

      await fetchDoi("10.1000/xyz");

      expect(userAgentAtCiteCall()).toBe(buildUserAgent());
      for (const [ua] of setUserAgent.mock.calls) {
        expect(ua).not.toContain("mailto");
      }
    });

    it("sends the user's address to the Crossref REST API fallback", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("Server responded with status code 500"));
      crossrefFallback({
        json: async () => ({
          message: { DOI: "10.1000/xyz", type: "article-journal", title: ["T"] },
        }),
      });

      const result = await fetchDoi("10.1000/xyz", { email });

      expect(result.success).toBe(true);
      expect(String(crossrefRequest()?.[0])).toBe("https://api.crossref.org/works/10.1000%2Fxyz");
      expect(crossrefRequestHeaders()["User-Agent"]).toBe(buildUserAgent(email));
    });

    it("sends no address to the Crossref REST API fallback when none is set", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("Server responded with status code 500"));
      crossrefFallback({
        json: async () => ({
          message: { DOI: "10.1000/xyz", type: "article-journal", title: ["T"] },
        }),
      });

      await fetchDoi("10.1000/xyz");

      const url = String(crossrefRequest()?.[0]);
      expect(url).not.toContain("mailto");
      expect(crossrefRequestHeaders()["User-Agent"]).toBe(buildUserAgent());
    });

    it.each([429, 403])(
      "tells how to set an address when Crossref answers %i and none is set",
      async (status) => {
        mockCiteAsync.mockRejectedValueOnce(
          new Error(`Server responded with status code ${status}`)
        );
        crossrefFallback({ ok: false, status });

        const result = await fetchDoi("10.1000/xyz");

        expect(result.success).toBe(false);
        expect(result.error).toContain(`status ${status}`);
        expect(result.error).toContain("Crossref allows");
        expect(result.error).not.toContain("Open Library");
        expect(result.error).toContain('"email"');
        expect(result.error).toContain("REFERENCE_MANAGER_EMAIL");
      }
    );

    it("gives no hint when an address is set", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("Server responded with status code 429"));
      crossrefFallback({ ok: false, status: 429 });

      const result = await fetchDoi("10.1000/xyz", { email });

      expect(result.success).toBe(false);
      expect(result.error).not.toContain("REFERENCE_MANAGER_EMAIL");
    });

    it("gives no hint for other failures", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("Server responded with status code 404"));
      crossrefFallback({ ok: false, status: 404 });

      const result = await fetchDoi("10.1000/xyz");

      expect(result.success).toBe(false);
      expect(result.error).not.toContain("REFERENCE_MANAGER_EMAIL");
    });
  });

  describe("Crossref rate limit", () => {
    it("uses the polite pool's limit with an address, the public one without", async () => {
      mockCiteAsync.mockResolvedValue({ data: [doiItem], get: () => [doiItem] });

      await fetchDoi("10.1000/xyz");
      expect(getRateLimiter("crossref", {}).requestsPerSecond).toBe(4.5);

      resetRateLimiters();
      await fetchDoi("10.1000/xyz", { email });
      expect(getRateLimiter("crossref", {}).requestsPerSecond).toBe(9);
    });
  });

  describe("fetchIsbn", () => {
    const isbnItem: CslItem = { id: "9784000000000", type: "book", title: "B" };

    it("asks citation-js with the user's address", async () => {
      mockCiteAsync.mockResolvedValueOnce({ data: [isbnItem], get: () => [isbnItem] });

      await fetchIsbn("9784000000000", { email });

      expect(userAgentAtCiteCall()).toBe(buildUserAgent(email));
    });

    it("asks citation-js with no address when none is set", async () => {
      mockCiteAsync.mockResolvedValueOnce({ data: [isbnItem], get: () => [isbnItem] });

      await fetchIsbn("9784000000000");

      expect(userAgentAtCiteCall()).toBe(buildUserAgent());
    });

    /** Cite.async that asks the given URLs and fails with the status */
    function failingAt(urls: string[], status: number): () => Promise<never> {
      return async () => {
        for (const url of urls) logCitationRequest(url);
        throw Object.assign(new Error(`Server responded with status code ${status}`), { status });
      };
    }
    const googleBooks = "https://www.googleapis.com/books/v1/volumes?q=isbn:9784000000000";
    const openLibrary = "https://openlibrary.org/api/books?bibkeys=ISBN:9784000000000";

    it("tells how to set an address when Open Library answers 429 and none is set", async () => {
      mockCiteAsync.mockImplementationOnce(failingAt([googleBooks, openLibrary], 429));

      const result = await fetchIsbn("9784000000000");

      expect(result.success).toBe(false);
      expect(result.error).toContain("status code 429");
      expect(result.error).toContain("Open Library");
      expect(result.error).not.toContain("Crossref");
      expect(result.error).toContain("REFERENCE_MANAGER_EMAIL");
    });

    // Google Books' limit does not depend on a contact address
    it("gives no hint when Google Books answers 429", async () => {
      mockCiteAsync.mockImplementationOnce(failingAt([googleBooks], 429));

      const result = await fetchIsbn("9784000000000");

      expect(result.error).toBe("Server responded with status code 429");
    });

    it("gives no hint when the failing service is not known", async () => {
      mockCiteAsync.mockRejectedValueOnce(
        Object.assign(new Error("Server responded with status code 429"), { status: 429 })
      );

      const result = await fetchIsbn("9784000000000");

      expect(result.error).toBe("Server responded with status code 429");
    });

    it("gives no hint when an address is set", async () => {
      mockCiteAsync.mockImplementationOnce(failingAt([googleBooks, openLibrary], 429));

      const result = await fetchIsbn("9784000000000", { email });

      expect(result.error).not.toContain("REFERENCE_MANAGER_EMAIL");
    });
  });
});

describe("fetchPmids", () => {
  beforeEach(() => {
    resetRateLimiters();
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("successful fetching", () => {
    it("should fetch a single PMID and return CSL-JSON", async () => {
      const mockResponse: CslItem[] = [
        {
          id: "pmid:12345678",
          type: "article-journal",
          title: "Test Article",
          author: [{ family: "Smith", given: "John" }],
          issued: { "date-parts": [[2024]] },
          "container-title": "Test Journal",
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockResponse),
      });

      const config: PubmedConfig = {};
      const results = await fetchPmids(["12345678"], config);

      expect(results).toHaveLength(1);
      expect(results[0].pmid).toBe("12345678");
      expect(results[0].success).toBe(true);
      expect(results[0].item?.title).toBe("Test Article");
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("pmc.ncbi.nlm.nih.gov/api/ctxp/v1/pubmed"),
        expect.any(Object)
      );
    });

    it("should fetch multiple PMIDs in a single request", async () => {
      const mockResponse: CslItem[] = [
        {
          id: "pmid:12345678",
          type: "article-journal",
          title: "First Article",
        },
        {
          id: "pmid:23456789",
          type: "article-journal",
          title: "Second Article",
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockResponse),
      });

      const config: PubmedConfig = {};
      const results = await fetchPmids(["12345678", "23456789"], config);

      expect(results).toHaveLength(2);
      expect(results[0].success).toBe(true);
      expect(results[1].success).toBe(true);
      // Verify single request with multiple ids
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringMatching(/id=12345678.*id=23456789|id=23456789.*id=12345678/),
        expect.any(Object)
      );
    });

    it("should include email parameter when configured", async () => {
      const mockResponse: CslItem[] = [
        {
          id: "pmid:12345678",
          type: "article-journal",
          title: "Test Article",
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockResponse),
      });

      const config: PubmedConfig = { email: "user@example.com" };
      await fetchPmids(["12345678"], config);

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("email=user%40example.com"),
        expect.any(Object)
      );
    });

    it("should send no email parameter for a blank address (#162)", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([]) });

      await fetchPmids(["12345678"], { email: "  " });

      expect(String(mockFetch.mock.calls[0]?.[0])).not.toContain("email=");
    });

    it("should include api_key parameter when configured", async () => {
      const mockResponse: CslItem[] = [
        {
          id: "pmid:12345678",
          type: "article-journal",
          title: "Test Article",
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockResponse),
      });

      const config: PubmedConfig = { apiKey: "test-api-key" };
      await fetchPmids(["12345678"], config);

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("api_key=test-api-key"),
        expect.any(Object)
      );
    });
  });

  describe("partial success handling", () => {
    it("should handle when some PMIDs are not found", async () => {
      // API returns only found items
      const mockResponse: CslItem[] = [
        {
          id: "pmid:12345678",
          type: "article-journal",
          title: "Found Article",
        },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockResponse),
      });

      const config: PubmedConfig = {};
      const results = await fetchPmids(["12345678", "99999999"], config);

      expect(results).toHaveLength(2);
      // Find results by pmid
      const found = results.find((r) => r.pmid === "12345678");
      const notFound = results.find((r) => r.pmid === "99999999");

      expect(found?.success).toBe(true);
      expect(found?.item).toBeDefined();
      expect(notFound?.success).toBe(false);
      expect(notFound?.error).toContain("not found");
    });
  });

  describe("error handling", () => {
    it("should return error for all PMIDs when request fails", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
      });

      const config: PubmedConfig = {};
      const results = await fetchPmids(["12345678", "23456789"], config);

      expect(results).toHaveLength(2);
      expect(results[0].success).toBe(false);
      expect(results[1].success).toBe(false);
      expect(results[0].error).toContain("500");
    });

    it("should return error for network failure", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const config: PubmedConfig = {};
      const results = await fetchPmids(["12345678"], config);

      expect(results).toHaveLength(1);
      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain("Network error");
    });

    it("should return error for invalid JSON response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.reject(new Error("Invalid JSON")),
      });

      const config: PubmedConfig = {};
      const results = await fetchPmids(["12345678"], config);

      expect(results).toHaveLength(1);
      expect(results[0].success).toBe(false);
      expect(results[0].error).toBeDefined();
    });

    it("should return empty array for empty input", async () => {
      const config: PubmedConfig = {};
      const results = await fetchPmids([], config);

      expect(results).toHaveLength(0);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
});

describe("fetchDoi", () => {
  beforeEach(() => {
    resetRateLimiters();
    mockCiteAsync.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("successful fetching", () => {
    it("should fetch a DOI and return CSL-JSON", async () => {
      const mockCslResponse: CslItem[] = [
        {
          id: "10.1000/xyz",
          type: "article-journal",
          title: "DOI Test Article",
          DOI: "10.1000/xyz",
          author: [{ family: "Jones", given: "Alice" }],
        },
      ];

      // Mock Cite.async to return a Cite instance with get method
      mockCiteAsync.mockResolvedValueOnce({
        data: mockCslResponse,
        get: () => mockCslResponse,
      });

      const result = await fetchDoi("10.1000/xyz");

      expect(result.success).toBe(true);
      expect(result.item).toBeDefined();
      expect(result.item?.title).toBe("DOI Test Article");
      expect(mockCiteAsync).toHaveBeenCalledWith("10.1000/xyz");
    });
  });

  describe("error handling", () => {
    it("should return error when DOI not found", async () => {
      // citation-js throws error for not found DOI
      mockCiteAsync.mockRejectedValueOnce(new Error("DOI not found"));
      // Crossref REST API fallback also returns not found
      crossrefFallback({ ok: false, status: 404 });

      const result = await fetchDoi("10.9999/notfound");

      expect(result.success).toBe(false);
    });

    it("should return error for network failure", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("Network error"));
      // Crossref REST API fallback also fails
      crossrefFallback(new Error("Network error"));

      const result = await fetchDoi("10.1000/xyz");

      expect(result.success).toBe(false);
      expect(result.error).toContain("Network error");
    });

    it("should return error for invalid DOI format", async () => {
      const result = await fetchDoi("invalid-doi");

      expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid DOI");
      // Should not call Cite.async for invalid DOI
      expect(mockCiteAsync).not.toHaveBeenCalled();
    });

    it("should return error when no items returned", async () => {
      mockCiteAsync.mockResolvedValueOnce({
        data: [],
        get: () => [],
      });

      const result = await fetchDoi("10.1000/xyz");

      expect(result.success).toBe(false);
      expect(result.error).toContain("No data");
    });
  });
});

// Library items keep unknown nested keys (#128); fetched ones must not bring in what the service
// attaches to every author.
describe("service-specific keys of names and dates", () => {
  const rawItem = {
    id: "pmid:12345678",
    type: "article-journal",
    title: "T",
    DOI: "10.1000/xyz",
    author: [{ family: "Jones", given: "A", sequence: "first", affiliation: [], ORCID: "0" }],
    editor: [{ family: "Doe", affiliation: [] }],
    issued: { "date-parts": [[2024, 1]], "date-time": "2024-01-01T00:00:00Z", timestamp: 1 },
    accessed: { "date-parts": [[2024, 2]], timestamp: 1 },
    source: "Crossref",
  };
  const expected = {
    ...rawItem,
    author: [{ family: "Jones", given: "A" }],
    editor: [{ family: "Doe" }],
    issued: { "date-parts": [[2024, 1]] },
    accessed: { "date-parts": [[2024, 2]] },
  };

  beforeEach(() => {
    resetRateLimiters();
    mockFetch.mockReset();
    mockCiteAsync.mockReset();
  });

  it("are left out of PubMed results", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => [rawItem] });
    expect((await fetchPmids(["12345678"], {}))[0].item).toEqual(expected);
  });

  it("are left out of DOI results", async () => {
    mockCiteAsync.mockResolvedValueOnce({ data: [rawItem], get: () => [rawItem] });
    expect((await fetchDoi("10.1000/xyz")).item).toEqual(expected);
  });

  it("are left out of Crossref REST API results", async () => {
    mockCiteAsync.mockRejectedValueOnce(new Error("doi.org is down"));
    crossrefFallback({ json: async () => ({ message: rawItem }) });
    expect((await fetchDoi("10.1000/xyz")).item).toEqual(expected);
  });

  it("are left out of ISBN results", async () => {
    mockCiteAsync.mockResolvedValueOnce({ data: [rawItem], get: () => [rawItem] });
    expect((await fetchIsbn("9784000000000")).item).toEqual(expected);
  });
});

describe("FetchResult type", () => {
  it("should have success and item on success", () => {
    const result: FetchResult = {
      success: true,
      item: {
        id: "test",
        type: "article-journal",
        title: "Test",
      },
    };

    expect(result.success).toBe(true);
    expect(result.item).toBeDefined();
  });

  it("should have success and error on failure", () => {
    const result: FetchResult = {
      success: false,
      error: "Not found",
    };

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });
});

describe("FetchResults type", () => {
  it("should include pmid for each result", () => {
    const results: FetchResults = [
      {
        pmid: "12345678",
        success: true,
        item: { id: "test", type: "article-journal", title: "Test" },
      },
      {
        pmid: "99999999",
        success: false,
        error: "Not found",
      },
    ];

    expect(results[0].pmid).toBe("12345678");
    expect(results[1].pmid).toBe("99999999");
  });
});

describe("fetchIsbn", () => {
  beforeEach(() => {
    resetRateLimiters();
    mockCiteAsync.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("successful fetching", () => {
    it("should fetch an ISBN and return CSL-JSON", async () => {
      const mockCslResponse: CslItem[] = [
        {
          id: "9784000000000",
          type: "book",
          title: "ISBN Test Book",
          ISBN: "9784000000000",
          author: [{ family: "Author", given: "Test" }],
        },
      ];

      mockCiteAsync.mockResolvedValueOnce({
        data: mockCslResponse,
        get: () => mockCslResponse,
      });

      const result = await fetchIsbn("9784000000000");

      expect(result.success).toBe(true);
      expect(result.item).toBeDefined();
      expect(result.item?.title).toBe("ISBN Test Book");
      expect(mockCiteAsync).toHaveBeenCalledWith("9784000000000");
    });

    it("should fetch ISBN-10 with X check digit", async () => {
      const mockCslResponse: CslItem[] = [
        {
          id: "400000000X",
          type: "book",
          title: "ISBN-10 Book",
          ISBN: "400000000X",
        },
      ];

      mockCiteAsync.mockResolvedValueOnce({
        data: mockCslResponse,
        get: () => mockCslResponse,
      });

      const result = await fetchIsbn("400000000X");

      expect(result.success).toBe(true);
      expect(result.item?.title).toBe("ISBN-10 Book");
    });
  });

  describe("error handling", () => {
    it("should return error when ISBN not found", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("ISBN not found"));

      const result = await fetchIsbn("9789999999990");

      expect(result.success).toBe(false);
      expect(result.error).toContain("not found");
    });

    it("should return error for network failure", async () => {
      mockCiteAsync.mockRejectedValueOnce(new Error("Network error"));

      const result = await fetchIsbn("9784000000000");

      expect(result.success).toBe(false);
      expect(result.error).toContain("Network error");
    });

    it("should return error for invalid ISBN format (too short)", async () => {
      const result = await fetchIsbn("123456");

      expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid ISBN");
      expect(mockCiteAsync).not.toHaveBeenCalled();
    });

    it("should return error for invalid ISBN format (too long)", async () => {
      const result = await fetchIsbn("12345678901234");

      expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid ISBN");
      expect(mockCiteAsync).not.toHaveBeenCalled();
    });

    it("should return error for non-numeric ISBN", async () => {
      const result = await fetchIsbn("abcdefghij");

      expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid ISBN");
      expect(mockCiteAsync).not.toHaveBeenCalled();
    });

    it("should return error when no items returned", async () => {
      mockCiteAsync.mockResolvedValueOnce({
        data: [],
        get: () => [],
      });

      const result = await fetchIsbn("9784000000000");

      expect(result.success).toBe(false);
      expect(result.error).toContain("No data");
    });
  });
});

describe("fetchArxiv", () => {
  beforeEach(() => {
    resetRateLimiters();
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const makeAtomXml = (opts: {
    title?: string;
    authors?: string[];
    summary?: string;
    published?: string;
    journalDoi?: string;
    arxivId?: string;
    pdfLink?: string;
  }): string => {
    const id = opts.arxivId ?? "2301.13867";
    const authorEntries = (opts.authors ?? ["Test Author"]).map(
      (a) => `<author><name>${a}</name></author>`
    );
    const doiEl = opts.journalDoi
      ? `<arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">${opts.journalDoi}</arxiv:doi>`
      : "";
    const pdfLink = opts.pdfLink
      ? `<link title="pdf" href="${opts.pdfLink}" rel="related" type="application/pdf"/>`
      : "";
    return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/${id}</id>
    <title>${opts.title ?? "Test Paper"}</title>
    ${authorEntries.join("\n    ")}
    <summary>${opts.summary ?? "Test abstract"}</summary>
    <published>${opts.published ?? "2023-01-30T18:00:00Z"}</published>
    ${doiEl}
    ${pdfLink}
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="cs.AI"/>
  </entry>
</feed>`;
  };

  describe("successful fetching", () => {
    it("should fetch arXiv metadata and return CSL-JSON", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            makeAtomXml({
              title: "Large Language Models",
              authors: ["Alice Smith", "Bob Jones"],
              summary: "We present a new approach.",
              published: "2023-01-30T18:00:00Z",
            })
          ),
      });

      const result = await fetchArxiv("2301.13867");

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.item.title).toBe("Large Language Models");
        expect(result.item.author).toEqual([{ literal: "Alice Smith" }, { literal: "Bob Jones" }]);
        expect(result.item.abstract).toBe("We present a new approach.");
        expect(result.item.issued).toEqual({ "date-parts": [[2023, 1, 30]] });
        expect(result.item.custom?.arxiv_id).toBe("2301.13867");
        expect(result.item.URL).toBe("https://arxiv.org/abs/2301.13867");
        // Without journal DOI, should use arXiv DOI
        expect(result.item.DOI).toBe("10.48550/arXiv.2301.13867");
      }
    });

    it("should prefer journal DOI over arXiv DOI", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            makeAtomXml({
              title: "Published Paper",
              journalDoi: "10.1234/journal.2023.001",
            })
          ),
      });

      const result = await fetchArxiv("2301.13867");

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.item.DOI).toBe("10.1234/journal.2023.001");
        expect(result.item.custom?.arxiv_id).toBe("2301.13867");
      }
    });

    it("should handle arXiv ID with version suffix", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            makeAtomXml({
              title: "Versioned Paper",
              arxivId: "2301.13867v2",
            })
          ),
      });

      const result = await fetchArxiv("2301.13867v2");

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.item.custom?.arxiv_id).toBe("2301.13867v2");
      }
    });

    it("should extract authors with arxiv:affiliation elements", async () => {
      const xmlWithAffiliations = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2301.13867</id>
    <title>Affiliated Paper</title>
    <author>
      <name>Kazuyuki Fujii</name>
      <arxiv:affiliation xmlns:arxiv="http://arxiv.org/schemas/atom">Yokohama City University</arxiv:affiliation>
    </author>
    <author>
      <name>Kyoko Higashida</name>
      <arxiv:affiliation xmlns:arxiv="http://arxiv.org/schemas/atom">Yokohama City University</arxiv:affiliation>
    </author>
    <summary>Test abstract</summary>
    <published>2023-01-30T18:00:00Z</published>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="cs.AI"/>
  </entry>
</feed>`;
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(xmlWithAffiliations),
      });

      const result = await fetchArxiv("2301.13867");

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.item.author).toEqual([
          { literal: "Kazuyuki Fujii" },
          { literal: "Kyoko Higashida" },
        ]);
      }
    });

    it("should set type to article", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(makeAtomXml({})),
      });

      const result = await fetchArxiv("2301.13867");

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.item.type).toBe("article");
      }
    });
  });

  describe("error handling", () => {
    it("should return error for invalid arXiv ID format", async () => {
      const result = await fetchArxiv("invalid");

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Invalid arXiv ID");
        expect(result.reason).toBe("validation_error");
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("should return error for network failure", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const result = await fetchArxiv("2301.13867");

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Network error");
        expect(result.reason).toBe("fetch_error");
      }
    });

    it("should return error for HTTP error status", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Internal Server Error"),
      });

      const result = await fetchArxiv("2301.13867");

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.reason).toBe("fetch_error");
      }
    });

    it("should return not_found for empty feed (no entry)", async () => {
      const emptyFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <opensearch:totalResults xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">0</opensearch:totalResults>
</feed>`;
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(emptyFeed),
      });

      const result = await fetchArxiv("9999.99999");

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.reason).toBe("not_found");
      }
    });
  });
});

// A record a service returns that is not valid CSL-JSON is the service's: the error says where it came
// from and lists each problem, without a fix the user could not apply (#118)
describe("validation errors of fetched records", () => {
  beforeEach(() => {
    resetRateLimiters();
    mockFetch.mockReset();
    mockCiteAsync.mockReset();
  });

  it("name the PMID, PubMed and each field", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => [{ id: "pmid:12345678", type: "article-journal", title: 42 }],
    });

    const [result] = await fetchPmids(["12345678"], {});

    expect(result.reason).toBe("validation_error");
    expect(result.error).toBe(
      [
        "The record of PMID 12345678 from PubMed is not valid CSL-JSON:",
        "  - [pmid:12345678] title: expected string, received number",
      ].join("\n")
    );
  });

  it("name the ISBN, its services and each field", async () => {
    mockCiteAsync.mockResolvedValueOnce({
      get: () => [{ id: "x", type: "book", title: "T", volume: 3 }],
    });

    const result = await fetchIsbn("9784000000000");

    expect(result.reason).toBe("validation_error");
    expect(result.error).toBe(
      [
        "The record of ISBN 9784000000000 from Google Books or Open Library is not valid CSL-JSON:",
        "  - [x] volume: expected string, received number",
      ].join("\n")
    );
  });
});

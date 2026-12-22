/**
 * Importer orchestration tests
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../../core/types.js";

// Mock the fetcher module
vi.mock("./fetcher.js", () => ({
  fetchPmids: vi.fn(),
  fetchDoi: vi.fn(),
  fetchIsbn: vi.fn(),
  fetchArxiv: vi.fn(),
}));

// Mock the URL fetcher module
vi.mock("./url-fetcher.js", () => ({
  fetchUrl: vi.fn(),
}));

// Mock the cache module
vi.mock("./cache.js", () => ({
  getPmidFromCache: vi.fn(),
  getDoiFromCache: vi.fn(),
  getIsbnFromCache: vi.fn(),
  getArxivFromCache: vi.fn(),
  cachePmidResult: vi.fn(),
  cacheDoiResult: vi.fn(),
  cacheIsbnResult: vi.fn(),
  cacheArxivResult: vi.fn(),
  resetCache: vi.fn(),
}));

import { getArxivFromCache, getDoiFromCache, getIsbnFromCache, getPmidFromCache } from "./cache.js";
import { fetchArxiv, fetchDoi, fetchIsbn, fetchPmids } from "./fetcher.js";
import { importFromContent, importFromIdentifiers, importFromInputs } from "./importer.js";
import { fetchUrl } from "./url-fetcher.js";

const mockFetchPmids = vi.mocked(fetchPmids);
const mockFetchDoi = vi.mocked(fetchDoi);
const mockFetchIsbn = vi.mocked(fetchIsbn);
const mockFetchArxiv = vi.mocked(fetchArxiv);
const mockGetPmidFromCache = vi.mocked(getPmidFromCache);
const mockGetDoiFromCache = vi.mocked(getDoiFromCache);
const mockGetIsbnFromCache = vi.mocked(getIsbnFromCache);
const mockGetArxivFromCache = vi.mocked(getArxivFromCache);

describe("importer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPmidFromCache.mockReturnValue(null);
    mockGetDoiFromCache.mockReturnValue(null);
    mockGetIsbnFromCache.mockReturnValue(null);
    mockGetArxivFromCache.mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("importFromContent", () => {
    describe("inputs with nothing to import", () => {
      const failureOf = async (content: string, format: "json" | "bibtex" | "ris" | "nbib") => {
        const { results } = await importFromContent(content, format, {});
        expect(results).toHaveLength(1);
        const [result] = results;
        expect(result?.success).toBe(false);
        if (result?.success !== false) throw new Error("expected a failure");
        expect(result.reason).toBe("parse_error");
        return result.error;
      };

      it.each([
        ["json", "  \n"],
        ["bibtex", ""],
        ["bibtex", "% only a comment\n"],
        ["ris", "\r\n"],
        ["nbib", " \n\n "],
      ] as const)("should fail on %s content without entries (%j)", async (format, content) => {
        expect(await failureOf(content, format)).toMatch(/^No .* entries found$/);
      });

      it.each([
        ["ris", "TY  - JOUR\nER  - "],
        ["ris", "TY  - JOUR\rER  - "],
        // Tags that are not converted; with a PMID the entry would have a field (#167)
        ["nbib", "OWN - NLM\nSTAT- MEDLINE"],
        ["bibtex", "@article{key2024,\n}"],
      ] as const)(
        "should fail on %s with only an entry without fields (%j)",
        async (format, content) => {
          expect(await failureOf(content, format)).toMatch(
            /entry 1 has no fields that could be read/
          );
        }
      );

      it("should keep the readable entries and fail each entry without fields", async () => {
        const content = "TY  - JOUR\nER  - \n\nTY  - JOUR\nTI  - Readable\nER  - \n";

        const { results } = await importFromContent(content, "ris", {});

        expect(results).toHaveLength(2);
        expect(results[0]).toMatchObject({ success: false, reason: "parse_error", source: "ris" });
        if (results[0]?.success === false) {
          expect(results[0].error).toBe("RIS entry 1 has no fields that could be read");
        }
        expect(results[1]).toMatchObject({ success: true, source: "ris" });
        if (results[1]?.success) {
          expect(results[1].item.title).toBe("Readable");
        }
      });

      it("should keep an NBIB entry with only a PMID, which can be fetched again (#167)", async () => {
        const { results } = await importFromContent(
          "PMID- 12345678\nOWN - NLM\nSTAT- MEDLINE",
          "auto",
          {}
        );

        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
          success: true,
          source: "nbib",
          item: { type: "article-journal", PMID: "12345678" },
        });
      });

      it("should keep a CSL-JSON item with only an id and a type", async () => {
        const { results } = await importFromContent('{"id":"x","type":"book"}', "json", {});

        expect(results).toEqual([
          { success: true, item: { id: "x", type: "book" }, source: "json" },
        ]);
      });

      it("should read NBIB with CRLF line endings", async () => {
        const content =
          "PMID- 12345678\r\nTI  - Test Article\r\nFAU - Smith, John\r\nDP  - 2024\r\n";

        const { results } = await importFromContent(content, "auto", {});

        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
          success: true,
          source: "nbib",
          item: { title: "Test Article", author: [{ family: "Smith", given: "John" }] },
        });
      });
    });

    describe("JSON format", () => {
      it("should parse valid CSL-JSON array", async () => {
        const content = JSON.stringify([
          {
            id: "smith2024",
            type: "article-journal",
            title: "Test Article",
          },
        ]);

        const result = await importFromContent(content, "json", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.id).toBe("smith2024");
          expect(result.results[0].item.title).toBe("Test Article");
        }
      });

      it("should parse valid CSL-JSON single object", async () => {
        const content = JSON.stringify({
          id: "jones2023",
          type: "book",
          title: "Test Book",
        });

        const result = await importFromContent(content, "json", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.id).toBe("jones2023");
        }
      });

      it("should keep unknown keys at every level (#128)", async () => {
        const item = {
          id: "rich",
          type: "article-journal",
          author: [{ family: "Mao", "static-ordering": true }],
          issued: { "date-parts": [[2020]], "x-source": "s" },
          custom: { attachments: { directory: "d", "x-a": 1, files: [] } },
        };

        const { results } = await importFromContent(JSON.stringify(item), "json", {});

        expect(results).toEqual([{ success: true, item, source: "json" }]);
      });

      it("should reject invalid values of known nested keys", async () => {
        const item = { id: "a", type: "book", author: [{ family: 1, "x-a": 1 }] };

        const { results } = await importFromContent(JSON.stringify(item), "json", {});

        expect(results[0]).toMatchObject({ success: false, reason: "validation_error" });
      });

      it("should accept keyword in the CSL-JSON string form and as an array (#153)", async () => {
        const content = JSON.stringify([
          { id: "s", type: "book", keyword: "alpha; Diabetes Mellitus, Type 2" },
          { id: "a", type: "book", keyword: ["alpha", "Diabetes Mellitus, Type 2"] },
        ]);

        const { results } = await importFromContent(content, "json", {});

        for (const result of results) {
          expect(result).toMatchObject({
            success: true,
            item: { keyword: ["alpha", "Diabetes Mellitus, Type 2"] },
          });
        }
      });

      it("should reject a keyword that is neither a string nor an array of strings", async () => {
        const item = { id: "n", type: "book", keyword: 5 };

        const { results } = await importFromContent(JSON.stringify(item), "json", {});

        expect(results[0]).toMatchObject({ success: false, reason: "validation_error" });
        expect(results[0]?.success === false && results[0].error).toContain("[n] keyword");
      });

      it("should handle invalid JSON", async () => {
        const content = "{ invalid json }";

        const result = await importFromContent(content, "json", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
        if (!result.results[0].success) {
          expect(result.results[0].error).toContain("JSON");
        }
      });

      it("should import nothing, without failure, from an empty JSON array", async () => {
        const content = "[]";

        const result = await importFromContent(content, "json", {});

        expect(result.results).toHaveLength(0);
      });
    });

    describe("BibTeX format", () => {
      it("should parse valid BibTeX", async () => {
        const content = `@article{smith2024,
  author = {Smith, John},
  title = {Test Article},
  journal = {Test Journal},
  year = {2024}
}`;

        const result = await importFromContent(content, "bibtex", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Test Article");
        }
      });

      it("should parse multiple BibTeX entries", async () => {
        const content = `@article{smith2024,
  title = {First Article},
  year = {2024}
}
@book{jones2023,
  title = {First Book},
  year = {2023}
}`;

        const result = await importFromContent(content, "bibtex", {});

        expect(result.results).toHaveLength(2);
        expect(result.results[0].success).toBe(true);
        expect(result.results[1].success).toBe(true);
      });

      it("should fail on empty BibTeX", async () => {
        const content = "";

        const result = await importFromContent(content, "bibtex", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0]).toMatchObject({ success: false, reason: "parse_error" });
      });
    });

    describe("RIS format", () => {
      it("should parse valid RIS", async () => {
        const content = `TY  - JOUR
TI  - Test Article
AU  - Smith, John
PY  - 2024
ER  - `;

        const result = await importFromContent(content, "ris", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Test Article");
        }
      });

      it("should fail on empty RIS", async () => {
        const content = "";

        const result = await importFromContent(content, "ris", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0]).toMatchObject({ success: false, reason: "parse_error" });
      });
    });

    describe("NBIB format", () => {
      it("should parse valid NBIB", async () => {
        const content = `PMID- 12345678
TI  - Test Article
FAU - Smith, John
JT  - Test Journal
DP  - 2024`;

        const result = await importFromContent(content, "nbib", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Test Article");
          expect(result.results[0].source).toBe("nbib");
        }
      });

      it("should parse multiple NBIB entries", async () => {
        const content = `PMID- 11111111
TI  - First Article
DP  - 2024

PMID- 22222222
TI  - Second Article
DP  - 2023`;

        const result = await importFromContent(content, "nbib", {});

        expect(result.results).toHaveLength(2);
        expect(result.results[0].success).toBe(true);
        expect(result.results[1].success).toBe(true);
      });

      it("should fail on empty NBIB", async () => {
        const content = "";

        const result = await importFromContent(content, "nbib", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0]).toMatchObject({ success: false, reason: "parse_error" });
      });

      it("should auto-detect NBIB format by PMID- prefix", async () => {
        const content = `PMID- 12345678
TI  - Auto Detected Article
DP  - 2024`;

        const result = await importFromContent(content, "auto", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Auto Detected Article");
        }
      });
    });

    describe("auto detection", () => {
      it("should auto-detect JSON format", async () => {
        const content = JSON.stringify([
          { id: "test1", type: "article-journal", title: "Auto Test" },
        ]);

        const result = await importFromContent(content, "auto", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
      });

      it("should auto-detect BibTeX format", async () => {
        const content = `@article{test1,
  title = {Auto Test},
  year = {2024}
}`;

        const result = await importFromContent(content, "auto", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
      });

      it("should return error for unknown format", async () => {
        const content = "This is just plain text that cannot be parsed";

        const result = await importFromContent(content, "auto", {});

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
        if (!result.results[0].success) {
          expect(result.results[0].error).toContain("detect");
        }
      });
    });
  });

  describe("importFromIdentifiers", () => {
    describe("PMID fetching", () => {
      it("should fetch single PMID", async () => {
        const mockItem: CslItem = {
          id: "pmid_12345678",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: mockItem }]);

        const result = await importFromIdentifiers(["12345678"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.PMID).toBe("12345678");
          expect(result.results[0].source).toBe("12345678");
        }
      });

      it("should fetch multiple PMIDs", async () => {
        const mockItems: CslItem[] = [
          { id: "p1", type: "article-journal", title: "First", PMID: "111" },
          { id: "p2", type: "article-journal", title: "Second", PMID: "222" },
        ];

        mockFetchPmids.mockResolvedValue([
          { pmid: "111", success: true, item: mockItems[0] },
          { pmid: "222", success: true, item: mockItems[1] },
        ]);

        const result = await importFromIdentifiers(["111", "222"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(2);
        expect(result.results.every((r) => r.success)).toBe(true);
      });

      it("should handle PMID not found", async () => {
        mockFetchPmids.mockResolvedValue([
          { pmid: "99999999", success: false, error: "Not found" },
        ]);

        const result = await importFromIdentifiers(["99999999"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
        if (!result.results[0].success) {
          expect(result.results[0].error).toBe("Not found");
          expect(result.results[0].source).toBe("99999999");
        }
      });

      it("should use cached PMID result", async () => {
        const cachedItem: CslItem = {
          id: "cached",
          type: "article-journal",
          title: "Cached Article",
          PMID: "12345678",
        };

        mockGetPmidFromCache.mockReturnValue(cachedItem);

        const result = await importFromIdentifiers(["12345678"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Cached Article");
        }
        expect(mockFetchPmids).not.toHaveBeenCalled();
      });
    });

    describe("DOI fetching", () => {
      it("should fetch single DOI", async () => {
        const mockItem: CslItem = {
          id: "doi_10.1000/xyz",
          type: "article-journal",
          title: "DOI Article",
          DOI: "10.1000/xyz",
        };

        mockFetchDoi.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["10.1000/xyz"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.DOI).toBe("10.1000/xyz");
          expect(result.results[0].source).toBe("10.1000/xyz");
        }
      });

      it("should normalize DOI URL before fetching", async () => {
        const mockItem: CslItem = {
          id: "doi_10.1000/xyz",
          type: "article-journal",
          title: "DOI Article",
          DOI: "10.1000/xyz",
        };

        mockFetchDoi.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["https://doi.org/10.1000/xyz"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        // fetchDoi should be called with normalized DOI
        expect(mockFetchDoi).toHaveBeenCalledWith("10.1000/xyz", {});
      });

      it("should handle DOI not found", async () => {
        mockFetchDoi.mockResolvedValue({
          success: false,
          error: "DOI not found",
        });

        const result = await importFromIdentifiers(["10.9999/notfound"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
        if (!result.results[0].success) {
          expect(result.results[0].error).toBe("DOI not found");
        }
      });

      it("should use cached DOI result", async () => {
        const cachedItem: CslItem = {
          id: "cached_doi",
          type: "article-journal",
          title: "Cached DOI Article",
          DOI: "10.1000/xyz",
        };

        mockGetDoiFromCache.mockReturnValue(cachedItem);

        const result = await importFromIdentifiers(["10.1000/xyz"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Cached DOI Article");
        }
        expect(mockFetchDoi).not.toHaveBeenCalled();
      });
    });

    describe("ISBN fetching", () => {
      it("should fetch single ISBN with prefix", async () => {
        const mockItem: CslItem = {
          id: "isbn_9784000000000",
          type: "book",
          title: "ISBN Book",
          ISBN: "9784000000000",
        };

        mockFetchIsbn.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["ISBN:978-4-00-000000-0"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.ISBN).toBe("9784000000000");
          expect(result.results[0].source).toBe("9784000000000");
        }
        // fetchIsbn should be called with normalized ISBN
        expect(mockFetchIsbn).toHaveBeenCalledWith("9784000000000", {});
      });

      it("should fetch ISBN-10 with prefix", async () => {
        const mockItem: CslItem = {
          id: "isbn_400000000X",
          type: "book",
          title: "ISBN-10 Book",
          ISBN: "400000000X",
        };

        mockFetchIsbn.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["isbn:4-00-000000-X"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        // fetchIsbn should be called with normalized ISBN-10
        expect(mockFetchIsbn).toHaveBeenCalledWith("400000000X", {});
      });

      it("should handle ISBN not found", async () => {
        mockFetchIsbn.mockResolvedValue({
          success: false,
          error: "No data returned for ISBN 9789999999999",
        });

        const result = await importFromIdentifiers(["ISBN:9789999999999"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
        if (!result.results[0].success) {
          expect(result.results[0].error).toContain("ISBN");
          expect(result.results[0].source).toBe("9789999999999");
        }
      });

      it("should use cached ISBN result", async () => {
        const cachedItem: CslItem = {
          id: "cached_isbn",
          type: "book",
          title: "Cached ISBN Book",
          ISBN: "9784000000000",
        };

        mockGetIsbnFromCache.mockReturnValue(cachedItem);

        const result = await importFromIdentifiers(["ISBN:9784000000000"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Cached ISBN Book");
        }
        expect(mockFetchIsbn).not.toHaveBeenCalled();
      });

      it("should fetch multiple ISBNs", async () => {
        const mockItems: CslItem[] = [
          { id: "i1", type: "book", title: "First Book", ISBN: "9784000000001" },
          { id: "i2", type: "book", title: "Second Book", ISBN: "9784000000002" },
        ];

        mockFetchIsbn
          .mockResolvedValueOnce({ success: true, item: mockItems[0] })
          .mockResolvedValueOnce({ success: true, item: mockItems[1] });

        const result = await importFromIdentifiers(["ISBN:9784000000001", "ISBN:9784000000002"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(2);
        expect(result.results.every((r) => r.success)).toBe(true);
      });
    });

    describe("mixed identifiers", () => {
      it("should handle mixed PMID and DOI", async () => {
        const pmidItem: CslItem = {
          id: "p1",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };
        const doiItem: CslItem = {
          id: "d1",
          type: "article-journal",
          title: "DOI Article",
          DOI: "10.1000/xyz",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: pmidItem }]);
        mockFetchDoi.mockResolvedValue({ success: true, item: doiItem });

        const result = await importFromIdentifiers(["12345678", "10.1000/xyz"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(2);
        expect(result.results.every((r) => r.success)).toBe(true);
      });

      it("should handle mixed PMID, DOI, and ISBN", async () => {
        const pmidItem: CslItem = {
          id: "p1",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };
        const doiItem: CslItem = {
          id: "d1",
          type: "article-journal",
          title: "DOI Article",
          DOI: "10.1000/xyz",
        };
        const isbnItem: CslItem = {
          id: "i1",
          type: "book",
          title: "ISBN Book",
          ISBN: "9784000000000",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: pmidItem }]);
        mockFetchDoi.mockResolvedValue({ success: true, item: doiItem });
        mockFetchIsbn.mockResolvedValue({ success: true, item: isbnItem });

        const result = await importFromIdentifiers(
          ["12345678", "10.1000/xyz", "ISBN:9784000000000"],
          { pubmedConfig: {} }
        );

        expect(result.results).toHaveLength(3);
        expect(result.results.every((r) => r.success)).toBe(true);
      });

      it("should handle partial failure", async () => {
        const pmidItem: CslItem = {
          id: "p1",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: pmidItem }]);
        mockFetchDoi.mockResolvedValue({
          success: false,
          error: "DOI not found",
        });

        const result = await importFromIdentifiers(["12345678", "10.9999/bad"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(2);
        expect(result.results[0].success).toBe(true);
        expect(result.results[1].success).toBe(false);
      });
    });

    describe("invalid identifiers", () => {
      it("should return error for unrecognized identifier", async () => {
        const result = await importFromIdentifiers(["not-a-valid-id"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
        if (!result.results[0].success) {
          expect(result.results[0].error).toContain("Cannot interpret");
        }
      });

      it("should handle empty input", async () => {
        const result = await importFromIdentifiers([], { pubmedConfig: {} });

        expect(result.results).toHaveLength(0);
      });
    });

    describe("arXiv fetching", () => {
      it("should fetch single arXiv ID", async () => {
        const mockItem: CslItem = {
          id: "",
          type: "article",
          title: "arXiv Paper",
          custom: { arxiv_id: "2301.13867" },
        };

        mockFetchArxiv.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["2301.13867"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].source).toBe("2301.13867");
        }
        expect(mockFetchArxiv).toHaveBeenCalledWith("2301.13867");
      });

      it("should normalize arXiv URL before fetching", async () => {
        const mockItem: CslItem = {
          id: "",
          type: "article",
          title: "arXiv Paper",
          custom: { arxiv_id: "2301.13867" },
        };

        mockFetchArxiv.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["https://arxiv.org/abs/2301.13867"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        expect(mockFetchArxiv).toHaveBeenCalledWith("2301.13867");
      });

      it("should normalize arXiv: prefix before fetching", async () => {
        const mockItem: CslItem = {
          id: "",
          type: "article",
          title: "arXiv Paper",
          custom: { arxiv_id: "2301.13867" },
        };

        mockFetchArxiv.mockResolvedValue({ success: true, item: mockItem });

        const result = await importFromIdentifiers(["arXiv:2301.13867"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        expect(mockFetchArxiv).toHaveBeenCalledWith("2301.13867");
      });

      it("should handle arXiv not found", async () => {
        mockFetchArxiv.mockResolvedValue({
          success: false,
          error: "arXiv not found",
          reason: "not_found",
        });

        const result = await importFromIdentifiers(["2301.99999"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(false);
      });

      it("should use cached arXiv result", async () => {
        const cachedItem: CslItem = {
          id: "cached_arxiv",
          type: "article",
          title: "Cached arXiv Paper",
          custom: { arxiv_id: "2301.13867" },
        };

        mockGetArxivFromCache.mockReturnValue(cachedItem);

        const result = await importFromIdentifiers(["2301.13867"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        if (result.results[0].success) {
          expect(result.results[0].item.title).toBe("Cached arXiv Paper");
        }
        expect(mockFetchArxiv).not.toHaveBeenCalled();
      });
    });

    describe("PMID prefix support", () => {
      it("should fetch PMID with PMID: prefix", async () => {
        const mockItem: CslItem = {
          id: "pmid_12345678",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: mockItem }]);

        const result = await importFromIdentifiers(["PMID:12345678"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        // fetchPmids should be called with normalized PMID (without prefix)
        expect(mockFetchPmids).toHaveBeenCalledWith(["12345678"], {});
      });

      it("should fetch PMID with pmid: prefix (lowercase)", async () => {
        const mockItem: CslItem = {
          id: "pmid_12345678",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: mockItem }]);

        const result = await importFromIdentifiers(["pmid:12345678"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        expect(mockFetchPmids).toHaveBeenCalledWith(["12345678"], {});
      });

      it("should fetch PMID with PMID: prefix and space after colon", async () => {
        const mockItem: CslItem = {
          id: "pmid_12345678",
          type: "article-journal",
          title: "PMID Article",
          PMID: "12345678",
        };

        mockFetchPmids.mockResolvedValue([{ pmid: "12345678", success: true, item: mockItem }]);

        const result = await importFromIdentifiers(["PMID: 12345678"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(1);
        expect(result.results[0].success).toBe(true);
        expect(mockFetchPmids).toHaveBeenCalledWith(["12345678"], {});
      });

      it("should handle mixed prefixed and non-prefixed PMIDs", async () => {
        const mockItems: CslItem[] = [
          { id: "p1", type: "article-journal", title: "First", PMID: "111" },
          { id: "p2", type: "article-journal", title: "Second", PMID: "222" },
        ];

        mockFetchPmids.mockResolvedValue([
          { pmid: "111", success: true, item: mockItems[0] },
          { pmid: "222", success: true, item: mockItems[1] },
        ]);

        const result = await importFromIdentifiers(["PMID:111", "222"], {
          pubmedConfig: {},
        });

        expect(result.results).toHaveLength(2);
        expect(result.results.every((r) => r.success)).toBe(true);
        // Both should be normalized to just the number
        expect(mockFetchPmids).toHaveBeenCalledWith(["111", "222"], {});
      });
    });
  });
});

describe("URL import", () => {
  const mockFetchUrl = vi.mocked(fetchUrl);
  const defaultUrlConfig = {
    archiveFormat: "mhtml" as const,
    browserPath: "",
    timeout: 30,
  };

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("should import URL via fetchUrl", async () => {
    mockFetchUrl.mockResolvedValue({
      item: {
        id: "",
        type: "webpage",
        title: "Example Page",
        URL: "https://example.com",
        accessed: { "date-parts": [[2026, 3, 30]] },
      },
      fulltext: "# Example\n\nContent",
      archive: { data: "MHTML", extension: "mhtml" },
    });

    const result = await importFromInputs(["https://example.com"], {
      urlConfig: defaultUrlConfig,
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.success).toBe(true);
    if (result.results[0]?.success) {
      expect(result.results[0].item.title).toBe("Example Page");
      expect(result.results[0].urlData).toBeDefined();
      expect(result.results[0].urlData?.fulltext).toBe("# Example\n\nContent");
      expect(result.results[0].urlData?.archive?.extension).toBe("mhtml");
    }
  });

  it("should handle URL fetch errors", async () => {
    mockFetchUrl.mockRejectedValue(new Error("Navigation failed"));

    const result = await importFromInputs(["https://example.com"], {
      urlConfig: defaultUrlConfig,
    });

    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.success).toBe(false);
    if (!result.results[0]?.success) {
      expect(result.results[0].error).toContain("Navigation failed");
    }
  });

  it("should pass noArchive option to fetchUrl", async () => {
    mockFetchUrl.mockResolvedValue({
      item: { id: "", type: "webpage", title: "Test", URL: "https://example.com" },
      fulltext: "content",
    });

    await importFromInputs(["https://example.com"], {
      urlConfig: defaultUrlConfig,
      noArchive: true,
    });

    expect(mockFetchUrl).toHaveBeenCalledWith(
      "https://example.com",
      expect.objectContaining({ noArchive: true })
    );
  });

  it("should pass archiveFormat option to fetchUrl", async () => {
    mockFetchUrl.mockResolvedValue({
      item: { id: "", type: "webpage", title: "Test", URL: "https://example.com" },
      fulltext: "content",
      archive: { data: "HTML", extension: "html" },
    });

    await importFromInputs(["https://example.com"], {
      urlConfig: defaultUrlConfig,
      archiveFormat: "html",
    });

    expect(mockFetchUrl).toHaveBeenCalledWith(
      "https://example.com",
      expect.objectContaining({ archiveFormat: "html" })
    );
  });

  it("should detect PubMed URL as PMID (not URL)", async () => {
    const mockFetchPmids = vi.mocked(fetchPmids);
    mockFetchPmids.mockResolvedValue([
      {
        pmid: "12345678",
        success: true,
        item: { id: "", type: "article-journal", title: "PubMed Article" },
      },
    ]);

    const result = await importFromInputs(["https://pubmed.ncbi.nlm.nih.gov/12345678/"], {
      urlConfig: defaultUrlConfig,
    });

    expect(result.results).toHaveLength(1);
    expect(mockFetchUrl).not.toHaveBeenCalled();
    expect(mockFetchPmids).toHaveBeenCalled();
  });

  it("should handle mix of URL and identifier inputs", async () => {
    const mockFetchPmids = vi.mocked(fetchPmids);
    mockFetchPmids.mockResolvedValue([
      {
        pmid: "12345678",
        success: true,
        item: { id: "", type: "article-journal", title: "PMID Article" },
      },
    ]);
    mockFetchUrl.mockResolvedValue({
      item: { id: "", type: "webpage", title: "URL Page", URL: "https://example.com" },
      fulltext: "content",
    });

    const result = await importFromInputs(["12345678", "https://example.com"], {
      urlConfig: defaultUrlConfig,
    });

    expect(result.results).toHaveLength(2);
  });

  it("should skip URL import when urlConfig not provided", async () => {
    const result = await importFromInputs(["https://example.com"], {});

    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.success).toBe(false);
    if (!result.results[0]?.success) {
      expect(result.results[0].error).toContain("URL import requires browser configuration");
    }
    expect(mockFetchUrl).not.toHaveBeenCalled();
  });
});

// The user's contact address reaches the services that ask for one (#162)
describe("contact address", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes contactEmail to the DOI and ISBN fetchers", async () => {
    mockFetchDoi.mockResolvedValue({ success: false, error: "x", reason: "not_found" });
    mockFetchIsbn.mockResolvedValue({ success: false, error: "x", reason: "not_found" });

    await importFromIdentifiers(["10.1000/xyz", "ISBN:9784000000000"], {
      contactEmail: "user@example.com",
    });

    expect(mockFetchDoi).toHaveBeenCalledWith("10.1000/xyz", { email: "user@example.com" });
    expect(mockFetchIsbn).toHaveBeenCalledWith("9784000000000", { email: "user@example.com" });
  });

  it("passes no address when none is set", async () => {
    mockFetchDoi.mockResolvedValue({ success: false, error: "x", reason: "not_found" });

    await importFromIdentifiers(["10.1000/xyz"], {});

    expect(mockFetchDoi).toHaveBeenCalledWith("10.1000/xyz", {});
  });
});

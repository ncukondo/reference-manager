import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCslJson } from "./parser";
import type { CslLibrary } from "./types";
import { CslValidationError, validateCslJson } from "./validator";

const FIXTURES_DIR = resolve(__dirname, "../../../tests/fixtures");

describe("CSL-JSON Validator", () => {
  describe("validateCslJson", () => {
    it("should validate a valid CSL-JSON library", async () => {
      const filePath = resolve(FIXTURES_DIR, "sample.csl.json");
      const library = await parseCslJson(filePath);

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(5);
    });

    it("should validate an empty library", () => {
      const emptyLibrary: CslLibrary = [];

      const result = validateCslJson(emptyLibrary);

      expect(result).toBeDefined();
      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(0);
    });

    it("should validate a single entry", async () => {
      const filePath = resolve(FIXTURES_DIR, "single-entry.csl.json");
      const library = await parseCslJson(filePath);

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBe(1);
    });

    it("should validate entries with edge cases", async () => {
      const filePath = resolve(FIXTURES_DIR, "edge-cases.csl.json");
      const library = await parseCslJson(filePath);

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBeGreaterThan(0);
    });

    it("should allow additional fields (passthrough)", () => {
      const library: unknown = [
        {
          id: "test",
          type: "article",
          title: "Test Article",
          customField: "This should be allowed",
          anotherCustomField: 123,
        },
      ];

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBe(1);
      expect((result[0] as { customField: string }).customField).toBe("This should be allowed");
    });

    it("should throw error for non-array data", () => {
      const invalidData: unknown = {
        not: "an array",
        this: "should fail",
      };

      expect(() => validateCslJson(invalidData)).toThrow();
    });

    it("should throw error for entry missing id field", () => {
      const invalidLibrary: unknown = [
        {
          type: "article",
          title: "Missing ID",
        },
      ];

      expect(() => validateCslJson(invalidLibrary)).toThrow(/id/i);
    });

    it("should throw error for entry missing type field", () => {
      const invalidLibrary: unknown = [
        {
          id: "test",
          title: "Missing Type",
        },
      ];

      expect(() => validateCslJson(invalidLibrary)).toThrow(/type/i);
    });

    it("should throw error for invalid author structure", () => {
      const invalidLibrary: unknown = [
        {
          id: "test",
          type: "article",
          author: "This should be an array",
        },
      ];

      expect(() => validateCslJson(invalidLibrary)).toThrow();
    });

    it("should throw error for invalid date structure", () => {
      const invalidLibrary: unknown = [
        {
          id: "test",
          type: "article",
          issued: "2023",
        },
      ];

      expect(() => validateCslJson(invalidLibrary)).toThrow();
    });

    it("should validate entries with institutional authors", () => {
      const library: CslLibrary = [
        {
          id: "institutional",
          type: "report",
          author: [
            {
              literal: "World Health Organization",
            },
          ],
        },
      ];

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBe(1);
      expect(result[0].author?.[0]).toHaveProperty("literal");
    });

    it("should validate entries without authors", () => {
      const library: CslLibrary = [
        {
          id: "no_author",
          type: "article",
          title: "Article without author",
        },
      ];

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBe(1);
    });

    it("should validate entries with complete date structure", () => {
      const library: CslLibrary = [
        {
          id: "full_date",
          type: "article",
          issued: {
            "date-parts": [[2023, 5, 15]],
          },
        },
      ];

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBe(1);
      expect(result[0].issued?.["date-parts"]?.[0]).toEqual([2023, 5, 15]);
    });

    it("should validate entries with all standard fields", () => {
      const library: CslLibrary = [
        {
          id: "complete_entry",
          type: "article-journal",
          title: "Complete Article",
          author: [
            {
              family: "Smith",
              given: "John",
            },
          ],
          issued: {
            "date-parts": [[2023]],
          },
          "container-title": "Journal of Testing",
          volume: "10",
          issue: "2",
          page: "100-110",
          DOI: "10.1234/test",
          PMID: "12345678",
          URL: "https://example.com",
          abstract: "This is a test abstract",
          publisher: "Test Publisher",
          "publisher-place": "Test City",
          note: "Test note",
          custom: {
            uuid: "550e8400-e29b-41d4-a716-446655440001",
            created_at: "2024-01-01T00:00:00.000Z",
            timestamp: "2024-01-01T00:00:00.000Z",
          },
        },
      ];

      const result = validateCslJson(library);

      expect(result).toBeDefined();
      expect(result.length).toBe(1);
      expect(result[0].DOI).toBe("10.1234/test");
      expect(result[0].PMID).toBe("12345678");
    });

    it("should provide meaningful error messages", () => {
      const invalidLibrary: unknown = [
        {
          id: 123, // Should be string
          type: "article",
        },
      ];

      expect(() => validateCslJson(invalidLibrary)).toThrow();
    });

    it("should preserve unknown fields in custom via passthrough", () => {
      const library: unknown = [
        {
          id: "with_unknown_custom",
          type: "article",
          custom: {
            uuid: "550e8400-e29b-41d4-a716-446655440001",
            created_at: "2024-01-01T00:00:00.000Z",
            timestamp: "2024-01-01T00:00:00.000Z",
            unknownField: "should be preserved",
            anotherField: 123,
          },
        },
      ];

      const result = validateCslJson(library);
      expect(result).toBeDefined();
      expect(result.length).toBe(1);
      const custom = result[0].custom as Record<string, unknown>;
      expect(custom.unknownField).toBe("should be preserved");
      expect(custom.anotherField).toBe(123);
    });

    describe("tags field in custom", () => {
      it("should validate entries with custom.tags", () => {
        const library: CslLibrary = [
          {
            id: "with_tags",
            type: "article",
            custom: {
              uuid: "550e8400-e29b-41d4-a716-446655440001",
              created_at: "2024-01-01T00:00:00.000Z",
              timestamp: "2024-01-01T00:00:00.000Z",
              tags: ["tag1", "tag2"],
            },
          },
        ];

        const result = validateCslJson(library);
        expect(result).toBeDefined();
        expect(result.length).toBe(1);
        expect(result[0].custom?.tags).toEqual(["tag1", "tag2"]);
      });

      it("should validate entries with empty custom.tags", () => {
        const library: CslLibrary = [
          {
            id: "with_empty_tags",
            type: "article",
            custom: {
              uuid: "550e8400-e29b-41d4-a716-446655440001",
              created_at: "2024-01-01T00:00:00.000Z",
              timestamp: "2024-01-01T00:00:00.000Z",
              tags: [],
            },
          },
        ];

        const result = validateCslJson(library);
        expect(result).toBeDefined();
        expect(result.length).toBe(1);
        expect(result[0].custom?.tags).toEqual([]);
      });

      it("should validate entries without custom.tags (optional)", () => {
        const library: CslLibrary = [
          {
            id: "without_tags",
            type: "article",
            custom: {
              uuid: "550e8400-e29b-41d4-a716-446655440001",
              created_at: "2024-01-01T00:00:00.000Z",
              timestamp: "2024-01-01T00:00:00.000Z",
            },
          },
        ];

        const result = validateCslJson(library);
        expect(result).toBeDefined();
        expect(result.length).toBe(1);
        expect(result[0].custom?.tags).toBeUndefined();
      });
    });
  });

  describe("error reporting", () => {
    const getError = (data: unknown, options?: Parameters<typeof validateCslJson>[1]) => {
      try {
        validateCslJson(data, options);
      } catch (error) {
        return error as CslValidationError;
      }
      throw new Error("expected validateCslJson to throw");
    };

    it("should name the item id, position, field and fix for a null value", () => {
      const error = getError([
        { id: "ok-2020", type: "article" },
        { id: "a-2026", type: "article-journal", page: null },
      ]);

      expect(error).toBeInstanceOf(CslValidationError);
      expect(error.message).toContain("Invalid CSL-JSON structure");
      expect(error.message).toContain("[a-2026] page: expected string, received null");
      expect(error.message).toContain("item 2");
      expect(error.message).toContain("remove it or replace it with a string");
      expect(error.message).not.toContain("ok-2020");
      expect(error.issues).toEqual([
        expect.objectContaining({ id: "a-2026", index: 1, field: "page" }),
      ]);
    });

    it("should format nested paths", () => {
      const error = getError([{ id: "a", type: "book", author: [{ family: "A", given: null }] }]);

      expect(error.issues[0]?.field).toBe("author[0].given");
    });

    it("should suggest the quoted value for a number in a string field", () => {
      const error = getError([{ id: "a", type: "book", volume: 12 }]);

      expect(error.message).toContain('replace it with "12"');
    });

    it("should not suggest removing a required field", () => {
      const error = getError([{ id: "a", type: null }]);

      expect(error.message).toContain("[a] type");
      expect(error.message).not.toContain("remove it");
    });

    it("should say which field is missing", () => {
      const error = getError([{ id: "a" }]);

      expect(error.message).toContain("[a] type");
      expect(error.message).toContain("add it");
    });

    it("should identify an item without a usable id by position and title", () => {
      const error = getError([{ type: "book", title: "Lost Book" }]);

      expect(error.message).toContain('(no id, title "Lost Book")');
      expect(error.message).toContain("item 1");
    });

    it("should handle items that are not objects and data that is not an array", () => {
      expect(getError([null]).message).toContain("item 1");
      expect(getError({ id: "a" }).message).toContain("expected array");
    });

    it("should truncate a long list but keep the full count", () => {
      const data = Array.from({ length: 50 }, (_, i) => ({
        id: `r${i}`,
        type: "book",
        page: null,
      }));
      const error = getError(data);

      expect(error.issues).toHaveLength(50);
      expect(error.message).toContain("and 30 more");
    });

    it("should use the given heading and footer", () => {
      const error = getError([{ id: "a", type: "book", page: null }], {
        heading: "Cannot save",
        footer: "Nothing was written.",
      });

      expect(error.message.startsWith("Cannot save:\n")).toBe(true);
      expect(error.message.endsWith("\nNothing was written.")).toBe(true);
    });
  });
});

describe("keyword errors (#153)", () => {
  const messageFor = (keyword: unknown): string => {
    try {
      validateCslJson([{ id: "kw-2024", type: "book", keyword }]);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected a validation error");
  };

  it("tells how to write keywords of another type", () => {
    expect(messageFor(5)).toContain(
      '[kw-2024] keyword: expected a string of keywords separated by ";" or an array of strings, received number (item 1) → write the keywords as one string separated by ";"'
    );
  });

  it("points at the element of an array that is not a string, with a fix", () => {
    expect(messageFor(["alpha", 3])).toContain(
      '[kw-2024] keyword[1]: expected string, received number (item 1) → replace it with "3"'
    );
  });
});

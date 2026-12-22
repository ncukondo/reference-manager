import { describe, expect, it } from "vitest";
import { CslItemSchema, FetchedCslItemSchema } from "./types.js";

describe("CslCustomSchema typed fields", () => {
  const baseItem = { id: "test-1", type: "article-journal" };

  describe("arxiv_id", () => {
    it("accepts arxiv_id string", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: { arxiv_id: "2301.13867" },
      });
      expect(result.custom?.arxiv_id).toBe("2301.13867");
    });

    it("accepts arxiv_id with version suffix", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: { arxiv_id: "2301.13867v2" },
      });
      expect(result.custom?.arxiv_id).toBe("2301.13867v2");
    });

    it("is optional", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {},
      });
      expect(result.custom?.arxiv_id).toBeUndefined();
    });
  });

  describe("eric_id", () => {
    it("accepts eric_id string", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: { eric_id: "EJ1234567" },
      });
      expect(result.custom?.eric_id).toBe("EJ1234567");
    });

    it("is optional", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {},
      });
      expect(result.custom?.eric_id).toBeUndefined();
    });
  });

  describe("scopus_id", () => {
    it("accepts scopus_id string", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: { scopus_id: "2-s2.0-85123456789" },
      });
      expect(result.custom?.scopus_id).toBe("2-s2.0-85123456789");
    });

    it("is optional", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {},
      });
      expect(result.custom?.scopus_id).toBeUndefined();
    });
  });

  describe("attachments", () => {
    it("accepts valid attachments object", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          attachments: {
            directory: "Smith-2024-PMID12345678-123e4567",
            files: [
              { filename: "fulltext.pdf", role: "fulltext" },
              { filename: "fulltext.md", role: "fulltext" },
            ],
          },
        },
      });
      expect(result.custom?.attachments).toEqual({
        directory: "Smith-2024-PMID12345678-123e4567",
        files: [
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "fulltext.md", role: "fulltext" },
        ],
      });
    });

    it("accepts attachments with optional label", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          attachments: {
            directory: "dir",
            files: [{ filename: "notes.txt", role: "notes", label: "My Notes" }],
          },
        },
      });
      expect(result.custom?.attachments?.files[0]?.label).toBe("My Notes");
    });

    it("is optional", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {},
      });
      expect(result.custom?.attachments).toBeUndefined();
    });
  });

  describe("check", () => {
    it("accepts valid check data", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          check: {
            checked_at: "2024-06-01T00:00:00.000Z",
            status: "ok",
            findings: [],
          },
        },
      });
      expect(result.custom?.check).toEqual({
        checked_at: "2024-06-01T00:00:00.000Z",
        status: "ok",
        findings: [],
      });
    });

    it("accepts check data with findings", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          check: {
            checked_at: "2024-06-01T00:00:00.000Z",
            status: "retracted",
            findings: [
              {
                type: "retracted",
                message: "This article has been retracted",
                details: { retraction_doi: "10.1234/retraction" },
              },
            ],
          },
        },
      });
      expect(result.custom?.check?.findings).toHaveLength(1);
      expect(result.custom?.check?.findings[0]?.type).toBe("retracted");
    });

    it("is optional", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {},
      });
      expect(result.custom?.check).toBeUndefined();
    });
  });

  describe("superseded fields", () => {
    it("accepts a complete superseded mark", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          superseded_by: "018f2c9a-1234-7890-abcd-000000000001",
          superseded_reason: "duplicate",
          superseded_at: "2026-08-07T00:00:00.000Z",
        },
      });
      expect(result.custom?.superseded_by).toBe("018f2c9a-1234-7890-abcd-000000000001");
      expect(result.custom?.superseded_reason).toBe("duplicate");
      expect(result.custom?.superseded_at).toBe("2026-08-07T00:00:00.000Z");
    });

    it("accepts each known reason", () => {
      for (const reason of ["duplicate", "published_version", "other"]) {
        const result = CslItemSchema.parse({
          ...baseItem,
          custom: {
            superseded_by: "uuid-1",
            superseded_reason: reason,
            superseded_at: "2026-01-01",
          },
        });
        expect(result.custom?.superseded_reason).toBe(reason);
      }
    });

    // The storage schema stays permissive: a reason written by another tool must not make the
    // whole library fail to load. `ref deprecate` enforces the union at the CLI boundary.
    it("accepts an unknown reason rather than failing the parse", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          superseded_by: "uuid-1",
          superseded_reason: "merged",
          superseded_at: "2026-01-01",
        },
      });
      expect(result.custom?.superseded_reason).toBe("merged");
    });

    it("accepts a partial mark", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: { superseded_by: "uuid-1" },
      });
      expect(result.custom?.superseded_by).toBe("uuid-1");
      expect(result.custom?.superseded_reason).toBeUndefined();
      expect(result.custom?.superseded_at).toBeUndefined();
    });

    it("is optional", () => {
      const result = CslItemSchema.parse({ ...baseItem, custom: {} });
      expect(result.custom?.superseded_by).toBeUndefined();
    });

    it("rejects a non-string superseded_by", () => {
      expect(() =>
        CslItemSchema.parse({ ...baseItem, custom: { superseded_by: 12345 } })
      ).toThrow();
    });
  });

  describe("validation", () => {
    it("rejects invalid attachments structure", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { attachments: "not-an-object" },
        })
      ).toThrow();
    });

    it("rejects attachments missing required fields", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { attachments: { files: [] } },
        })
      ).toThrow();
    });

    it("rejects invalid check structure", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { check: "not-an-object" },
        })
      ).toThrow();
    });

    it("rejects check missing required fields", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { check: { status: "ok" } },
        })
      ).toThrow();
    });

    it("rejects non-string arxiv_id", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { arxiv_id: 12345 },
        })
      ).toThrow();
    });

    it("rejects non-string eric_id", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { eric_id: 12345 },
        })
      ).toThrow();
    });

    it("rejects non-string scopus_id", () => {
      expect(() =>
        CslItemSchema.parse({
          ...baseItem,
          custom: { scopus_id: 12345 },
        })
      ).toThrow();
    });
  });

  describe("passthrough", () => {
    it("preserves unknown fields in custom", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          uuid: "abc-123",
          unknown_field: "preserved",
          another: 42,
        },
      });
      expect((result.custom as Record<string, unknown>).unknown_field).toBe("preserved");
      expect((result.custom as Record<string, unknown>).another).toBe(42);
    });

    it("preserves typed and unknown fields together", () => {
      const result = CslItemSchema.parse({
        ...baseItem,
        custom: {
          uuid: "abc-123",
          arxiv_id: "2301.13867",
          attachments: { directory: "dir", files: [] },
          check: { checked_at: "2024-01-01T00:00:00Z", status: "ok", findings: [] },
          external_tool_data: { foo: "bar" },
        },
      });
      expect(result.custom?.uuid).toBe("abc-123");
      expect(result.custom?.arxiv_id).toBe("2301.13867");
      expect(result.custom?.attachments?.directory).toBe("dir");
      expect(result.custom?.check?.status).toBe("ok");
      expect((result.custom as Record<string, unknown>).external_tool_data).toEqual({ foo: "bar" });
    });
  });

  // Passing unknown keys through must not loosen the checks on the known ones (#128)
  describe("known keys of nested objects are still validated", () => {
    const file = { filename: "a.pdf", role: "fulltext" };
    const finding = { type: "retracted", message: "m" };
    const check = { checked_at: "2024-01-01", status: "ok", findings: [] };

    it.each([
      ["author.family", { author: [{ family: 1, x: 1 }] }],
      ["author entry", { author: ["Smith, John"] }],
      ["editor.literal", { editor: [{ literal: null, x: 1 }] }],
      ["issued", { issued: "2024" }],
      ["issued.date-parts", { issued: { "date-parts": [["2024"]], x: 1 } }],
      ["accessed.raw", { accessed: { raw: 2024, x: 1 } }],
      ["attachments.directory", { custom: { attachments: { files: [], x: 1 } } }],
      [
        "attachments.files.role",
        { custom: { attachments: { directory: "d", files: [{ filename: "a.pdf", x: 1 }] } } },
      ],
      [
        "attachments.files.label",
        { custom: { attachments: { directory: "d", files: [{ ...file, label: 1 }] } } },
      ],
      ["check.status", { custom: { check: { ...check, status: 1, x: 1 } } }],
      ["check.findings.type", { custom: { check: { ...check, findings: [{ message: "m" }] } } }],
      [
        "check.findings.details",
        { custom: { check: { ...check, findings: [{ ...finding, details: "d" }] } } },
      ],
    ])("rejects an invalid %s", (_name, fields) => {
      expect(CslItemSchema.safeParse({ ...baseItem, ...fields }).success).toBe(false);
    });
  });
});

describe("keyword (#153)", () => {
  const baseItem = { id: "k", type: "book" };

  it.each([
    [
      "the CSL-JSON string",
      "alpha; Diabetes Mellitus, Type 2",
      ["alpha", "Diabetes Mellitus, Type 2"],
    ],
    ["an array", ["alpha", "beta; gamma", " "], ["alpha", "beta", "gamma"]],
  ])("turns %s into the in-memory array", (_name, keyword, expected) => {
    const result = CslItemSchema.safeParse({ ...baseItem, keyword });

    expect(result.success && result.data.keyword).toEqual(expected);
  });

  it("leaves no keyword for an empty string", () => {
    const result = CslItemSchema.safeParse({ ...baseItem, keyword: "" });

    expect(result.success).toBe(true);
    expect(result.success && result.data.keyword).toBeUndefined();
  });

  it("accepts the string form in a record fetched from a service", () => {
    const result = FetchedCslItemSchema.safeParse({ ...baseItem, keyword: "alpha; beta" });

    expect(result.success && result.data.keyword).toEqual(["alpha", "beta"]);
  });

  it.each([
    ["a number", 5, "keyword"],
    ["null", null, "keyword"],
    ["an object", {}, "keyword"],
    ["an array with a non-string", ["alpha", 3], "keyword.1"],
  ])("rejects %s and names the field", (_name, keyword, field) => {
    const result = CslItemSchema.safeParse({ ...baseItem, keyword });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual([field]);
  });
});

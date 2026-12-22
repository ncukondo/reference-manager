import { describe, expect, it } from "vitest";
import { InMemoryLibrary } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { resolveArrayOperations } from "../../features/operations/array-operations.js";
import { formatUpdateJsonOutput } from "../../features/operations/json-output.js";
import type { UpdateOperationResult } from "../../features/operations/update.js";
import { UserInputError } from "../../utils/errors.js";
import type { ExecutionContext } from "../execution-context.js";
import {
  type SetOperation,
  applySetOperations,
  executeUpdate,
  formatUpdateOutput,
  parseSetOption,
} from "./update.js";

describe("update command", () => {
  describe("formatUpdateOutput", () => {
    const createItem = (id: string, title: string): CslItem => ({
      id,
      type: "article",
      title,
      custom: {
        uuid: "test-uuid",
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
      },
    });

    it("should format successful update with item", () => {
      const result: UpdateOperationResult = {
        updated: true,
        item: createItem("Smith-2020", "Updated Title"),
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toBe("Updated: [Smith-2020] Updated Title");
    });

    it("should format successful update without title", () => {
      const item = createItem("Smith-2020", "");
      item.title = undefined;
      const result: UpdateOperationResult = {
        updated: true,
        item,
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toBe("Updated: [Smith-2020] (no title)");
    });

    it("should format not found result", () => {
      const result: UpdateOperationResult = {
        updated: false,
      };

      const output = formatUpdateOutput(result, "NonExistent");

      expect(output).toBe("Reference not found: NonExistent");
    });

    it("should format ID collision result", () => {
      const result: UpdateOperationResult = {
        updated: false,
        errorType: "id_collision",
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toBe("Update failed: ID collision for Smith-2020");
    });

    it("should name the requested and the given ID after a collision", () => {
      const result: UpdateOperationResult = {
        updated: true,
        item: createItem("Jones-2020a", "Test Title"),
        idChanged: true,
        newId: "Jones-2020a",
      };

      const output = formatUpdateOutput(result, "Smith-2020", "Jones-2020");

      expect(output).toBe(
        "Updated: [Jones-2020a] Test Title\nID collision resolved: Jones-2020 → Jones-2020a"
      );
    });

    it("should not report a collision when the requested ID was free (#160)", () => {
      const result: UpdateOperationResult = {
        updated: true,
        item: createItem("Jones-2020", "Test Title"),
        oldItem: createItem("Smith-2020", "Test Title"),
        idChanged: true,
        newId: "Jones-2020",
      };

      const output = formatUpdateOutput(result, "Smith-2020", "Jones-2020");

      expect(output).not.toContain("collision");
      expect(output).toBe('Updated: [Jones-2020] Test Title\n  id: "Smith-2020" → "Jones-2020"');
    });

    it("should format update without item details", () => {
      const result: UpdateOperationResult = {
        updated: true,
      };

      const output = formatUpdateOutput(result, "test-uuid");

      expect(output).toBe("Updated reference: test-uuid");
    });

    it("should format no changes result", () => {
      const item = createItem("Smith-2020", "Test Title");
      const result: UpdateOperationResult = {
        updated: false,
        item, // item present means reference found but no changes
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toBe("No changes: [Smith-2020] Test Title");
    });

    it("should show changed fields when oldItem is available", () => {
      const oldItem = createItem("Smith-2020", "Old Title");
      const newItem = createItem("Smith-2020", "New Title");
      const result: UpdateOperationResult = {
        updated: true,
        item: newItem,
        oldItem,
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toContain("Updated: [Smith-2020] New Title");
      expect(output).toContain('  title: "Old Title" → "New Title"');
    });

    it("should show multiple changed fields", () => {
      const oldItem = { ...createItem("Smith-2020", "Old Title"), volume: "1" };
      const newItem = { ...createItem("Smith-2020", "New Title"), volume: "2" };
      const result: UpdateOperationResult = {
        updated: true,
        item: newItem,
        oldItem,
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toContain('  title: "Old Title" → "New Title"');
      expect(output).toContain('  volume: "1" → "2"');
    });

    it("should show author count change", () => {
      const oldItem = {
        ...createItem("Smith-2020", "Test Title"),
        author: [{ family: "Smith", given: "John" }],
      };
      const newItem = {
        ...createItem("Smith-2020", "Test Title"),
        author: [
          { family: "Smith", given: "John" },
          { family: "Doe", given: "Jane" },
        ],
      };
      const result: UpdateOperationResult = {
        updated: true,
        item: newItem,
        oldItem,
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toContain("  author: +1 entry");
    });

    it("should not show change details when oldItem is not available", () => {
      const result: UpdateOperationResult = {
        updated: true,
        item: createItem("Smith-2020", "New Title"),
      };

      const output = formatUpdateOutput(result, "Smith-2020");

      expect(output).toBe("Updated: [Smith-2020] New Title");
    });
  });

  describe("parseSetOption", () => {
    it("should parse simple field=value", () => {
      const result = parseSetOption("title=New Title");

      expect(result).toEqual({
        field: "title",
        operator: "=",
        value: "New Title",
      } satisfies SetOperation);
    });

    it("should parse field with empty value (clear)", () => {
      const result = parseSetOption("abstract=");

      expect(result).toEqual({
        field: "abstract",
        operator: "=",
        value: "",
      } satisfies SetOperation);
    });

    it("should parse field+=value (add to array)", () => {
      const result = parseSetOption("custom.tags+=urgent");

      expect(result).toEqual({
        field: "custom.tags",
        operator: "+=",
        value: "urgent",
      } satisfies SetOperation);
    });

    it("should parse field-=value (remove from array)", () => {
      const result = parseSetOption("custom.tags-=done");

      expect(result).toEqual({
        field: "custom.tags",
        operator: "-=",
        value: "done",
      } satisfies SetOperation);
    });

    it("should parse nested field (issued.raw)", () => {
      const result = parseSetOption("issued.raw=2024-03-15");

      expect(result).toEqual({
        field: "issued.raw",
        operator: "=",
        value: "2024-03-15",
      } satisfies SetOperation);
    });

    it("should parse value with equals sign", () => {
      const result = parseSetOption("note=a=b=c");

      expect(result).toEqual({
        field: "note",
        operator: "=",
        value: "a=b=c",
      } satisfies SetOperation);
    });

    it("should throw on invalid syntax (no operator)", () => {
      expect(() => parseSetOption("invalid")).toThrow("Invalid --set syntax");
    });

    it("should throw on empty field name", () => {
      expect(() => parseSetOption("=value")).toThrow("Invalid --set syntax");
    });
  });

  describe("applySetOperations", () => {
    it("should set simple string field (title)", () => {
      const operations: SetOperation[] = [{ field: "title", operator: "=", value: "New Title" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({ title: "New Title" });
    });

    it("should set multiple simple fields", () => {
      const operations: SetOperation[] = [
        { field: "title", operator: "=", value: "New Title" },
        { field: "abstract", operator: "=", value: "New Abstract" },
        { field: "DOI", operator: "=", value: "10.1234/test" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        title: "New Title",
        abstract: "New Abstract",
        DOI: "10.1234/test",
      });
    });

    it("should clear field with empty value", () => {
      const operations: SetOperation[] = [{ field: "abstract", operator: "=", value: "" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({ abstract: undefined });
    });

    it("should replace array field with comma-separated values", () => {
      const operations: SetOperation[] = [
        { field: "custom.tags", operator: "=", value: "tag1,tag2,tag3" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        custom: { tags: ["tag1", "tag2", "tag3"] },
      });
    });

    it("should add to array field with +=", () => {
      const operations: SetOperation[] = [
        { field: "custom.tags", operator: "+=", value: "urgent" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        custom: { tags: { $add: ["urgent"] } },
      });
    });

    it("should remove from array field with -=", () => {
      const operations: SetOperation[] = [{ field: "custom.tags", operator: "-=", value: "done" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        custom: { tags: { $remove: ["done"] } },
      });
    });

    it("should parse single author", () => {
      const operations: SetOperation[] = [{ field: "author", operator: "=", value: "Smith, John" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        author: [{ family: "Smith", given: "John" }],
      });
    });

    it("should parse multiple authors separated by semicolon", () => {
      const operations: SetOperation[] = [
        { field: "author", operator: "=", value: "Smith, John; Doe, Jane" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        author: [
          { family: "Smith", given: "John" },
          { family: "Doe", given: "Jane" },
        ],
      });
    });

    it("should parse author with family name only", () => {
      const operations: SetOperation[] = [
        { field: "author", operator: "=", value: "Organization Name" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        author: [{ family: "Organization Name" }],
      });
    });

    it("should set date with issued.raw", () => {
      const operations: SetOperation[] = [
        { field: "issued.raw", operator: "=", value: "2024-03-15" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        issued: { raw: "2024-03-15" },
      });
    });

    it("should set accessed.raw", () => {
      const operations: SetOperation[] = [
        { field: "accessed.raw", operator: "=", value: "2024-12-01" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({
        accessed: { raw: "2024-12-01" },
      });
    });

    it("should set id (citation key)", () => {
      const operations: SetOperation[] = [{ field: "id", operator: "=", value: "new-key" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({ id: "new-key" });
    });

    it("should set keyword in its CSL-JSON string form, where a comma is part of a keyword (#153)", () => {
      const operations: SetOperation[] = [
        { field: "keyword", operator: "=", value: "alpha; Diabetes Mellitus, Type 2" },
      ];

      const result = applySetOperations(operations);

      expect(result).toEqual({ keyword: ["alpha", "Diabetes Mellitus, Type 2"] });
    });

    it("should remove keyword with an empty value (#153)", () => {
      const operations: SetOperation[] = [{ field: "keyword", operator: "=", value: "" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({ keyword: undefined });
    });

    it("should add to keyword array", () => {
      const operations: SetOperation[] = [{ field: "keyword", operator: "+=", value: "newkw" }];

      const result = applySetOperations(operations);

      expect(result).toEqual({ keyword: { $add: ["newkw"] } });
    });

    it("should add and remove several keywords separated by semicolons (#153)", () => {
      const operations: SetOperation[] = [
        { field: "keyword", operator: "+=", value: "a; Diabetes Mellitus, Type 2" },
      ];
      expect(applySetOperations(operations)).toEqual({
        keyword: { $add: ["a", "Diabetes Mellitus, Type 2"] },
      });

      const removal: SetOperation[] = [{ field: "keyword", operator: "-=", value: "a; b" }];
      expect(applySetOperations(removal)).toEqual({ keyword: { $remove: ["a", "b"] } });
    });

    it("should keep splitting custom.tags on commas", () => {
      const operations: SetOperation[] = [{ field: "custom.tags", operator: "=", value: "a, b" }];

      expect(applySetOperations(operations)).toEqual({ custom: { tags: ["a", "b"] } });
    });

    it("should throw on protected field (custom.uuid)", () => {
      const operations: SetOperation[] = [
        { field: "custom.uuid", operator: "=", value: "new-uuid" },
      ];

      expect(() => applySetOperations(operations)).toThrow("Cannot set protected field");
    });

    it("should throw on protected field (custom.created_at)", () => {
      const operations: SetOperation[] = [
        { field: "custom.created_at", operator: "=", value: "2024-01-01" },
      ];

      expect(() => applySetOperations(operations)).toThrow("Cannot set protected field");
    });

    it("should throw on protected field (custom.timestamp)", () => {
      const operations: SetOperation[] = [
        { field: "custom.timestamp", operator: "=", value: "2024-01-01" },
      ];

      expect(() => applySetOperations(operations)).toThrow("Cannot set protected field");
    });

    // `ref deprecate` is the only writer for these — a hand-set value would bypass the
    // successor-exists and cycle checks (#108).
    it.each(["custom.superseded_by", "custom.superseded_reason", "custom.superseded_at"])(
      "should throw on protected field (%s)",
      (field) => {
        const operations: SetOperation[] = [{ field, operator: "=", value: "x" }];

        expect(() => applySetOperations(operations)).toThrow("Cannot set protected field");
      }
    );

    // #157: an empty value removes the field, for every field that can be set
    describe("empty values", () => {
      it.each<[string, Record<string, unknown>]>([
        ["custom.tags", { custom: { tags: undefined } }],
        ["custom.additional_urls", { custom: { additional_urls: undefined } }],
        ["keyword", { keyword: undefined }],
        ["author", { author: undefined }],
        ["editor", { editor: undefined }],
        ["issued.raw", { issued: undefined }],
        ["accessed.raw", { accessed: undefined }],
        ["title", { title: undefined }],
      ])("should remove %s with an empty value", (field, expected) => {
        expect(applySetOperations([{ field, operator: "=", value: "" }])).toEqual(expected);
      });

      it("should drop empty elements of a list", () => {
        const tags = applySetOperations([
          { field: "custom.tags", operator: "=", value: "a,, b ," },
        ]);
        expect(tags).toEqual({ custom: { tags: ["a", "b"] } });
        const blank = applySetOperations([{ field: "custom.tags", operator: "=", value: " , " }]);
        expect(blank).toEqual({ custom: { tags: undefined } });
        const authors = applySetOperations([
          { field: "author", operator: "=", value: "Smith, J; " },
        ]);
        expect(authors).toEqual({ author: [{ family: "Smith", given: "J" }] });
      });

      it.each(["custom.tags+=", "custom.tags-= ", "keyword+=;", "keyword-="])(
        "should refuse %j, which names nothing to add or remove",
        (input) => {
          expect(() => applySetOperations([parseSetOption(input)])).toThrow(UserInputError);
          expect(() => applySetOperations([parseSetOption(input)])).toThrow("Nothing to");
        }
      );
    });

    it.each(["title+=x", "author-=Smith", "issued.raw+=2024"])(
      "should refuse %j: += and -= are for lists only",
      (input) => {
        expect(() => applySetOperations([parseSetOption(input)])).toThrow(UserInputError);
        expect(() => applySetOperations([parseSetOption(input)])).toThrow("only for lists");
      }
    );

    // #153: one separator per field, whatever the operator
    it("should split += and -= of custom.tags on commas, and trim each tag", () => {
      expect(applySetOperations([parseSetOption("custom.tags+= a, b ,")])).toEqual({
        custom: { tags: { $add: ["a", "b"] } },
      });
      expect(applySetOperations([parseSetOption("custom.tags-=a,b")])).toEqual({
        custom: { tags: { $remove: ["a", "b"] } },
      });
    });

    it("should keep a URL with a comma as one element, trimmed", () => {
      expect(
        applySetOperations([parseSetOption("custom.additional_urls+= https://example.com/a,b ")])
      ).toEqual({ custom: { additional_urls: { $add: "https://example.com/a,b" } } });
    });

    // #176: several --set on one field are applied in the order given
    describe("several operations on one field", () => {
      const apply = (...inputs: string[]) => applySetOperations(inputs.map(parseSetOption));

      it("should keep +=/-= in order, to be applied to the current list", () => {
        expect(apply("custom.tags-=a", "custom.tags+=z")).toEqual({
          custom: { tags: { $steps: [{ $remove: ["a"] }, { $add: ["z"] }] } },
        });
        expect(apply("keyword+=a; b", "keyword-=b")).toEqual({
          keyword: { $steps: [{ $add: ["a", "b"] }, { $remove: ["b"] }] },
        });
      });

      it.each<[string[], unknown]>([
        [
          ["custom.tags=a,b", "custom.tags+=c", "custom.tags-=a"],
          ["b", "c"],
        ],
        [["custom.tags+=c", "custom.tags=a"], ["a"]],
        [["custom.tags=", "custom.tags+=c"], ["c"]],
        [["custom.tags=a", "custom.tags-=a"], undefined],
        [["custom.tags=a", "custom.tags="], undefined],
      ])("should compute %j at once after =", (inputs, tags) => {
        expect(apply(...inputs)).toEqual({ custom: { tags } });
      });

      it("should do the same for keyword", () => {
        expect(apply("keyword=a; b", "keyword+=c", "keyword-=a")).toEqual({ keyword: ["b", "c"] });
      });

      it("should keep the last = of a field that is not a list", () => {
        expect(apply("title=A", "title=B")).toEqual({ title: "B" });
        expect(apply("custom.tags+=x", "custom.additional_urls+=u")).toEqual({
          custom: { tags: { $add: ["x"] }, additional_urls: { $add: "u" } },
        });
      });
    });

    it("should throw on unsupported field", () => {
      const operations: SetOperation[] = [
        { field: "unsupported_field", operator: "=", value: "value" },
      ];

      expect(() => applySetOperations(operations)).toThrow("Unsupported field");
    });
  });

  describe("resolveArrayOperations", () => {
    // #176
    it("should remove a list that no element is left in", () => {
      const existing: CslItem = { id: "x", type: "book", custom: { tags: ["a"] } } as CslItem;
      const updates = { custom: { tags: { $remove: ["a"] } } };

      expect(resolveArrayOperations(updates, existing).custom).toEqual({ tags: undefined });
    });

    it("should apply $steps in order to the current list", () => {
      const existing: CslItem = { id: "x", type: "book", custom: { tags: ["a", "b"] } } as CslItem;
      const updates = { custom: { tags: { $steps: [{ $remove: "a" }, { $add: "z" }] } } };

      expect(resolveArrayOperations(updates, existing).custom).toEqual({ tags: ["b", "z"] });

      const back = { custom: { tags: { $steps: [{ $remove: "a" }, { $add: "a" }] } } };
      expect(resolveArrayOperations(back, existing).custom).toEqual({ tags: ["b", "a"] });
    });

    const createExistingItem = (): CslItem => ({
      id: "test-id",
      type: "article",
      custom: {
        uuid: "test-uuid",
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
        tags: ["existing1", "existing2"],
      },
      keyword: ["kw1", "kw2"],
    });

    it("should add to custom.tags array with $add", () => {
      const updates = { custom: { tags: { $add: "new-tag" } } };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result.custom).toEqual({ tags: ["existing1", "existing2", "new-tag"] });
    });

    it("should not add duplicate to custom.tags array", () => {
      const updates = { custom: { tags: { $add: "existing1" } } };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result.custom).toEqual({ tags: ["existing1", "existing2"] });
    });

    it("should remove from custom.tags array with $remove", () => {
      const updates = { custom: { tags: { $remove: "existing1" } } };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result.custom).toEqual({ tags: ["existing2"] });
    });

    it("should handle $remove when item not in array", () => {
      const updates = { custom: { tags: { $remove: "nonexistent" } } };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result.custom).toEqual({ tags: ["existing1", "existing2"] });
    });

    it("should add to top-level keyword array with $add", () => {
      const updates = { keyword: { $add: "kw3" } };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result.keyword).toEqual(["kw1", "kw2", "kw3"]);
    });

    it("should remove from top-level keyword array with $remove", () => {
      const updates = { keyword: { $remove: "kw1" } };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result.keyword).toEqual(["kw2"]);
    });

    it("should add several keywords, skipping those already there (#153)", () => {
      const updates = { keyword: { $add: ["kw2", "kw3", "kw4"] } };

      const result = resolveArrayOperations(updates, createExistingItem());

      expect(result.keyword).toEqual(["kw1", "kw2", "kw3", "kw4"]);
    });

    it("should remove several keywords (#153)", () => {
      const updates = { keyword: { $remove: ["kw1", "kw2"] } };

      const result = resolveArrayOperations(updates, createExistingItem());

      // No keyword left: the field is removed
      expect(result.keyword).toBeUndefined();
    });

    it("should pass through non-array operations unchanged", () => {
      const updates = { title: "New Title", abstract: "New Abstract" };
      const existing = createExistingItem();

      const result = resolveArrayOperations(updates, existing);

      expect(result).toEqual({ title: "New Title", abstract: "New Abstract" });
    });

    it("should handle empty existing array for $add", () => {
      const updates = { custom: { tags: { $add: "first-tag" } } };
      const existing: CslItem = {
        id: "test",
        type: "article",
        custom: {
          uuid: "test-uuid",
          created_at: "2024-01-01T00:00:00.000Z",
          timestamp: "2024-01-01T00:00:00.000Z",
        },
      };

      const result = resolveArrayOperations(updates, existing);

      expect(result.custom).toEqual({ tags: ["first-tag"] });
    });
  });

  describe("formatUpdateJsonOutput (--output json)", () => {
    const createItem = (id: string, title: string, uuid: string): CslItem => ({
      id,
      type: "article",
      title,
      custom: {
        uuid,
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
      },
    });

    describe("success cases", () => {
      it("should format successful update as JSON", () => {
        const item = createItem("Smith-2020", "Updated Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: true,
          item,
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output).toEqual({
          success: true,
          id: "Smith-2020",
          uuid: "uuid-123",
          title: "Updated Title",
        });
      });

      it("should include before and after when --full is set", () => {
        const beforeItem = createItem("Smith-2020", "Original Title", "uuid-123");
        const afterItem = createItem("Smith-2020", "Updated Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: true,
          item: afterItem,
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {
          full: true,
          before: beforeItem,
        });

        expect(output.success).toBe(true);
        expect(output.id).toBe("Smith-2020");
        expect(output.before).toEqual(beforeItem);
        expect(output.after).toEqual(afterItem);
      });

      it("should include idChanged and previousId when ID changed", () => {
        const item = createItem("Smith-2020-1", "Test Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: true,
          item,
          idChanged: true,
          newId: "Smith-2020-1",
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output.success).toBe(true);
        expect(output.id).toBe("Smith-2020-1");
        expect(output.idChanged).toBe(true);
        expect(output.previousId).toBe("Smith-2020");
      });

      it("should handle item without title", () => {
        const item = createItem("Smith-2020", "", "uuid-123");
        item.title = undefined;
        const result: UpdateOperationResult = {
          updated: true,
          item,
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output.success).toBe(true);
        expect(output.title).toBe("");
      });

      it("should include changes array when oldItem is available", () => {
        const oldItem = createItem("Smith-2020", "Old Title", "uuid-123");
        const newItem = { ...createItem("Smith-2020", "New Title", "uuid-123"), volume: "42" };
        const result: UpdateOperationResult = {
          updated: true,
          item: newItem,
          oldItem,
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output.success).toBe(true);
        expect(output.changes).toContain("title");
        expect(output.changes).toContain("volume");
      });

      it("should not include changes when oldItem is not available", () => {
        const item = createItem("Smith-2020", "Updated Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: true,
          item,
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output.changes).toBeUndefined();
      });

      it("should include changes with ID change", () => {
        const oldItem = createItem("Smith-2020", "Test Title", "uuid-123");
        const newItem = createItem("Jones-2020", "Test Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: true,
          item: newItem,
          oldItem,
          idChanged: true,
          newId: "Jones-2020",
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output.changes).toContain("id");
        expect(output.idChanged).toBe(true);
      });
    });

    describe("error cases", () => {
      it("should format not found as JSON error", () => {
        const result: UpdateOperationResult = {
          updated: false,
        };

        const output = formatUpdateJsonOutput(result, "NonExistent", {});

        expect(output).toEqual({
          success: false,
          id: "NonExistent",
          error: "Reference not found: NonExistent",
        });
      });

      it("should format ID collision as JSON error", () => {
        const result: UpdateOperationResult = {
          updated: false,
          errorType: "id_collision",
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output).toEqual({
          success: false,
          id: "Smith-2020",
          error: "ID collision: target ID already exists",
        });
      });

      it("should not include uuid, title, or item fields in error case", () => {
        const result: UpdateOperationResult = {
          updated: false,
        };

        const output = formatUpdateJsonOutput(result, "NonExistent", { full: true });

        expect(output.success).toBe(false);
        expect(output.uuid).toBeUndefined();
        expect(output.title).toBeUndefined();
        expect(output.before).toBeUndefined();
        expect(output.after).toBeUndefined();
      });

      it("should format no changes result as JSON", () => {
        const item = createItem("Smith-2020", "Same Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: false,
          item, // item present means reference found but no changes
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", {});

        expect(output).toEqual({
          success: true,
          unchanged: true,
          id: "Smith-2020",
          uuid: "uuid-123",
          title: "Same Title",
        });
      });

      it("should format no changes result with --full option", () => {
        const item = createItem("Smith-2020", "Same Title", "uuid-123");
        const result: UpdateOperationResult = {
          updated: false,
          item,
        };

        const output = formatUpdateJsonOutput(result, "Smith-2020", { full: true, before: item });

        expect(output).toEqual({
          success: true,
          unchanged: true,
          id: "Smith-2020",
          uuid: "uuid-123",
          title: "Same Title",
          before: item,
          after: item,
        });
      });
    });
  });

  describe("executeUpdate", () => {
    it("should resolve an id collision with a suffix", async () => {
      const library = new InMemoryLibrary([
        { id: "Smith-2020", type: "article", title: "First" },
        { id: "Jones-2020", type: "article", title: "Second" },
      ]);
      const context = { library } as unknown as ExecutionContext;

      const result = await executeUpdate(
        { identifier: "Jones-2020", updates: { id: "Smith-2020" } },
        context
      );

      expect(result).toMatchObject({ updated: true, idChanged: true, newId: "Smith-2020a" });
      expect(library.items.map((item) => item.id)).toEqual(["Smith-2020", "Smith-2020a"]);
    });

    // Another process adds a tag while this one starts
    it.each([
      ["+=", { $add: "ours" }, ["a", "theirs", "ours"]],
      ["-=", { $remove: "a" }, ["theirs"]],
    ])("should apply %s to the current tags", async (_, operation, expected) => {
      const library = new InMemoryLibrary([
        { id: "Smith-2020", type: "article", custom: { tags: ["a"] } } as CslItem,
      ]);
      const elsewhere = () =>
        library.changeExternally((draft) =>
          draft.update("Smith-2020", { custom: { tags: ["a", "theirs"] } } as Partial<CslItem>)
        );
      const find = library.find.bind(library);
      library.find = async (...args) => {
        const found = await find(...args);
        elsewhere();
        return found;
      };
      const write = library.write.bind(library);
      library.write = async (change) => {
        if (library.items[0]?.custom?.tags?.length === 1) elsewhere();
        return write(change);
      };

      const updates = { custom: { tags: operation } } as unknown as Partial<CslItem>;
      await executeUpdate({ identifier: "Smith-2020", updates }, { library } as ExecutionContext);

      expect(library.items[0]?.custom?.tags).toEqual(expected);
    });
  });

  describe("executeInteractiveUpdate", () => {
    // Note: Interactive update functionality is tested via E2E tests
    // because it requires mocking multiple interactive modules
    // See src/cli/interactive-id-selection.e2e.test.ts
    it.todo("should be tested via E2E tests");
  });
});

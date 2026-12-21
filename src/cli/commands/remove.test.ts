import { describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { formatRemoveJsonOutput } from "../../features/operations/json-output.js";
import type { RemoveResult } from "../../features/operations/remove.js";
import { formatAttachmentsWarning, formatRemoveOutput } from "./remove.js";

describe("remove command", () => {
  describe("formatRemoveOutput", () => {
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

    it("should format successful removal with item", () => {
      const result: RemoveResult = {
        removed: true,
        removedItem: createItem("Smith-2020", "Test Article"),
      };

      const output = formatRemoveOutput(result, "Smith-2020");

      expect(output).toBe("Removed: [Smith-2020] Test Article");
    });

    it("should format successful removal without title", () => {
      const item = createItem("Smith-2020", "");
      item.title = undefined;
      const result: RemoveResult = {
        removed: true,
        removedItem: item,
      };

      const output = formatRemoveOutput(result, "Smith-2020");

      expect(output).toBe("Removed: [Smith-2020] (no title)");
    });

    it("should format not found result", () => {
      const result: RemoveResult = {
        removed: false,
      };

      const output = formatRemoveOutput(result, "NonExistent");

      expect(output).toBe("Reference not found: NonExistent");
    });

    it("should list deleted and remaining attachments", () => {
      const result: RemoveResult = {
        removed: true,
        removedItem: createItem("Smith-2020", "Test Article"),
        attachments: {
          directory: "/data/attachments/Smith-2020-aaaaaaaa",
          deleted: ["fulltext.pdf", "supplement-data.csv"],
          kept: [{ filename: "my.txt", reason: "not recorded as an attachment" }],
          unverified: [{ filename: "gone.csv", reason: "not found" }],
        },
      };

      expect(formatRemoveOutput(result, "Smith-2020")).toBe(
        [
          "Removed: [Smith-2020] Test Article",
          "Deleted attachments in /data/attachments/Smith-2020-aaaaaaaa:",
          "  fulltext.pdf",
          "  supplement-data.csv",
          "Files left in /data/attachments/Smith-2020-aaaaaaaa:",
          "  my.txt (not recorded as an attachment)",
          "Recorded attachments that could not be confirmed in /data/attachments/Smith-2020-aaaaaaaa:",
          "  gone.csv (not found)",
        ].join("\n")
      );
    });

    it("should format removal without item details", () => {
      const result: RemoveResult = {
        removed: true,
      };

      const output = formatRemoveOutput(result, "test-uuid");

      expect(output).toBe("Removed reference: test-uuid");
    });
  });

  describe("formatAttachmentsWarning", () => {
    const createItem = (files: Array<{ filename: string; role: string }>): CslItem => ({
      id: "Smith-2024",
      type: "article",
      custom: {
        uuid: "test-uuid",
        created_at: "2024-01-01T00:00:00.000Z",
        timestamp: "2024-01-01T00:00:00.000Z",
        attachments: { directory: "test-uuid", files },
      },
    });

    it("should name every attached file and what --force does", () => {
      const warning = formatAttachmentsWarning(
        createItem([
          { filename: "fulltext.pdf", role: "fulltext" },
          { filename: "supplement-data.csv", role: "supplement" },
        ])
      );

      expect(warning).toContain("fulltext.pdf, supplement-data.csv");
      expect(warning).toContain("kept");
      expect(warning).toContain("--force");
    });

    it("should be undefined when no files are attached", () => {
      expect(formatAttachmentsWarning(createItem([]))).toBeUndefined();
      expect(formatAttachmentsWarning({ id: "a", type: "book" })).toBeUndefined();
    });
  });

  describe("formatRemoveJsonOutput (--output json)", () => {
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
      it("should format successful removal as JSON", () => {
        const item = createItem("Smith-2020", "Test Article", "uuid-123");
        const result: RemoveResult = {
          removed: true,
          removedItem: item,
        };

        const output = formatRemoveJsonOutput(result, "Smith-2020", {});

        expect(output).toEqual({
          success: true,
          id: "Smith-2020",
          uuid: "uuid-123",
          title: "Test Article",
        });
      });

      it("should include full item when --full is set", () => {
        const item = createItem("Smith-2020", "Test Article", "uuid-123");
        const result: RemoveResult = {
          removed: true,
          removedItem: item,
        };

        const output = formatRemoveJsonOutput(result, "Smith-2020", { full: true });

        expect(output.success).toBe(true);
        expect(output.id).toBe("Smith-2020");
        expect(output.uuid).toBe("uuid-123");
        expect(output.title).toBe("Test Article");
        expect(output.item).toEqual(item);
      });

      it("should include what became of the attachments", () => {
        const attachments = {
          directory: "/data/attachments/x",
          deleted: ["fulltext.pdf"],
          kept: [{ filename: "my.txt", reason: "not recorded as an attachment" }],
          unverified: [{ filename: "gone.csv", reason: "not found" }],
        };
        const result: RemoveResult = {
          removed: true,
          removedItem: createItem("Smith-2020", "Test Article", "uuid-123"),
          attachments,
        };

        expect(formatRemoveJsonOutput(result, "Smith-2020", {}).attachments).toEqual(attachments);
      });

      it("should handle item without title", () => {
        const item = createItem("Smith-2020", "", "uuid-123");
        item.title = undefined;
        const result: RemoveResult = {
          removed: true,
          removedItem: item,
        };

        const output = formatRemoveJsonOutput(result, "Smith-2020", {});

        expect(output.success).toBe(true);
        expect(output.title).toBe("");
      });
    });

    describe("error cases", () => {
      it("should format not found as JSON error", () => {
        const result: RemoveResult = {
          removed: false,
        };

        const output = formatRemoveJsonOutput(result, "NonExistent", {});

        expect(output).toEqual({
          success: false,
          id: "NonExistent",
          error: "Reference not found: NonExistent",
        });
      });

      it("should not include uuid or title in error case", () => {
        const result: RemoveResult = {
          removed: false,
        };

        const output = formatRemoveJsonOutput(result, "NonExistent", { full: true });

        expect(output.success).toBe(false);
        expect(output.uuid).toBeUndefined();
        expect(output.title).toBeUndefined();
        expect(output.item).toBeUndefined();
      });
    });
  });

  describe("executeInteractiveRemove", () => {
    // Note: Interactive remove functionality is tested via E2E tests
    // because it requires mocking multiple interactive modules
    // See src/cli/interactive-id-selection.e2e.test.ts
    it.todo("should be tested via E2E tests");
  });
});

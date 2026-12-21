import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { ReferenceCollection } from "../../core/reference-collection.js";
import { deprecateReference } from "./deprecate.js";

function item(id: string, uuid: string, custom: Record<string, unknown> = {}): CslItem {
  return {
    id,
    type: "article-journal",
    title: id,
    custom: {
      uuid,
      created_at: "2026-01-01T00:00:00.000Z",
      timestamp: "2026-01-01T00:00:00.000Z",
      ...custom,
    },
  };
}

function mark(uuid: string, reason = "duplicate"): Record<string, unknown> {
  return {
    superseded_by: uuid,
    superseded_reason: reason,
    superseded_at: "2026-08-07T00:00:00.000Z",
  };
}

describe("deprecateReference", () => {
  let library: InMemoryLibrary;

  function useLibrary(items: CslItem[]): void {
    library = new InMemoryLibrary(items);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("setting a mark", () => {
    beforeEach(() => {
      useLibrary([item("A", uuidOf("a")), item("B", uuidOf("b"))]);
    });

    it("points the reference at its successor's uuid", async () => {
      const result = await deprecateReference(library, {
        identifier: "A",
        target: "B",
        reason: "duplicate",
      });

      expect(result.applied).toBe(true);
      expect(result.item?.custom?.superseded_by).toBe(uuidOf("b"));
      expect(result.item?.custom?.superseded_reason).toBe("duplicate");
      expect(result.target?.id).toBe("B");
      expect(library.saves).toBe(1);
    });

    it("stamps superseded_at with an ISO timestamp", async () => {
      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.item?.custom?.superseded_at).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      );
    });

    it("defaults the reason to other", async () => {
      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.item?.custom?.superseded_reason).toBe("other");
    });

    it("resolves both identifiers as uuids when idType is uuid", async () => {
      const result = await deprecateReference(library, {
        identifier: uuidOf("a"),
        target: uuidOf("b"),
        idType: "uuid",
      });

      expect(result.applied).toBe(true);
      expect(result.item?.id).toBe("A");
      expect(result.target?.id).toBe("B");
    });

    it("overwrites an existing mark", async () => {
      useLibrary([
        item("A", uuidOf("a"), mark(uuidOf("b"))),
        item("B", uuidOf("b")),
        item("C", uuidOf("c")),
      ]);

      const result = await deprecateReference(library, {
        identifier: "A",
        target: "C",
        reason: "published_version",
      });

      expect(result.item?.custom?.superseded_by).toBe(uuidOf("c"));
      expect(result.item?.custom?.superseded_reason).toBe("published_version");
    });

    it("preserves unrelated custom fields", async () => {
      useLibrary([item("A", uuidOf("a"), { tags: ["keep"] }), item("B", uuidOf("b"))]);

      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.item?.custom?.tags).toEqual(["keep"]);
      expect(result.item?.custom?.uuid).toBe(uuidOf("a"));
    });
  });

  describe("validation", () => {
    beforeEach(() => {
      useLibrary([item("A", uuidOf("a")), item("B", uuidOf("b"))]);
    });

    it("rejects an unknown reference", async () => {
      const result = await deprecateReference(library, { identifier: "missing", target: "B" });

      expect(result).toEqual({ applied: false, errorType: "not_found" });
      expect(library.saves).toBe(0);
    });

    it("rejects an unknown successor", async () => {
      const result = await deprecateReference(library, { identifier: "A", target: "missing" });

      expect(result.applied).toBe(false);
      expect(result.errorType).toBe("target_not_found");
      expect(library.saves).toBe(0);
    });

    it("rejects a self-reference", async () => {
      const result = await deprecateReference(library, { identifier: "A", target: "A" });

      expect(result.applied).toBe(false);
      expect(result.errorType).toBe("self_reference");
      expect(library.saves).toBe(0);
    });

    // Reading a library gives every reference a uuid, so this cannot happen with a real one
    it("rejects a successor with no uuid", async () => {
      vi.spyOn(ReferenceCollection.prototype, "find").mockImplementation((target) =>
        target === "A" ? item("A", uuidOf("a")) : { id: "B", type: "article-journal" }
      );

      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.applied).toBe(false);
      expect(result.errorType).toBe("target_has_no_uuid");
    });

    // B is already superseded by A, so pointing A at B would make the pair unciteable.
    it("rejects a two-record cycle", async () => {
      useLibrary([item("A", uuidOf("a")), item("B", uuidOf("b"), mark(uuidOf("a")))]);

      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.applied).toBe(false);
      expect(result.errorType).toBe("cycle");
      expect(library.saves).toBe(0);
    });

    it("rejects a longer cycle", async () => {
      useLibrary([
        item("A", uuidOf("a")),
        item("B", uuidOf("b"), mark(uuidOf("c"))),
        item("C", uuidOf("c"), mark(uuidOf("a"))),
      ]);

      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.applied).toBe(false);
      expect(result.errorType).toBe("cycle");
    });

    it("allows pointing at a record that is itself superseded by an unrelated one", async () => {
      useLibrary([
        item("A", uuidOf("a")),
        item("B", uuidOf("b"), mark(uuidOf("c"))),
        item("C", uuidOf("c")),
      ]);

      const result = await deprecateReference(library, { identifier: "A", target: "B" });

      expect(result.applied).toBe(true);
      expect(result.item?.custom?.superseded_by).toBe(uuidOf("b"));
    });
  });

  it("keeps what another process has changed in the same reference", async () => {
    useLibrary([item("A", uuidOf("a"), { tags: ["old"] }), item("B", uuidOf("b"))]);
    library.changeExternally((draft) =>
      draft.update("A", { note: "from elsewhere", custom: { tags: ["new"] } } as Partial<CslItem>)
    );

    const result = await deprecateReference(library, { identifier: "A", target: "B" });

    expect(result.item).toMatchObject({ note: "from elsewhere", custom: { tags: ["new"] } });
  });

  // The other process has marked B as superseded by A, so this mark would close a circle
  it("detects a cycle with a mark that another process has just set", async () => {
    useLibrary([item("A", uuidOf("a")), item("B", uuidOf("b"))]);
    const write = library.write.bind(library);
    vi.spyOn(library, "write").mockImplementation((change) => {
      library.changeExternally((draft) =>
        draft.update("B", { custom: mark(uuidOf("a")) } as Partial<CslItem>)
      );
      return write(change);
    });

    const result = await deprecateReference(library, { identifier: "A", target: "B" });

    expect(result.errorType).toBe("cycle");
    expect(library.saves).toBe(0);
  });

  describe("clearing a mark", () => {
    it("removes all three fields", async () => {
      useLibrary([item("A", uuidOf("a"), mark(uuidOf("b"))), item("B", uuidOf("b"))]);

      const result = await deprecateReference(library, { identifier: "A", unset: true });

      expect(result.applied).toBe(true);
      expect(result.item?.custom?.superseded_by).toBeUndefined();
      expect(result.item?.custom?.superseded_reason).toBeUndefined();
      expect(result.item?.custom?.superseded_at).toBeUndefined();
      expect(library.saves).toBe(1);
    });

    it("preserves unrelated custom fields", async () => {
      useLibrary([
        item("A", uuidOf("a"), { ...mark(uuidOf("b")), tags: ["keep"] }),
        item("B", uuidOf("b")),
      ]);

      const result = await deprecateReference(library, { identifier: "A", unset: true });

      expect(result.item?.custom?.tags).toEqual(["keep"]);
      expect(result.item?.custom?.uuid).toBe(uuidOf("a"));
    });

    it("is a no-op on an unmarked reference", async () => {
      useLibrary([item("A", uuidOf("a"))]);

      const result = await deprecateReference(library, { identifier: "A", unset: true });

      expect(result.applied).toBe(false);
      expect(result.noop).toBe(true);
      expect(library.saves).toBe(0);
    });

    it("rejects an unknown reference", async () => {
      useLibrary([item("A", uuidOf("a"))]);

      const result = await deprecateReference(library, { identifier: "missing", unset: true });

      expect(result.errorType).toBe("not_found");
    });
  });
});

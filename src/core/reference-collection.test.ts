import { describe, expect, it } from "vitest";
import type { CslItem } from "./csl-json/types";
import { ReferenceCollection } from "./reference-collection";

const UUIDS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;

const item = (id: string, uuid: string, fields: Partial<CslItem> = {}): CslItem => ({
  id,
  type: "book",
  title: id,
  ...fields,
  custom: { uuid, created_at: "2024-01-01T00:00:00Z", timestamp: "2024-01-01T00:00:00Z" },
});

const ids = (collection: ReferenceCollection) => collection.getAll().map(({ id }) => id);

// Changes themselves are tested through Library, see library.test.ts
describe("ReferenceCollection", () => {
  describe("copy", () => {
    it("should not affect the original, also not its indices", () => {
      const original = new ReferenceCollection([
        item("a", UUIDS[0], { DOI: "10.1/a" }),
        item("b", UUIDS[1]),
      ]);
      const copy = original.copy();
      copy.update("a", { title: "changed", DOI: "10.1/changed" });
      copy.remove("b");
      copy.add({ id: "c", type: "book" });

      expect(ids(copy)).toEqual(["a", "c"]);
      expect(ids(original)).toEqual(["a", "b"]);
      expect(original.find("a")?.title).toBe("a");
      expect(original.find("10.1/a", { idType: "doi" })?.id).toBe("a");
      expect(original.find("10.1/changed", { idType: "doi" })).toBeUndefined();
      expect(original.find("b")?.id).toBe("b");
      expect(original.find("c")).toBeUndefined();
    });
  });

  describe("add", () => {
    it("should give a new uuid to a reference whose uuid another one has", () => {
      const collection = new ReferenceCollection([item("a", UUIDS[0])]);

      const added = collection.add(item("b", UUIDS[0]));

      expect(added.custom?.uuid).not.toBe(UUIDS[0]);
      expect(collection.find(UUIDS[0], { idType: "uuid" })?.id).toBe("a");
      expect(collection.find(added.custom?.uuid ?? "", { idType: "uuid" })?.id).toBe("b");
      expect(collection.getRepeatedUuids().size).toBe(0);
    });

    it("should keep a uuid that nobody has", () => {
      const collection = new ReferenceCollection([item("a", UUIDS[0])]);
      expect(collection.add(item("b", UUIDS[1])).custom?.uuid).toBe(UUIDS[1]);
    });

    // Otherwise the copy would share the folder of the original, and detaching its files with
    // --remove-files would delete the files of the original
    it("should drop the attachments of a reference that gets a new uuid", () => {
      const attachments = {
        directory: "a-11111111",
        files: [{ filename: "a.pdf", role: "fulltext" }],
      };
      const withFiles = (id: string, uuid?: string) => {
        const base = item(id, uuid ?? "");
        const custom = { ...base.custom, attachments };
        if (!uuid) custom.uuid = undefined as unknown as string;
        return { ...base, custom } as CslItem;
      };
      const collection = new ReferenceCollection([withFiles("a", UUIDS[0])]);

      expect(collection.add(withFiles("b", UUIDS[0])).custom?.attachments).toBeUndefined();
      expect(collection.add(withFiles("c")).custom?.attachments).toBeUndefined();
      expect(collection.add(withFiles("d", UUIDS[1])).custom?.attachments).toEqual(attachments);
      expect(collection.find("a")?.custom?.attachments).toEqual(attachments);
    });
  });

  // #157: checked before anything is changed; the library file itself is read without these checks
  describe("checks of new values", () => {
    it.each<[string, Partial<CslItem>, string]>([
      ["an unknown type", { type: "nonsense" }, '[x] type: "nonsense" is not a CSL type'],
      [
        "an impossible date",
        { issued: { "date-parts": [[2021, 13, 45]] } },
        "[x] issued: month 13 is not between 1 and 12",
      ],
    ])("should refuse to add %s", (_name, fields, message) => {
      const collection = new ReferenceCollection([]);
      expect(() => collection.add({ id: "x", type: "book", ...fields })).toThrow(message);
      expect(collection.isChanged()).toBe(false);
    });

    it("should still give an empty id a new one on add", () => {
      const collection = new ReferenceCollection([]);
      expect(collection.add({ id: "", type: "book", title: "T" }).id).not.toBe("");
    });

    it.each<[string, Partial<CslItem>, string]>([
      ["an unknown type", { type: "nonsense" }, '[a] type: "nonsense" is not a CSL type'],
      ["an empty id", { id: "" }, "[a] id: must not be empty"],
      ["a blank id", { id: " " }, "[a] id: must not be empty"],
      [
        "an impossible date",
        { accessed: { "date-parts": [[2021, 2, 30]] } },
        "[a] accessed: day 30 is not in 2021-02",
      ],
    ])("should refuse to update to %s", (_name, updates, message) => {
      const collection = new ReferenceCollection([item("a", UUIDS[0])]);
      expect(() => collection.update("a", updates)).toThrow(message);
      expect(collection.isChanged()).toBe(false);
      expect(collection.find("a")?.type).toBe("book");
    });

    // Like keyword: no tag left means no field
    it("should remove an emptied tag list", () => {
      const collection = new ReferenceCollection([
        {
          ...item("a", UUIDS[0]),
          custom: { ...item("a", UUIDS[0]).custom, tags: ["t"] },
        } as CslItem,
      ]);

      collection.update("a", { custom: { tags: [] } } as Partial<CslItem>);

      expect(collection.find("a")?.custom).not.toHaveProperty("tags");
    });

    it("should not check again what an update leaves as it is", () => {
      const stored = item("a", UUIDS[0], {
        type: "journal-article",
        issued: { "date-parts": [[2021, 13]] },
      });
      const collection = new ReferenceCollection([stored]);

      const result = collection.update("a", {
        title: "new",
        type: "journal-article",
        issued: { "date-parts": [[2021, 13]] },
      });

      expect(result.updated).toBe(true);
      expect(collection.find("a")?.type).toBe("journal-article");
    });
  });

  describe("isChanged", () => {
    const create = () => new ReferenceCollection([item("a", UUIDS[0])]);

    it("should be false for a new collection and for a copy of a changed one", () => {
      const collection = create();
      expect(collection.isChanged()).toBe(false);
      collection.remove("a");
      expect(collection.isChanged()).toBe(true);
      expect(collection.copy().isChanged()).toBe(false);
    });

    it("should stay false without an actual change", () => {
      const collection = create();
      collection.update("a", { title: "a" });
      collection.update("missing", { title: "x" });
      collection.remove("missing");
      expect(() => collection.add({ id: "x" } as CslItem)).toThrow();
      expect(collection.isChanged()).toBe(false);
    });

    it.each<[string, (collection: ReferenceCollection) => void]>([
      ["add", (c) => c.add({ id: "b", type: "book" })],
      ["update", (c) => c.update("a", { title: "x" })],
      ["remove", (c) => c.remove("a")],
    ])("should be true after %s", (_name, change) => {
      const collection = create();
      change(collection);
      expect(collection.isChanged()).toBe(true);
    });
  });

  describe("with an item that was read earlier", () => {
    it("should find it by uuid after its id has changed and was given to another one", () => {
      const read = item("a", UUIDS[0]);
      const current = new ReferenceCollection([item("a", UUIDS[1]), item("renamed", UUIDS[0])]);
      expect(current.find(read)?.id).toBe("renamed");
      current.update(read, { title: "changed" });
      expect(current.getAll().map(({ title }) => title)).toEqual(["a", "changed"]);
      expect(current.remove(read).removed).toBe(true);
      expect(ids(current)).toEqual(["a"]);
    });

    it("should not take another one with the same id for it", () => {
      const current = new ReferenceCollection([item("a", UUIDS[1])]);
      const read = item("a", UUIDS[0]);
      expect(current.find(read)).toBeUndefined();
      expect(current.update(read, { title: "x" })).toEqual({ updated: false });
      expect(current.remove(read)).toEqual({ removed: false });
      expect(current.isChanged()).toBe(false);
    });

    it.each([
      ["with the same id", "a"],
      ["with another id", "b"],
      ["that is not there any more", "gone"],
    ])("should refuse one %s if its uuid occurs twice", (_, id) => {
      const current = new ReferenceCollection([
        item("a", UUIDS[0]),
        item("a", UUIDS[1]),
        item("b", UUIDS[0]),
      ]);
      const read = item(id, UUIDS[0]);
      expect(current.find(read)).toBeUndefined();
      expect(current.findAgain(read)).toEqual({
        problem: "ambiguous",
        ambiguity: { key: "uuid", value: UUIDS[0], ids: ["a", "b"] },
      });
      const copy = current.copy();
      expect(copy.update(read, { title: "changed" })).toEqual({
        updated: false,
        errorType: "ambiguous",
      });
      expect(copy.remove(read)).toEqual({ removed: false });
      expect(copy.isChanged()).toBe(false);
    });

    it("should refuse a uuid that occurred twice in an earlier read", () => {
      const current = new ReferenceCollection(
        [item("a", UUIDS[0])],
        new Map(),
        new Set([UUIDS[0]])
      );
      expect(current.findAgain(item("a", UUIDS[0]))).toEqual({
        problem: "ambiguous",
        ambiguity: { key: "uuid", value: UUIDS[0], ids: ["a"] },
      });
      expect(current.copy().find(item("a", UUIDS[0]))).toBeUndefined();
    });

    it("should tell the uuids that occurred twice, also earlier", () => {
      const current = new ReferenceCollection(
        [item("a", UUIDS[0]), item("b", UUIDS[0])],
        new Map(),
        new Set([UUIDS[1]])
      );
      expect([...current.getRepeatedUuids()].sort()).toEqual([UUIDS[0], UUIDS[1]]);
    });

    it("should tell that it was removed", () => {
      const current = new ReferenceCollection([item("a", UUIDS[1])]);
      expect(current.findAgain(item("a", UUIDS[0]))).toEqual({ problem: "removed" });
      expect(current.findAgain(item("a", UUIDS[1]))).toEqual({ item: current.find("a") });
    });
  });

  // Every time such a file is read, other uuids are made up
  describe("with a uuid that was made up because the file has none", () => {
    const generated = new Map([[UUIDS[0], "a"]]);
    const read = item("a", UUIDS[0]);

    it("should find the reference by its id", () => {
      const current = new ReferenceCollection([item("a", UUIDS[1])], generated);
      expect(current.find(read)?.custom?.uuid).toBe(UUIDS[1]);
      expect(current.find(UUIDS[0], { idType: "uuid" })?.custom?.uuid).toBe(UUIDS[1]);
      expect(current.copy().find(read)?.custom?.uuid).toBe(UUIDS[1]);
    });

    it("should prefer the uuid if it is known", () => {
      const current = new ReferenceCollection(
        [item("renamed", UUIDS[0]), item("a", UUIDS[1])],
        generated
      );
      expect(current.find(read)?.id).toBe("renamed");
    });

    it("should not guess if the id occurs twice", () => {
      const current = new ReferenceCollection(
        [item("a", UUIDS[1]), item("a", UUIDS[2])],
        generated
      );
      expect(current.find(read)).toBeUndefined();
      expect(current.findAgain(read)).toEqual({
        problem: "ambiguous",
        ambiguity: { key: "id", value: "a", ids: ["a", "a"] },
      });
    });

    it("should find it again if the other one with its id is gone", () => {
      const current = new ReferenceCollection(
        [item("a", UUIDS[1]), item("a", UUIDS[2])],
        generated
      ).copy();
      current.remove(item("a", UUIDS[2]));
      expect(current.find(read)?.custom?.uuid).toBe(UUIDS[1]);
    });
  });
});

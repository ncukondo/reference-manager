import { describe, expect, it } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { toSavedCheck } from "../check/saved-check.js";
import type { CheckFinding, CheckResult } from "../check/types.js";
import { serviceFailed } from "../check/unverified.js";
import { IdTakenTwiceError } from "./match.js";
import { applyMerge, hasDrops, mergeLibraries, openConflicts } from "./merge-libraries.js";
import type { LibraryVersion, MergeOptions } from "./types.js";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";
const T2 = "2026-03-01T00:00:00.000Z";

type Values = Record<string, unknown> & { custom?: Record<string, unknown> };

/** A reference named by its uuid; an `undefined` value removes the field */
function reference(name: string, values: Values = {}): CslItem {
  const { custom, ...fields } = values;
  const item = {
    id: name,
    type: "book",
    title: `Title ${name}`,
    ...fields,
    custom: { uuid: uuidOf(name), created_at: T0, timestamp: T0, ...custom },
  };
  return JSON.parse(JSON.stringify(item));
}

const version = (...items: CslItem[]): LibraryVersion => ({ items });

function merge(
  base: CslItem[] | undefined,
  library: CslItem[],
  copy: CslItem[],
  options?: MergeOptions
) {
  return mergeLibraries(
    { base: base && version(...base), library: version(...library), copy: version(...copy) },
    options
  );
}

const file = (filename: string, values = {}) => ({ filename, role: "supplement", ...values });
const attachments = (...files: unknown[]) => ({
  custom: { attachments: { directory: "a-dir", files } },
});

/** Merge the versions of one reference, and return it with the conflicts */
function mergeOne(base: Values | undefined, library: Values, copy: Values, options?: MergeOptions) {
  const unchanged = JSON.stringify(reference("a", base));
  /** Changed later than the base, unless the test gives a time */
  const change = (values: Values) => {
    const item = reference("a", values);
    if (JSON.stringify(item) === unchanged || values.custom?.timestamp) return item;
    return reference("a", { ...values, custom: { ...values.custom, timestamp: T1 } });
  };
  const result = merge(base && [reference("a", base)], [change(library)], [change(copy)], options);
  expect(result.items).toHaveLength(1);
  return { ...result, item: result.items[0] as CslItem };
}

describe("a field of a reference that both sides have", () => {
  it.each([
    ["changed in the copy", { title: "x" }, { title: "x" }, { title: "y" }, "y"],
    ["changed in the library", { title: "x" }, { title: "y" }, { title: "x" }, "y"],
    [
      "changed on both sides to the same value",
      { title: "x" },
      { title: "y" },
      { title: "y" },
      "y",
    ],
    ["added in the copy", { title: undefined }, { title: undefined }, { title: "y" }, "y"],
    ["removed in the copy", { title: "x" }, { title: "x" }, { title: undefined }, undefined],
    ["removed in the library", { title: "x" }, { title: undefined }, { title: "x" }, undefined],
  ])("%s takes the changed value", (_, base, library, copy, expected) => {
    const { item, conflicts } = mergeOne(base, library, copy);
    expect(item.title).toBe(expected);
    expect(conflicts).toEqual([]);
  });

  it.each([
    ["to different values", { title: "x" }, { title: "y" }, { title: "z" }],
    ["removed here, changed there", { title: "x" }, { title: undefined }, { title: "z" }],
    ["changed here, removed there", { title: "x" }, { title: "y" }, { title: undefined }],
    ["added on both", { title: undefined }, { title: "y" }, { title: "z" }],
  ])("is a conflict when changed on both sides: %s", (_, base, library, copy) => {
    const { item, conflicts } = mergeOne(base, library, copy);
    expect(conflicts).toEqual([
      expect.objectContaining({
        uuid: uuidOf("a"),
        id: "a",
        field: "title",
        base: base.title,
        library: library.title,
        copy: copy.title,
      }),
    ]);
    // Until somebody decides
    expect(item.title).toBe(library.title);
  });

  it("takes changes of different fields from both sides", () => {
    const { item, conflicts, updated } = mergeOne(
      { title: "x", volume: "1" },
      { title: "new", volume: "1" },
      { title: "x", volume: "2", note: "n" }
    );
    expect(item).toMatchObject({ title: "new", volume: "2", note: "n" });
    expect(conflicts).toEqual([]);
    expect(updated.map(({ fields }) => fields)).toEqual([["volume", "note"]]);
  });

  it("counts each key of custom as a field, also unknown ones", () => {
    const { item, conflicts } = mergeOne(
      { custom: { rating: 1, arxiv_id: "1", other: null } },
      { custom: { rating: 2, arxiv_id: "1", other: null } },
      { custom: { rating: 1, arxiv_id: "2", other: null } }
    );
    expect(item.custom).toMatchObject({ rating: 2, arxiv_id: "2", other: null });
    expect(conflicts).toEqual([]);
  });

  it("compares structured values as a whole", () => {
    const author = (family: string) => ({ author: [{ family, given: "A" }] });
    const { item } = mergeOne(author("x"), author("x"), author("y"));
    expect(item.author).toEqual([{ family: "y", given: "A" }]);
    expect(mergeOne(author("x"), author("y"), author("z")).conflicts[0]?.field).toBe("author");
  });

  it("changes the id like any other field", () => {
    const { item, conflicts } = mergeOne({}, {}, { id: "renamed" });
    expect(item.id).toBe("renamed");
    expect(conflicts).toEqual([]);
  });
});

describe("decisions about conflicts", () => {
  const versions = [
    { title: "x", custom: { timestamp: T0 } },
    { title: "y", custom: { timestamp: T1 } },
    { title: "z", custom: { timestamp: T2 } },
  ] as const;

  it.each([
    ["library", "y"],
    ["copy", "z"],
  ] as const)("takes the value of the %s", (side, expected) => {
    const result = mergeOne(...versions, { decide: () => side });
    expect(result.item.title).toBe(expected);
    expect(result.conflicts).toEqual([
      expect.objectContaining({ resolution: side, later: "copy" }),
    ]);
    expect(openConflicts(result)).toEqual([]);
  });

  it("asks only about conflicts, and leaves those without an answer open", () => {
    const asked: string[] = [];
    const result = mergeOne(
      { title: "x", volume: "1" },
      { title: "y", volume: "2" },
      { title: "z", volume: "1" },
      {
        decide: ({ field }) => {
          asked.push(field);
          return undefined;
        },
      }
    );
    expect(asked).toEqual(["title"]);
    expect(openConflicts(result)).toHaveLength(1);
  });

  it("can remove a field that the side decided for has removed", () => {
    const { item } = mergeOne(
      { title: "x" },
      { title: "y" },
      { title: undefined },
      {
        decide: () => "copy",
      }
    );
    expect("title" in item).toBe(false);
  });

  describe("to leave the reference as it is in the library", () => {
    const check = (checked_at: string, message: string) => ({
      checked_at,
      status: "retracted",
      findings: [{ type: "retracted", message }],
    });
    const base = [reference("a", { title: "x", note: "n" }), reference("b", { title: "x" })];
    const library = [
      reference("a", {
        title: "y",
        note: "ours",
        volume: "1",
        custom: { timestamp: T1, tags: ["ours"], check: check(T1, "ours") },
      }),
      reference("b", { title: "y", custom: { timestamp: T1 } }),
    ];
    const copy = [
      reference("a", {
        title: "z",
        note: "theirs",
        DOI: "10.1/x",
        custom: { timestamp: T2, tags: ["theirs"], check: check(T2, "theirs") },
      }),
      reference("b", { title: "z", custom: { timestamp: T2 } }),
    ];
    const asked: string[] = [];
    /** The decision for `a` comes with its second conflict, after another one for the first */
    const decide: MergeOptions["decide"] = ({ id, field }) => {
      asked.push(`${id} ${field}`);
      return id === "a" && field === "note" ? "leave" : "copy";
    };

    it("takes nothing of the copy for it, and settles its other conflicts", () => {
      const result = merge(base, library, copy, { decide });
      expect(result.items[0]).toBe(library[0]);
      expect(result.items[1]?.title).toBe("z");
      expect(result.updated.map(({ id }) => id)).toEqual(["b"]);
      expect(result.leftReferences).toEqual([{ uuid: uuidOf("a"), id: "a" }]);
      expect(result.conflicts.map(({ id, field, resolution }) => [id, field, resolution])).toEqual([
        ["a", "title", "library"],
        ["a", "note", "library"],
        ["b", "title", "copy"],
      ]);
    });

    it("does not ask about its conflicts after that", () => {
      asked.length = 0;
      merge(base, library, copy, {
        decide: (conflict) => {
          decide(conflict);
          return "leave";
        },
      });
      expect(asked).toEqual(["a title", "b title"]);
    });

    it("lists all that the copy has otherwise as dropped", () => {
      const result = merge(base, library, copy, { decide });
      const ofA = result.droppedValues.filter(({ id }) => id === "a");
      expect(ofA.map(({ field, droppedFrom, dropped }) => [field, droppedFrom, dropped])).toEqual(
        expect.arrayContaining([
          ["title", "copy", "z"],
          ["note", "copy", "theirs"],
          ["DOI", "copy", "10.1/x"],
          ["custom.tags", "copy", "theirs"],
        ])
      );
      expect(ofA).toHaveLength(4);
      expect(result.checks).toMatchObject([
        { id: "a", takenFrom: "library", droppedFindings: [{ message: "theirs" }] },
      ]);
      expect(hasDrops(result)).toBe(true);
    });

    it("tells nothing of lists that would have been joined", () => {
      const own = { ...attachments(file("f", { label: "ours" })), title: "y" };
      const other = { ...attachments(file("f", { label: "theirs" })), title: "z" };
      const start = { ...attachments(file("f")), title: "x" };
      expect(mergeOne(start, own, other).attachmentDifferences).toHaveLength(1);
      const result = mergeOne(start, own, other, { decide: () => "leave" });
      expect(result.attachmentDifferences).toEqual([]);
      expect(result.droppedValues.map(({ field, name }) => [field, name])).toEqual([
        ["title", undefined],
        ["custom.attachments", "f"],
      ]);
    });
  });
});

describe("tags", () => {
  const tags = (...list: string[]) => ({ custom: { tags: list } });

  it.each([
    ["additions of both", ["a"], ["a", "b"], ["a", "c"], ["a", "b", "c"]],
    ["the same addition", ["a"], ["a", "b", "x"], ["a", "b", "y"], ["a", "b", "x", "y"]],
    ["removals of both", ["a", "b", "c"], ["a", "c"], ["a", "b"], ["a"]],
    ["an addition and a removal", ["a"], ["a", "b"], [], ["b"]],
  ])("apply %s", (_, base, library, copy, expected) => {
    const { item, conflicts } = mergeOne(tags(...base), tags(...library), tags(...copy));
    expect(item.custom?.tags).toEqual(expected);
    expect(conflicts).toEqual([]);
  });

  it("lose the field with the last tag", () => {
    const { item } = mergeOne(tags("a", "b"), tags("a"), tags("b"));
    expect(item.custom && "tags" in item.custom).toBe(false);
  });

  it("are joined where one side has none", () => {
    expect(mergeOne(tags("a"), {}, tags("a", "b")).item.custom?.tags).toEqual(["b"]);
  });
});

describe("lists in another order", () => {
  const tags = (...values: string[]) => ({ custom: { tags: values } });

  it("count as the same: the library's order stays", () => {
    const { item, droppedValues, filledValues, updated } = mergeOne(
      tags("a", "b"),
      tags("a", "b"),
      tags("b", "a")
    );
    expect(item.custom?.tags).toEqual(["a", "b"]);
    expect([droppedValues, filledValues]).toEqual([[], []]);
    expect(updated.map(({ fields }) => fields)).toEqual([["custom.timestamp"]]);
  });

  it("keep the library's order if the copy adds something", () => {
    const { item } = mergeOne(tags("a", "b"), tags("b", "a"), tags("a", "c", "b"));
    expect(item.custom?.tags).toEqual(["b", "a", "c"]);
  });

  it("are the same for files, but not if an entry differs", () => {
    const [f, g] = [file("f"), file("g")];
    const same = mergeOne(attachments(f, g), attachments(f, g), attachments(g, f));
    expect(same.item.custom?.attachments?.files).toEqual([f, g]);
    const labelled = mergeOne(
      attachments(f, g),
      attachments(f, g),
      attachments(g, file("f", { label: "x" }))
    );
    expect(labelled.droppedValues).toMatchObject([{ name: "f", droppedFrom: "library" }]);
  });
});

describe("records of ref check", () => {
  const record = (checked_at: string, ...findings: unknown[]) => ({
    custom: { check: { checked_at, status: "x", findings } },
  });
  const retracted = (message: string, retraction_doi?: string) => ({
    type: "retracted",
    message,
    ...(retraction_doi && { details: { retraction_doi } }),
  });

  it.each([
    ["copy", record(T1), record(T2)],
    ["library", record(T2), record(T1)],
    ["library", record(T1), record(T1, retracted("x"))],
    ["copy", {}, record(T1)],
    ["library", record(T1), {}],
    ["copy", record("no time"), record(T1)],
  ] as const)("take that of the %s, and are no conflict", (side, library, copy) => {
    for (const base of [undefined, {}, library, copy]) {
      const result = mergeOne(base, library, copy);
      expect(result.conflicts).toEqual([]);
      expect(result.checks).toMatchObject([{ takenFrom: side }]);
      const taken = (side === "copy" ? copy : library) as Values;
      expect(result.item.custom?.check).toEqual(taken.custom?.check);
    }
  });

  it("name a finding that the later one lacks", () => {
    const old = [
      retracted("one", "10.1/a"),
      retracted("two", "10.1/B"),
      { type: "concern", message: "c" },
    ];
    const result = mergeOne(undefined, record(T1, ...old), record(T2, retracted("2", "10.1/b")));
    expect(result.checks[0]?.droppedFindings).toEqual([old[0], old[2]]);
    expect(hasDrops(result)).toBe(true);
    // PubMed gives no DOI
    const same = mergeOne(undefined, record(T1, old[0]), record(T2, retracted("PubMed")));
    expect(hasDrops(same)).toBe(false);
  });

  describe("as ref check saves them", () => {
    type Result = Partial<CheckResult>;
    /** A reference with the record of a check of these identifiers */
    const checkedWith = (
      { DOI = "10.1/x", PMID, ...fields }: { DOI?: string; PMID?: string; title?: string },
      checkedAt: string,
      result: Result = {}
    ) => {
      const ids = { ...(DOI && { DOI }), ...(PMID && { PMID }) };
      const saved = toSavedCheck(
        {
          id: "a",
          uuid: "u",
          status: result.findings ? "warning" : result.unverified ? "unverified" : "ok",
          findings: [],
          checkedAt,
          checkedSources: ["crossref"],
          ...result,
        },
        ids
      );
      return { ...ids, ...fields, custom: { check: saved } } as Values;
    };
    const at = (time: string, result?: Result) => checkedWith({}, time, result);
    const dropsOf = (earlier: Values, later: Values, base: Values = earlier) => {
      const [asLibrary, asCopy] = [mergeOne(base, earlier, later), mergeOne(base, later, earlier)];
      const find = ({ checks }: typeof asLibrary) =>
        checks.flatMap(({ droppedFindings, droppedNotices }) =>
          [...droppedFindings, ...droppedNotices].map(({ type }) => type)
        );
      expect(find(asCopy)).toEqual(find(asLibrary));
      expect(hasDrops(asLibrary) || hasDrops(asCopy)).toBe(find(asLibrary).length > 0);
      expect(asLibrary.conflicts).toEqual([]);
      return find(asLibrary);
    };
    const finding = (type: string, details?: CheckFinding["details"]) =>
      ({
        type,
        message: `${type}!`,
        ...(details && { details }),
        sources: { crossref: "10.1/x" },
      }) as CheckFinding;
    const failed = serviceFailed("crossref", ["metadata", "updates"], "timeout");

    it.each([
      "retracted",
      "withdrawn",
      "removed",
      "partially_retracted",
      "concern",
      "version_changed",
      "a type of a later version",
    ])("are told if %s goes, whether the later check found nothing or failed", (type) => {
      const found = at(T1, { findings: [finding(type, { retractionDoi: "10.1/n" })] });
      expect(dropsOf(found, at(T2))).toEqual([type]);
      expect(dropsOf(found, at(T2, { unverified: [failed] }))).toEqual([type]);
      expect(dropsOf(found, at(T2, { findings: [finding("metadata_mismatch")] }))).toEqual([type]);
      expect(dropsOf(at(T1), at(T2, { findings: [finding(type)] }))).toEqual([]);
    });

    it("are told of each kind apart: withdrawn does not stand for retracted", () => {
      const kinds = ["retracted", "withdrawn", "removed", "partially_retracted", "concern"];
      const all = at(T1, { findings: kinds.map((kind) => finding(kind)) });
      expect(dropsOf(all, at(T2, { findings: [finding("withdrawn")] }))).toEqual(
        kinds.filter((kind) => kind !== "withdrawn")
      );
    });

    it("count a finding kept from an earlier check, and one of another source, as the same", () => {
      const found = finding("retracted", { retractionDoi: "10.1/N" });
      const kept = { ...finding("retracted", { retractionDoi: "10.1/n" }), keptFrom: T0 };
      expect(dropsOf(at(T1, { findings: [found] }), at(T2, { findings: [kept] }))).toEqual([]);
      const ofPubmed = { ...finding("retracted"), message: "in PubMed", sources: { pubmed: "1" } };
      expect(dropsOf(at(T1, { findings: [found] }), at(T2, { findings: [ofPubmed] }))).toEqual([]);
    });

    it("are told of a retraction of another work, also if both have one", () => {
      const findings = [finding("retracted")];
      const check = (ids: { DOI?: string; PMID?: string }, time: string) =>
        checkedWith(ids, time, { findings }).custom;
      const merged = (ofLibrary: object, ofCopy: object) =>
        mergeOne(
          undefined,
          { custom: check(ofLibrary, T1) } as Values,
          {
            custom: check(ofCopy, T2),
          } as Values
        ).checks[0]?.droppedFindings.length;
      expect(merged({ DOI: "10.1/x" }, { DOI: "10.1/y" })).toBe(1);
      expect(merged({ DOI: "10.1/x", PMID: "1" }, { DOI: "10.1/x", PMID: "2" })).toBe(1);
      expect(merged({ DOI: "10.1/x" }, { DOI: "", PMID: "2" })).toBe(1);
      expect(merged({ DOI: "10.1/x" }, { DOI: "10.1/X" })).toBe(0);
      expect(merged({ DOI: "10.1/x" }, { DOI: "10.1/x", PMID: "2" })).toBe(0);
    });

    it("are told of a notice that goes, and not of what could not be checked", () => {
      const notices = [{ type: "correction", message: "Correction published", doi: "10.1/C" }];
      expect(dropsOf(at(T1, { notices }), at(T2, { unverified: [failed] }))).toEqual([
        "correction",
      ]);
      expect(
        dropsOf(
          at(T1, { notices }),
          at(T2, { notices: [{ ...notices[0], doi: "10.1/c" }] as never })
        )
      ).toEqual([]);
      expect(dropsOf(at(T1, { unverified: [failed] }), at(T2))).toEqual([]);
    });

    describe("about the metadata", () => {
      const mismatch = finding("metadata_mismatch", { updatedFields: ["title"] });
      const old = checkedWith({ title: "old" }, T1, { findings: [mismatch] });

      it("are told unless the fields were corrected, as the later check need not have compared them", () => {
        expect(dropsOf(old, checkedWith({ title: "old" }, T2))).toEqual(["metadata_mismatch"]);
        const later = checkedWith({ title: "old" }, T2, { unverified: [failed] });
        expect(dropsOf(old, later)).toEqual(["metadata_mismatch"]);
      });

      it("are told by the fields that differ from the record of another agency (#194)", () => {
        const details = { updatedFields: ["title"], agency: "JaLC" };
        const ofAgency = { findings: [finding("metadata_mismatch", details)] };
        const earlier = checkedWith({ title: "old", volume: "1" }, T1, ofAgency);
        expect(earlier.custom?.check?.findings[0]?.details).toHaveProperty("agency_fields");
        // The volume is not what the finding is about
        const others = mergeOne(earlier, earlier, checkedWith({ title: "old", volume: "2" }, T2));
        expect(others.checks[0]?.droppedFindings).toMatchObject([{ type: "metadata_mismatch" }]);
        const corrected = mergeOne(
          earlier,
          earlier,
          checkedWith({ title: "new", volume: "1" }, T2)
        );
        expect(corrected.checks).toMatchObject([{ takenFrom: "copy", droppedFindings: [] }]);
      });

      it("are not told if the result has the fields corrected, or another DOI", () => {
        for (const fields of [{ title: "new" }, { title: "old", DOI: "10.1/other" }]) {
          const { checks } = mergeOne(old, old, checkedWith(fields, T2));
          expect(checks).toMatchObject([{ takenFrom: "copy", droppedFindings: [] }]);
        }
      });

      it("are told if the correction is not taken", () => {
        const result = mergeOne({ title: "base" }, old, checkedWith({ title: "new" }, T2), {
          decide: () => "library",
        });
        expect(result.checks[0]?.droppedFindings).toMatchObject([{ type: "metadata_mismatch" }]);
      });

      it("are not told if a later comparison has found something else", () => {
        const outdated = finding("metadata_outdated", { updatedFields: ["volume"] });
        const later = (found: CheckFinding) =>
          checkedWith({ title: "old" }, T2, { findings: [found] });
        expect(dropsOf(old, later(outdated))).toEqual([]);
        expect(dropsOf(old, later({ ...mismatch, keptFrom: T0 }))).toEqual([]);
        expect(dropsOf(old, later({ ...outdated, keptFrom: T0 }))).toEqual(["metadata_mismatch"]);
      });
    });
  });
});

describe("attachments", () => {
  const filesOf = (item: CslItem) =>
    item.custom?.attachments?.files.map(({ filename }) => filename);

  it("apply additions and removals of both sides", () => {
    const { item, conflicts } = mergeOne(
      attachments(file("1"), file("2")),
      attachments(file("1"), file("2"), file("3")),
      attachments(file("2"), file("4"))
    );
    expect(filesOf(item)).toEqual(["2", "3", "4"]);
    expect(item.custom?.attachments?.directory).toBe("a-dir");
    expect(conflicts).toEqual([]);
  });

  it("are joined when both sides attach the first file", () => {
    const { item } = mergeOne({}, attachments(file("1")), attachments(file("2")));
    expect(filesOf(item)).toEqual(["1", "2"]);
  });

  it("keep what one side added after the other removed all", () => {
    const { item } = mergeOne(attachments(file("1")), {}, attachments(file("1"), file("2")));
    expect(filesOf(item)).toEqual(["2"]);
  });

  it("take the entry of the side that changed it, also if the other one removed the file", () => {
    const changed = file("1", { label: "new" });
    const both = mergeOne(
      attachments(file("1")),
      attachments(file("1"), file("2")),
      attachments(changed)
    );
    expect(both.item.custom?.attachments?.files).toEqual([changed, file("2")]);
    const removed = mergeOne(attachments(file("1"), file("2")), attachments(file("2")), {
      ...attachments(changed),
    });
    expect(removed.item.custom?.attachments?.files).toEqual([changed]);
    expect(removed.keptAttachments).toEqual([
      { uuid: uuidOf("a"), id: "a", filename: "1", removedFrom: "library" },
    ]);
  });

  it("keep the library's entry when both changed it, and report that", () => {
    const [ours, theirs] = [file("1", { label: "ours" }), file("1", { label: "theirs" })];
    const result = mergeOne(attachments(file("1")), attachments(ours), attachments(theirs));
    expect(result.item.custom?.attachments?.files).toEqual([ours]);
    expect(result.conflicts).toEqual([]);
    expect(result.attachmentDifferences).toEqual([
      { uuid: uuidOf("a"), id: "a", filename: "1", library: ours, copy: theirs },
    ]);
  });

  it("are a conflict as a whole if the sides name different folders", () => {
    const other = { custom: { attachments: { directory: "other", files: [file("2")] } } };
    const { conflicts } = mergeOne({}, attachments(file("1")), other);
    expect(conflicts.map(({ field }) => field)).toEqual(["custom.attachments"]);
    const prefer = mergeOne({}, attachments(file("1")), other, { decide: () => "copy" });
    expect(prefer.item.custom?.attachments).toEqual(other.custom.attachments);
  });
});

describe("managed fields", () => {
  it("keep uuid and created_at, and take the later timestamp", () => {
    const { item } = mergeOne(
      {},
      { note: "n", custom: { timestamp: T1 } },
      { volume: "2", custom: { created_at: T1, timestamp: T2 } }
    );
    expect(item.custom).toMatchObject({ uuid: uuidOf("a"), created_at: T0, timestamp: T2 });
    const reverse = mergeOne({}, { custom: { timestamp: T2 } }, { custom: { timestamp: T1 } });
    expect(reverse.item.custom?.timestamp).toBe(T2);
    expect(reverse.updated).toEqual([]);
  });

  it("report a reference in which only the timestamp is later", () => {
    const { updated } = mergeOne({}, {}, { custom: { timestamp: T1 } });
    expect(updated.map(({ fields }) => fields)).toEqual([["custom.timestamp"]]);
  });
});

describe("a reference on one side only", () => {
  const [a, b] = [reference("a"), reference("b")];

  it("is added from the copy, and stays in the library", () => {
    const result = merge([a], [a, reference("c")], [a, b]);
    expect(result.items.map(({ id }) => id)).toEqual(["a", "c", "b"]);
    expect(result.added).toEqual([{ uuid: uuidOf("b"), id: "b", item: b }]);
    expect(result.onlyInLibrary).toEqual([{ uuid: uuidOf("c"), id: "c" }]);
  });

  it("gets a new id if another one has it, and keeps its attachments", () => {
    const ours = reference("x", { id: "Smith-2020" });
    const theirs = reference("y", { id: "Smith-2020", ...attachments(file("1")) });
    const taken = reference("z", { id: "Smith-2020a" });
    const result = merge([], [ours], [theirs, taken]);
    expect(result.items.map(({ id }) => id)).toEqual(["Smith-2020", "Smith-2020b", "Smith-2020a"]);
    expect(result.renamed).toEqual([
      { uuid: uuidOf("y"), id: "Smith-2020b", originalId: "Smith-2020" },
    ]);
    expect(result.items[1]?.custom).toEqual(theirs.custom);
  });

  it("gets a new id also in the library, if the copy gave its id to another reference", () => {
    const result = merge([a], [a, b], [reference("a", { id: "b", custom: { timestamp: T1 } })]);
    expect(result.items.map(({ id }) => id)).toEqual(["b", "ba"]);
    expect(result.renamed).toEqual([{ uuid: uuidOf("b"), id: "ba", originalId: "b" }]);
    expect(result.updated.map(({ fields }) => fields)).toEqual([["id"], ["id"]]);
  });

  it("added on both sides with the same uuid is merged with an empty base", () => {
    const result = merge(
      [],
      [reference("a", { title: "x", volume: "1" })],
      [reference("a", { title: "y", note: "n" })]
    );
    expect(result.items).toHaveLength(1);
    // They have it from one state, so one of them may have removed what only the other one has
    expect(result.conflicts.map(({ field }) => field)).toEqual(["title", "volume", "note"]);
  });

  it("is listed as a likely duplicate if the other side has the same work", () => {
    const result = merge(
      [],
      [reference("x", { DOI: "10.1/ABC" })],
      [reference("y", { DOI: "https://doi.org/10.1/abc" }), reference("z", { DOI: "10.1/other" })]
    );
    expect(result.items).toHaveLength(3);
    expect(result.duplicates).toEqual([
      { uuid: uuidOf("y"), id: "y", type: "doi", existing: { uuid: uuidOf("x"), id: "x" } },
    ]);
  });

  it("is removed if one side removed it and the other did not change it", () => {
    expect(merge([a, b], [a, b], [a]).removed).toEqual([{ uuid: uuidOf("b"), id: "b" }]);
    expect(merge([a, b], [a, b], [a]).items).toEqual([a]);
    expect(merge([a, b], [a], [a, b]).items).toEqual([a]);
    expect(merge([a, b], [a], [a, b]).added).toEqual([]);
    expect(merge([a, b], [a], [a, b]).omitted).toEqual([{ uuid: uuidOf("b"), id: "b" }]);
  });

  it("stays if one side removed it and the other changed it and undid that", () => {
    const touched = reference("b", { custom: { timestamp: T2 } });
    const ours = merge([a, b], [a, touched], [a]);
    expect(ours.items).toEqual([a, touched]);
    expect(ours.kept).toEqual([
      { uuid: uuidOf("b"), id: "b", removedFrom: "copy", reason: "changed" },
    ]);
    expect(merge([a, b], [a], [a, touched]).items).toEqual([a, touched]);
  });

  it("is removed if only the base has a later timestamp, or one was made up", () => {
    const touched = reference("b", { custom: { timestamp: T2 } });
    expect(merge([a, touched], [a, b], [a]).items).toEqual([a]);
    const generatedUuids = new Set([uuidOf("b")]);
    const result = mergeLibraries({
      base: version(a, b),
      library: version(a),
      copy: { items: [a, touched], generatedUuids },
    });
    expect(result.items).toEqual([a]);
  });

  it("stays with the changes if one side removed it and the other changed it", () => {
    const changed = reference("b", { title: "new" });
    const ours = merge([a, b], [a, changed], [a]);
    expect(ours.items).toEqual([a, changed]);
    expect(ours.kept).toEqual([
      { uuid: uuidOf("b"), id: "b", removedFrom: "copy", reason: "changed" },
    ]);
    const theirs = merge([a, b], [a], [a, changed]);
    expect(theirs.items).toEqual([a, changed]);
    expect(theirs.kept).toEqual([
      { uuid: uuidOf("b"), id: "b", removedFrom: "library", reason: "changed" },
    ]);
  });
});

describe("a change that is not certain", () => {
  const base = { title: "x", note: "n", custom: { timestamp: T1, tags: ["a"] } };
  const at = (timestamp: string, values: Values = {}) => ({
    ...base,
    ...values,
    custom: { ...base.custom, ...values.custom, timestamp },
  });

  it.each([
    ["not later than the ancestor", T1],
    ["earlier", T0],
  ])("is a conflict if the reference that differs is %s", (_name, time) => {
    for (const [library, copy] of [
      [at(time, { title: "y" }), at(T1)],
      [at(T1), at(time, { title: "y" })],
      [at(T2, { note: "new" }), at(time, { title: "y" })],
    ] as const) {
      const result = mergeOne(base, library, copy);
      expect(result.conflicts).toMatchObject([{ field: "title", base: "x", isUncertain: true }]);
    }
  });

  it("keeps the tags and files that either side has, whichever is preferred", () => {
    const file = (filename: string) => ({ filename, role: "supplement" });
    const withFiles = (tags: string[], names: string[]) => ({
      custom: { tags, attachments: { directory: "d", files: names.map(file) } },
    });
    const { conflicts, keptElements, item } = mergeOne(
      { ...base, custom: { ...base.custom, ...withFiles(["a"], ["a.pdf"]).custom } },
      at(T2, withFiles(["a", "b"], ["a.pdf", "b.pdf"])),
      at(T0, withFiles(["c"], ["c.pdf"])),
      { decide: () => "copy" }
    );
    expect(conflicts).toEqual([]);
    expect(item.custom?.tags).toEqual(["a", "b", "c"]);
    expect(item.custom?.attachments?.files.map(({ filename }) => filename)).toEqual([
      "a.pdf",
      "b.pdf",
      "c.pdf",
    ]);
    const kept = { uuid: uuidOf("a"), id: "a", missingFrom: "copy" };
    expect(keptElements).toEqual([
      { ...kept, field: "custom.tags", name: "a" },
      { ...kept, field: "custom.attachments", name: "a.pdf" },
    ]);
  });

  it("is a conflict if the other side changed its reference, but it is as in the ancestor", () => {
    const { conflicts } = mergeOne(base, at(T2, { title: "y" }), at(T2));
    expect(conflicts).toMatchObject([{ field: "title", isUncertain: true }]);
  });

  it("is taken if both sides are later, or have the same value", () => {
    expect(mergeOne(base, at(T2, { title: "y" }), at(T2, { note: "m" })).conflicts).toEqual([]);
    expect(mergeOne(base, at(T0, { title: "y" }), at(T0, { title: "y" })).conflicts).toEqual([]);
  });

  it("is not looked for if the ancestor has no times of its own", () => {
    const [plain, changed] = [reference("a"), reference("a", { title: "y" })];
    const result = mergeLibraries({
      base: { items: [plain], generatedUuids: new Set([uuidOf("a")]) },
      library: { items: [changed], generatedUuids: new Set([uuidOf("a")]) },
      copy: { items: [plain], generatedUuids: new Set([uuidOf("a")]) },
    });
    expect(result.conflicts).toEqual([]);
    expect(result.items[0]?.title).toBe("y");
  });

  describe("because an older backup has another value than the ancestor", () => {
    const older = (...states: (CslItem | undefined)[]) => ({
      otherStates: new Map([[uuidOf("a"), states]]),
    });
    const [later, earlier] = [at(T2, { title: "y" }), at(T2, { note: "m" })];

    it("is a conflict", () => {
      const options = older(undefined, reference("a", { ...base, title: "y" }));
      const ours = mergeOne(base, later, earlier, options);
      expect(ours.conflicts).toMatchObject([{ field: "title", base: "x", isUncertain: true }]);
      const theirs = mergeOne(base, earlier, later, options);
      expect(theirs.conflicts).toMatchObject([{ field: "title", base: "x", isUncertain: true }]);
      // The side can have changed that value itself, without having seen the ancestor's
      const other = older(reference("a", { ...base, title: "z" }));
      expect(mergeOne(base, later, earlier, other).conflicts).toMatchObject([{ field: "title" }]);
      const same = older(undefined, reference("a", { ...base, note: "other" }));
      expect(mergeOne(base, later, at(T2, { volume: "1" }), same).conflicts).toEqual([]);
    });

    it("keeps the tag", () => {
      const options = older(reference("a", { ...base, custom: { ...base.custom, tags: [] } }));
      const result = mergeOne(base, at(T2, { custom: { tags: ["b"] } }), earlier, options);
      expect(result.item.custom?.tags).toEqual(["b", "a"]);
      expect(result.keptElements).toMatchObject([{ name: "a", missingFrom: "library" }]);
    });

    it("keeps the reference", () => {
      const a = reference("a");
      for (const state of [undefined, reference("a", { title: "older" })]) {
        const kept = { uuid: uuidOf("a"), id: "a", reason: "unseen" };
        const ours = merge([a], [a], [], older(state));
        expect(ours).toMatchObject({ items: [a], removed: [] });
        expect(ours.kept).toEqual([{ ...kept, removedFrom: "copy" }]);
        const theirs = merge([a], [], [a], older(state));
        expect(theirs).toMatchObject({ items: [a], omitted: [] });
        expect(theirs.kept).toEqual([{ ...kept, removedFrom: "library" }]);
      }
    });
  });

  it("is told of an added reference that a backup of the library has", () => {
    const states = new Map([[uuidOf("a"), [reference("a")]]]);
    const { added } = merge([], [], [reference("a"), reference("b")], { otherStates: states });
    expect(added.map(({ id, wasInBackup }) => [id, wasInBackup])).toEqual([
      ["a", true],
      ["b", undefined],
    ]);
  });
});

describe("what is taken and what is dropped", () => {
  const place = { uuid: uuidOf("a"), id: "a" };
  const values = (item: Values, tags: string[] = []) => ({ ...item, custom: { tags } });

  it("names both values, whichever side has the one that is taken", () => {
    const [base, changed] = [{ title: "x" }, { title: "y" }];
    const dropped = { ...place, field: "title", taken: "y", dropped: "x" };
    expect(mergeOne(base, base, changed).droppedValues).toEqual([
      { ...dropped, droppedFrom: "library" },
    ]);
    expect(mergeOne(base, changed, base).droppedValues).toEqual([
      { ...dropped, droppedFrom: "copy" },
    ]);
  });

  it("names a removed field, tag and file, and apart from them what only one side has", () => {
    const { droppedValues, filledValues } = mergeOne(
      values({ note: "n" }, ["old"]),
      values({ note: "n" }, ["old", "new"]),
      values({ volume: "1" })
    );
    const ofCopy = { ...place, missingFrom: "copy" };
    expect(droppedValues).toEqual([
      { ...place, field: "note", droppedFrom: "library", dropped: "n" },
      { ...place, field: "custom.tags", name: "old", droppedFrom: "library", dropped: "old" },
    ]);
    expect(filledValues).toEqual([
      { ...ofCopy, field: "custom.tags", name: "new", taken: "new" },
      { ...place, field: "volume", missingFrom: "library", taken: "1" },
    ]);
  });

  it("names the entry of a file that both describe, and the folder", () => {
    const [ours, theirs] = [file("a.pdf", { label: "ours" }), file("a.pdf", { label: "theirs" })];
    const entries = mergeOne(undefined, attachments(ours), attachments(theirs)).droppedValues;
    expect(entries).toEqual([
      {
        ...place,
        field: "custom.attachments",
        name: "a.pdf",
        droppedFrom: "copy",
        dropped: theirs,
        taken: ours,
      },
    ]);
    const other = { custom: { attachments: { directory: "b-dir", files: [ours] } } };
    const folders = mergeOne(undefined, attachments(ours), other, { decide: () => "copy" });
    expect(folders.droppedValues).toEqual([
      {
        ...place,
        field: "custom.attachments",
        droppedFrom: "library",
        dropped: { directory: "a-dir" },
        taken: { directory: "b-dir" },
        isConflict: true,
      },
    ]);
  });

  it("does not name a conflict that is open, and marks one that is decided", () => {
    const sides = [{ title: "x" }, { title: "y" }, { title: "z" }] as const;
    expect(mergeOne(...sides).droppedValues).toEqual([]);
    expect(mergeOne(...sides, { decide: () => "copy" }).droppedValues).toMatchObject([
      { dropped: "y", taken: "z", isConflict: true },
    ]);
  });

  it("counts references of which only the time, or the uuid, differs", () => {
    const later = reference("a", { custom: { timestamp: T1 } });
    const { timeOnly, otherIdentity, droppedValues } = merge(
      [reference("a")],
      [reference("a")],
      [later]
    );
    expect([timeOnly, otherIdentity, droppedValues]).toEqual([[place], [], []]);
    const created = reference("a", { custom: { created_at: T1 } });
    const other = merge(undefined, [reference("a")], [created]);
    expect(other.otherIdentity).toEqual([place]);
  });

  it("is a drop also if a reference goes, or its id", () => {
    const [a, b] = [reference("a"), reference("b")];
    expect(hasDrops(merge([a], [a], [a, b]))).toBe(false);
    expect(hasDrops(merge([a, b], [a, b], [a]))).toBe(true);
    expect(hasDrops(merge([a, b], [a], [a, b]))).toBe(true);
    expect(hasDrops(merge([], [a], [reference("b", { id: "a" })]))).toBe(true);
  });
});

describe("superseded references", () => {
  const mark = (by: string | undefined, reason?: string) => ({
    custom: {
      superseded_by: by && uuidOf(by),
      superseded_reason: reason,
      superseded_at: by && T1,
    },
  });

  it("have successor, reason and date as one field", () => {
    const [cleared, changed] = [{}, mark("b", "retraction")];
    const { item, conflicts } = mergeOne(mark("b", "duplicate"), cleared, changed, {
      decide: () => "library",
    });
    expect(conflicts.map(({ field }) => field)).toEqual(["custom.superseded_by"]);
    expect(Object.keys(item.custom ?? {}).filter((key) => key.startsWith("superseded"))).toEqual(
      []
    );
    const theirs = mergeOne(mark("b", "duplicate"), cleared, changed, { decide: () => "copy" });
    expect(theirs.item.custom).toMatchObject(changed.custom);
  });

  it("are reported if the merge removes the successor, or makes a circle", () => {
    const [a, b] = [reference("a"), reference("b")];
    const to = (name: string, by: string) =>
      reference(name, { custom: { ...mark(by, "other").custom, timestamp: T1 } });
    expect(merge([a, b], [to("a", "b"), b], [a]).successorProblems).toEqual([
      { uuid: uuidOf("a"), id: "a", type: "missing", successor: uuidOf("b") },
    ]);
    const circle = merge([a, b], [to("a", "b"), b], [a, to("b", "a")]).successorProblems;
    expect(circle.map(({ id, type }) => [id, type])).toEqual([
      ["a", "cycle"],
      ["b", "cycle"],
    ]);
    // The library had it before
    expect(merge([a], [to("a", "b")], [a]).successorProblems).toEqual([]);
  });
});

describe("without a common ancestor", () => {
  it("keeps references of one side", () => {
    const result = merge(
      undefined,
      [reference("a"), reference("b")],
      [reference("a"), reference("c")]
    );
    expect(result.items.map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(result.removed).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it("makes every differing field a conflict, also one that a side does not have", () => {
    const { conflicts } = mergeOne(
      undefined,
      { title: "x", volume: "1" },
      { title: "y", note: "n" }
    );
    expect(conflicts.map(({ field }) => field).sort()).toEqual(["note", "title", "volume"]);
  });

  it("joins tags and attached files", () => {
    const { item, conflicts } = mergeOne(
      undefined,
      { custom: { tags: ["a", "b"], ...attachments(file("1")).custom } },
      { custom: { tags: ["b", "c"], ...attachments(file("2")).custom } }
    );
    expect(item.custom?.tags).toEqual(["a", "b", "c"]);
    expect(item.custom?.attachments?.files).toEqual([file("1"), file("2")]);
    expect(conflicts).toEqual([]);
  });
});

describe("references without a uuid in the file", () => {
  /** As read from a file without uuids: each read makes up its own */
  const plain = (...names: string[]): LibraryVersion => {
    const items = names.map((name) =>
      reference(name, { custom: { uuid: uuidOf(`${name}-${Math.random()}`) } })
    );
    return { items, generatedUuids: new Set(items.map((item) => item.custom?.uuid ?? "")) };
  };
  const written = (pc: string, name: string, values: Values = {}) =>
    reference(name, { ...values, custom: { ...values.custom, uuid: uuidOf(`${pc}-${name}`) } });

  it("are matched by id, through a base without uuids when both computers gave them one", () => {
    const result = mergeLibraries({
      base: plain("a", "b", "c"),
      library: version(written("A", "a", { title: "From A" }), written("A", "b")),
      copy: version(written("B", "a"), written("B", "b", { note: "n" }), written("B", "c")),
    });
    expect(result.items).toEqual([
      written("A", "a", { title: "From A" }),
      written("A", "b", { note: "n" }),
    ]);
    expect(result.conflicts).toEqual([]);
  });

  it("are matched by id with a side that has uuids, whose superseded marks are kept right", () => {
    const library = plain("a", "b");
    const result = mergeLibraries({
      base: library,
      library,
      copy: version(
        written("B", "a", { custom: { superseded_by: uuidOf("B-b") } }),
        written("B", "b")
      ),
    });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.custom?.superseded_by).toBe(result.items[1]?.custom?.uuid);
  });

  it("are not matched by id if both have different uuids and nothing links them", () => {
    const result = mergeLibraries({
      library: version(written("A", "a")),
      copy: version(written("B", "a")),
    });
    expect(result.items.map(({ id }) => id)).toEqual(["a", "aa"]);
  });
});

describe("a merge that would have to guess", () => {
  const a = reference("a");
  const sameUuid = { ...reference("a"), id: "other" };

  it("is refused for a uuid that occurs twice in the library or the copy", () => {
    expect(() => merge([a], [a, sameUuid], [a])).toThrow(/in the library have the uuid/);
    expect(() => merge([a], [a], [a, sameUuid])).toThrow(/in the copy have the uuid/);
  });

  it("is refused if two references that both sides have get the same id", () => {
    const [x, y] = [reference("x"), reference("y")];
    const renamed = (name: string) => reference(name, { id: "z", custom: { timestamp: T1 } });
    const run = () => merge([x, y], [renamed("x"), y], [x, renamed("y")]);
    expect(run).toThrow(IdTakenTwiceError);
    // Neither file has an entry too many
    // The library's reference with that id, whose uuid the user would have to look for
    expect(run).toThrow(
      new RegExp(`id "z" after the merge.*ref update --uuid ${uuidOf("x")} --set`)
    );
    expect(run).not.toThrow(/delete the entry/);
  });

  it("does not use a uuid that occurs twice in the base", () => {
    const changed = reference("a", { title: "new" });
    const { conflicts, items } = merge([a, sameUuid], [a], [changed]);
    expect(items).toHaveLength(1);
    expect(conflicts.map(({ field }) => field)).toEqual(["title"]);
  });
});

describe("applyMerge", () => {
  it("makes the draft the result, with its timestamps, and changes nothing without changes", async () => {
    const [a, b, c] = [reference("a"), reference("b"), reference("c")];
    const library = new InMemoryLibrary([a, b, c]);
    const result = merge([a, b, c], library.items, [
      reference("a", { title: undefined, custom: { timestamp: T1, other: null } }),
      c,
      reference("d"),
    ]);
    await library.write((draft) => applyMerge(draft, result));
    expect(library.items).toEqual(result.items);
    expect(library.items.map(({ id }) => id)).toEqual(["a", "c", "d"]);
    expect(library.items[0]).toEqual(
      reference("a", { title: undefined, custom: { timestamp: T1, other: null } })
    );

    await library.write((draft) => applyMerge(draft, merge([a], library.items, library.items)));
    expect(library.saves).toBe(1);
  });

  it("can swap the ids of two references", async () => {
    const [a, b] = [reference("a"), reference("b")];
    const library = new InMemoryLibrary([a, b]);
    const swapped = [
      reference("a", { id: "b", custom: { timestamp: T1 } }),
      reference("b", { id: "a", custom: { timestamp: T1 } }),
    ];
    const result = merge([a, b], library.items, swapped);
    await library.write((draft) => applyMerge(draft, result));
    expect(library.items).toEqual(swapped);
    expect((await library.find("a"))?.custom?.uuid).toBe(uuidOf("b"));
  });
});

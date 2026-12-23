import { describe, expect, it } from "vitest";
import type { RemoteMetadata } from "./crossref-client.js";
import { compareMetadata } from "./metadata-comparator.js";

describe("compareMetadata", () => {
  describe("classification", () => {
    it("should return no_change when metadata matches", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith", given: "John" }],
        "container-title": "Journal of AI",
        type: "article-journal",
        page: "123-145",
        volume: "42",
        issue: "3",
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith", given: "John" }],
        containerTitle: "Journal of AI",
        type: "journal-article",
        page: "123-145",
        volume: "42",
        issue: "3",
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("no_change");
      expect(result.changedFields).toHaveLength(0);
      expect(result.fieldDiffs).toHaveLength(0);
    });

    it("should classify as metadata_mismatch when title is completely different", () => {
      const local = {
        title: "Quantum Mechanics in Modern Physics",
        author: [{ family: "Smith" }],
      };
      const remote: RemoteMetadata = {
        title: "Economic Growth in Developing Countries",
        author: [{ family: "Smith" }],
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("metadata_mismatch");
      expect(result.changedFields).toContain("title");
    });

    it("should classify as metadata_mismatch when authors are completely different", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }, { family: "Jones" }],
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Brown" }, { family: "Davis" }],
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("metadata_mismatch");
      expect(result.changedFields).toContain("author");
    });

    it("should classify as metadata_outdated when only publication fields differ", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        page: "123-145",
        volume: "42",
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("metadata_outdated");
      expect(result.changedFields).toContain("page");
      expect(result.changedFields).toContain("volume");
    });

    it("should classify as metadata_outdated when identity fields have minor changes", () => {
      const local = {
        title: "Effect of Drug X on Blood Pressure",
        author: [{ family: "Smith" }, { family: "Jones" }],
      };
      const remote: RemoteMetadata = {
        title: "Effect of Drug X on Blood Pressure: A Randomized Trial",
        author: [{ family: "Smith" }, { family: "Jones" }, { family: "Brown" }],
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("metadata_outdated");
    });

    it("should classify as metadata_mismatch when both title and author mismatch", () => {
      const local = {
        title: "A Study of Quantum Physics",
        author: [{ family: "Smith" }],
      };
      const remote: RemoteMetadata = {
        title: "Economic Trends in Asia",
        author: [{ family: "Brown" }],
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("metadata_mismatch");
    });

    it("should classify as metadata_outdated when container-title changes but title is similar", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        "container-title": "Proc. of ICML",
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        containerTitle: "Proceedings of ICML 2024",
      };

      const result = compareMetadata(local, remote);
      // container-title change with similar title → outdated
      expect(result.classification).toBe("metadata_outdated");
    });

    it("should take a date with less detail for notation, and another month for outdated", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        issued: { "date-parts": [[2024, 5]] },
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        issued: { "date-parts": [[2024, 6, 15]] },
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("metadata_outdated");
      expect(result.changedFields).toContain("issued");

      local.issued = { "date-parts": [[2024]] };
      expect(compareMetadata(local, remote)).toMatchObject({
        classification: "no_change",
        notationDiffs: [{ field: "issued", local: "2024", remote: "2024-6-15" }],
      });
    });
  });

  describe("fieldDiffs", () => {
    it("should include field diffs for changed fields", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        page: "123-145",
        volume: "42",
      };

      const result = compareMetadata(local, remote);
      expect(result.fieldDiffs).toHaveLength(2);

      const pageDiff = result.fieldDiffs.find((d) => d.field === "page");
      expect(pageDiff).toBeDefined();
      expect(pageDiff?.local).toBeNull();
      expect(pageDiff?.remote).toBe("123-145");

      const volumeDiff = result.fieldDiffs.find((d) => d.field === "volume");
      expect(volumeDiff).toBeDefined();
      expect(volumeDiff?.local).toBeNull();
      expect(volumeDiff?.remote).toBe("42");
    });

    it("should show title diff when title changes", () => {
      const local = {
        title: "Old Title",
        author: [{ family: "Smith" }],
      };
      const remote: RemoteMetadata = {
        title: "Completely New Title About Different Things",
        author: [{ family: "Brown" }],
      };

      const result = compareMetadata(local, remote);
      const titleDiff = result.fieldDiffs.find((d) => d.field === "title");
      expect(titleDiff).toBeDefined();
      expect(titleDiff?.local).toBe("Old Title");
      expect(titleDiff?.remote).toBe("Completely New Title About Different Things");
    });

    it("should show author diff when authors change", () => {
      const local = {
        title: "A Study",
        author: [{ family: "Smith" }],
      };
      const remote: RemoteMetadata = {
        title: "Different Study Entirely About Other Topics",
        author: [{ family: "Brown" }, { family: "Jones" }],
      };

      const result = compareMetadata(local, remote);
      const authorDiff = result.fieldDiffs.find((d) => d.field === "author");
      expect(authorDiff).toBeDefined();
    });
  });

  describe("differences only in notation (#209)", () => {
    const local = {
      title: "Nosological entities?: Kraepelin's view of <i>dementia praecox</i>",
      author: [{ family: "Smith", given: "Megan J" }],
      "container-title": "Med. Teach.",
      page: "123-9",
      volume: "13",
      issue: "2",
      issued: { "date-parts": [[2016, 7]] },
    };
    const remote: RemoteMetadata = {
      title: "NOSOLOGICAL ENTITIES ?: KRAEPELIN \u2019 S VIEW OF DEMENTIA PRAECOX.",
      author: [{ family: "SMITH", given: "M. J." }],
      containerTitle: "Medical Teacher",
      page: "123\u2013129",
      volume: "Volume 13",
      issue: "02",
      issued: { "date-parts": [[2016, 7, 1]] },
    };
    const fields = ["title", "author", "container-title", "page", "volume", "issue", "issued"];

    it("are no change, and are given apart", () => {
      const result = compareMetadata(local, remote);
      expect(result).toMatchObject({
        classification: "no_change",
        changedFields: [],
        fieldDiffs: [],
      });
      expect(result.notationDiffs.map(({ field }) => field)).toEqual(fields);
      expect(result.notationDiffs[2]).toEqual({
        field: "container-title",
        local: "Med. Teach.",
        remote: "Medical Teacher",
      });
    });

    it("are not among the real differences", () => {
      const result = compareMetadata({ ...local, volume: "31", page: " " }, remote);
      expect(result).toMatchObject({
        classification: "metadata_outdated",
        changedFields: ["page", "volume"],
        fieldDiffs: [{ local: null }, { local: "31", remote: "Volume 13" }],
      });
      expect(result.notationDiffs).toHaveLength(5);
    });

    it("do not make a mismatch of words that are written with tags", () => {
      const result = compareMetadata(
        { title: "CO<sub>2</sub> and H<sub>2</sub>O" },
        { title: "CO2 and H2O: a review" }
      );
      expect(result.classification).toBe("metadata_outdated");
    });

    it.each([
      ["volume and page", {}, {}, true],
      ["volume and issue", { page: undefined, issue: "2" }, { page: undefined, issue: "02" }, true],
      ["two years apart", { issued: { "date-parts": [[2014, 12]] } }, {}, false],
      ["another volume", { volume: "12" }, {}, false],
      ["no volume", { volume: undefined }, {}, false],
      ["no remote volume", {}, { volume: undefined }, false],
      ["neither page nor issue", { page: undefined }, { page: undefined }, false],
      ["another page", { issue: "2", page: "5-9" }, { issue: "2" }, false],
      ["another issue", { issue: "3" }, { issue: "2" }, false],
      [
        "the same journal",
        { "container-title": "Ex. Med." },
        { containerTitle: "Example Medicine" },
        true,
      ],
      ["no local journal", {}, { containerTitle: "Example Medicine" }, true],
      ["no remote journal", { "container-title": "Ex. Med." }, {}, true],
      ["another journal", { "container-title": "A" }, { containerTitle: "B" }, false],
      ["no local page", { issue: "2", page: undefined }, { issue: "2" }, false],
    ])("can be the dates of two versions: %s", (_name, ofLocal, ofRemote, isNotation) => {
      const base = { title: "Title", volume: "13", page: "1-9" };
      const result = compareMetadata(
        { ...base, issued: { "date-parts": [[2015, 12, 20]] }, ...ofLocal } as never,
        { ...base, issued: { "date-parts": [[2016, 3]] }, ...ofRemote } as never
      );
      expect(result.changedFields.includes("issued")).toBe(!isNotation);
      expect(result.notationDiffs.some(({ field }) => field === "issued")).toBe(isNotation);
    });

    it("do not make a mismatch of authors with their initials in one field", () => {
      const single = {
        title: "Title",
        author: [{ literal: "Good T.L." }, { family: "Yeung S.S." }],
      };
      const good = { family: "Good", given: "Thomas Lee" };
      const compareWith = (...author: RemoteMetadata["author"] & object) =>
        compareMetadata(single, { title: "Title", author }).classification;
      expect(compareWith(good, { family: "Yeung", given: "S. S." })).toBe("no_change");
      expect(compareWith(good)).toBe("metadata_outdated");
      expect(
        compareWith({ family: "Good", given: "Arthur" }, { family: "Yeung", given: "Ben" })
      ).toBe("metadata_mismatch");
      const groups = [{ literal: "Study Group A" }, { literal: "Study Group B" }] as const;
      expect(compareMetadata({ author: [groups[0]] }, { author: [groups[1]] }).classification).toBe(
        "metadata_mismatch"
      );
    });

    it("do not hide a wrong registration", () => {
      const other = { ...remote, title: "A review of <i>dementia</i> care" };
      expect(compareMetadata(local, other)).toMatchObject({
        classification: "metadata_mismatch",
        changedFields: ["title"],
      });
      const author = [{ family: "JONES", given: "M. J." }];
      expect(compareMetadata(local, { ...remote, author })).toMatchObject({
        classification: "metadata_mismatch",
        changedFields: ["author"],
      });
    });
  });

  describe("edge cases", () => {
    it("should handle missing local fields", () => {
      const local = {
        title: "A Study",
      };
      const remote: RemoteMetadata = {
        title: "A Study",
        author: [{ family: "Smith" }],
        page: "123",
      };

      const result = compareMetadata(local, remote);
      // Missing author → skip author comparison, page added → outdated
      expect(result.classification).toBe("metadata_outdated");
    });

    it("should not report a field that only the remote record lacks (#209)", () => {
      const local = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
        page: "123-145",
      };
      const remote: RemoteMetadata = {
        title: "A Study of Machine Learning",
        author: [{ family: "Smith" }],
      };

      const noDifference = {
        classification: "no_change",
        changedFields: [],
        fieldDiffs: [],
        notationDiffs: [],
      };
      expect(compareMetadata(local, remote)).toEqual(noDifference);
      // As Crossref gives no date, and a blank value
      const blank = { ...remote, page: " ", issued: { "date-parts": [[null]] } };
      expect(
        compareMetadata({ ...local, issued: { "date-parts": [[2024]] } }, blank as never)
      ).toEqual(noDifference);
    });

    it("should return no_change when both have minimal matching data", () => {
      const local = {
        title: "A Study",
      };
      const remote: RemoteMetadata = {
        title: "A Study",
      };

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("no_change");
    });

    it("should handle type mapping between CSL and Crossref", () => {
      // CSL uses "article-journal", Crossref uses "journal-article"
      const local = {
        title: "A Study",
        type: "article-journal",
      };
      const remote: RemoteMetadata = {
        title: "A Study",
        type: "journal-article",
      };

      const result = compareMetadata(local, remote);
      // Type mapping should recognize these as equivalent
      expect(result.changedFields).not.toContain("type");
    });

    it("should handle additional type mappings (monograph → book)", () => {
      const local = {
        title: "A Book",
        type: "book",
      };
      const remote: RemoteMetadata = {
        title: "A Book",
        type: "monograph",
      };

      const result = compareMetadata(local, remote);
      expect(result.changedFields).not.toContain("type");
    });

    it("should handle additional type mappings (dissertation → thesis)", () => {
      const local = {
        title: "A Thesis",
        type: "thesis",
      };
      const remote: RemoteMetadata = {
        title: "A Thesis",
        type: "dissertation",
      };

      const result = compareMetadata(local, remote);
      expect(result.changedFields).not.toContain("type");
    });

    it("should detect type diff for unmapped Crossref types", () => {
      const local = {
        title: "A Study",
        type: "article-journal",
      };
      const remote: RemoteMetadata = {
        title: "A Study",
        type: "standard",
      };

      const result = compareMetadata(local, remote);
      // "standard" is not in CROSSREF_TO_CSL_TYPE, so it passes through as-is
      expect(result.changedFields).toContain("type");
    });

    it("should handle both local and remote having empty fields", () => {
      const local = {};
      const remote: RemoteMetadata = {};

      const result = compareMetadata(local, remote);
      expect(result.classification).toBe("no_change");
      expect(result.changedFields).toHaveLength(0);
    });
  });
});

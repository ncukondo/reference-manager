import { describe, expect, it } from "vitest";
import { differsOnlyInForm, findChangedNames, findSimilarFiles } from "./changed-names.js";

describe("findChangedNames", () => {
  it("should match names that differ only in letter case, extension included", () => {
    expect(
      findChangedNames(["fulltext.pdf", "notes.md"], ["Fulltext.PDF", "notes.md", "new.txt"])
    ).toEqual([{ recordedAs: "fulltext.pdf", filename: "Fulltext.PDF" }]);
  });

  it("should match names that differ only in Unicode form, or in both", () => {
    const nfc = "notes-\u00e9.md";
    const nfd = "notes-e\u0301.md";
    expect(findChangedNames([nfc], [nfd])).toEqual([{ recordedAs: nfc, filename: nfd }]);
    expect(findChangedNames([nfd], [nfc])).toEqual([{ recordedAs: nfd, filename: nfc }]);
    expect(findChangedNames([nfc], ["Notes-E\u0301.md"])).toHaveLength(1);
  });

  it("should not match names that differ in more", () => {
    expect(findChangedNames(["notes-e.md"], ["notes-\u00e9.md"])).toEqual([]);
    expect(findChangedNames(["fulltext.pdf"], ["fulltext-1.pdf"])).toEqual([]);
  });

  it.each([
    ["the recorded name is in the folder too", ["a.pdf"], ["A.pdf", "a.pdf"]],
    ["several files fit", ["a.pdf"], ["A.pdf", "A.PDF"]],
    ["several records fit", ["a.pdf", "A.PDF"], ["A.pdf"]],
    ["another record has the name of the file", ["a.pdf", "A.pdf"], ["A.pdf"]],
    ["the name is recorded twice", ["a.pdf", "a.pdf"], ["A.pdf"]],
  ])("should not match if %s", (_, recorded, files) => {
    expect(findChangedNames(recorded, files)).toEqual([]);
  });
});

describe("findSimilarFiles", () => {
  it("should give every file that fits a missing name, and none for the others", () => {
    expect(
      findSimilarFiles(["a.pdf", "gone.pdf"], ["A.PDF", "A.pdf", "b.pdf", "gone-1.pdf"])
    ).toEqual([
      { recordedAs: "a.pdf", filename: "A.PDF" },
      { recordedAs: "a.pdf", filename: "A.pdf" },
    ]);
  });

  it("should give the files of a name that is missing twice only once", () => {
    expect(findSimilarFiles(["a.pdf", "a.pdf"], ["A.pdf"])).toHaveLength(1);
  });
});

describe("differsOnlyInForm", () => {
  it("should tell names that look the same", () => {
    expect(differsOnlyInForm("\u00e9.md", "e\u0301.md")).toBe(true);
    expect(differsOnlyInForm("\u00e9.md", "E\u0301.md")).toBe(false);
    expect(differsOnlyInForm("a.md", "a.md")).toBe(false);
  });
});

/**
 * New references against those whose names an earlier version read differently (#187)
 */
import { describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { generateId } from "../../core/identifier/generator.js";
import { parseBibtex, parseRis } from "../import/parser.js";
import { detectDuplicate } from "./detector.js";

const stored = (author: CslItem["author"], doi?: string): CslItem => ({
  id: "old",
  type: "book",
  title: "Some Title",
  author,
  issued: { "date-parts": [[2020]] },
  ...(doi ? { DOI: doi } : {}),
});
const bibtex = (author: string, fields = "") =>
  parseBibtex(`@book{a, title = {Some Title}, year = 2020, author = {${author}}${fields}}`)
    .items[0] as CslItem;
const ris = (author: string) =>
  parseRis(`TY  - BOOK\nTI  - Some Title\nPY  - 2020\nAU  - ${author}\nER  - \n`)
    .items[0] as CslItem;
const isDuplicate = (item: CslItem, existing: CslItem) =>
  detectDuplicate(item, [existing]).isDuplicate;

describe("duplicates of references with names in an earlier form (#187)", () => {
  it("should find an organization stored as a family name", () => {
    const old = stored([{ family: "World Health Organization" }]);
    expect(isDuplicate(bibtex("{World Health Organization}"), old)).toBe(true);
    expect(isDuplicate(ris("World Health Organization"), old)).toBe(true);
  });

  it("should find a Latin name stored with U+3000", () => {
    expect(isDuplicate(ris("John\u3000Smith"), stored([{ family: "John\u3000Smith" }]))).toBe(true);
  });

  it("should not find by title, author and year what was stored in another order", () => {
    expect(
      isDuplicate(
        bibtex("{World Health Organization}"),
        stored([{ family: "Organization", given: "World Health" }])
      )
    ).toBe(false);
    for (const old of [{ family: "太郎", given: "山田" }, { literal: "山田 太郎" }]) {
      expect(isDuplicate(bibtex("山田 太郎"), stored([old]))).toBe(false);
      expect(isDuplicate(ris("山田 太郎"), stored([old]))).toBe(false);
    }
  });

  it("should find it by its DOI all the same", () => {
    const old = stored([{ family: "太郎", given: "山田" }], "10.1000/x");
    expect(isDuplicate(bibtex("山田 太郎", ", doi = {10.1000/x}"), old)).toBe(true);
  });

  it("should find the same Japanese author from BibTeX and RIS", () => {
    expect(isDuplicate(bibtex("山田 太郎"), ris("山田\u3000太郎"))).toBe(true);
  });
});

describe("ids generated from these names (#187)", () => {
  it("should be those generated from the earlier forms", () => {
    expect(generateId(bibtex("{World Health Organization}"))).toBe(
      generateId(stored([{ family: "World Health Organization" }]))
    );
    expect(generateId(ris("John\u3000Smith"))).toBe("john_smith-2020");
    expect(generateId(stored([{ family: "John\u3000Smith" }]))).toBe("john_smith-2020");
    expect(generateId(ris("山田 太郎"))).toBe(generateId(stored([{ literal: "山田 太郎" }])));
  });
});

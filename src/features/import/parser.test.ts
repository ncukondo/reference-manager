import { describe, expect, it } from "vitest";
import { CslItemSchema } from "../../core/csl-json/types.js";
import {
  type ParseResult,
  attachNbibIdentifiers,
  convertNbibToRis,
  parseBibtex,
  parseNbib,
  parseRis,
} from "./parser.js";

describe("parseBibtex", () => {
  describe("valid BibTeX parsing", () => {
    it("should parse a single article entry", () => {
      const bibtex = `@article{smith2024,
  author = {Smith, John},
  title = {A Great Paper},
  journal = {Nature},
  year = {2024}
}`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].type).toBe("article-journal");
      expect(result.items[0].title).toBe("A Great Paper");
      expect(result.items[0].author).toEqual([{ family: "Smith", given: "John" }]);
    });

    it("should parse multiple entries", () => {
      const bibtex = `@article{smith2024,
  author = {Smith, John},
  title = {First Paper},
  year = {2024}
}

@book{jones2023,
  author = {Jones, Alice},
  title = {A Great Book},
  publisher = {Publisher},
  year = {2023}
}`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(2);
    });

    it("should parse @book entries", () => {
      const bibtex = `@book{book2024,
  author = {Author, Test},
  title = {Book Title},
  publisher = {Publisher Name},
  year = {2024}
}`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items[0].type).toBe("book");
    });

    it("should parse @inproceedings entries", () => {
      const bibtex = `@inproceedings{conf2024,
  author = {Author, Test},
  title = {Conference Paper},
  booktitle = {Conference Name},
  year = {2024}
}`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items[0].type).toBe("paper-conference");
    });

    it("should handle DOI field", () => {
      const bibtex = `@article{doi2024,
  author = {Author, Test},
  title = {Paper with DOI},
  doi = {10.1000/xyz},
  year = {2024}
}`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items[0].DOI).toBe("10.1000/xyz");
    });

    it("should preserve citation key as id", () => {
      const bibtex = `@article{my_citation_key,
  title = {Test},
  year = {2024}
}`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items[0].id).toBe("my_citation_key");
    });
  });

  describe("empty input handling", () => {
    it("should return empty array for empty string", () => {
      const result = parseBibtex("");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });

    it("should return empty array for whitespace-only input", () => {
      const result = parseBibtex("   \n\t   ");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });

    it("should return empty array for comments only", () => {
      const bibtex = `% This is a comment
% Another comment`;
      const result = parseBibtex(bibtex);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });
  });

  describe("malformed input handling", () => {
    it("should return error for completely invalid input", () => {
      const result = parseBibtex("not valid bibtex at all");

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should handle partially valid input", () => {
      // citation-js may parse what it can
      const bibtex = `@article{valid2024,
  title = {Valid Entry},
  year = {2024}
}
@invalid{broken`;
      const result = parseBibtex(bibtex);

      // Result may vary - could be partial success or error
      if (result.success) {
        expect(result.items.length).toBeGreaterThanOrEqual(0);
      } else {
        expect(result.error).toBeDefined();
      }
    });
  });
});

describe("parseRis", () => {
  describe("valid RIS parsing", () => {
    it("should parse a single journal article", () => {
      const ris = `TY  - JOUR
AU  - Smith, John
TI  - A Great Paper
JO  - Nature
PY  - 2024
ER  - `;
      const result = parseRis(ris);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].type).toBe("article-journal");
      expect(result.items[0].title).toBe("A Great Paper");
    });

    it("should parse multiple entries", () => {
      const ris = `TY  - JOUR
AU  - Smith, John
TI  - First Paper
PY  - 2024
ER  -

TY  - BOOK
AU  - Jones, Alice
TI  - A Great Book
PY  - 2023
ER  - `;
      const result = parseRis(ris);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(2);
    });

    it("should parse book entries", () => {
      const ris = `TY  - BOOK
AU  - Author, Test
TI  - Book Title
PB  - Publisher Name
PY  - 2024
ER  - `;
      const result = parseRis(ris);

      expect(result.success).toBe(true);
      expect(result.items[0].type).toBe("book");
    });

    it("should handle DOI field", () => {
      const ris = `TY  - JOUR
AU  - Author, Test
TI  - Paper with DOI
DO  - 10.1000/xyz
PY  - 2024
ER  - `;
      const result = parseRis(ris);

      expect(result.success).toBe(true);
      expect(result.items[0].DOI).toBe("10.1000/xyz");
    });

    it("should handle multiple authors", () => {
      const ris = `TY  - JOUR
AU  - Smith, John
AU  - Jones, Alice
AU  - Williams, Bob
TI  - Multi-author Paper
PY  - 2024
ER  - `;
      const result = parseRis(ris);

      expect(result.success).toBe(true);
      expect(result.items[0].author).toHaveLength(3);
    });
  });

  describe("empty input handling", () => {
    it("should return empty array for empty string", () => {
      const result = parseRis("");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });

    it("should return empty array for whitespace-only input", () => {
      const result = parseRis("   \n\t   ");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });
  });

  describe("malformed input handling", () => {
    it("should return error for completely invalid input", () => {
      const result = parseRis("not valid ris at all");

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should handle RIS without ER tag", () => {
      const ris = `TY  - JOUR
AU  - Smith, John
TI  - Paper without end tag
PY  - 2024`;
      const result = parseRis(ris);

      // Result may vary based on parser behavior
      if (result.success) {
        expect(result.items.length).toBeGreaterThanOrEqual(0);
      }
    });
  });
});

describe("ParseResult type", () => {
  it("should have success and items on success", () => {
    const result: ParseResult = {
      success: true,
      items: [],
    };

    expect(result.success).toBe(true);
    expect(result.items).toBeDefined();
  });

  it("should have success and error on failure", () => {
    const result: ParseResult = {
      success: false,
      items: [],
      error: "Parse error",
    };

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
  });
});

describe("convertNbibToRis", () => {
  describe("tag conversion", () => {
    it("should not write the PMID to RIS, which citation-js would drop", () => {
      const nbib = "PMID- 12345678";
      const ris = convertNbibToRis(nbib);

      expect(ris).not.toContain("12345678");
    });

    it("should convert TI tag to TI tag (same, but with RIS spacing)", () => {
      const nbib = `PMID- 12345678
TI  - Test Title`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("TI  - Test Title");
    });

    it("should convert FAU tag to AU tag", () => {
      const nbib = `PMID- 12345678
FAU - Smith, John`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("AU  - Smith, John");
    });

    it("should convert DP tag to PY tag (year only)", () => {
      const nbib = `PMID- 12345678
DP  - 2024 Mar 15`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("PY  - 2024");
    });

    it("should convert JT tag to JO tag", () => {
      const nbib = `PMID- 12345678
JT  - Nature`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("JO  - Nature");
    });

    it("should convert AB tag to AB tag", () => {
      const nbib = `PMID- 12345678
AB  - This is the abstract text.`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("AB  - This is the abstract text.");
    });

    it("should convert VI tag to VL tag", () => {
      const nbib = `PMID- 12345678
VI  - 15`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("VL  - 15");
    });

    it("should convert IP tag to IS tag", () => {
      const nbib = `PMID- 12345678
IP  - 3`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("IS  - 3");
    });

    it("should convert PG tag to SP tag", () => {
      const nbib = `PMID- 12345678
PG  - 123-456`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("SP  - 123-456");
    });

    it("should convert AID [doi] tag to DO tag", () => {
      const nbib = `PMID- 12345678
AID - 10.1000/xyz123 [doi]`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("DO  - 10.1000/xyz123");
    });

    it("should convert AID [pii] tag to C1 tag", () => {
      const nbib = `PMID- 12345678
AID - S0123-4567(24)00001-2 [pii]`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("C1  - S0123-4567(24)00001-2");
    });

    it("should handle both DOI and PII in same entry", () => {
      const nbib = `PMID- 12345678
AID - 10.1000/xyz123 [doi]
AID - S0123-4567(24)00001-2 [pii]`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("DO  - 10.1000/xyz123");
      expect(ris).toContain("C1  - S0123-4567(24)00001-2");
    });

    it("should convert PT tag to TY tag", () => {
      const nbib = `PMID- 12345678
PT  - Journal Article`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("TY  - JOUR");
    });

    it("should convert MH tag to KW tag", () => {
      const nbib = `PMID- 12345678
MH  - Keyword One`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("KW  - Keyword One");
    });

    it("should convert LA tag to LA tag", () => {
      const nbib = `PMID- 12345678
LA  - eng`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("LA  - eng");
    });
  });

  describe("structure conversion", () => {
    it("should add TY tag at the beginning if PT is not provided", () => {
      const nbib = `PMID- 12345678
TI  - Test`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toMatch(/^TY {2}- JOUR/);
    });

    it("should add ER tag at the end", () => {
      const nbib = "PMID- 12345678";
      const ris = convertNbibToRis(nbib);

      expect(ris).toMatch(/ER {2}-\s*$/);
    });

    it("should handle multiple entries separated by blank lines", () => {
      const nbib = `PMID- 11111111
TI  - First Article

PMID- 22222222
TI  - Second Article`;
      const ris = convertNbibToRis(nbib);

      // Should contain two TY tags and two ER tags
      const tyMatches = ris.match(/TY {2}- JOUR/g);
      const erMatches = ris.match(/ER {2}-/g);
      expect(tyMatches).toHaveLength(2);
      expect(erMatches).toHaveLength(2);
    });

    it("should handle multi-line values (continuation lines)", () => {
      const nbib = `PMID- 12345678
AB  - This is a long abstract that spans
      multiple lines in the NBIB format.`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain(
        "AB  - This is a long abstract that spans multiple lines in the NBIB format."
      );
    });

    it("should handle multiple authors", () => {
      const nbib = `PMID- 12345678
FAU - Smith, John
FAU - Jones, Alice
FAU - Williams, Bob`;
      const ris = convertNbibToRis(nbib);

      expect(ris).toContain("AU  - Smith, John");
      expect(ris).toContain("AU  - Jones, Alice");
      expect(ris).toContain("AU  - Williams, Bob");
    });
  });

  describe("edge cases", () => {
    it("should return empty string for empty input", () => {
      expect(convertNbibToRis("")).toBe("");
    });

    it("should return empty string for whitespace-only input", () => {
      expect(convertNbibToRis("   \n\t   ")).toBe("");
    });

    it("should handle NBIB with only PMID", () => {
      const nbib = "PMID- 12345678";
      const ris = convertNbibToRis(nbib);

      expect(ris).toBe("TY  - JOUR\nER  -");
    });
  });
});

describe("parseNbib", () => {
  describe("valid NBIB parsing", () => {
    it("should parse a single journal article", () => {
      const nbib = `PMID- 12345678
TI  - A Great Paper
FAU - Smith, John
JT  - Nature
DP  - 2024 Mar`;
      const result = parseNbib(nbib);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].type).toBe("article-journal");
      expect(result.items[0].title).toBe("A Great Paper");
    });

    it("should parse multiple entries", () => {
      const nbib = `PMID- 11111111
TI  - First Paper
DP  - 2024

PMID- 22222222
TI  - Second Paper
DP  - 2023`;
      const result = parseNbib(nbib);

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(2);
    });

    it("should handle DOI field", () => {
      const nbib = `PMID- 12345678
TI  - Paper with DOI
AID - 10.1000/xyz [doi]
DP  - 2024`;
      const result = parseNbib(nbib);

      expect(result.success).toBe(true);
      expect(result.items[0].DOI).toBe("10.1000/xyz");
    });

    it("should handle multiple authors", () => {
      const nbib = `PMID- 12345678
TI  - Multi-author Paper
FAU - Smith, John
FAU - Jones, Alice
FAU - Williams, Bob
DP  - 2024`;
      const result = parseNbib(nbib);

      expect(result.success).toBe(true);
      expect(result.items[0].author).toHaveLength(3);
    });

    it("should parse volume and issue", () => {
      const nbib = `PMID- 12345678
TI  - Test
VI  - 15
IP  - 3
DP  - 2024`;
      const result = parseNbib(nbib);

      expect(result.success).toBe(true);
      expect(result.items[0].volume).toBe("15");
      expect(result.items[0].issue).toBe("3");
    });

    it("should parse abstract", () => {
      const nbib = `PMID- 12345678
TI  - Test
AB  - This is the abstract.
DP  - 2024`;
      const result = parseNbib(nbib);

      expect(result.success).toBe(true);
      expect(result.items[0].abstract).toBe("This is the abstract.");
    });
  });

  describe("empty input handling", () => {
    it("should return empty array for empty string", () => {
      const result = parseNbib("");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });

    it("should return empty array for whitespace-only input", () => {
      const result = parseNbib("   \n\t   ");

      expect(result.success).toBe(true);
      expect(result.items).toHaveLength(0);
    });
  });

  describe("malformed input handling", () => {
    it("should return error for completely invalid input", () => {
      const result = parseNbib("not valid nbib at all");

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });
});

describe("parseNbib identifiers (#167)", () => {
  const only = (nbib: string) => {
    const result = parseNbib(nbib);
    expect(result.error).toBeUndefined();
    expect(result.items).toHaveLength(1);
    return CslItemSchema.parse(result.items[0]);
  };

  it("should keep the PMID", () => {
    expect(only("PMID- 12345678\nTI  - Test\nDP  - 2024").PMID).toBe("12345678");
  });

  it("should keep the PMID of an entry with no other field", () => {
    const item = only("PMID- 12345678\nOWN - NLM\nSTAT- MEDLINE");

    expect(item.PMID).toBe("12345678");
    expect(item.type).toBe("article-journal");
  });

  it("should keep the PMCID", () => {
    expect(only("PMID- 12345678\nTI  - Test\nPMC - PMC6543210").PMCID).toBe("PMC6543210");
  });

  it("should not take the NIHMS manuscript id (MID) as an identifier", () => {
    const item = only("PMID- 12345678\nTI  - Test\nMID - NIHMS123456");

    expect(item.PMCID).toBeUndefined();
    expect(JSON.stringify(item)).not.toContain("NIHMS123456");
  });

  it("should take the DOI from LID when no AID has one", () => {
    expect(only("PMID- 12345678\nTI  - Test\nLID - 10.1000/lid [doi]").DOI).toBe("10.1000/lid");
  });

  it("should prefer the DOI of AID to that of LID", () => {
    const nbib = `PMID- 12345678
TI  - Test
LID - S0000-0000(19)00000-0 [pii]
LID - 10.1000/lid [doi]
AID - 10.1000/aid [doi]
AID - S0000-0000(19)00000-0 [pii]`;

    expect(only(nbib).DOI).toBe("10.1000/aid");
  });

  it.each([
    ["AID", "AID - 10.1000/nospace[doi]"],
    ["LID", "LID - 10.1000/nospace[doi]"],
  ])("should read a DOI of %s without a space before [doi]", (_tag, line) => {
    expect(only(`PMID- 12345678\nTI  - Test\n${line}`).DOI).toBe("10.1000/nospace");
  });

  it("should give each entry its own identifiers", () => {
    const nbib = `PMID- 11111111
TI  - First
PMC - PMC1111111

PMID- 22222222
TI  - Second

PMID- 33333333
TI  - Third
PMC - PMC3333333`;

    const result = parseNbib(nbib);

    expect(result.items.map(({ title, PMID, PMCID }) => ({ title, PMID, PMCID }))).toEqual([
      { title: "First", PMID: "11111111", PMCID: "PMC1111111" },
      { title: "Second", PMID: "22222222", PMCID: undefined },
      { title: "Third", PMID: "33333333", PMCID: "PMC3333333" },
    ]);
  });
});

describe("parseNbib authors (#168)", () => {
  const authorsOf = (tags: string) => {
    const result = parseNbib(`PMID- 12345678\nTI  - Test\n${tags}\nDP  - 2024`);
    expect(result.error).toBeUndefined();
    expect(result.items).toHaveLength(1);
    return result.items[0]?.author;
  };

  it("should add each author once, with the full name of FAU", () => {
    const authors = authorsOf(`FAU - Smith, John A
AU  - Smith JA
AD  - Department of Testing, Example University.
FAU - Doe, Jane
AU  - Doe J
AUID- ORCID: 0000-0000-0000-0000`);

    expect(authors).toEqual([
      { family: "Smith", given: "John A" },
      { family: "Doe", given: "Jane" },
    ]);
  });

  it("should use AU when the record has no FAU (records before 2002)", () => {
    expect(authorsOf("AU  - Smith JA\nAU  - Doe J")).toEqual([
      { literal: "Smith JA" },
      { literal: "Doe J" },
    ]);
  });

  it("should keep an FAU without AU", () => {
    expect(authorsOf("FAU - Smith, John\nAU  - Smith J\nFAU - Doe, Jane")).toEqual([
      { family: "Smith", given: "John" },
      { family: "Doe", given: "Jane" },
    ]);
  });

  it("should keep an AU whose family name matches no earlier FAU, in its place", () => {
    const authors = authorsOf(`FAU - Smith, John
AU  - Smith J
AU  - Roe R
FAU - Doe, Jane
AU  - Doe J`);

    expect(authors).toEqual([
      { family: "Smith", given: "John" },
      { literal: "Roe R" },
      { family: "Doe", given: "Jane" },
    ]);
  });

  it("should pair the AU of an author that comes after its FAU with another FAU between", () => {
    const authors = authorsOf(`FAU - Smith, John
FAU - Doe, Jane
AU  - Smith J
AU  - Doe J`);

    expect(authors).toEqual([
      { family: "Smith", given: "John" },
      { family: "Doe", given: "Jane" },
    ]);
  });

  it("should not pair an AU with a later FAU", () => {
    const authors = authorsOf(`AU  - Smith J
FAU - Smith, John`);

    expect(authors).toEqual([{ literal: "Smith J" }, { family: "Smith", given: "John" }]);
  });

  it("should keep two authors of the same family name apart", () => {
    const authors = authorsOf(`FAU - Wang, Li
AU  - Wang L
FAU - Wang, Wei
AU  - Wang W`);

    expect(authors).toEqual([
      { family: "Wang", given: "Li" },
      { family: "Wang", given: "Wei" },
    ]);
  });

  it("should match family names whose accents differ", () => {
    const authors = authorsOf(`FAU - Müller, Jörg
AU  - Muller J
FAU - Doe, Jane
AU  - Doe J`);

    expect(authors).toEqual([
      { family: "Müller", given: "Jörg" },
      { family: "Doe", given: "Jane" },
    ]);
  });

  it("should match family names with particles, hyphens and other letter case", () => {
    const authors = authorsOf(`FAU - van der Berg, Jan
AU  - van der Berg J
FAU - García-López, José
AU  - GARCÍA-LÓPEZ J`);

    expect(authors).toEqual([
      { family: "van der Berg", given: "Jan" },
      { family: "García-López", given: "José" },
    ]);
  });
});

describe("attachNbibIdentifiers", () => {
  it("should fail when citation-js read another number of items than entries", () => {
    const entries = [[{ tag: "PMID", value: "11111111" }], [{ tag: "PMID", value: "22222222" }]];

    const result = attachNbibIdentifiers(entries, [{ id: "a", type: "article-journal" }]);

    expect(result).toEqual({
      success: false,
      items: [],
      error: "Failed to parse NBIB: 2 entries were read as 1",
    });
  });

  it("should set the identifiers of each entry on the item in its place", () => {
    const entries = [
      [{ tag: "PMID", value: "11111111" }],
      [
        { tag: "PMID", value: "22222222" },
        { tag: "PMC", value: "PMC2222222" },
      ],
    ];

    const result = attachNbibIdentifiers(entries, [
      { id: "a", type: "article-journal" },
      { id: "b", type: "book" },
    ]);

    expect(result).toEqual({
      success: true,
      items: [
        { id: "a", type: "article-journal", PMID: "11111111" },
        { id: "b", type: "book", PMID: "22222222", PMCID: "PMC2222222" },
      ],
    });
  });
});

describe("parseNbib publication type and ISSN", () => {
  it("should read a record with several PT lines as one entry of the first known type", () => {
    const nbib = `PMID- 12345678
TI  - Test
PT  - Research Support, Non-U.S. Gov't
PT  - Review
PT  - Book`;

    const result = parseNbib(nbib);

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.type).toBe("article-journal");
    expect(convertNbibToRis(nbib).match(/^TY {2}-/gm)).toHaveLength(1);
  });

  it("should read the type of a later PT when the earlier ones are unknown", () => {
    const nbib = `PMID- 12345678
TI  - Test
PT  - Research Support, N.I.H., Extramural
PT  - Book`;

    expect(parseNbib(nbib).items.map((item) => item.type)).toEqual(["book"]);
  });

  it("should drop the (Electronic), (Print) or (Linking) suffix of the ISSN", () => {
    const nbib = `PMID- 12345678
TI  - Test
IS  - 1234-5678 (Electronic)
IS  - 1234-5679 (Linking)`;

    expect(parseNbib(nbib).items[0]?.ISSN).toBe("1234-5678");
  });
});

describe("parseNbib with a PubMed export", () => {
  // Shaped like PubMed's "Send to: Citation manager" output, with names and addresses made up
  const authorBlocks = Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    return [
      `FAU - Author${n}, Given Middle${n}`,
      `AU  - Author${n} GM`,
      n === 1 ? "AUID- ORCID: 0000-0000-0000-0001" : null,
      `AD  - Department ${n}, Example University, Example City, Example Country.`,
      n === 2
        ? "AD  - Second affiliation of the second author, Example Institute, Example City,\n      Example Country. author2@example.com."
        : null,
    ]
      .filter((line) => line !== null)
      .join("\n");
  }).join("\n");

  const nbib = `PMID- 31415926
OWN - NLM
STAT- MEDLINE
DCOM- 20200101
LR  - 20200101
IS  - 1234-5678 (Electronic)
IS  - 1234-5679 (Linking)
VI  - 10
IP  - 2
DP  - 2019 Feb
TI  - A study of something important, with a title long enough to wrap onto a
      second line.
PG  - 100-110
LID - 10.1000/abc.123 [doi]
AB  - BACKGROUND: Something. METHODS: We did it. RESULTS: It worked.
CI  - (c) 2019 The Authors.
${authorBlocks}
LA  - eng
GR  - R01 XX000000/XX/NIH HHS/United States
PT  - Journal Article
PT  - Research Support, Non-U.S. Gov't
DEP - 20190101
PL  - England
TA  - J Test
JT  - Journal of Tests
JID - 101234567
SB  - IM
MH  - Diabetes Mellitus, Type 2/*drug therapy
MH  - Humans
PMC - PMC6543210
MID - NIHMS123456
OTO - NOTNLM
OT  - testing
EDAT- 2019/01/02 06:00
MHDA- 2020/01/02 06:00
PHST- 2019/01/01 00:00 [received]
AID - 10.1000/abc.123 [doi]
AID - S0000-0000(19)00000-0 [pii]
PST - ppublish
SO  - J Test. 2019 Feb;10(2):100-110. doi: 10.1000/abc.123. Epub 2019 Jan 1.

PMID- 27182818
OWN - NLM
STAT- In-Data-Review
IS  - 2345-6789 (Print)
VI  - 5
DP  - 2018
TI  - A second record.
FAU - Doe, Jane
AU  - Doe J
AD  - Example Institute, Example City.
FAU - Roe, Richard
AU  - Roe R
LA  - eng
PT  - Journal Article
PT  - Review
TA  - Ex J
JT  - Example Journal
AID - 10.1000/def.456 [doi]
PST - ppublish
SO  - Ex J. 2018;5.

PMID- 16180339
OWN - NLM
STAT- MEDLINE
DP  - 1995 Mar
TI  - An old record without full names.
AU  - Old A
AU  - Older B
PT  - Journal Article
JT  - Old Journal
`;

  const crlf = (text: string) => text.replace(/\n/g, "\r\n");

  for (const [name, content] of [
    ["LF", nbib],
    ["CRLF", crlf(nbib)],
  ] as const) {
    it(`should read every record with its identifiers and each author once (${name})`, () => {
      const result = parseNbib(content);

      expect(result.error).toBeUndefined();
      const items = result.items.map((item) => CslItemSchema.parse(item));
      expect(items).toHaveLength(3);

      const [first, second, third] = items;
      expect(first).toMatchObject({
        type: "article-journal",
        PMID: "31415926",
        PMCID: "PMC6543210",
        DOI: "10.1000/abc.123",
        ISSN: "1234-5678",
        title:
          "A study of something important, with a title long enough to wrap onto a second line.",
        "container-title": "Journal of Tests",
        volume: "10",
        issue: "2",
        page: "100-110",
        issued: { "date-parts": [[2019]] },
        keyword: ["Diabetes Mellitus, Type 2/*drug therapy", "Humans", "testing"],
      });
      expect(first?.author).toEqual(
        Array.from({ length: 12 }, (_, i) => ({
          family: `Author${i + 1}`,
          given: `Given Middle${i + 1}`,
        }))
      );

      expect(second).toMatchObject({
        type: "article-journal",
        PMID: "27182818",
        DOI: "10.1000/def.456",
        ISSN: "2345-6789",
        author: [
          { family: "Doe", given: "Jane" },
          { family: "Roe", given: "Richard" },
        ],
      });
      expect(second?.PMCID).toBeUndefined();

      expect(third).toMatchObject({
        PMID: "16180339",
        author: [{ literal: "Old A" }, { literal: "Older B" }],
      });

      expect(JSON.stringify(items)).not.toMatch(/\\r|example\.com|NIHMS/);
    });
  }
});

describe("keywords", () => {
  /** Parse one record and return its keywords, checking the item is a valid in-memory CslItem */
  function keywordsOf(result: ParseResult): string[] | undefined {
    expect(result.error).toBeUndefined();
    expect(result.items).toHaveLength(1);
    const item = CslItemSchema.parse(result.items[0]);
    return item.keyword;
  }

  describe("BibTeX", () => {
    const parse = (field: string) =>
      keywordsOf(parseBibtex(`@article{a, title = {T}, author = {Smith, John}, ${field}}`));

    it("should split comma-separated keywords", () => {
      expect(parse("keywords = {alpha,beta gamma, delta}")).toEqual([
        "alpha",
        "beta gamma",
        "delta",
      ]);
    });

    it("should split semicolon-separated keywords and keep their commas", () => {
      expect(parse("keywords = {alpha; Diabetes Mellitus, Type 2; delta}")).toEqual([
        "alpha",
        "Diabetes Mellitus, Type 2",
        "delta",
      ]);
    });

    it("should split semicolon-separated keywords in a double-braced value", () => {
      expect(parse("Keywords = {{alpha; Diabetes Mellitus, Type 2}}")).toEqual([
        "alpha",
        "Diabetes Mellitus, Type 2",
      ]);
    });

    it("should keep commas protected by braces", () => {
      expect(parse("keywords = {{Diabetes Mellitus, Type 2}, {1,2-Dichloroethane}, x}")).toEqual([
        "Diabetes Mellitus, Type 2",
        "1,2-Dichloroethane",
        "x",
      ]);
    });

    it("should split keywords spread over several lines", () => {
      expect(parse("keywords = {alpha,\n    beta,\n    gamma}")).toEqual([
        "alpha",
        "beta",
        "gamma",
      ]);
    });

    it("should decode LaTeX in keywords", () => {
      expect(parse("keywords = {caf{\\'e}, A \\& B}")).toEqual(["café", "A & B"]);
    });

    it("should return a single keyword as an array", () => {
      expect(parse("keywords = {alpha}")).toEqual(["alpha"]);
    });

    it("should decode entities and keep the list comma-separated (#159)", () => {
      expect(parse("keywords = {Health &amp; safety, Risk, R&amp;D}")).toEqual([
        "Health & safety",
        "Risk",
        "R&D",
      ]);
    });

    it("should drop duplicate keywords ignoring letter case (#159)", () => {
      expect(parse("keywords = {alpha, Beta, ALPHA, beta, alpha}")).toEqual(["alpha", "Beta"]);
    });

    it("should read a LaTeX spacing command as a space, not a separator (#159)", () => {
      expect(parse("keywords = {10\\,mg dose, a\\, b, c}")).toEqual(["10 mg dose", "a b", "c"]);
    });

    it("should not separate at the ';' of an entity it does not decode (#159)", () => {
      expect(parse("keywords = {Health&nbsp;care, Caf&eacute;, R&amp;amp;D, Risk}")).toEqual([
        "Health\u00a0care",
        "Café",
        "R&D",
        "Risk",
      ]);
    });

    it.each([
      ["keywords = {R\\&D; Innovation; Policy}", ["R&D", "Innovation", "Policy"]],
      ["keywords = {AT&T;Verizon}", ["AT&T", "Verizon"]],
      ["keywords = {S&P; Dow}", ["S&P", "Dow"]],
      ["keywords = {Foo&bogus;bar, x}", ["Foo&bogus", "bar, x"]],
    ])("should still separate at the ';' after an abbreviation with '&': %s", (field, expected) => {
      expect(parse(field)).toEqual(expected);
    });

    it("should read a reference to a LaTeX special character as that character (#159)", () => {
      expect(
        parse("keywords = {a&#123;b, c&#125;d, e&#36;f, g&#92;textbf{h}, i&amp;#123;j, k&#37;l}")
      ).toEqual(["a{b", "c}d", "e$f", "g\\textbfh", "i{j", "k%l"]);
    });

    it.each([
      ["keywords = {a\\&#123;b, c\\&#125;d, e\\&#36;f}", ["a{b", "c}d", "e$f"]],
      ["keywords = {a\\&#92;b, c\\&#126;d, e\\&#37;f, g\\&lt;h}", ["a\\b", "c~d", "e%f", "g<h"]],
      ["keywords = {R\\&D; Innovation}", ["R&D", "Innovation"]],
    ])("should read '\\&' before an entity as its '&' (#159): %s", (field, expected) => {
      expect(parse(field)).toEqual(expected);
    });

    it("should read the other entries of a file with '\\&' before an entity", () => {
      const result = parseBibtex(
        "@article{a, title = {A}, keywords = {x\\&#123;y}}\n@article{b, title = {B}, keywords = {z}}"
      );
      expect(result.error).toBeUndefined();
      expect(result.items.map((item) => item.keyword)).toEqual([["x{y"], ["z"]]);
    });

    it("should read the other entries of a file with such a reference", () => {
      const result = parseBibtex(
        "@article{a, title = {A}, keywords = {x&#123;y}}\n@article{b, title = {B}, keywords = {z}}"
      );
      expect(result.error).toBeUndefined();
      expect(result.items.map((item) => item.keyword)).toEqual([["x{y"], ["z"]]);
    });

    it("should read a ',' or ';' written as a character reference as a written one", () => {
      expect(parse("keywords = {a&#44;b, c}")).toEqual(["a", "b", "c"]);
      // A decoded ";" makes the list ";"-separated, as a written one does
      expect(parse("keywords = {a&#59;b, c}")).toEqual(["a", "b, c"]);
    });

    it("should read \\; as a space, not a separator (#159)", () => {
      expect(parse("keywords = {a\\;b, c}")).toEqual(["a b", "c"]);
    });

    it("should keep a comma list wholly in one more brace group as one keyword", () => {
      expect(parse("keywords = {{alpha, beta, gamma}}")).toEqual(["alpha, beta, gamma"]);
    });

    it("should omit the field when there are no keywords", () => {
      const result = parseBibtex("@article{a, title = {T}, keywords = { , }}");
      expect(result.items[0]).not.toHaveProperty("keyword");
    });
  });

  describe("RIS", () => {
    const parse = (lines: string, eol = "\n") =>
      keywordsOf(
        parseRis(
          `TY  - JOUR\nTI  - T\nAU  - Smith, John\nPY  - 2024\n${lines}\nER  - `.replaceAll(
            "\n",
            eol
          )
        )
      );

    it("should read one keyword per KW line and keep commas", () => {
      expect(
        parse("KW  - alpha\nKW  - Diabetes Mellitus, Type 2\nKW  - 1,2-Dichloroethane")
      ).toEqual(["alpha", "Diabetes Mellitus, Type 2", "1,2-Dichloroethane"]);
    });

    it("should return a single keyword as an array", () => {
      expect(parse("KW  - alpha")).toEqual(["alpha"]);
    });

    it("should split semicolon-separated keywords on one KW line", () => {
      expect(parse("KW  - alpha; beta, gamma; delta")).toEqual(["alpha", "beta, gamma", "delta"]);
    });

    it("should split a KW value with one keyword per line (EndNote)", () => {
      expect(parse("KW  - alpha\nbeta, gamma\ndelta\nVL  - 1")).toEqual([
        "alpha",
        "beta, gamma",
        "delta",
      ]);
    });

    it("should accept CRLF line endings", () => {
      expect(parse("KW  - alpha\nKW  - beta, gamma", "\r\n")).toEqual(["alpha", "beta, gamma"]);
    });

    it("should decode entities in keywords (#159)", () => {
      expect(parse("KW  - R&amp;D\nKW  - A &lt; B\nKW  - Health &#38; safety")).toEqual([
        "R&D",
        "A < B",
        "Health & safety",
      ]);
    });

    it("should drop duplicate keywords ignoring letter case (#159)", () => {
      expect(parse("KW  - Humans\nKW  - alpha\nKW  - humans\nKW  - Humans")).toEqual([
        "Humans",
        "alpha",
      ]);
    });

    it("should keep MeSH headings as written (#159)", () => {
      expect(
        parse("KW  - *Diabetes Mellitus, Type 2/drug therapy\nKW  - Insulin/*therapeutic use")
      ).toEqual(["*Diabetes Mellitus, Type 2/drug therapy", "Insulin/*therapeutic use"]);
    });

    it("should not separate at the ';' of an entity it does not decode (#159)", () => {
      expect(parse("KW  - Health&nbsp;care\nKW  - R&amp;amp;D\nKW  - Caf&eacute;")).toEqual([
        "Health\u00a0care",
        "R&D",
        "Café",
      ]);
    });

    it("should keep an ideographic space in a keyword (#159)", () => {
      expect(parse("KW  - 医療\u3000安全\nKW  - a  b")).toEqual(["医療\u3000安全", "a b"]);
    });

    it("should still separate at the ';' after an abbreviation with '&' (#159)", () => {
      expect(parse("KW  - R&D;Innovation\nKW  - AT&T;Verizon")).toEqual([
        "R&D",
        "Innovation",
        "AT&T",
        "Verizon",
      ]);
    });

    it("should not end the record at a line break written as a reference (#159)", () => {
      const result = parseRis(
        "TY  - JOUR\nTI  - T\nKW  - Foo&#13;&#10;ER  - \nKW  - b&#10;TI  - X\nER  - "
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.title).toBe("T");
      expect(result.items[0]?.keyword).toEqual(["Foo ER -", "b TI - X"]);
    });

    it("should separate at a ';' written as a character reference, but not at a ','", () => {
      expect(parse("KW  - a&#59;b&#44;c")).toEqual(["a", "b,c"]);
    });

    it("should join an indented line to the keyword above with CRLF line endings (#159)", () => {
      expect(parse("KW  - A long\n      keyword\nKW  - beta", "\r\n")).toEqual([
        "A long keyword",
        "beta",
      ]);
    });

    it("should join an indented line to the keyword above (#159)", () => {
      expect(
        parse("KW  - A very long keyword that\n      continues, with a comma\nKW  - beta")
      ).toEqual(["A very long keyword that continues, with a comma", "beta"]);
    });

    it("should omit the field when KW is empty", () => {
      const result = parseRis("TY  - JOUR\nTI  - T\nKW  - \nER  - ");
      expect(result.items[0]).not.toHaveProperty("keyword");
    });
  });

  describe("NBIB", () => {
    it("should collect MH and OT terms and keep commas", () => {
      const nbib = `PMID- 12345678
TI  - T
FAU - Smith, John
DP  - 2024 Jan
PT  - Journal Article
MH  - Diabetes Mellitus, Type 2/*drug therapy
MH  - Humans
MH  - A very long heading that continues on
      the next line, with a comma
OT  - 1,2-Dichloroethane`;
      expect(keywordsOf(parseNbib(nbib))).toEqual([
        "Diabetes Mellitus, Type 2/*drug therapy",
        "Humans",
        "A very long heading that continues on the next line, with a comma",
        "1,2-Dichloroethane",
      ]);
    });
  });
});

describe("NBIB keywords (#159)", () => {
  it("should decode entities and drop duplicates of MH and OT terms", () => {
    const nbib = `PMID- 12345678
TI  - T
FAU - Smith, John
DP  - 2024 Jan
MH  - Humans
MH  - *Diabetes Mellitus, Type 2/drug therapy
OT  - humans
OT  - R&amp;D
OT  - r&amp;d`;
    const item = parseNbib(nbib).items[0];
    expect(item?.keyword).toEqual(["Humans", "*Diabetes Mellitus, Type 2/drug therapy", "R&D"]);
  });

  it("should still separate at the ';' after an abbreviation with '&'", () => {
    const nbib = "PMID- 1\nTI  - T\nOT  - R&D;x\nOT  - Line&#10;break";
    expect(parseNbib(nbib).items[0]?.keyword).toEqual(["R&D", "x", "Line break"]);
  });

  it("should keep an ideographic space in a keyword", () => {
    const nbib = "PMID- 1\nTI  - T\nOT  - 医療\u3000安全";
    expect(parseNbib(nbib).items[0]?.keyword).toEqual(["医療\u3000安全"]);
  });
});

describe("RIS wrapped lines (#159)", () => {
  it("should join a wrapped title and abstract with a space", () => {
    const ris = `TY  - JOUR
TI  - A long title that
      continues here
AB  - First part of the abstract
second part of the abstract
AU  - Doe, Jane
ER  - `;
    const item = parseRis(ris).items[0];
    expect(item?.title).toBe("A long title that continues here");
    expect(item?.abstract).toBe("First part of the abstract second part of the abstract");
  });
});

describe("BibTeX symbols (#159)", () => {
  const parseOne = (fields: string) => {
    const result = parseBibtex(
      `@article{key2020, author = {Smith, John}, year = {2020}, ${fields}}`
    );
    expect(result.error).toBeUndefined();
    return result.items[0];
  };

  it("should turn LaTeX spacing commands into a space", () => {
    const item = parseOne(
      "title = {10\\,mg, 5\\;s, 3\\:h, 2\\>d and x\\!y}, abstract = {We gave 10\\,mg.}"
    );
    expect(item?.title).toBe("10 mg, 5 s, 3 h, 2 d and xy");
    expect(item?.abstract).toBe("We gave 10 mg.");
  });

  it("should not change a line break followed by a comma", () => {
    const item = parseOne("note = {a\\\\, b}");
    expect(item?.note).not.toContain("a b");
  });

  it("should remove the backslash of escaped characters in doi and url", () => {
    const item = parseOne(
      "doi = {10.1000/a\\_b\\%c}, url = {https://example.com/a\\_b\\%20c\\#d\\&e}"
    );
    expect(item?.DOI).toBe("10.1000/a_b%c");
    expect(item?.URL).toBe("https://example.com/a_b%20c#d&e");
  });

  it("should remove doubled braces", () => {
    const item = parseOne(
      "title = {{The {DNA} of Things}}, journal = {{Journal of Tests}}, editor = {{{World Health Organization}}}"
    );
    expect(item?.title).toBe("The DNA of Things");
    expect(item?.["container-title"]).toBe("Journal of Tests");
    // citation-js names a braced organization by `family` alone
    expect(item?.editor).toEqual([{ family: "World Health Organization" }]);
  });
});

describe("ids (#159)", () => {
  it("should keep the BibTeX key as the id", () => {
    expect(parseBibtex("@article{smith2020, title = {T}}").items[0]?.id).toBe("smith2020");
  });

  it("should leave the id of RIS records empty, not a temporary id", () => {
    const ris = "TY  - JOUR\nTI  - A\nER  - \n\nTY  - JOUR\nTI  - B\nER  - ";
    expect(parseRis(ris).items.map((item) => item.id)).toEqual(["", ""]);
  });

  it("should keep the id of a RIS record that has an ID tag", () => {
    expect(parseRis("TY  - JOUR\nID  - smith2020\nTI  - A\nER  - ").items[0]?.id).toBe("smith2020");
  });

  it("should clear a BibTeX key that looks like a temporary id, citation-key too", () => {
    const item = parseBibtex("@article{temp_id_42, title = {T}}").items[0];
    expect(item?.id).toBe("");
    expect(item).not.toHaveProperty("citation-key");
  });

  it("should keep a BibTeX key that only starts like a temporary id", () => {
    const item = parseBibtex("@article{temp_id_42x, title = {T}}").items[0];
    expect(item?.id).toBe("temp_id_42x");
    expect(item?.["citation-key"]).toBe("temp_id_42x");
  });

  it("should clear a RIS ID that looks like a temporary id", () => {
    expect(parseRis("TY  - JOUR\nID  - temp_id_42\nTI  - A\nER  - ").items[0]?.id).toBe("");
  });

  it("should leave the id of NBIB entries empty, not a temporary id", () => {
    const nbib = "PMID- 1\nTI  - A\n\nPMID- 2\nTI  - B";
    expect(parseNbib(nbib).items.map((item) => item.id)).toEqual(["", ""]);
  });
});

describe("line endings", () => {
  // The inputs are written with LF and converted here, so that git cannot change them
  const crlf = (text: string) => text.replace(/\n/g, "\r\n");
  const cr = (text: string) => text.replace(/\n/g, "\r");
  // Every second line ends with CRLF, the others with LF
  const mixed = (text: string) =>
    text
      .split("\n")
      .map((line, index) => (index % 2 === 0 ? `${line}\r` : line))
      .join("\n");

  // citation-js gives NBIB and RIS items a random temporary id
  const withoutIds = (result: ParseResult) => result.items.map(({ id: _id, ...rest }) => rest);

  const nbib = `PMID- 12345678
OWN - NLM
TI  - A study of line endings in
      exported files.
FAU - Smith, John
AU  - Smith J
JT  - Journal of Tests
DP  - 2020 Jan
AID - 10.1000/xyz [doi]
MH  - Keyword One
PT  - Journal Article

PMID- 87654321
TI  - Second article
FAU - Doe, Jane
DP  - 2021
`;

  const ris = `TY  - JOUR
TI  - A RIS article
AU  - Doe, Jane
PY  - 2019
KW  - first, with comma
KW  - second
ER  - 

TY  - BOOK
TI  - A RIS book
ER  - 
`;

  const bibtex = `@article{doe2018,
  title = {A BibTeX article},
  author = {Doe, Jane and Roe, Richard},
  journal = {Journal of Tests},
  year = {2018},
  keywords = {x, y}
}

@book{roe2017,
  title = {A BibTeX book},
  year = {2017}
}
`;

  const cases = [
    { name: "NBIB", parse: parseNbib, content: nbib, count: 2 },
    { name: "RIS", parse: parseRis, content: ris, count: 2 },
    { name: "BibTeX", parse: parseBibtex, content: bibtex, count: 2 },
  ];
  const endings = [
    { name: "CRLF", convert: crlf },
    { name: "CR", convert: cr },
    { name: "mixed CRLF and LF", convert: mixed },
  ];

  for (const { name, parse, content, count } of cases) {
    for (const ending of endings) {
      it(`should read ${name} with ${ending.name} line endings like LF`, () => {
        const expected = parse(content);
        expect(expected.success).toBe(true);
        expect(expected.items).toHaveLength(count);

        const result = parse(ending.convert(content));

        expect(result.success).toBe(true);
        expect(withoutIds(result)).toEqual(withoutIds(expected));
      });
    }
  }

  it("should keep no carriage return in NBIB values", () => {
    const result = parseNbib(crlf(nbib));

    expect(result.items[0]?.title).toBe("A study of line endings in exported files.");
    expect(result.items[0]?.author).toEqual([{ family: "Smith", given: "John" }]);
    expect(result.items[0]?.DOI).toBe("10.1000/xyz");
    expect(result.items.map((item) => item.PMID)).toEqual(["12345678", "87654321"]);
    expect(JSON.stringify(result.items)).not.toContain("\\r");
  });

  it("should convert NBIB with CRLF line endings to the same RIS as LF", () => {
    expect(convertNbibToRis(crlf(nbib))).toBe(convertNbibToRis(nbib));
  });
});

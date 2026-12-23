import { describe, expect, it } from "vitest";
import { importFromContent } from "./importer.js";
import { parseNbib, parseRis } from "./parser.js";
import { splitRisRecords } from "./ris-records.js";

const titles = (ris: string) => parseRis(ris).items.map((item) => item.title);

/** Results as short text: the title with any warnings, or the error */
async function outcomes(content: string, format: "ris" | "nbib" = "ris") {
  const { results } = await importFromContent(content, format, {});
  return results.map((r) =>
    r.success ? [r.item.title, r.item.type, ...(r.warnings ?? [])] : r.error
  );
}

describe("splitRisRecords", () => {
  it.each([
    ["ER with a trailing space", "TY  - JOUR\nTI  - A\nER  - \nTY  - BOOK\nTI  - B\nER  - "],
    ["ER without one", "TY  - JOUR\nTI  - A\nER  -\nTY  - BOOK\nTI  - B\nER  -"],
    ["no ER", "TY  - JOUR\nTI  - A\nTY  - BOOK\nTI  - B"],
    ["ER twice", "TY  - JOUR\nTI  - A\nER  - \nER  - \nTY  - BOOK\nTI  - B\nER  - "],
  ])("should split records with %s", (_name, ris) => {
    expect(splitRisRecords(ris)).toEqual([
      { type: "JOUR", lines: ["TI  - A"] },
      { type: "BOOK", lines: ["TI  - B"] },
    ]);
  });

  it("should tell an empty TY from a missing one", () => {
    expect(splitRisRecords("TY  -\nTI  - A\nER  -\nTI  - B\nER  -")).toEqual([
      { type: "", lines: ["TI  - A"] },
      { type: undefined, lines: ["TI  - B"] },
    ]);
  });

  it.each([
    ["TY  -JOUR", "JOUR"],
    ["  TY  -JOUR", "JOUR"],
    ["TY  -FOO bar", "FOO bar"],
    ["TY - BOOK", "BOOK"],
    ["TY   -  BOOK", "BOOK"],
    ["TY\t-\tWEB", "WEB"],
    ["TY -", ""],
    ["TY - FOO", "FOO"],
    ["TY-JOUR", "JOUR"],
    ["TY- JOUR", "JOUR"],
  ])("should start a record at the malformed line %j", (line, type) => {
    const second = { type, lines: ["TI  - B"] };
    for (const end of ["", "ER  -\n"]) {
      expect(splitRisRecords(`TY  - JOUR\nTI  - A\n${end}${line}\nTI  - B`)).toEqual([
        { type: "JOUR", lines: ["TI  - A"] },
        second,
      ]);
    }
  });

  it.each(["TY-5", "TY-FOO", "TY-", "TY - a review", "TY - review", " TY - BOOK", "TYPE - BOOK"])(
    "should leave the wrapped line %j in its value",
    (line) => {
      expect(splitRisRecords(`TY  - JOUR\nAB  - A\n${line}`)).toEqual([
        { type: "JOUR", lines: ["AB  - A", line] },
      ]);
    }
  );

  // Far below a second; the limit is for slow machines
  it("should read long lines fast", () => {
    const spaces = " ".repeat(300_000);
    const lines = [`TY -${spaces}a review`, `TY${spaces}x`, `${spaces}TY  x`];
    const start = performance.now();
    expect(splitRisRecords(["TY  - JOUR", "AB  - A", ...lines].join("\n"))).toEqual([
      { type: "JOUR", lines: ["AB  - A", ...lines] },
    ]);
    expect(splitRisRecords(`TY -${spaces}BOOK${spaces}`)).toEqual([{ type: "BOOK", lines: [] }]);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("should ignore text and empty tags outside the records", () => {
    const ris = "Provider: Example\n\nTY  - JOUR\nTI  - A\nER  -\nEF  -\n\nEnd of file\n";
    expect(splitRisRecords(ris)).toEqual([{ type: "JOUR", lines: ["TI  - A"] }]);
  });
});

describe("RIS records (#190)", () => {
  const twoRecords = (secondType: string, year: string) =>
    `TY  - JOUR\nAU  - Smith, John\nTI  - First\n${year}  - 2020\nER  -\n` +
    `TY  -${secondType}\nAU  - Doe, Jane\nTI  - Second\n${year}  - 2021\nER  -\n`;

  it.each(["DA", "PY"])("should not merge a record with an empty TY into another (%s)", (year) => {
    for (const secondType of ["", " "]) {
      const { items } = parseRis(twoRecords(secondType, year));

      expect(items).toMatchObject([
        {
          type: "article-journal",
          title: "First",
          author: [{ family: "Smith", given: "John" }],
          issued: { "date-parts": [[2020]] },
        },
        {
          type: "document",
          title: "Second",
          author: [{ family: "Doe", given: "Jane" }],
          issued: { "date-parts": [[2021]] },
        },
      ]);
    }
  });

  it("should read the same with CRLF and CR", () => {
    const ris = twoRecords("", "DA");
    expect(parseRis(ris.replaceAll("\n", "\r\n"))).toEqual(parseRis(ris));
    expect(parseRis(ris.replaceAll("\n", "\r"))).toEqual(parseRis(ris));
  });

  it("should name the records without a usable type", async () => {
    const ris = [
      "TY  -\nTI  - A\nER  -",
      "TY  - jour\nTI  - B\nER  -",
      "TY  - FOO\nTI  - C\nT2  - Journal\nER  -",
      "TI  - D\nER  -",
      "TY  - WEB\nTI  - E\nER  -",
    ].join("\n");

    expect(await outcomes(ris)).toEqual([
      ["A", "document", "RIS entry 1 has an empty type (TY), imported as document"],
      ["B", "article-journal"],
      ["C", "document", 'RIS entry 3 has the unknown type "FOO", imported as document'],
      ["D", "document", "RIS entry 4 has no TY line, imported as document"],
      ["E", "webpage"],
    ]);
    expect(parseRis(ris).items[2]?.["container-title"]).toBe("Journal");
  });

  it("should name the tags that are dropped with the type", async () => {
    const tags = "TI  - A\nT2  - B\nIS  - 5\nJA  - J\nVL  - 1\nPY  - 2020\nDO  - 10.1000/x\nLA  -";

    expect(await outcomes(`TY  -\n${tags}\nER  -\nTY  - GEN\n${tags}\nER  -`)).toEqual([
      ["A", "document", "RIS entry 1 has an empty type (TY), imported as document without IS, JA"],
      ["A", "document"],
    ]);
  });

  it("should read an empty TY after a byte order mark", async () => {
    for (const line of ["TY  -", "TY -"]) {
      expect(await outcomes(`\uFEFF${line}\nTI  - A\nER  -`)).toEqual([
        ["A", "document", "RIS entry 1 has an empty type (TY), imported as document"],
      ]);
    }
  });

  it("should report a record that cannot be read and import the others", async () => {
    const ris =
      "TY  - JOUR\nTI  - A\nPY  - 2020\nPY  - 2021\nER  -\n" +
      "TY  - JOUR\nTI  - B\nPY  - 2020\nER  -\n" +
      "TY  - JOUR\nTI  - C\nDO  - 10.1000/a\nDO  - 10.1000/b\nER  -\n" +
      "TY  -\nER  -";

    expect(await outcomes(ris)).toEqual([
      "RIS entry 1: Failed to convert DA,PY to issued (PY given 2 times)",
      ["B", "article-journal"],
      "RIS entry 3: Failed to convert DO to DOI (DO given 2 times)",
      "RIS entry 4 has no fields that could be read",
    ]);
  });

  it("should fail without success when no record can be read", () => {
    const result = parseRis("TY  - JOUR\nPY  - 2020\nPY  - 2021");
    expect(result).toMatchObject({ success: false, items: [] });
    expect(result.error).toContain("Failed to convert DA,PY to issued");
  });

  it("should join wrapped lines within their record, and no text around it", () => {
    const ris =
      "TY  - JOUR\nstray\nTI  - A long\n  title\n\nTY  - JOUR\nKW  - one\ntwo\n\nTY  -\nTI  - C\n\n";
    expect(titles(ris)).toEqual(["A long title", undefined, "C"]);
    expect(parseRis(ris).items[0]?.type).toBe("article-journal");
    expect(parseRis(ris).items[1]?.keyword).toEqual(["one", "two"]);
  });

  it("should read a value that looks like another format", () => {
    expect(titles("TY  - JOUR\nTI  - @article{a, title={x}}\nER  -")).toEqual([
      "@article{a, title={x}}",
    ]);
  });
});

describe("NBIB entries and records (#190)", () => {
  it("should keep one record per entry, with its own identifiers", async () => {
    const nbib = [
      "PMID- 1\nTI  - A\nPT  - Journal Article\nPT  - Review",
      "PMID- 2\nTI  - B\nDP  - 2020\nDP  - 2021",
      "PMID- 3\nPMC - PMC33\nTI  - C",
    ].join("\n\n");

    expect(await outcomes(nbib, "nbib")).toEqual([
      ["A", "article-journal"],
      "NBIB entry 2: Failed to convert DA,PY to issued (PY given 2 times)",
      ["C", "article-journal"],
    ]);
    expect(parseNbib(nbib).items).toMatchObject([
      { title: "A", PMID: "1" },
      { title: "C", PMID: "3", PMCID: "PMC33" },
    ]);
  });
});

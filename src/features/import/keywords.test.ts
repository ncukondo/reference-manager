import { describe, expect, it } from "vitest";
import {
  decodeKeywordEntities,
  prepareBibtexKeywords,
  prepareRisKeywords,
  splitImportedKeywords,
} from "./keywords.js";

describe("splitImportedKeywords", () => {
  it("should split on commas and semicolons and trim each keyword", () => {
    expect(splitImportedKeywords("alpha,beta gamma; delta")).toEqual([
      "alpha",
      "beta gamma",
      "delta",
    ]);
  });

  it("should drop empty keywords", () => {
    expect(splitImportedKeywords("alpha,,beta; ")).toEqual(["alpha", "beta"]);
  });

  it.each([undefined, null, "", " , ; "])("should return undefined for %j", (value) => {
    expect(splitImportedKeywords(value)).toBeUndefined();
  });

  it("should drop duplicates ignoring letter case and keep the first form", () => {
    expect(splitImportedKeywords("Humans; alpha; humans; HUMANS; Alpha; beta")).toEqual([
      "Humans",
      "alpha",
      "beta",
    ]);
  });

  it("should collapse runs of white space inside a keyword", () => {
    expect(splitImportedKeywords("a  b;\tc\u00a0 d")).toEqual(["a b", "c d"]);
  });

  it("should treat keywords that differ only in Unicode form as duplicates", () => {
    expect(splitImportedKeywords("caf\u00e9; cafe\u0301")).toEqual(["caf\u00e9"]);
  });

  it("should treat keywords that differ only in white space as duplicates", () => {
    expect(splitImportedKeywords("machine learning; machine  learning")).toEqual([
      "machine learning",
    ]);
  });
});

describe("decodeKeywordEntities", () => {
  it.each([
    ["R&amp;D", "R&D"],
    ["a &lt; b &gt; c", "a < b > c"],
    ["&quot;x&quot; &apos;y&apos;", "\"x\" 'y'"],
    ["A &#38; B &#x26; C &#X26; D", "A & B & C & D"],
    ["Caf&eacute; &Eacute;cole", "Café École"],
    ["Health&nbsp;care", "Health\u00a0care"],
    ["&alpha;-helix &ndash; &frac12; &sup2;", "α-helix – ½ ²"],
  ])("should decode %j", (input, expected) => {
    expect(decodeKeywordEntities(input)).toBe(expected);
  });

  it.each([
    ["&amp;amp;", "&"],
    ["R&amp;amp;D", "R&D"],
    ["&amp;eacute;", "é"],
  ])("should decode what an entity decodes to again (double encoding): %j", (input, expected) => {
    expect(decodeKeywordEntities(input)).toBe(expected);
  });

  it.each(["AT&T", "a & b", "&#;", "&#xZZ;"])("should leave %j as written", (input) => {
    expect(decodeKeywordEntities(input)).toBe(input);
  });

  it.each([
    ["Foo&bogus;bar", "Foo&bogusbar"],
    ["&AMP;", "&AMP"],
    ["&#1114112;", "&#1114112"],
    ["&#xD800;", "&#xD800"],
    ["&#xDFFF;", "&#xDFFF"],
    ["&#0;", "&#0"],
    ["&#x7;", "&#x7"],
    ["&#x85;", "&#x85"],
  ])("should keep an entity it does not decode without its ';': %j", (input, expected) => {
    expect(decodeKeywordEntities(input)).toBe(expected);
  });
});

describe("prepareBibtexKeywords", () => {
  const split = (raw: string) => splitImportedKeywords(prepareBibtexKeywords(raw));

  it("should leave top-level commas as separators", () => {
    expect(prepareBibtexKeywords("alpha, beta")).toBe("alpha, beta");
  });

  it("should keep commas inside braces", () => {
    expect(split("{Diabetes Mellitus, Type 2}, beta")).toEqual([
      "{Diabetes Mellitus, Type 2}",
      "beta",
    ]);
  });

  it("should keep every comma when semicolons separate the list", () => {
    expect(split("alpha; Diabetes Mellitus, Type 2; beta")).toEqual([
      "alpha",
      "Diabetes Mellitus, Type 2",
      "beta",
    ]);
  });

  it("should decode entities before looking for separators", () => {
    expect(split("Health &amp; safety, Risk, Diabetes")).toEqual([
      "Health & safety",
      "Risk",
      "Diabetes",
    ]);
  });

  it("should not count escaped braces as nesting", () => {
    expect(split("a \\{ b, c")).toEqual(["a \\{ b", "c"]);
    expect(split("{a \\} b, c}, d")).toEqual(["{a \\} b, c}", "d"]);
  });
});

describe("prepareRisKeywords", () => {
  it("should only change KW values", () => {
    const ris = "TY  - JOUR\nAU  - Smith, John\nKW  - alpha\nER  - ";
    expect(prepareRisKeywords(ris)).toBe(ris);
  });

  it("should decode entities in KW values only", () => {
    expect(prepareRisKeywords("TI  - R&amp;D\nKW  - R&amp;D\nKW  - A &lt; B")).toBe(
      "TI  - R&amp;D\nKW  - R&D\nKW  - A < B"
    );
  });

  it("should join an indented line to the keyword above with CRLF line endings", () => {
    expect(prepareRisKeywords("KW  - A long\r\n   keyword\r\nKW  - b")).toBe(
      "KW  - A long keyword\nKW  - b"
    );
  });

  it("should join an indented line to the keyword above (a wrapped line)", () => {
    const ris = "KW  - A very long keyword that\n      continues here\nKW  - beta\nVL  - 1";
    expect(prepareRisKeywords(ris)).toBe(
      "KW  - A very long keyword that continues here\nKW  - beta\nVL  - 1"
    );
  });

  it("should give each line of a multi-line KW value its own tag", () => {
    const ris = "KW  - alpha\nbeta\n\n  gamma\nAB  - first\nsecond";
    expect(prepareRisKeywords(ris)).toBe(
      "KW  - alpha\nKW  - beta\n\nKW  - gamma\nAB  - first\nsecond"
    );
  });
});

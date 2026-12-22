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

  it("should collapse runs of ASCII white space inside a keyword", () => {
    expect(splitImportedKeywords("a  b;\tc\n \r d")).toEqual(["a b", "c d"]);
  });

  it("should keep other spaces as written", () => {
    expect(splitImportedKeywords("医療\u3000安全; a\u00a0b; c\u3000\u3000d")).toEqual([
      "医療\u3000安全",
      "a\u00a0b",
      "c\u3000\u3000d",
    ]);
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

  it.each(["AT&T", "a & b", "&#;", "&#xZZ;", "AT&T;Verizon", "R&D;x", "Foo&bogus;bar", "&AMP;"])(
    "should leave %j as written, so that its ';' still separates",
    (input) => {
      expect(decodeKeywordEntities(input)).toBe(input);
    }
  );

  it.each([
    ["&#1114112;", "&#1114112"],
    ["&#xD800;", "&#xD800"],
    ["&#xDFFF;", "&#xDFFF"],
    ["&#0;", "&#0"],
    ["&#x7;", "&#x7"],
    ["&#x85;", "&#x85"],
  ])(
    "should keep a character reference it does not decode without its ';': %j",
    (input, expected) => {
      expect(decodeKeywordEntities(input)).toBe(expected);
    }
  );

  it.each([
    ["a&#10;b", "a b"],
    ["a&#13;&#10;b", "a  b"],
    ["a&#9;b", "a b"],
    ["a&amp;#10;b", "a b"],
  ])("should decode a tab or line break to a space: %j", (input, expected) => {
    expect(decodeKeywordEntities(input)).toBe(expected);
  });

  it("should pass what it decodes through the given encoder", () => {
    const encode = (char: string) => (char === "{" ? "\\{" : char);
    expect(decodeKeywordEntities("a&#123;b &amp;#123; &amp;", encode)).toBe("a\\{b \\{ &");
  });

  it("should stop after a few rounds of decoding", () => {
    const nested = `&${"amp;".repeat(10_000)}`;
    expect(decodeKeywordEntities(nested)).toBe(`&${"amp;".repeat(10_000 - 4)}`);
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

  it("should write what a reference decodes to as LaTeX when LaTeX would read it otherwise", () => {
    expect(
      prepareBibtexKeywords("a&#123;b&#125;c&#36;d&#92;e&#37;f&#35;g&#95;h&#126;i&#94;j")
    ).toBe("a\\{b\\}c\\$d\\textbackslash{}e\\%f\\#g\\_h\\textasciitilde{}i\\textasciicircum{}j");
  });

  it("should read an escaped '&' right before an entity as the '&' of the entity", () => {
    expect(prepareBibtexKeywords("a\\&#123;b, c\\&#92;d, e\\&lt;f, g\\&#37;h")).toBe(
      "a\\{b, c\\textbackslash{}d, e<f, g\\%h"
    );
  });

  it("should keep an escaped '&' that starts no entity, and a line break before '&'", () => {
    expect(prepareBibtexKeywords("R\\&D, A \\& B, x\\\\&#123;")).toBe("R\\&D, A \\& B, x\\\\\\{");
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

  it("should not turn a character reference into a line break", () => {
    expect(prepareRisKeywords("KW  - Foo&#13;&#10;ER  - \nKW  - b&#10;TI  - X")).toBe(
      "KW  - Foo ER -\nKW  - b TI - X"
    );
  });

  it("should keep spaces other than ASCII white space in KW values", () => {
    expect(prepareRisKeywords("KW  - 医療\u3000安全\nKW  - a\u00a0 \t b")).toBe(
      "KW  - 医療\u3000安全\nKW  - a\u00a0 b"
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

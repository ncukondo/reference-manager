import { describe, expect, it } from "vitest";
import {
  protectBibtexKeywordCommas,
  protectRisKeywordCommas,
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
});

describe("protectBibtexKeywordCommas", () => {
  const split = (raw: string) => splitImportedKeywords(protectBibtexKeywordCommas(raw));

  it("should leave top-level commas as separators", () => {
    expect(protectBibtexKeywordCommas("alpha, beta")).toBe("alpha, beta");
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

  it("should not count escaped braces as nesting", () => {
    expect(split("a \\{ b, c")).toEqual(["a \\{ b", "c"]);
    expect(split("{a \\} b, c}, d")).toEqual(["{a \\} b, c}", "d"]);
  });
});

describe("protectRisKeywordCommas", () => {
  it("should only change KW values", () => {
    const ris = "TY  - JOUR\nAU  - Smith, John\nKW  - alpha\nER  - ";
    expect(protectRisKeywordCommas(ris)).toBe(ris);
  });

  it("should give each line of a multi-line KW value its own tag", () => {
    const ris = "KW  - alpha\nbeta\n\n  gamma\nAB  - first\nsecond";
    expect(protectRisKeywordCommas(ris)).toBe(
      "KW  - alpha\nKW  - beta\n\nKW  - gamma\nAB  - first\nsecond"
    );
  });
});

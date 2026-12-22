import { describe, expect, it } from "vitest";
import { cleanBibtexField, convertLatexSpacing, unescapeVerbatim } from "./bibtex-fields.js";

describe("convertLatexSpacing", () => {
  it.each([
    ["10\\,mg", "10 mg"],
    ["5\\;s 3\\:h 2\\>d", "5 s 3 h 2 d"],
    ["x\\!y", "xy"],
    ["a\\\\, b", "a\\\\, b"],
    ["a\\\\\\,b", "a\\\\ b"],
    ["\\'e \\& \\textit{x}", "\\'e \\& \\textit{x}"],
  ])("should convert %j to %j", (input, expected) => {
    expect(convertLatexSpacing(input)).toBe(expected);
  });
});

describe("unescapeVerbatim", () => {
  it.each([
    ["10.1000/a\\_b", "10.1000/a_b"],
    ["https://example.com/a\\%20b\\#c\\&d\\$e", "https://example.com/a%20b#c&d$e"],
    ["https://example.com/a\\~b", "https://example.com/a\\~b"],
  ])("should convert %j to %j", (input, expected) => {
    expect(unescapeVerbatim(input)).toBe(expected);
  });
});

describe("cleanBibtexField", () => {
  it("should unescape doi and url in any letter case", () => {
    expect(cleanBibtexField("DOI", "10.1/a\\_b")).toBe("10.1/a_b");
    expect(cleanBibtexField("url", "https://example.com/a\\_b")).toBe("https://example.com/a_b");
  });

  it("should not convert spacing in doi and url", () => {
    expect(cleanBibtexField("url", "a\\,b")).toBe("a\\,b");
  });

  it("should convert spacing in other fields only", () => {
    expect(cleanBibtexField("title", "10\\,mg a\\_b")).toBe("10 mg a\\_b");
  });

  it("should return a value that is not a string unchanged", () => {
    expect(cleanBibtexField("year", 2020)).toBe(2020);
  });
});

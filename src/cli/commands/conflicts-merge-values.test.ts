import { describe, expect, it } from "vitest";
import { formatValue, formatValues } from "./conflicts-merge-values.js";

const show = (a: unknown, b: unknown) => formatValues("title", a, b);

describe("two values that differ", () => {
  it("are given as in JSON", () => {
    expect(show("a", undefined)).toEqual(['"a"', "(none)"]);
    expect(show(2, "2")).toEqual(["2", '"2"']);
    expect(formatValues("keyword", ["a", "b"], ["a"])).toEqual(['"a; b"', '"a"']);
    expect(formatValues("keyword", ["a; b"], ["a", "b"])).toEqual(['["a; b"]', '["a","b"]']);
  });

  it.each([
    ["two forms of a letter", "Café", "Cafe\u0301", "Caf<U+00E9>", "Cafe<U+0301>"],
    ["a no-break space", "Ein Titel", "Ein\u00a0Titel", "Ein Titel", "Ein<U+00A0>Titel"],
    ["dashes", "1-2", "1–2", "1-2", "1<U+2013>2"],
    ["letters of another script", "Paper", "Рарer", "Paper", "<U+0420><U+0430><U+0440>er"],
    [
      "only the letters that differ",
      "が Café ü",
      "が Cafe\u0301 ü",
      "が Caf<U+00E9> ü",
      "が Cafe<U+0301> ü",
    ],
  ])("but look the same show the characters by number: %s", (_name, a, b, ofA, ofB) => {
    expect(show(a, b)).toEqual([`"${ofA}"`, `"${ofB}"`]);
    expect(show(b, a)).toEqual([`"${ofB}"`, `"${ofA}"`]);
  });

  it("and do not look the same stay as they are", () => {
    expect(show("Über", "日本語")).toEqual(['"Über"', '"日本語"']);
  });

  it("say so if they are long and differ further on too", () => {
    const text = (first: string, second: string) =>
      `${"x".repeat(150)}${first}${"y".repeat(400)}${second}${"z".repeat(100)}`;
    const [a, b] = show(text("1", "1"), text("2", "2"));
    expect(a).toMatch(/^\[\.\.\.\]x+1y+\[\.\.\.\] \(shortened, 654 characters; it differs further/);
    expect(b).toMatch(/^\[\.\.\.\]x+2y+\[\.\.\.\] \(shortened, 654 characters; it differs further/);
    for (const shown of show(text("1", "1"), text("2", "1"))) {
      expect(shown).toMatch(/\(shortened, 654 characters\)$/);
    }
    expect(formatValue("title", text("1", "1"))).toMatch(/^"x{150}1y+\[\.\.\.\] \(shortened/);
  });

  it("are not cut within a character", () => {
    const [a] = show(`${"𠮷".repeat(300)}a`, `${"𠮷".repeat(300)}b`);
    expect(a.isWellFormed()).toBe(true);
    expect(a).toContain('𠮷a"');
  });
});

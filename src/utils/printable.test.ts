import { describe, expect, it } from "vitest";
import {
  toPrintable,
  toPrintableLine,
  toVisible,
  toVisibleJson,
  toVisibleLine,
} from "./printable.js";

describe("toPrintableLine", () => {
  it("leaves out control characters, and makes one line of several", () => {
    expect(toPrintableLine("a\u001b]0;x\u0007b\u009bc\u007f\u0000")).toBe("a]0;xbc");
    expect(toPrintableLine("a\tb\nc\r\nd")).toBe("a b c  d");
  });

  it("leaves other characters as they are", () => {
    const text = 'Über „Zitate“ 日本語 👩‍🔬 ℹ → "x"';
    expect(toPrintableLine(text)).toBe(text);
  });
});

it("toPrintable keeps the lines", () => {
  expect(toPrintable("a\u001b\n  b\u0007")).toBe("a\n  b");
});

describe("toVisibleLine", () => {
  it("gives what is not seen, or turns the direction, by number", () => {
    expect(toVisibleLine("a\n\tb\u001b[0m\u009b\u202e\u2066\u200b\u200d\ufeff\u00ad\u2028")).toBe(
      "a<U+000A><U+0009>b<U+001B>[0m<U+009B><U+202E><U+2066><U+200B><U+200D><U+FEFF><U+00AD><U+2028>"
    );
    expect(toVisibleLine("\ud800x\u{e0041}")).toBe("<U+D800>x<U+E0041>");
  });

  it("leaves other characters as they are", () => {
    const text = 'Über „Zitate“ 日本語 葛\u{e0100} ❤\ufe0f 👩 → "x"';
    expect(toVisibleLine(text)).toBe(text);
  });
});

it("toVisible keeps the lines", () => {
  expect(toVisible("a\u200b\nb\r")).toBe("a<U+200B>\nb<U+000D>");
});

it("toVisibleJson gives the same data", () => {
  const data = { "a\u009b": ["\u202e\u2028", "日本語\n", "\u{e0041}"] };
  const json = toVisibleJson(JSON.stringify(data, null, 2));
  expect(json).not.toMatch(/[\u009b\u202e\u2028\u{e0041}]/u);
  expect(json).toContain("日本語");
  expect(JSON.parse(json)).toEqual(data);
});

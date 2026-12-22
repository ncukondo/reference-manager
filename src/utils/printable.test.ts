import { describe, expect, it } from "vitest";
import { toPrintable, toPrintableLine } from "./printable.js";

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

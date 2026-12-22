import { describe, expect, it } from "vitest";
import { displayWidth, padEndToWidth } from "./display-width";

describe("displayWidth", () => {
  it.each([
    ["ASCII", "library-PC.json", 15],
    ["Japanese", "山田のノートPC", 14],
    ["full-width forms", "ＡＢ", 4],
    ["Hangul", "한국", 4],
    ["a combining mark", "e\u0301", 1],
    ["an emoji", "📚", 2],
    ["empty", "", 0],
  ])("measures %s", (_case, text, width) => {
    expect(displayWidth(text)).toBe(width);
  });
});

describe("padEndToWidth", () => {
  it("pads to a width on the terminal", () => {
    expect(padEndToWidth("山田", 6)).toBe("山田  ");
    expect(padEndToWidth("ab", 6)).toBe("ab    ");
    expect(padEndToWidth("abcdefg", 6)).toBe("abcdefg");
  });
});

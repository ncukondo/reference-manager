/**
 * Width of text on a terminal, in columns: East Asian wide and full-width characters and emoji take
 * two, combining marks none. An approximation of Unicode's East Asian Width, enough to line up tables.
 */

const WIDE_RANGES: [number, number][] = [
  [0x1100, 0x115f], // Hangul Jamo
  [0x2e80, 0x303e], // CJK radicals, punctuation
  [0x3041, 0x33ff], // Kana, CJK symbols
  [0x3400, 0x4dbf], // CJK Extension A
  [0x4e00, 0x9fff], // CJK Unified Ideographs
  [0xa000, 0xa4cf], // Yi
  [0xac00, 0xd7a3], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe30, 0xfe4f], // CJK compatibility forms
  [0xff00, 0xff60], // Full-width forms
  [0xffe0, 0xffe6], // Full-width signs
  [0x1f300, 0x1f64f], // Pictographs, emoticons
  [0x1f900, 0x1f9ff], // Supplemental pictographs
  [0x20000, 0x3fffd], // CJK Extensions B and later
];

const COMBINING = /^[\p{Mn}\p{Me}\u200b-\u200f]$/u;

function charWidth(char: string): number {
  if (COMBINING.test(char)) return 0;
  const code = char.codePointAt(0) ?? 0;
  return WIDE_RANGES.some(([from, to]) => code >= from && code <= to) ? 2 : 1;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += charWidth(char);
  return width;
}

/** `padEnd()` by terminal columns rather than by UTF-16 units */
export function padEndToWidth(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

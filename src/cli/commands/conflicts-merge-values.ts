/**
 * How the plan of `ref conflicts merge` shows values: on one line, and so that a
 * difference between two of them can be seen.
 */

import { joinKeywords } from "../../core/csl-json/keyword.js";
import type { FieldConflict, MergeSide } from "../../features/merge/index.js";
import { toCodePoints, toVisibleLine } from "../../utils/printable.js";

const MAX_LENGTH = 200;
/** Characters before the first difference of two long values */
const CONTEXT = 30;

/** Values are shown as in JSON output, where keywords are one string */
export function toOutputValue(field: string, value: unknown): unknown {
  return field === "keyword" && Array.isArray(value) ? joinKeywords(value) : value;
}

/** Letters of other scripts that look like the Latin ones at the same place in `LATIN` */
const LOOKALIKES = "асеорхуіјѕАВЕКМНОРСТХІЈЅΑΒΕΖΗΙΚΜΝΟΡΤΥΧο";
const LATIN = "aceopxyijsABEKMHOPCTXIJSABEZHIKMNOPTYXo";

/** The same for two texts that look the same, or nearly */
const foldLook = (text: string) =>
  text
    .normalize("NFC")
    .replace(/\p{Variation_Selector}/gu, "")
    .replace(/\p{Zs}/gu, " ")
    .replace(/[\p{Pd}\u2212]/gu, "-")
    .replace(/[\u2018\u2019\u02bc\u2032]/g, "'")
    .replace(/[\u0370-\u03ff\u0400-\u04ff]/g, (letter) => {
      const position = LOOKALIKES.indexOf(letter);
      return position < 0 ? letter : (LATIN[position] as string);
    });

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const toGraphemes = (text: string) => Array.from(segmenter.segment(text), ({ segment }) => segment);

const isAscii = (character: string) => character < "\u0080";
const withCodePoints = (text: string) =>
  Array.from(text, (character) => (isAscii(character) ? character : toCodePoints(character))).join(
    ""
  );

/** Lengths of what two lists have in common at the start, and after that at the end */
function findCommonEnds(a: string[], b: string[]): { start: number; end: number } {
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  let end = 0;
  while (end < shorter - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  return { start, end };
}

/** Two texts that look the same, with the characters that differ given by number */
function showDifferingCharacters(texts: [string, string]): [string, string] {
  const [a, b] = texts.map(toGraphemes) as [string[], string[]];
  const { start, end } = findCommonEnds(a, b);
  const isAligned = a.length === b.length;
  const show = (own: string[], other: string[]) =>
    own
      .map((grapheme, i) => {
        const isSame = isAligned ? grapheme === other[i] : i < start || i >= own.length - end;
        return isSame ? grapheme : withCodePoints(grapheme);
      })
      .join("");
  return [show(a, b), show(b, a)];
}

/** @param differences - Where the first difference to another text begins, and the last one ends */
function shorten(characters: string[], differences?: { first: number; last: number }): string {
  if (characters.length <= MAX_LENGTH) return characters.join("");
  const { first, last } = differences ?? { first: 0, last: 0 };
  const start = first > MAX_LENGTH / 2 ? first - CONTEXT : 0;
  const end = start + MAX_LENGTH;
  const [before, after] = [start > 0 ? "[...]" : "", end < characters.length ? "[...]" : ""];
  const more = last > end ? "; it differs further on too" : "";
  return `${before}${characters.slice(start, end).join("")}${after} (shortened, ${characters.length} characters${more})`;
}

const toText = (field: string, value: unknown) =>
  toVisibleLine(JSON.stringify(toOutputValue(field, value)));

export function formatValue(field: string, value: unknown): string {
  return value === undefined ? "(none)" : shorten(Array.from(toText(field, value)));
}

/**
 * Two values that differ. Long ones are cut to the part around the first difference, and it is said if
 * there are more. If they look the same, the characters that differ are given by number.
 */
export function formatValues(field: string, a: unknown, b: unknown): [string, string] {
  if (a === undefined || b === undefined) return [formatValue(field, a), formatValue(field, b)];
  let texts: [string, string] = [toText(field, a), toText(field, b)];
  // Two lists of keywords can give one string
  if (texts[0] === texts[1]) texts = [a, b].map((value) => toText("", value)) as [string, string];
  if (foldLook(texts[0]) === foldLook(texts[1])) texts = showDifferingCharacters(texts);
  const [first, second] = texts.map((text) => Array.from(text)) as [string[], string[]];
  const { start, end } = findCommonEnds(first, second);
  const cut = (characters: string[]) =>
    shorten(characters, { first: start, last: characters.length - end });
  return [cut(first), cut(second)];
}

/** The field of a conflict, and under it the values of both sides */
export function describeConflict(conflict: FieldConflict): string[] {
  const { field, library, copy, later, isUncertain } = conflict;
  const [ofLibrary, ofCopy] = formatValues(field, library, copy);
  const mark = (side: MergeSide) => (later === side ? " (reference changed later)" : "");
  return [
    `${field}${isUncertain ? " (not certain which side changed it)" : ""}`,
    `  library: ${ofLibrary}${mark("library")}`,
    `  copy:    ${ofCopy}${mark("copy")}`,
  ];
}

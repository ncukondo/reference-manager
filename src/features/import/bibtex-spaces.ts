/**
 * Ideographic spaces (U+3000) of BibTeX values (#186)
 *
 * citation-js reads every white space of a BibTeX value as an ASCII space. A private-use character
 * stands in for U+3000 while it runs, and is turned back in its result.
 */

import { plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import type { CslItem } from "../../core/csl-json/types.js";

const IDEOGRAPHIC_SPACE = "\u3000";

/** Stand-ins to choose from: the private-use area without U+E000, which `keywords.ts` uses */
const FIRST_STAND_IN = 0xe001;
const LAST_STAND_IN = 0xf8ff;

/** Lists of names: `and` and `,` separate */
const NAME_FIELDS = new Set([
  "afterword",
  "annotator",
  "author",
  "bookauthor",
  "commentator",
  "editor",
  "editora",
  "editorb",
  "editorc",
  "foreword",
  "holder",
  "introduction",
  "namea",
  "nameb",
  "namec",
  "shortauthor",
  "shorteditor",
  "sortname",
  "translator",
]);

/** Lists of other values: `and` separates */
const LIST_FIELDS = new Set([
  "address",
  "institution",
  "language",
  "lista",
  "listb",
  "listc",
  "listd",
  "liste",
  "listf",
  "location",
  "organization",
  "origlanguage",
  "origlocation",
  "origpublisher",
  "publisher",
  "school",
]);

/**
 * Fields that keep U+3000 as it is: citation-js reads `doi` and `url` verbatim (and would encode a
 * stand-in in a URL), and a space around a date is no part of it
 */
const UNCHANGED_FIELDS = new Set([
  "doi",
  "url",
  "date",
  "eventdate",
  "month",
  "origdate",
  "urldate",
  "year",
]);

/** Start of an entry, up to its key */
const ENTRY_START = /@\s*(?!(?:string|preamble|comment)\b)[a-z_][\w:+-]*\s*[{(]\s*/gi;

/** What ends a key: a comma, or white space other than U+3000 */
const KEY_END = /(?!\u3000)[,\s]/g;

/** What matters when scanning a list: escaped characters, braces and white space */
const LIST_TOKEN = /\\.|[{}]|\s+/gs;

/**
 * Choose a character that the content does not hold, neither as itself nor as a character
 * reference in a keyword (`&#xE001;`)
 *
 * @returns The character, or undefined if the content holds all of them
 */
export function chooseStandIn(content: string): string | undefined {
  const lowerCase = content.toLowerCase();
  for (let codePoint = FIRST_STAND_IN; codePoint <= LAST_STAND_IN; codePoint++) {
    const char = String.fromCodePoint(codePoint);
    if (![char, codePoint.toString(16), String(codePoint)].some((s) => lowerCase.includes(s))) {
      return char;
    }
  }
  return undefined;
}

/** Text without a comma or white space other than U+3000, in which a key can be */
type KeyText = {
  /** Where the text ends */
  end: number;
  /** Where a key in it ends: before any U+3000 at the end */
  keyEnd: number;
  /** Where the last U+3000 of a key in it is, or -1 */
  lastSpace: number;
};

/** Find the text that the key starting at `start` is in. Without a comma after it, it is no key */
function findKeyText(content: string, start: number): KeyText {
  KEY_END.lastIndex = start;
  const end = KEY_END.exec(content)?.index ?? content.length;
  const key = content.slice(start, end).trimEnd();
  const comma = /\s*,/y;
  comma.lastIndex = end;
  const space = comma.test(content) ? key.lastIndexOf(IDEOGRAPHIC_SPACE) : -1;
  return { end, keyEnd: start + key.length, lastSpace: space === -1 ? -1 : start + space };
}

/**
 * Put the stand-in into the keys of the entries of a BibTeX file: citation-js would not read a file
 * with U+3000 between other characters of a key
 *
 * A text without a comma is looked through once, however many entries seem to start in it.
 */
export function protectKeySpaces(content: string, standIn: string): string {
  let result = "";
  let copied = 0;
  let text: KeyText = { end: 0, keyEnd: 0, lastSpace: -1 };
  for (const match of content.matchAll(ENTRY_START)) {
    const start = match.index + match[0].length;
    if (match.index < copied) continue;
    if (start >= text.end) text = findKeyText(content, start);
    if (text.lastSpace > start) {
      const key = content.slice(start, text.keyEnd).replaceAll(IDEOGRAPHIC_SPACE, standIn);
      result += content.slice(copied, start) + key;
      copied = text.keyEnd;
    }
  }
  return result + content.slice(copied);
}

/** LaTeX commands (without the backslash) and escaped characters */
const LATEX_COMMAND = /\\([a-zA-Z]+|.)/gs;

/** Number of arguments in braces that citation-js requires after a command */
function argumentCount(command: string): number {
  const { argumentCommands, formattingCommands } = plugins.config.get("@bibtex").constants;
  if (Object.hasOwn(argumentCommands, command)) return argumentCommands[command]?.length ?? 0;
  return Object.hasOwn(formattingCommands, command) ? 1 : 0;
}

/** Index after the group in braces that starts at `start`, or the end of the value */
function endOfGroup(value: string, start: number): number {
  const token = /\\.|[{}]/gs;
  token.lastIndex = start;
  let depth = 0;
  for (let match = token.exec(value); match; match = token.exec(value)) {
    if (match[0] === "{") depth++;
    else if (match[0] === "}" && --depth === 0) return token.lastIndex;
  }
  return value.length;
}

/**
 * Remove white space with U+3000 between a LaTeX command and its arguments (`\url　{...}`): it is no
 * text, and with a stand-in there citation-js could not read the file
 */
function joinArguments(value: string): string {
  const gaps: Array<{ start: number; end: number }> = [];
  for (const match of value.matchAll(LATEX_COMMAND)) {
    let position = match.index + match[0].length;
    for (let left = argumentCount(match[1] ?? ""); left > 0; left--) {
      const space = /^\s*/.exec(value.slice(position))?.[0] ?? "";
      const start = position + space.length;
      if (value[start] !== "{") break;
      if (space.includes(IDEOGRAPHIC_SPACE)) gaps.push({ start: position, end: start });
      if (left > 1) position = endOfGroup(value, start);
    }
  }

  // A command inside the first argument of another comes after the gap that follows that argument
  gaps.sort((a, b) => a.start - b.start);
  let result = "";
  let copied = 0;
  for (const { start, end } of gaps) {
    result += value.slice(copied, start);
    copied = end;
  }
  return result + value.slice(copied);
}

/** Whether the white space at `start`-`end` of a list surrounds a separator, or the list itself */
function isAroundSeparator(value: string, start: number, end: number, commas: boolean): boolean {
  if (start === 0 || end === value.length) return true;
  if (commas && (value[start - 1] === "," || value[end] === ",")) return true;
  return (
    /^and\s/i.test(value.slice(end, end + 4)) ||
    /\sand$/i.test(value.slice(Math.max(0, start - 4), start))
  );
}

/**
 * Put the stand-in into a list, except around its separators, where a space is no part of it. In a
 * name, U+3000 next to an ASCII space only widens that space, which separates its parts.
 */
function protectListSpaces(value: string, standIn: string, names: boolean): string {
  let depth = 0;
  return value.replace(LIST_TOKEN, (token, offset: number) => {
    if (token === "{") depth++;
    else if (token === "}") depth--;
    const isSeparator =
      depth === 0 &&
      token.trim() === "" &&
      ((names && /[^\u3000]/.test(token)) ||
        isAroundSeparator(value, offset, offset + token.length, names));
    return token.replaceAll(IDEOGRAPHIC_SPACE, isSeparator ? " " : standIn);
  });
}

/**
 * Put the stand-in into one raw field value. Values that are not strings are returned unchanged.
 *
 * @param field - Field name as written in the BibTeX file (any letter case)
 */
export function protectFieldSpaces(field: string, value: unknown, standIn: string): unknown {
  const name = field.toLowerCase();
  if (
    typeof value !== "string" ||
    !value.includes(IDEOGRAPHIC_SPACE) ||
    UNCHANGED_FIELDS.has(name)
  ) {
    return value;
  }
  if (NAME_FIELDS.has(name) || LIST_FIELDS.has(name)) {
    return protectListSpaces(joinArguments(value), standIn, NAME_FIELDS.has(name));
  }
  return joinArguments(value).replaceAll(IDEOGRAPHIC_SPACE, standIn);
}

/** Turn the stand-in back into U+3000 in every string of a value */
export function restoreSpaces<T>(value: T, standIn: string): T {
  if (typeof value === "string") {
    return value.replaceAll(standIn, IDEOGRAPHIC_SPACE) as T;
  }
  if (Array.isArray(value)) {
    return value.map((element) => restoreSpaces(element, standIn)) as T;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, element]) => [key, restoreSpaces(element, standIn)])
    ) as T;
  }
  return value;
}

/** Remove the white space at the ends of the names of an item and of their parts */
export function trimNames(item: CslItem): CslItem {
  const isName = (value: unknown) =>
    value !== null && typeof value === "object" && ("family" in value || "literal" in value);
  const trimName = (name: object) =>
    Object.fromEntries(
      Object.entries(name).map(([part, text]) => [
        part,
        typeof text === "string" ? text.trim() : text,
      ])
    );
  return Object.fromEntries(
    Object.entries(item).map(([field, value]) => [
      field,
      Array.isArray(value) && value.length > 0 && value.every(isName) ? value.map(trimName) : value,
    ])
  ) as CslItem;
}

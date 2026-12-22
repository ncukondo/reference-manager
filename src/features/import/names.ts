/**
 * Names of BibTeX and RIS (#187): organizations, and names without a comma that citation-js would
 * read in the wrong order. See "Names" in spec/features/add.md.
 */

import type { CslItem } from "../../core/csl-json/types.js";

/** Kanji and kana, with the marks written in them (ー, 〆, half-width marks) */
const JAPANESE = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}ー〆ｰﾞﾟ";
const JAPANESE_CHARACTER = new RegExp(`[${JAPANESE}]`, "u");

/** What may follow such a character: a variation selector or a combining (semi-)voiced sound mark */
const MODIFIERS = "\\u3099\\u309a\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}";

/** A name wholly in kanji and kana, of two parts. `~` is a space of BibTeX */
const JAPANESE_NAME = new RegExp(
  `^([${JAPANESE}${MODIFIERS}]+)[\\s~]+([${JAPANESE}${MODIFIERS}]+)$`,
  "u"
);

/** One name of an item from citation-js */
type Name = Record<string, unknown>;

/** Escaped characters, braces, and white space with the `and` that separates two names */
const NAME_LIST_TOKEN = /\\.|[{}]|\s+(?:and\s+)?/gis;

/** Whether a raw BibTeX name is one group in braces that holds any text */
function isBraced(name: string): boolean {
  if (!name.startsWith("{") || !/[^{}\s]/.test(name)) return false;
  const token = /\\.|[{}]/gs;
  let depth = 0;
  for (let match = token.exec(name); match; match = token.exec(name)) {
    if (match[0] === "{") depth++;
    else if (match[0] === "}" && --depth === 0) return token.lastIndex === name.length;
  }
  return false;
}

/** Write one raw BibTeX name so that citation-js reads it as meant */
function prepareName(name: string, mark: string | undefined): string {
  if (isBraced(name)) {
    return mark ? `{${mark}${name.slice(1)}` : name;
  }
  return name.replace(JAPANESE_NAME, "$1, $2");
}

/** Escaped characters, braces and U+3000 */
const WIDE_SPACE_TOKEN = /\\.|[{}]|\u3000/gs;

/** Turn U+3000 outside braces into a space, in a name without kanji and kana */
function narrowSpaces(name: string): string {
  if (!name.includes("\u3000") || JAPANESE_CHARACTER.test(name)) return name;
  let depth = 0;
  return name.replace(WIDE_SPACE_TOKEN, (token) => {
    if (token === "{") depth++;
    else if (token === "}") depth--;
    return token === "\u3000" && depth === 0 ? " " : token;
  });
}

/**
 * Prepare a raw BibTeX list of names for citation-js, which reads a name without a comma as "given
 * family" and has no form for an organization:
 *
 * - A name wholly in braces is an organization. It gets the mark, for `readMarkedNames`
 * - A Japanese name without a comma is "family given", and gets one
 * - U+3000 separates the parts of a name without kanji and kana as a space does
 *
 * @param mark - A character that the input does not hold; without one, organizations are not marked
 */
export function prepareBibtexNames(value: string, mark: string | undefined): string {
  let result = "";
  let start = 0;
  let depth = 0;
  const addName = (end: number) => {
    const text = value.slice(start, end);
    const name = text.trim();
    // White space at the ends would be a part of the name; that of an escaped space (`\ `) stays
    result += name.endsWith("\\") ? text : prepareName(narrowSpaces(name), mark);
  };
  for (const { 0: token, index } of value.matchAll(NAME_LIST_TOKEN)) {
    if (token === "{") depth++;
    else if (token === "}") depth--;
    else if (depth === 0 && /^\s+and\s/i.test(token)) {
      addName(index);
      start = index + token.length;
      result += token;
    }
  }
  addName(value.length);
  return result;
}

/** Change every name of an item: citation-js gives no other lists of objects */
function mapNames(item: CslItem, change: (name: Name) => Name): CslItem {
  const isName = (value: unknown): value is Name => value !== null && typeof value === "object";
  return Object.fromEntries(
    Object.entries(item).map(([field, value]) => [
      field,
      Array.isArray(value) && value.every(isName) ? value.map((name) => change(name)) : value,
    ])
  ) as CslItem;
}

/** Change every string of a name, and remove the white space at its ends */
function mapParts(name: Name, change: (text: string) => string): Name {
  return Object.fromEntries(
    Object.entries(name).map(([part, text]) => [
      part,
      typeof text === "string" ? change(text).trim() : text,
    ])
  );
}

/**
 * Turn the names marked by `prepareBibtexNames` into literals, and trim the parts of all names
 */
export function readMarkedNames(item: CslItem, mark: string | undefined): CslItem {
  return mapNames(item, (name) => {
    const { family, ...others } = name;
    const marked = mark && typeof family === "string" && family.startsWith(mark);
    return mapParts(marked ? { ...others, literal: family } : name, (text) =>
      mark ? text.replaceAll(mark, "") : text
    );
  });
}

/** Turn each run of white space that holds U+3000 into one space */
function narrowAllSpaces(text: string): string {
  return text.replace(/\s+/g, (space) => (space.includes("\u3000") ? " " : space));
}

/** Read one name that citation-js took from a RIS record: see `readRisNames` */
function readRisName(name: Name): Name {
  const hasJapanese = Object.values(name).some((part) => JAPANESE_CHARACTER.test(String(part)));
  const read = mapParts(name, (text) => (hasJapanese ? text : narrowAllSpaces(text)));
  if (Object.keys(read).length !== 1) return read;

  const whole = read.literal ?? read.family;
  if (typeof whole !== "string") return read;
  const [, family, given] = JAPANESE_NAME.exec(whole) ?? [];
  if (family !== undefined) return { family, given };
  return whole.includes(" ") ? { literal: whole } : read;
}

/**
 * Correct the names that citation-js took from a RIS record. It reads a name with a space and
 * without a comma as a literal, and does not see U+3000 as a space:
 *
 * - A Japanese name of two parts without a comma is "family given"
 * - U+3000 separates the parts of a name without kanji and kana as a space does
 */
export function readRisNames(item: CslItem): CslItem {
  return mapNames(item, readRisName);
}

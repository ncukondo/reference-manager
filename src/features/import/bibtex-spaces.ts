/**
 * Ideographic spaces (U+3000) of BibTeX values (#186)
 *
 * citation-js reads every white space of a BibTeX value as an ASCII space. A private-use character
 * stands in for U+3000 while it runs, and is turned back in its result.
 */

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
  "location",
  "organization",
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

/** An entry whose key holds U+3000 between other characters: citation-js would not read the file */
const KEY_WITH_SPACE =
  /(@\s*(?!(?:string|preamble|comment)\b)[a-z_][\w:+-]*\s*[{(]\s*)([^,\s]+(?:\u3000+[^,\s]+)+)(?=\s*,)/gi;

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

/** Put the stand-in into the keys of the entries of a BibTeX file */
export function protectKeySpaces(content: string, standIn: string): string {
  return content.replace(
    KEY_WITH_SPACE,
    (_match, start: string, key: string) => start + key.replaceAll(IDEOGRAPHIC_SPACE, standIn)
  );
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

/** Put the stand-in into a list, except around its separators, where a space is no part of it */
function protectListSpaces(value: string, standIn: string, commas: boolean): string {
  let depth = 0;
  return value.replace(LIST_TOKEN, (token, offset: number) => {
    if (token === "{") depth++;
    else if (token === "}") depth--;
    const isSeparator =
      depth === 0 &&
      token.trim() === "" &&
      isAroundSeparator(value, offset, offset + token.length, commas);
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
    return protectListSpaces(value, standIn, NAME_FIELDS.has(name));
  }
  return value.replaceAll(IDEOGRAPHIC_SPACE, standIn);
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

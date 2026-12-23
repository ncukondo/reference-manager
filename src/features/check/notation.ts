/**
 * Whether two values of a field are the same but for how they are written (#209). When in doubt, they
 * are different. See spec/features/check.md "Differences Only in Notation".
 */
import { decodeKeywordEntities } from "../import/keywords.js";

export type AuthorName = { family?: string; given?: string; literal?: string };

/** Stands for a tag, next to which spaces do not count. A private-use character */
const MARK = "\uE000";

const PHRASE_TAGS = "i|b|em|strong|u|s|tt|sc|scp|small|big|font|span|p|br|italic|bold|underline";
const MATH_TAGS = "math|m(?:i|n|o|s|row|text|style|sub|sup|subsup|frac|sqrt|root|over|under|space)";
const toTagPattern = (names: string) => new RegExp(`</?(?:${names})(?:\\s[^<>]*)?/?>`, "gi");
/** Only names that are known, as in `a < b and c > d` there is no tag */
const TAG = toTagPattern(`${PHRASE_TAGS}|sub|sup|${MATH_TAGS}|(?:jats|mml):[a-z-]+`);
/** Those that are set inside of words, as in `H<sub>2</sub>O` */
const TAG_IN_WORD = toTagPattern(`(?:jats:)?(?:sub|sup)|(?:mml:)?(?:${MATH_TAGS})`);

const DASHES = /[\p{Pd}\u2212\u2043]+/gu;
const QUOTES = /["'`\u00b4\u2018-\u201f\u2032\u2039\u203a\u02b9\u02bc\u00ab\u00bb]/g;
const PUNCTUATION_AT_END = /[\s.,;:!?\u3001\u3002]+$/;
/** Scripts in which one character can be a word or a name */
const WHOLE_WORD_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A text without entities and tags, to compare its words */
export function toPlainText(text: string): string {
  return decodeKeywordEntities(text).replace(TAG_IN_WORD, "").replace(TAG, " ");
}

/** A text in one notation, with `MARK` for each tag, and any white space */
function fold(text: string): string {
  const folded = decodeKeywordEntities(text)
    .replaceAll(MARK, "")
    .replace(TAG, MARK)
    // Before NFKC, which makes a space and an accent of an acute
    .replace(QUOTES, "'")
    .normalize("NFKC")
    .replace(QUOTES, "'")
    .replace(DASHES, "-")
    .replace(/\p{Cf}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .replaceAll("\u03c2", "\u03c3");
  // A text of punctuation only stays
  return folded.replace(PUNCTUATION_AT_END, "") || folded;
}

/** The characters of a text without the white space, and where that was: before which character */
function splitSpaces(text: string): {
  characters: string[];
  spaces: Set<number>;
  tags: Set<number>;
} {
  const characters: string[] = [];
  const spaces = new Set<number>();
  const tags = new Set<number>();
  for (const character of fold(text)) {
    if (character === MARK) tags.add(characters.length);
    else if (/\s/.test(character)) spaces.add(characters.length);
    else characters.push(character);
  }
  spaces.delete(0);
  spaces.delete(characters.length);
  return { characters, spaces, tags };
}

const isPunctuation = (character = "") => /[^\p{L}\p{N}\p{M}]/u.test(character);

/**
 * Whether two texts differ at most in case, the kinds of dashes, quotation marks and spaces, Unicode
 * form, entities, tags and punctuation at the end. A space counts only between two letters or digits
 * without a tag between them.
 */
export function isSameText(a: string, b: string): boolean {
  const [ofA, ofB] = [splitSpaces(a), splitSpaces(b)];
  const { characters } = ofA;
  if (characters.join("") !== ofB.characters.join("")) return false;
  return [...ofA.spaces, ...ofB.spaces].every(
    (at) =>
      (ofA.spaces.has(at) && ofB.spaces.has(at)) ||
      ofA.tags.has(at) ||
      ofB.tags.has(at) ||
      isPunctuation(characters[at - 1]) ||
      isPunctuation(characters[at])
  );
}

/** Words that an abbreviated title leaves out */
const SKIPPED_WORDS = new Set(
  "of the and for in on de du des la le les et der die das und f\u00fcr di del della".split(" ")
);

function wordsOf(title: string): string[] {
  return fold(title)
    .replaceAll(MARK, " ")
    .replaceAll("&", " and ")
    .split(/[\p{P}\s]+/u)
    .filter(Boolean);
}

/** Whether a word is the other or, unless it has digits or is of a script without letters, begins it */
function beginsWord(short: string, long: string): boolean {
  if (short === long) return true;
  return long.startsWith(short) && !/\p{N}/u.test(short) && !WHOLE_WORD_SCRIPT.test(short);
}

/**
 * Whether each word of the short title begins a word of the long one, in order, and only words such as
 * "of" are left out.
 */
function isAbbreviation(short: string[], long: string[]): boolean {
  const pairs: [string, string][] = [];
  const rest = [...long];
  for (const [index, word] of short.entries()) {
    while (rest[0] !== undefined && rest[0] !== word && SKIPPED_WORDS.has(rest[0])) rest.shift();
    const next = rest[0];
    if (next !== undefined && beginsWord(word, next)) {
      pairs.push([word, next]);
      rest.shift();
    } else if (index > 0 || word !== "the") {
      return false;
    }
  }
  if (rest.length > 0 || pairs.length === 0) return false;
  if (pairs.every(([word, whole]) => word === whole)) return true;
  // One word is not abbreviated (`Cancer` and `Cancers` are two journals), and single letters are an
  // acronym, which several journals can share
  const counted = pairs.filter(([word]) => !SKIPPED_WORDS.has(word));
  return counted.length > 1 && counted.some(([word]) => word.length > 1);
}

/** As `isSameText`, or one is an abbreviation of the other, such as `Med. Teach.` */
export function isSameContainerTitle(a: string, b: string): boolean {
  if (isSameText(a, b)) return true;
  const [wordsOfA, wordsOfB] = [wordsOf(a), wordsOf(b)];
  return isAbbreviation(wordsOfA, wordsOfB) || isAbbreviation(wordsOfB, wordsOfA);
}

/** The names in a given name; `MJ` can also be two initials */
function readGivenName(given: string): string[][] {
  const names = fold(given)
    .split(/[\s.\-\uE000]+/)
    .filter(Boolean);
  return /^\p{Lu}{2,3}$/u.test(given.trim()) ? [names, [...(names[0] ?? "")]] : [names];
}

function isInitialOf(initial: string, name: string): boolean {
  return [...initial].length === 1 && name.startsWith(initial) && !WHOLE_WORD_SCRIPT.test(initial);
}

function isSameGivenName(a: string, b: string): boolean {
  if (isSameText(a, b)) return true;
  if (!a.trim() || !b.trim()) return false;
  const isSame = (ofA: string[], ofB: string[]) =>
    ofA.length === ofB.length &&
    ofA.every((name, i) => {
      const other = ofB[i] ?? "";
      return name === other || isInitialOf(name, other) || isInitialOf(other, name);
    });
  return readGivenName(a).some((ofA) => readGivenName(b).some((ofB) => isSame(ofA, ofB)));
}

/** Whether the same authors are given in the same order. An organization can be a `literal` or a `family` */
export function isSameAuthors(a: AuthorName[], b: AuthorName[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((author, i) => {
    const other = b[i] ?? {};
    const givenOf = ({ literal, given }: AuthorName) => (literal ? "" : (given ?? ""));
    return (
      isSameText(author.literal || author.family || "", other.literal || other.family || "") &&
      isSameGivenName(givenOf(author), givenOf(other))
    );
  });
}

/** Whether one date is the other, or the same with less detail. The parts are year, month and day */
export function isSameIssued(a: unknown[], b: unknown[]): boolean {
  const length = Math.min(a.length, b.length);
  return length > 0 && a.slice(0, length).every((part, i) => Number(part) === Number(b[i]));
}

/** `123-9` as `123-129` */
function completeLastPage(range: string): string {
  const [, prefix = "", first = "", lastPrefix = "", last = ""] =
    /^(\D*)(\d+)-(\D*)(\d+)$/.exec(range) ?? [];
  if (last === "" || (lastPrefix !== "" && lastPrefix !== prefix)) return range;
  const whole = first.slice(0, Math.max(0, first.length - last.length)) + last;
  if (Number(whole) < Number(first)) return range;
  return `${prefix}${first}-${prefix}${whole}`;
}

/** Whether pages differ at most in the kind of dash, case, or a last page that is written short */
export function isSamePage(a: string, b: string): boolean {
  const [ofA, ofB] = [a, b].map((page) =>
    fold(page)
      .trim()
      .replace(/\s*([-,])\s*/g, "$1")
      .split(",")
      .map(completeLastPage)
      .join(",")
  );
  return ofA === ofB;
}

const NUMBER_LABELS = {
  volume: /^(?:volume|vol)\b\.?\s*(?=\d)/,
  issue: /^(?:issue|iss|number|no)\b\.?\s*(?=\d)/,
};

/** Whether volumes or issues differ at most in case, dashes, a label such as `Volume`, or leading zeros */
export function isSameNumber(field: keyof typeof NUMBER_LABELS, a: string, b: string): boolean {
  const [ofA, ofB] = [a, b].map((value) =>
    fold(value)
      .trim()
      .replace(NUMBER_LABELS[field], "")
      .replace(/(^|-)0+(?=\d)/g, "$1")
  );
  return isSameText(ofA ?? "", ofB ?? "");
}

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
const PUNCTUATION_OR_SPACE = /[\s.,;:!?\u3001\u3002]/;
/**
 * A superscript number after a digit, which is not the same without it: `10\u00b2`, `10<sup>6</sup>`. A line
 * break can be between them, but not only a space, as in `Phase 2 <sup>18</sup>F`
 */
const EXPONENT_TAG =
  /(\d)(?:[^\S\r\n]*[\r\n]\s*)?<(?:jats:)?sup(?:\s[^<>]*)?>\s*([+\u2212\p{Pd}]?\d+)\s*<\/(?:jats:)?sup>/giu;
const EXPONENT_CHARACTERS = /(\d)([\u207a\u207b]?[\u00b2\u00b3\u00b9\u2070\u2074-\u2079]+)/g;
/** Scripts in which one character can be a word or a name */
const WHOLE_WORD_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Kana and kanji, with the marks that belong to them, such as that of a long vowel */
const JAPANESE_CHARACTER = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u;

/** A text without entities and tags, to compare its words */
export function toPlainText(text: string): string {
  return decodeKeywordEntities(text).replace(TAG_IN_WORD, "").replace(TAG, " ");
}

function trimAtEnd(text: string, character: RegExp): string {
  let end = text.length;
  while (end > 0 && character.test(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

const trimPunctuationAtEnd = (text: string) => trimAtEnd(text, PUNCTUATION_OR_SPACE);

/** A text in one notation, with `MARK` for each tag, and any white space */
function fold(text: string): string {
  const folded = decodeKeywordEntities(text)
    .replaceAll(MARK, "")
    .replace(EXPONENT_TAG, "$1^$2")
    .replace(EXPONENT_CHARACTERS, "$1^$2")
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
  return trimPunctuationAtEnd(folded) || folded;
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

/** Whether a space next to this character does not separate words */
const isBesideSpace = (character = "") =>
  isPunctuation(character) || JAPANESE_CHARACTER.test(character);

/**
 * Whether two texts differ at most in case, the kinds of dashes, quotation marks and spaces, Unicode
 * form, entities, tags and punctuation at the end. A space counts only between two letters or digits
 * without a tag between them, and not next to kana or kanji.
 */
export function isSameText(a: string, b: string): boolean {
  if (isSameFolded(a, b)) return true;
  // The wave dash is a dash, but also written as a fullwidth tilde, as character tables differ
  const [ofA, ofB] = [a, b].map((text) => text.replaceAll("\u301c", "\uff5e"));
  return (ofA !== a || ofB !== b) && isSameFolded(ofA ?? "", ofB ?? "");
}

function isSameFolded(a: string, b: string): boolean {
  const [ofA, ofB] = [splitSpaces(a), splitSpaces(b)];
  const { characters } = ofA;
  if (characters.join("") !== ofB.characters.join("")) return false;
  return [...ofA.spaces, ...ofB.spaces].every(
    (at) =>
      (ofA.spaces.has(at) && ofB.spaces.has(at)) ||
      ofA.tags.has(at) ||
      ofB.tags.has(at) ||
      isBesideSpace(characters[at - 1]) ||
      isBesideSpace(characters[at])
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

/**
 * What a single letter stands for in a journal title, and next to which word if it is not certain alone.
 * Any other letter is only itself, as it can name a series: `Physical Review A` is not `... Applied`
 */
const LETTERS: {
  letter: string;
  word: RegExp;
  before?: RegExp;
  after?: RegExp;
  at?: "start" | "end";
}[] = [
  { letter: "j", word: /^(?:journal|jornal)$/ },
  { letter: "q", word: /^quarterly$/, before: /^journal$/ },
  { letter: "q", word: /^quarterly$/, at: "end" },
  { letter: "z", word: /^zeitschrift$/, at: "start" },
  { letter: "r", word: /^royal$/, before: /^(?:society|college|academy)$/ },
  { letter: "n", word: /^new$/, before: /^(?:england|zealand|york)$/ },
  { letter: "n", word: /^north$/, before: /^american?$/ },
  { letter: "z", word: /^zealand$/, after: /^new$/ },
  { letter: "y", word: /^york$/, after: /^new$/ },
  { letter: "s", word: /^south$/, before: /^african?$/ },
  { letter: "e", word: /^east$/, before: /^african?$/ },
  { letter: "w", word: /^west$/, before: /^african?$/ },
  { letter: "u", word: /^united$/, before: /^states$/ },
  { letter: "s", word: /^states$/, after: /^united$/ },
];

/** Whether a word is the one at `at` of the long title, or an abbreviation of it: its beginning */
function standsFor(short: string, long: string[], at: number): boolean {
  const word = long[at] ?? "";
  if (short === word) return true;
  if ([...short].length === 1) {
    return LETTERS.some(
      ({ letter, word: whole, before, after, at: place }) =>
        letter === short &&
        whole.test(word) &&
        (!before || before.test(long[at + 1] ?? "")) &&
        (!after || after.test(long[at - 1] ?? "")) &&
        (!place || at === (place === "start" ? 0 : long.length - 1))
    );
  }
  return word.startsWith(short) && !/\p{N}/u.test(short) && !WHOLE_WORD_SCRIPT.test(short);
}

interface WordPair {
  word: string;
  whole: string;
}

/**
 * The words of the short title with those of the long one that they stand for, in order; undefined if there
 * is another word than "of" and the like that has none.
 */
function pairWords(short: string[], long: string[]): WordPair[] | undefined {
  const pairs: WordPair[] = [];
  let at = 0;
  // The long title may lack the article
  const words = short[0] === "the" && long[0] !== "the" ? short.slice(1) : short;
  for (const word of words) {
    while (long[at] !== word && SKIPPED_WORDS.has(long[at] ?? "")) at++;
    const whole = long[at];
    if (whole === undefined || !standsFor(word, long, at)) return undefined;
    pairs.push({ word, whole });
    at++;
  }
  return at === long.length ? pairs : undefined;
}

/** Whether the short title is the long one with abbreviated words, or without words such as "of" */
function isAbbreviation(short: string[], long: string[]): boolean {
  const pairs = pairWords(short, long);
  if (!pairs || pairs.length === 0) return false;
  const shortened = pairs.filter(({ word, whole }) => word !== whole);
  if (shortened.length === 0) return true;
  // A plural, or one more letter, is no abbreviation: `Medical Science` and `Medical Sciences` can be two
  // journals. `Mental` can be `Ment`, though. A single letter such as `J` says nothing of the others
  const others = shortened.filter(({ word }) => word.length > 1);
  const isEnding = ({ word, whole }: WordPair) =>
    whole.length === word.length + 1 || whole === `${word}es`;
  if (others.length > 0 && others.every(isEnding)) return false;
  // One word is not abbreviated (`Cancer` and `Cancers` are two journals), and single letters are an
  // acronym, which several journals can share
  const counted = pairs.filter(({ word }) => !SKIPPED_WORDS.has(word));
  return counted.length > 1 && counted.some(({ word }) => word.length > 1);
}

/** A title without a trademark sign at its end */
function withoutTrademark(title: string): string {
  if (!/[\u2122\u00ae]/.test(title)) return title;
  return trimAtEnd(toPlainText(title), /[\s.,;:!?\u2122\u00ae]/) || title;
}

function isSameWording(titleA: string, titleB: string): boolean {
  const [a, b] = [withoutTrademark(titleA), withoutTrademark(titleB)];
  if (isSameText(a, b)) return true;
  const [wordsOfA, wordsOfB] = [wordsOf(a), wordsOf(b)];
  return isAbbreviation(wordsOfA, wordsOfB) || isAbbreviation(wordsOfB, wordsOfA);
}

/** A title and what is in the parentheses at its end */
function splitParentheses(title: string): { title: string; inside?: string } {
  const text = trimPunctuationAtEnd(title);
  if (!/[)\uff09]$/.test(text)) return { title };
  const start = Math.max(text.lastIndexOf("("), text.lastIndexOf("\uff08"));
  const before = text.slice(0, Math.max(start, 0));
  return before.trim() ? { title: before, inside: text.slice(start + 1, -1) } : { title };
}

/**
 * The places of publication that the NLM adds to a title and that are taken for it, with the regions that can
 * follow. Those that tell two journals apart, such as Moscow for `Biochemistry`, must not be in the list
 */
const PLACES: Record<string, string[]> = {
  Amsterdam: ["Netherlands"],
  Baltimore: ["Md"],
  Basel: ["Switzerland"],
  Berl: [],
  Berlin: ["Germany"],
  Chicago: ["Ill"],
  Dordr: [],
  Dordrecht: ["Netherlands"],
  Hagerstown: ["Md"],
  Heidelberg: ["Germany"],
  Hoboken: ["NJ"],
  Lausanne: ["Switzerland"],
  Lond: [],
  London: ["England"],
  "New York": ["NY"],
  Oxf: [],
  Oxford: ["England"],
  Phila: ["Pa"],
  Philadelphia: ["Pa"],
  Sheff: [],
  Sheffield: ["England"],
  Toronto: ["Ont"],
  "Washington DC": [],
  "Williston Park": ["NY"],
};

const placeKey = (words: string[]) => words.join("").toLowerCase().replaceAll(" ", "");
const PLACE_KEYS = new Set(
  Object.entries(PLACES).flatMap(([place, regions]) =>
    [[place], ...regions.map((region) => [place, region])].map(placeKey)
  )
);

/** Whether a text in parentheses is a known place, also with a year: `Basel`, `Phila Pa 1976` */
function isPlace(inside: string): boolean {
  const words = wordsOf(inside);
  if (/^(?:1[89]|20)\d\d$/.test(words.at(-1) ?? "")) words.pop();
  return PLACE_KEYS.has(placeKey(words));
}

/** Whether two titles are the same, also if one of them has its place in parentheses */
function isSameWithoutPlace(a: string, b: string): boolean {
  const [ofA, ofB] = [splitParentheses(a), splitParentheses(b)];
  const [inA, inB] = [ofA.inside, ofB.inside];
  if (inA !== undefined && inB !== undefined) {
    return isSameText(inA, inB) && isSameWording(ofA.title, ofB.title);
  }
  const inside = inA ?? inB;
  if (inside !== undefined && isPlace(inside)) return isSameWording(ofA.title, ofB.title);
  return isSameWording(a, b);
}

/** What a text after a colon begins with if it names a part of the journal */
const PART_WORD =
  /^(?:sections?|sect|parts?|pt|series|ser|suppl\p{L}*|volume|vol|\p{N}+|[ivx]+|\p{L})$/u;
const SUBTITLE_WORD = /^(?:journal|official|publication|organ)$/;

/** Whether a text in capitals has the first letters of a title: `JAMIA` */
function isAcronymOf(text: string, title: string): boolean {
  if (!/^\p{Lu}{2,}$/u.test(text)) return false;
  const words = wordsOf(title);
  const initialsOf = (list: string[]) => list.map((word) => word.charAt(0)).join("");
  const acronym = text.toLowerCase();
  return (
    acronym === initialsOf(words) ||
    acronym === initialsOf(words.filter((word) => !SKIPPED_WORDS.has(word)))
  );
}

/** Whether a text after a colon says more of the same journal, and does not name a part or another one */
function isSubtitle(text: string, title: string): boolean {
  const words = wordsOf(text);
  // The article, as in "a journal of ..."
  if (words[0] === "a" && words.length > 1) words.shift();
  if (PART_WORD.test(words[0] ?? "")) return false;
  return (
    words.some((word) => SUBTITLE_WORD.test(word)) ||
    isAcronymOf(trimPunctuationAtEnd(text).trim(), title)
  );
}

/** The title before ` : `, with which the NLM adds a subtitle; undefined if there is none */
function withoutSubtitle(title: string): string | undefined {
  const colon = title.search(/\s[:\uff1a]/);
  const main = title.slice(0, Math.max(colon, 0));
  // Not one inside of parentheses
  const isOpen = main.lastIndexOf("(") > main.lastIndexOf(")");
  return main.trim() && !isOpen && isSubtitle(title.slice(colon + 2), main) ? main : undefined;
}

/**
 * As `isSameText`, or one is an abbreviation of the other, such as `Med. Teach.`, or only one has a
 * subtitle in the form of the NLM, or a place in parentheses.
 */
export function isSameContainerTitle(a: string, b: string): boolean {
  const [ofA, ofB] = [decodeKeywordEntities(a), decodeKeywordEntities(b)];
  if (isSameWithoutPlace(ofA, ofB)) return true;
  const [mainOfA, mainOfB] = [withoutSubtitle(ofA), withoutSubtitle(ofB)];
  if (mainOfA !== undefined && mainOfB === undefined) return isSameWithoutPlace(mainOfA, ofB);
  if (mainOfB !== undefined && mainOfA === undefined) return isSameWithoutPlace(ofA, mainOfB);
  return false;
}

/** The names in a given name; `MJ` can also be two initials */
function readGivenName(given: string): string[][] {
  const names = fold(given)
    .split(/[\s.\-\uE000]+/)
    .filter(Boolean);
  return /^\p{Lu}{2,3}\.?$/u.test(given.trim()) ? [names, [...(names[0] ?? "")]] : [names];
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

/** More words of initials are not looked for */
const MAX_INITIALS = 4;

type FullName = { family: string; given: string };

/** An author as a family and a given name. An organization can be a `literal` or a `family` */
const fullNameOf = ({ literal, family, given }: AuthorName): FullName =>
  literal ? { family: literal, given: "" } : { family: family ?? "", given: given ?? "" };

/**
 * How an author whose whole name is in one field can be read as a family name and initials: `Good T.L.`, and
 * `Li T.` and `Good T L` in more than one way. Empty for a name in two fields, or without initials.
 */
export function splitInitials(author: AuthorName): FullName[] {
  const { family, given } = fullNameOf(author);
  if (given.trim()) return [];
  const words = toPlainText(family).trim().split(/\s+/);
  const names: FullName[] = [];
  const least = Math.max(1, words.length - MAX_INITIALS);
  for (let at = words.length - 1; at >= least; at--) {
    const word = words[at] ?? "";
    // `Smith III` has no initials
    if (!/^(?:\p{Lu}\.?-?){1,3}$/u.test(word) || /^(?:II|III|IV)$/.test(word)) break;
    names.push({ family: words.slice(0, at).join(" "), given: words.slice(at).join(" ") });
  }
  return names;
}

const isSameName = (a: FullName, b: FullName): boolean =>
  isSameText(a.family, b.family) && isSameGivenName(a.given, b.given);

function isSameAuthor(a: AuthorName, b: AuthorName): boolean {
  if (isSameName(fullNameOf(a), fullNameOf(b))) return true;
  const [splitA, splitB] = [splitInitials(a), splitInitials(b)];
  if (splitA.length === 0 && splitB.length === 0) return false;
  const [namesOfA, namesOfB] = [
    [fullNameOf(a), ...splitA],
    [fullNameOf(b), ...splitB],
  ];
  return namesOfA.some((nameOfA) => namesOfB.some((nameOfB) => isSameName(nameOfA, nameOfB)));
}

/** Whether the same authors are given in the same order */
export function isSameAuthors(a: AuthorName[], b: AuthorName[]): boolean {
  return a.length === b.length && a.every((author, i) => isSameAuthor(author, b[i] ?? {}));
}

/** Whether one date is the other, or the same with less detail. The parts are year, month and day */
export function isSameIssued(a: unknown[], b: unknown[]): boolean {
  const length = Math.min(a.length, b.length);
  return length > 0 && a.slice(0, length).every((part, i) => Number(part) === Number(b[i]));
}

/**
 * Whether two dates are at most a year apart, as those of the electronic and the printed version. Only for
 * references that are known to be in the same volume.
 */
export function isWithinOneYear(a: unknown[], b: unknown[]): boolean {
  return a.length > 0 && b.length > 0 && Math.abs(Number(a[0]) - Number(b[0])) <= 1;
}

/** The first and last page of a range, also of one that is written short: `123-9` */
function readRange(pages: string): { first: string; last: string } | undefined {
  const [, prefix = "", first = "", lastPrefix = "", last = ""] =
    /^(\D*)(\d+)-(\D*)(\d+)$/.exec(pages) ?? [];
  if (last === "" || (lastPrefix !== "" && lastPrefix !== prefix)) return undefined;
  const whole = first.slice(0, Math.max(0, first.length - last.length)) + last;
  if (Number(whole) < Number(first)) return undefined;
  return { first: prefix + first, last: prefix + whole };
}

/** Pages in one notation, each range complete, and one of a single page as this page */
function foldPages(pages: string): string {
  return fold(pages)
    .replace(/\s+/g, " ")
    .replace(/ ?([-,]) ?/g, "$1")
    .trim()
    .split(",")
    .map((part) => {
      const range = readRange(part);
      if (!range) return part;
      return range.first === range.last ? range.first : `${range.first}-${range.last}`;
    })
    .join(",");
}

/**
 * Whether pages differ at most in the kind of dash, case, or a last page that is written short, or the
 * remote record has only the first page, which tells nothing new.
 */
export function isSamePage(local: string, remote: string): boolean {
  const [ofLocal, ofRemote] = [foldPages(local), foldPages(remote)];
  return ofLocal === ofRemote || readRange(ofLocal)?.first === ofRemote;
}

const NUMBER_LABELS = {
  volume: /^(?:volume|vol)\b\.?\s*(?=\d)/,
  issue: /^(?:issue|iss|number|no)\b\.?\s*(?=\d)/,
};

/** `\u7b2c61\u5dfb`, `22\u53f7`: the number is the first group */
const JAPANESE_NUMBERS = {
  volume: /^(?:\u7b2c\s*)?(\d[\d\s-]*)\u5dfb$/,
  issue: /^(?:\u7b2c\s*)?(\d[\d\s-]*)\u53f7$/,
};

/** Whether volumes or issues differ at most in case, dashes, a label such as `Volume`, or leading zeros */
export function isSameNumber(field: keyof typeof NUMBER_LABELS, a: string, b: string): boolean {
  const [ofA, ofB] = [a, b].map((value) =>
    fold(value)
      .trim()
      .replace(NUMBER_LABELS[field], "")
      .replace(JAPANESE_NUMBERS[field], "$1")
      .trim()
      .replace(/(^|-)0+(?=\d)/g, "$1")
  );
  return isSameText(ofA ?? "", ofB ?? "");
}

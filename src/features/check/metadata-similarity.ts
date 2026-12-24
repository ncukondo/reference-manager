/**
 * Metadata similarity functions for comparing local vs remote reference metadata.
 */

import { normalize } from "../search/normalizer.js";
import { type AuthorName, splitInitials, toPlainText } from "./notation.js";

/**
 * Tokenize a title into a set of normalized words.
 */
function titleToWordSet(title: string): Set<string> {
  const normalized = normalize(toPlainText(title));
  if (normalized === "") return new Set();
  return new Set(normalized.split(" "));
}

/**
 * Check if two titles are similar by their words, using Jaccard similarity and Containment coefficient.
 * Returns true (similar) if Jaccard >= 0.5 OR Containment >= 0.8.
 * Returns true if either title is empty/undefined (not enough data to compare).
 */
function isSimilarByWords(local: string | undefined, remote: string | undefined): boolean {
  if (!local || !remote) return true;

  const localWords = titleToWordSet(local);
  const remoteWords = titleToWordSet(remote);

  if (localWords.size === 0 || remoteWords.size === 0) return true;

  // Intersection
  let intersectionSize = 0;
  for (const word of localWords) {
    if (remoteWords.has(word)) intersectionSize++;
  }

  // Jaccard = |A∩B| / |A∪B|
  const unionSize = localWords.size + remoteWords.size - intersectionSize;
  const jaccard = unionSize > 0 ? intersectionSize / unionSize : 0;

  // Containment = |A∩B| / min(|A|, |B|)
  const minSize = Math.min(localWords.size, remoteWords.size);
  const containment = minSize > 0 ? intersectionSize / minSize : 0;

  return jaccard >= 0.5 || containment >= 0.8;
}

/** `near`: they can be the same in another spelling, if nothing else speaks against it */
export type Likeness = "similar" | "near" | "different";

const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** One Japanese character, or a word of other letters or digits */
const TITLE_UNITS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
/** Hiragana, and words of any title, such as `\u306b\u95a2\u3059\u308b\u7814\u7a76`: they say nothing of the subject */
const COMMON_PARTS =
  /\p{Script=Hiragana}|\u7814\u7a76|\u691c\u8a0e|\u5831\u544a|\u8abf\u67fb|\u8003\u5bdf|\u95a2(?=\u3059|\u3057)/gu;

function unitsOf(title: string): string[] {
  // The long vowel mark is left out by some, as is the middle dot, which is punctuation
  const text = normalize(toPlainText(title)).replaceAll("\u30fc", "");
  const units = text.replace(COMMON_PARTS, " ").match(TITLE_UNITS) ?? [];
  return units.length > 1 ? units : (text.match(TITLE_UNITS) ?? []);
}

/** How many units two titles have in common, in the same order */
function countCommon(a: string[], b: string[]): number {
  let row: number[] = new Array(b.length + 1).fill(0);
  for (const unit of a) {
    const next = [0];
    for (const [i, other] of b.entries()) {
      next.push(unit === other ? (row[i] ?? 0) + 1 : Math.max(row[i + 1] ?? 0, next[i] ?? 0));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** Shorter titles can be a part of another one by chance */
const MIN_PART_LENGTH = 3;

/** Japanese has no spaces between words, so its titles are compared by their characters */
function compareCharacters(local: string, remote: string): Likeness {
  const [a, b] = [unitsOf(local), unitsOf(remote)];
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  // One without the subtitle
  if (short.length >= MIN_PART_LENGTH && long.join(" ").includes(short.join(" "))) return "similar";
  const share = (2 * countCommon(a, b)) / (a.length + b.length);
  if (share >= 0.65) return "similar";
  return share >= 0.5 ? "near" : "different";
}

/**
 * How similar two titles are: by their words, and two Japanese ones also by their characters. `near`
 * is only for these, as in a short title an old form of two characters (`\u5b78\u6703`) is much of it.
 */
export function compareTitles(local: string | undefined, remote: string | undefined): Likeness {
  if (isSimilarByWords(local, remote)) return "similar";
  if (!local || !remote || !JAPANESE.test(local) || !JAPANESE.test(remote)) return "different";
  return compareCharacters(local, remote);
}

export const isTitleSimilar = (local: string | undefined, remote: string | undefined): boolean =>
  compareTitles(local, remote) === "similar";

const normalizeName = (name: string): string => normalize(toPlainText(name));

/** A family name with the first initial */
const initialKey = (family: string, given: string): string =>
  `${normalizeName(family)}|${normalizeName(given).charAt(0)}`;

/**
 * The names of an author array: each family name or organization, with the keys of `initialKey` by which
 * `Good T.L.` in one field is found as the family name `Good`.
 */
function extractNames(authors: AuthorName[]): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const author of authors) {
    const name = author.literal || author.family;
    if (!name) continue;
    const full = !author.literal && author.given?.trim() ? [initialKey(name, author.given)] : [];
    const split = splitInitials(author).map(({ family, given }) => initialKey(family, given));
    const key = normalizeName(name);
    names.set(key, [...(names.get(key) ?? []), ...full, ...split]);
  }
  return names;
}

/**
 * Check if author lists are similar using family name overlap ratio. A name with its initials in one field
 * counts as this family name if the first initial is the same.
 * Overlap = |local_families ∩ remote_families| / |local_families|
 * Returns true (similar) if overlap >= 0.5.
 * Returns true if either side has no authors (not enough data).
 */
export function isAuthorSimilar(
  local: AuthorName[] | undefined,
  remote: AuthorName[] | undefined
): boolean {
  if (!local || !remote || local.length === 0 || remote.length === 0) return true;

  const localNames = extractNames(local);
  const remoteNames = extractNames(remote);

  if (localNames.size === 0 || remoteNames.size === 0) return true;

  const remoteKeys = new Set([...remoteNames.values()].flat());
  let overlapCount = 0;
  for (const [name, keys] of localNames) {
    if (remoteNames.has(name) || keys.some((key) => remoteKeys.has(key))) overlapCount++;
  }

  // Asymmetric by design: measures how many local authors appear in remote.
  // This correctly handles co-authors being added to the remote record (local is
  // a subset of remote → overlap = 1.0). The trade-off is that if remote has many
  // extra unrelated authors plus one coincidental match, overlap could be high.
  // In practice, this is rare for academic metadata.
  const overlap = overlapCount / localNames.size;
  return overlap >= 0.5;
}

/** A romanized Japanese name in one spelling: `Ohno`, `Oono` and `Ono`, `Shoji` and `Syouji` */
function romanizationKey(name: string): string {
  return normalizeName(name)
    .replace(/oh(?![aiueoy])|ou|oo/g, "o")
    .replace(/uu/g, "u")
    .replace(/sy|s(?=i)/g, "sh")
    .replace(/[tc]y|t(?=i)/g, "ch")
    .replace(/[zj]y|z(?=i)/g, "j")
    .replace(/t(?=u)/g, "ts")
    .replace(/(?<![a-z])hu|(?<=[aiueon])hu/g, "fu")
    .replace(/m(?=[bmp])/g, "n");
}

const wholeNameOf = ({ literal, family, given }: AuthorName): string =>
  literal || [family, given].filter(Boolean).join(" ");

/** Whether two texts of the same length differ in one character at most */
function isOneCharacterApart(a: string, b: string): boolean {
  const [ofA, ofB] = [[...a], [...b]];
  return (
    ofA.length === ofB.length && ofA.filter((character, i) => character !== ofB[i]).length <= 1
  );
}

/**
 * Whether two names can be one in another spelling: a Japanese one with one other character, as in
 * `\u9ad9\u6a4b` and `\u9ad8\u6a4b`, or one in another romanization.
 */
export function isNearName(a: AuthorName, b: AuthorName): boolean {
  const [nameA, nameB] = [a, b].map((author) => normalizeName(wholeNameOf(author)));
  if (!nameA || !nameB) return false;
  if (JAPANESE.test(nameA) || JAPANESE.test(nameB)) {
    const [ofA, ofB] = [nameA, nameB].map((name) => name.replaceAll(" ", ""));
    return [...(ofA ?? "")].length > 1 && isOneCharacterApart(ofA ?? "", ofB ?? "");
  }
  const [familyA, familyB] = [a, b].map((author) => romanizationKey(author.family ?? ""));
  if (familyA && familyA === familyB) return true;
  // The whole name can be in one field, in any order
  const [wholeA, wholeB] = [nameA, nameB].map((name) =>
    name.split(" ").map(romanizationKey).sort().join(" ")
  );
  return wholeA === wholeB;
}

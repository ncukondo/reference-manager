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
 * Check if two titles are similar using Jaccard similarity and Containment coefficient.
 * Returns true (similar) if Jaccard >= 0.5 OR Containment >= 0.8.
 * Returns true if either title is empty/undefined (not enough data to compare).
 */
export function isTitleSimilar(local: string | undefined, remote: string | undefined): boolean {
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

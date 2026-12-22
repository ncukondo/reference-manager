import type { CslItem } from "../../core/csl-json/types.js";
import { normalize } from "../search/normalizer.js";
import {
  checkSingleDuplicate,
  extractYear,
  normalizeAuthors,
  normalizeDoi,
  normalizeIsbnForComparison,
  stripArxivVersion,
} from "./detector.js";
import type { DuplicateMatch } from "./types.js";

/**
 * What an item can have in common with a duplicate: two items that match by any rule of
 * `checkSingleDuplicate()` share at least one of these. The opposite is not true.
 */
function getKeys(item: CslItem): string[] {
  const keys: string[] = [];
  const { DOI, PMID, ISBN, custom } = item;
  if (DOI) keys.push(`doi:${normalizeDoi(DOI)}`);
  if (PMID) keys.push(`pmid:${PMID}`);
  if (ISBN) keys.push(`isbn:${normalizeIsbnForComparison(ISBN)}`);
  if (custom?.arxiv_id) keys.push(`arxiv:${stripArxivVersion(custom.arxiv_id)}`);
  if (custom?.eric_id) keys.push(`eric:${custom.eric_id}`);
  if (custom?.scopus_id) keys.push(`scopus:${custom.scopus_id}`);

  const title = item.title && normalize(item.title);
  const authors = title && normalizeAuthors(item);
  const year = authors && extractYear(item);
  if (year) keys.push(`work:${JSON.stringify([title, authors, year])}`);
  return keys;
}

/**
 * Finds duplicates of many items without comparing each of them with the whole library: other
 * processes wait during `add`.
 */
export class DuplicateIndex {
  /** Positions in `items`, in ascending order */
  private readonly positions = new Map<string, number[]>();
  private readonly items: CslItem[] = [];

  constructor(items: CslItem[]) {
    for (const item of items) this.add(item);
  }

  /** Add an item, as if it were the last one of those the index was made with. */
  add(item: CslItem): void {
    const position = this.items.push(item) - 1;
    for (const key of getKeys(item)) {
      const found = this.positions.get(key);
      if (found) found.push(position);
      else this.positions.set(key, [position]);
    }
  }

  /** The first match of `detectDuplicate()`. */
  findFirst(item: CslItem): DuplicateMatch | undefined {
    const candidates = new Set(getKeys(item).flatMap((key) => this.positions.get(key) ?? []));
    const uuid = item.custom?.uuid;
    for (const position of [...candidates].sort((a, b) => a - b)) {
      const existing = this.items[position];
      // The same uuid is the same reference
      if (!existing || (uuid && existing.custom?.uuid === uuid)) continue;
      const match = checkSingleDuplicate(item, existing);
      if (match) return match;
    }
    return undefined;
  }
}

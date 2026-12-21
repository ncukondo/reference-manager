/**
 * A synthetic library of a realistic size: about 2.5 KB per reference, as with abstracts.
 * Always the same for the same arguments.
 */
import type { CslItem } from "../src/core/csl-json/types.js";

const WORDS =
  "patients treatment analysis clinical outcomes response cells expression model risk factors study protein controlled trial education learning assessment simulation medical students surgery cancer imaging therapy quality measures systematic review evidence population".split(
    " "
  );

/** The same sequence of numbers from 0 to 1 for the same seed (mulberry32). */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param prefix - Of everything that identifies a reference: id, DOI, title. The PMID follows it */
export function createReferences(count: number, prefix: string): CslItem[] {
  const seed = [...prefix].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7);
  const random = createRandom(seed);
  const words = (length: number) =>
    Array.from({ length }, () => WORDS[Math.floor(random() * WORDS.length)]).join(" ");
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    type: "article-journal",
    title: `${prefix} ${i} ${words(12)}`,
    author: Array.from({ length: 6 }, () => ({ family: words(1), given: words(1) })),
    issued: { "date-parts": [[1990 + (i % 35), 1 + (i % 12)]] },
    "container-title": `Journal of ${words(3)}`,
    volume: String(1 + (i % 90)),
    page: `${i}-${i + 9}`,
    DOI: `10.1234/${prefix}.${i}`,
    ...(i % 2 && { PMID: String(seed * 100_000 + i) }),
    abstract: words(180),
    keyword: [words(1), words(2)],
  }));
}

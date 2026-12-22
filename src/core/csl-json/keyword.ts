/**
 * The forms of `keyword` (spec/features/metadata.md).
 *
 * CSL-JSON stores keywords as one string; reference-manager separates them with ";", so a comma can
 * be part of a keyword ("Diabetes Mellitus, Type 2"). In memory they are an array.
 */

/** What separates keywords in the stored string */
const SEPARATOR = ";";

/**
 * Turn an accepted form of `keyword` into the in-memory array.
 *
 * A string is split on ";". In an array each element is a keyword, and an element holding a ";" is
 * split too: the stored string could not keep it as one. Keywords are trimmed and empty ones dropped.
 *
 * @returns Keywords, or undefined if none is left
 */
export function splitKeywords(value: string | readonly string[]): string[] | undefined {
  const parts = typeof value === "string" ? [value] : value;
  const keywords = parts
    .flatMap((part) => part.split(SEPARATOR))
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword !== "");
  return keywords.length > 0 ? keywords : undefined;
}

/**
 * Turn the in-memory array into the CSL-JSON string, as written to the library file and to output.
 *
 * @returns The keywords joined with "; ", or undefined if there are none
 */
export function joinKeywords(keywords: readonly string[] | undefined): string | undefined {
  if (!keywords || keywords.length === 0) return undefined;
  return keywords.join(`${SEPARATOR} `);
}

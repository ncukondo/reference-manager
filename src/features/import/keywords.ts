/**
 * Keyword conversion for BibTeX, RIS and NBIB imports
 *
 * citation-js returns `keyword` as one string joined with a bare ",", so a comma that belongs to
 * a keyword ("Diabetes Mellitus, Type 2") looks like a separator afterwards. The `protect*`
 * functions replace such commas with a placeholder before citation-js runs, and
 * `splitImportedKeywords` restores them while turning its result into the in-memory array.
 */

/** Private-use character standing in for a comma that is part of a keyword */
const COMMA_PLACEHOLDER = "\uE000";

/** Characters that matter when scanning a BibTeX value; escaped characters are skipped */
const BIBTEX_KEYWORD_TOKEN = /\\.|[{},;]/gs;

/** Start of a RIS line that carries a tag (same rule as @citation-js/plugin-ris) */
const RIS_TAG_PATTERN = /^([A-Z][A-Z0-9]) {2}-(?: |$)/;

/**
 * Protect the commas that are part of a keyword in a raw BibTeX `keywords` value.
 *
 * Commas inside braces never separate keywords. If the list is separated by semicolons
 * (Web of Science, Scopus), no comma does.
 *
 * @param raw - Field value as written in the BibTeX file, without its outer delimiters
 */
export function protectBibtexKeywordCommas(raw: string): string {
  let depth = 0;
  let hasTopLevelSemicolon = false;

  const result = raw.replace(BIBTEX_KEYWORD_TOKEN, (token) => {
    if (token === "{") depth++;
    else if (token === "}") depth--;
    else if (token === ";" && depth === 0) hasTopLevelSemicolon = true;
    else if (token === "," && depth > 0) return COMMA_PLACEHOLDER;
    return token;
  });

  return hasTopLevelSemicolon ? result.replaceAll(",", COMMA_PLACEHOLDER) : result;
}

/**
 * Protect the commas in the KW values of RIS content.
 *
 * RIS holds one keyword per KW line, so no comma is a separator. EndNote writes a single KW tag
 * followed by one keyword per line; citation-js would join those lines with spaces, so each one
 * gets its own tag.
 */
export function protectRisKeywordCommas(content: string): string {
  let inKeywords = false;

  return content
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      const tag = RIS_TAG_PATTERN.exec(trimmed)?.[1];
      if (tag) {
        inKeywords = tag === "KW";
      }
      if (!inKeywords || trimmed === "") {
        return line;
      }
      const tagged = tag ? line : `KW  - ${trimmed}`;
      return tagged.replaceAll(",", COMMA_PLACEHOLDER);
    })
    .join("\n");
}

/**
 * Convert the `keyword` string returned by citation-js to the in-memory array.
 *
 * Semicolons always separate: the library file joins keywords with "; ", so a keyword
 * cannot contain one.
 *
 * @returns Keywords, or undefined if there are none
 */
export function splitImportedKeywords(keyword: unknown): string[] | undefined {
  if (typeof keyword !== "string") {
    return undefined;
  }

  const keywords = keyword
    .split(/[,;]/)
    .map((k) => k.replaceAll(COMMA_PLACEHOLDER, ",").trim())
    .filter((k) => k !== "");

  return keywords.length > 0 ? keywords : undefined;
}

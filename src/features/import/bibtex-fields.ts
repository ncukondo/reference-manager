/**
 * Clean-up of raw BibTeX field values before citation-js converts them (#159)
 *
 * citation-js decodes most LaTeX (accents, `\&`, `--`, `~`, braces), but keeps the spacing commands
 * as written, and keeps `doi` and `url` verbatim, escapes included.
 */

/** A backslash and the character after it; `\\` (a line break) is one such pair */
const LATEX_ESCAPE = /\\(.)/gs;

/** What each LaTeX spacing command (thin, medium, thick, negative thin space) becomes */
const LATEX_SPACING: Record<string, string> = { ",": " ", ":": " ", ">": " ", ";": " ", "!": "" };

/** Characters that LaTeX needs escaped and that a DOI or URL may hold */
const VERBATIM_ESCAPED = new Set(["_", "%", "&", "#", "$"]);

/** Fields that citation-js keeps verbatim */
const VERBATIM_FIELDS = new Set(["doi", "url"]);

/**
 * Turn the LaTeX spacing commands of a raw value into plain text: `\,`, `\:`, `\>` and `\;`
 * become a space and `\!` is removed. `\\` is skipped, so the comma of `\\,` is left alone.
 */
export function convertLatexSpacing(raw: string): string {
  return raw.replace(LATEX_ESCAPE, (pair, char: string) => LATEX_SPACING[char] ?? pair);
}

/**
 * Remove the backslash before `_ % & # $` in a raw `doi` or `url` value (`10.1000/a\_b`).
 * A DOI or URL never holds a backslash of its own, but LaTeX-minded exporters add these.
 */
export function unescapeVerbatim(raw: string): string {
  return raw.replace(LATEX_ESCAPE, (pair, char: string) =>
    VERBATIM_ESCAPED.has(char) ? char : pair
  );
}

/**
 * Clean one raw field value: verbatim fields are unescaped, every other field gets its spacing
 * commands converted. Values that are not strings (a bare year) are returned unchanged.
 *
 * @param field - Field name as written in the BibTeX file (any letter case)
 * @param value - Raw value from the first citation-js parsing step
 */
export function cleanBibtexField(field: string, value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  return VERBATIM_FIELDS.has(field.toLowerCase())
    ? unescapeVerbatim(value)
    : convertLatexSpacing(value);
}

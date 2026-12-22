/**
 * Keyword conversion for BibTeX, RIS and NBIB imports
 *
 * citation-js returns `keyword` as one string joined with a bare ",", so a comma that belongs to
 * a keyword ("Diabetes Mellitus, Type 2") looks like a separator afterwards. The `prepare*`
 * functions replace such commas with a placeholder before citation-js runs, and
 * `splitImportedKeywords` restores them while turning its result into the in-memory array.
 * They also decode entities first, whose ";" would otherwise separate (`R&amp;D`, #159).
 */

import { HTML4_ENTITIES } from "./html-entities.js";

/** Private-use character standing in for a comma that is part of a keyword */
const COMMA_PLACEHOLDER = "\uE000";

/** Characters that matter when scanning a BibTeX value; escaped characters are skipped */
const BIBTEX_KEYWORD_TOKEN = /\\.|[{},;]/gs;

/** Start of a RIS line that carries a tag (same rule as @citation-js/plugin-ris) */
const RIS_TAG_PATTERN = /^([A-Z][A-Z0-9]) {2}-(?: |$)/;

/** A named entity, or a decimal or hexadecimal character reference */
const ENTITY_PATTERN = /&(?:([A-Za-z][A-Za-z0-9]*)|#(\d+)|#[xX]([0-9a-fA-F]+));/g;

/** Code point of a named entity: those of HTML 4, and `&apos;` of XML */
function namedEntity(name: string): number | undefined {
  return name === "apos"
    ? 0x27
    : Object.hasOwn(HTML4_ENTITIES, name)
      ? HTML4_ENTITIES[name]
      : undefined;
}

/**
 * Whether a character reference may be decoded: not NUL, a control character other than white
 * space, a surrogate (half of a pair, never a character of its own) or beyond Unicode
 */
function isDecodable(codePoint: number): boolean {
  if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return false;
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) return true;
  return !(codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f));
}

/** Decode each entity once; an entity that cannot be decoded is left as written */
function decodeOnce(value: string): string {
  return value.replace(ENTITY_PATTERN, (entity, name?: string, decimal?: string, hex?: string) => {
    const codePoint =
      name !== undefined
        ? namedEntity(name)
        : decimal !== undefined
          ? Number(decimal)
          : Number.parseInt(hex ?? "", 16);
    return codePoint !== undefined && isDecodable(codePoint)
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}

/**
 * Decode the entities that exporters leave in keywords (`R&amp;D`, `Caf&eacute;`).
 *
 * The named entities of HTML 4 and `&apos;` are decoded, and decimal and hexadecimal character
 * references. What an entity decodes to is decoded again, so a double-encoded `&amp;amp;` gives
 * `&`. An entity that is left (an unknown name, a surrogate, a control character) keeps its
 * name but loses its `;`, which would otherwise separate keywords: the library could not store it
 * in one keyword.
 */
export function decodeKeywordEntities(value: string): string {
  let decoded = value;
  for (let previous = ""; decoded !== previous; ) {
    previous = decoded;
    decoded = decodeOnce(decoded);
  }
  return decoded.replace(ENTITY_PATTERN, (entity) => entity.slice(0, -1));
}

/**
 * Prepare a raw BibTeX `keywords` value for citation-js.
 *
 * Entities are decoded first. Then the commas that are part of a keyword are protected: commas
 * inside braces never separate keywords, and if the list is separated by semicolons (Web of
 * Science, Scopus), no comma does.
 *
 * @param raw - Field value as written in the BibTeX file, without its outer delimiters
 */
export function prepareBibtexKeywords(raw: string): string {
  let depth = 0;
  let hasTopLevelSemicolon = false;

  const result = decodeKeywordEntities(raw).replace(BIBTEX_KEYWORD_TOKEN, (token) => {
    if (token === "{") depth++;
    else if (token === "}") depth--;
    else if (token === ";" && depth === 0) hasTopLevelSemicolon = true;
    else if (token === "," && depth > 0) return COMMA_PLACEHOLDER;
    return token;
  });

  return hasTopLevelSemicolon ? result.replaceAll(",", COMMA_PLACEHOLDER) : result;
}

/**
 * Prepare the KW values of RIS content for citation-js.
 *
 * Entities are decoded. RIS holds one keyword per KW line, so no comma is a separator. Lines
 * without a tag after a KW line are read by their indentation (#159):
 * - not indented: a keyword of its own. EndNote writes a single KW tag followed by one keyword per
 *   line; citation-js would join those lines with spaces, so each one gets its own tag
 * - indented, right below a keyword: the rest of that keyword, wrapped; joined to it with a space
 */
export function prepareRisKeywords(content: string): string {
  let inKeywords = false;
  const lines: string[] = [];

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    const tag = RIS_TAG_PATTERN.exec(trimmed)?.[1];
    if (tag) {
      inKeywords = tag === "KW";
    }
    if (!inKeywords || trimmed === "") {
      lines.push(line);
      continue;
    }

    const value = decodeKeywordEntities(trimmed).replaceAll(",", COMMA_PLACEHOLDER);
    const previous = lines.at(-1);
    if (tag) {
      lines.push(value);
    } else if (/^\s/.test(line) && previous !== undefined && previous.trim() !== "") {
      lines[lines.length - 1] = `${previous.trimEnd()} ${value}`;
    } else {
      lines.push(`KW  - ${value}`);
    }
  }

  return lines.join("\n");
}

/**
 * Convert the `keyword` string returned by citation-js to the in-memory array.
 *
 * Semicolons always separate: the library file joins keywords with "; ", so a keyword
 * cannot contain one. White space inside a keyword is collapsed to one space, and a keyword
 * that is already in the list, ignoring letter case and Unicode form, is dropped (#159): PubMed
 * often gives the same term as a MeSH heading (`MH`) and an author keyword (`OT`).
 *
 * @returns Keywords, or undefined if there are none
 */
export function splitImportedKeywords(keyword: unknown): string[] | undefined {
  if (typeof keyword !== "string") {
    return undefined;
  }

  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const part of keyword.split(/[,;]/)) {
    const k = part.replaceAll(COMMA_PLACEHOLDER, ",").replace(/\s+/g, " ").trim();
    const key = k.normalize("NFC").toLowerCase();
    if (k !== "" && !seen.has(key)) {
      seen.add(key);
      keywords.push(k);
    }
  }

  return keywords.length > 0 ? keywords : undefined;
}

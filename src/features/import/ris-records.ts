/**
 * Splitting of RIS content into its records (#190)
 *
 * citation-js skips a tag without a value before it looks at the tag, so neither an empty `TY` nor
 * the usual `ER  -` ends a record there: records run into each other. Records are therefore split
 * here, and each is converted on its own.
 */

import { RIS_TAG_PATTERN, prepareRisKeywords } from "./keywords.js";
import { resolveRisType } from "./ris-types.js";

/** One record of a RIS file */
export type RisRecord = {
  /** Value of its `TY` line: empty if the line has none, undefined if there is no such line */
  type: string | undefined;
  /** The other lines, without `TY` and `ER` */
  lines: string[];
};

/** Where citation-js ends a value */
const VALUE_END = / {2}-(?: |$)/;

type TagLine = { tag: string; value: string };

/** Tag and value of a line, if it starts with a tag */
function parseTagLine(line: string): TagLine | undefined {
  const trimmed = line.trim();
  const match = RIS_TAG_PATTERN.exec(trimmed);
  if (!match?.[1]) {
    return undefined;
  }
  const value = trimmed.slice(match[0].length).split(VALUE_END)[0] ?? "";
  return { tag: match[1], value: value.trim() };
}

/** A `TY` line without the space before its value (`TY  -JOUR`), indented or not, as other tags */
const TY_WITHOUT_SPACE = /^\s*TY {2}-(.*)$/;

/**
 * A `TY` line with other white space around the hyphen (`TY - JOUR`), or none; not indented. For
 * lines without white space at the end.
 */
const TY_WITH_OTHER_SPACES = /^TY(\s*)-\s*([A-Za-z]*)$/;

/**
 * Value of a line that is meant as a `TY` line but malformed, or undefined for any other line
 *
 * Joined to the value above it, such a line would silently merge two records. A line of a wrapped
 * value must not be taken for one, so that a line without the exact `TY  -` counts only if it holds
 * nothing but a known type, or, with white space before the hyphen, a word in capitals or nothing.
 */
function parseMalformedTypeLine(line: string): string | undefined {
  const value = TY_WITHOUT_SPACE.exec(line)?.[1];
  if (value !== undefined) {
    return value.trim();
  }
  const [, space, word] = TY_WITH_OTHER_SPACES.exec(line.trimEnd()) ?? [];
  if (space === undefined || word === undefined || word !== word.toUpperCase()) {
    return undefined;
  }
  return space !== "" || resolveRisType(word) !== undefined ? word : undefined;
}

/** Value of a `TY` line, also a malformed one, or undefined for any other line */
function parseTypeLine(line: string, tagLine: TagLine | undefined): string | undefined {
  return tagLine?.tag === "TY" ? tagLine.value : parseMalformedTypeLine(line);
}

/** Whether a line holds text: a tag with a value, or any text without a tag */
function hasText(line: string): boolean {
  const tagLine = parseTagLine(line);
  return tagLine ? tagLine.value !== "" : line.trim() !== "";
}

/**
 * Split RIS content (with LF line endings) into its records
 *
 * A `TY` line starts a record, with or without a value, and an `ER` line ends one. Without an `ER`,
 * the next `TY` ends it. Malformed `TY` lines count too: see `parseMalformedTypeLine`.
 *
 * Tags outside a record (after an `ER`, or before the first `TY`) are a record without a type, so
 * that they are neither lost nor put into another record; tags without a value there are left out.
 * Text without a tag there belongs to no record.
 */
export function splitRisRecords(content: string): RisRecord[] {
  const records: RisRecord[] = [];
  let current: RisRecord | undefined;

  const start = (record: RisRecord) => {
    current = record;
    records.push(record);
  };

  for (const line of content.split("\n")) {
    const tagLine = parseTagLine(line);
    const type = parseTypeLine(line, tagLine);
    if (type !== undefined) {
      start({ type, lines: [] });
    } else if (tagLine?.tag === "ER") {
      current = undefined;
    } else if (current) {
      // Text right below `TY` continues no field
      if (tagLine || current.lines.length > 0) current.lines.push(line);
    } else if (tagLine && (tagLine.value !== "" || tagLine.tag === "KW")) {
      // The keywords may be on the lines below an empty `KW`
      start({ type: undefined, lines: [line] });
    }
  }

  return records.filter((record) => record.type !== undefined || record.lines.some(hasText));
}

/**
 * Write a record as RIS that citation-js reads as one record of the given type
 */
export function formatRisRecord(record: RisRecord, type: string): string {
  // Blank lines at the end would be joined to the last value as spaces
  const body = prepareRisKeywords(record.lines.join("\n")).trimEnd();
  return [`TY  - ${type}`, ...(body ? [body] : []), "ER  - "].join("\n");
}

/** Tags of a record that have a value, with how often */
export function countTags(record: RisRecord): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of record.lines) {
    const tagLine = parseTagLine(line);
    if (tagLine && tagLine.value !== "") {
      counts.set(tagLine.tag, (counts.get(tagLine.tag) ?? 0) + 1);
    }
  }
  return counts;
}

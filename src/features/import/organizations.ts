/**
 * Organizations in records fetched from a service (#205). Crossref gives one as
 * `{ "name": "World Health Organization" }`, which is not CSL: citation-js and the validation of
 * fetched records would drop it. See "Organizations" in spec/features/add.md.
 */

import { nonEmptyString } from "./doi-records.js";
import { isRecord } from "./request.js";

/** The name fields of CSL. A record has other lists with a `name`, such as `funder` */
const NAME_FIELDS = [
  "author",
  "chair",
  "collection-editor",
  "compiler",
  "composer",
  "container-author",
  "contributor",
  "curator",
  "director",
  "editor",
  "editorial-director",
  "executive-producer",
  "guest",
  "host",
  "illustrator",
  "interviewer",
  "narrator",
  "organizer",
  "original-author",
  "performer",
  "producer",
  "recipient",
  "reviewed-author",
  "script-writer",
  "series-creator",
  "translator",
];

/**
 * Read a list of names. An entry with a `name` and neither `family` nor `literal` becomes a literal, in
 * its place, without the white space at its ends and the line breaks inside. An entry without any name
 * is dropped, as citation-js drops it. Others are left as they are.
 */
export function readNameList(list: unknown[]): unknown[] {
  return list.flatMap((entry) => {
    if (!isRecord(entry)) return [entry];
    const name = nonEmptyString(entry.name);
    if (name && !nonEmptyString(entry.family) && !nonEmptyString(entry.literal)) {
      return [{ literal: name.trim().replace(/\s*[\r\n]+\s*/g, " ") }];
    }
    return entry.family || entry.given || entry.literal ? [entry] : [];
  });
}

/** Read the name fields of a fetched record. One in which no name is left is dropped */
export function readOrganizations(record: unknown): unknown {
  if (!isRecord(record)) return record;
  const result = { ...record };
  for (const field of NAME_FIELDS) {
    const list = record[field];
    if (!Array.isArray(list) || list.length === 0) continue;
    const names = readNameList(list);
    if (names.length > 0) result[field] = names;
    else delete result[field];
  }
  return result;
}

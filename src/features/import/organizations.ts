/**
 * Organizations in records fetched from a service (#205). Crossref gives one as
 * `{ "name": "World Health Organization" }`, which is not CSL: citation-js and the validation of
 * fetched records would drop it. See "Organizations" in spec/features/add.md.
 */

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** An entry with a `name` and neither `family` nor `literal` as a literal; any other as it is */
function readName(entry: unknown): unknown {
  if (!isRecord(entry) || !isFilled(entry.name)) return entry;
  return isFilled(entry.family) || isFilled(entry.literal) ? entry : { literal: entry.name };
}

/** Turn the organizations in the name fields of a fetched record into CSL literals, in their places */
export function readOrganizations(record: unknown): unknown {
  if (!isRecord(record)) return record;
  const names = NAME_FIELDS.flatMap((field) => {
    const list = record[field];
    return Array.isArray(list) ? [[field, list.map(readName)]] : [];
  });
  return { ...record, ...Object.fromEntries(names) };
}

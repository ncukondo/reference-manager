/**
 * Compares a reference with the record of an agency other than Crossref (#194). Such a record can have
 * the title, the authors and the journal in several languages, or not in that of the reference: only values
 * of the same language are compared. See spec/features/check.md "Records of Other Agencies".
 */
import type { CslItem } from "../../core/csl-json/types.js";
import { normalize } from "../search/normalizer.js";
import type { AgencyRecord, AgencyTitle } from "./agency-record.js";
import type { RemoteMetadata } from "./crossref-client.js";
import { localFieldsOf } from "./local-fields.js";
import {
  type LocalMetadataFields,
  type MetadataComparisonResult,
  compareMetadata,
  isJournalInOtherSpelling,
} from "./metadata-comparator.js";
import { type Likeness, compareTitles } from "./metadata-similarity.js";
import {
  type AuthorName,
  isSameAuthors,
  isSameContainerTitle,
  isSamePage,
  isSameText,
  toPlainText,
} from "./notation.js";
import type { NotCompared } from "./types.js";

export interface AgencyComparison extends MetadataComparisonResult {
  /** The values of the record that were compared, as an update writes them */
  values: Partial<CslItem>;
  notCompared: NotCompared[];
  /** Whether any field was compared */
  isCompared: boolean;
}

/** The value of the record to compare a field with, or why there is none. Empty if the record lacks the field */
type Choice<T> = { value?: T; reason?: NotCompared["reason"] };

/** Whether a text is Japanese: by its script, as the languages that the records name are not reliable */
const isJapanese = (text: string): boolean =>
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(toPlainText(text));

const wholeName = ({ literal, family, given }: AuthorName): string =>
  literal || [family, given].filter(Boolean).join(" ");

const reasonFor = (isJapaneseWanted: boolean): NotCompared["reason"] =>
  isJapaneseWanted ? "not_in_japanese" : "only_in_japanese";

/** Whether the reference is Japanese, for a field that it lacks; undefined if it has no text that tells */
function languageOf(local: LocalMetadataFields): boolean | undefined {
  const texts = [
    local.title,
    local["container-title"],
    (local.author ?? []).map(wholeName).join(" "),
  ];
  const text = texts.find((value) => value?.trim());
  return text === undefined ? undefined : isJapanese(text);
}

/** The first of the values that is the text itself, else the first that is the same but for the notation */
function findSame<T>(
  values: T[],
  textOf: (value: T) => string,
  local: string,
  isSame: (value: T) => boolean
): T | undefined {
  return values.find((value) => textOf(value) === local) ?? values.find(isSame);
}

/** Whether a title is that of the record, with a subtitle that the record has only in another language */
function isSameBeforeSubtitle(local: string, { value, lacksSubtitle }: AgencyTitle): boolean {
  if (!lacksSubtitle) return false;
  const separators = local.matchAll(/\s*[:\uff1a]\s*|\s+[\p{Pd}~\u301c\uff5e]+\s*/gu);
  return [...separators].some(({ index }) => index > 0 && isSameText(local.slice(0, index), value));
}

function chooseTitle(
  local: string | undefined,
  titles: AgencyTitle[],
  language: boolean | undefined
): Choice<string> {
  const isWanted = local ? isJapanese(local) : language;
  const candidates = titles.filter(
    ({ value }) => isWanted === undefined || isJapanese(value) === isWanted
  );
  const [first] = candidates;
  if (!first)
    return isWanted !== undefined && titles.length > 0 ? { reason: reasonFor(isWanted) } : {};
  if (!local) return { value: first.value };

  const same = findSame(
    candidates,
    ({ value }) => value,
    local,
    ({ value }) => isSameText(local, value)
  );
  if (same) return { value: same.value };
  // The value of the reference, as that of the record would remove the subtitle
  if (candidates.some((title) => isSameBeforeSubtitle(local, title))) return { value: local };
  const like = (likeness: Likeness) =>
    candidates.find(({ value }) => compareTitles(local, value) === likeness);
  return { value: (like("similar") ?? like("near") ?? first).value };
}

function chooseJournal(
  local: string | undefined,
  { journals, otherJournals }: AgencyRecord,
  language: boolean | undefined
): Choice<string> {
  if (local) {
    const same = findSame(
      journals,
      (title) => title,
      local,
      (title) => isSameContainerTitle(local, title)
    );
    if (same) return { value: same };
    // Never a value to update with, so it is not even another notation
    if (otherJournals.some((title) => isSameContainerTitle(local, title))) return { value: local };
  }
  const isWanted = local ? isJapanese(local) : language;
  const value = journals.find((title) => isWanted === undefined || isJapanese(title) === isWanted);
  if (value) return { value };
  if (journals.length > 0 && isWanted !== undefined) return { reason: reasonFor(isWanted) };
  return local && otherJournals.length > 0 ? { reason: "no_full_title" } : {};
}

/** Either the pages or the article number can be the same; the first is what an update writes */
function choosePage(local: string | undefined, [first, ...others]: string[]): Choice<string> {
  if (first === undefined) return {};
  if (local && !isSamePage(local, first) && others.some((page) => isSamePage(local, page))) {
    return { value: local };
  }
  return { value: first };
}

/** To look up a name; two different names can have the same key */
const nameKey = (text: string): string =>
  normalize(toPlainText(text))
    .split(" ")
    .sort()
    .join(isJapanese(text) ? "" : " ");

/** How a name in two fields is written in one: in both orders, and in Japanese also without a space */
function formsOf({ family = "", given = "" }: AuthorName): string[] {
  const forms = [`${given} ${family}`, `${family} ${given}`, `${family}, ${given}`];
  return isJapanese(family + given) ? [...forms, `${family}${given}`] : forms;
}

const isInTwoFields = ({ literal, family, given }: AuthorName): boolean =>
  !literal && Boolean(family?.trim() && given?.trim());

/** Whether one has the whole name in one field, and the other the same in two */
function isSameWholeName(a: AuthorName, b: AuthorName): boolean {
  if (isInTwoFields(a) === isInTwoFields(b)) return false;
  const [one, two] = isInTwoFields(a) ? [b, a] : [a, b];
  return formsOf(two).some((form) => isSameText(wholeName(one), form));
}

/**
 * The authors of the reference with the names in the form of the record where only one of both has a name
 * in one field, as `ref add` stores those of arXiv (`John Smith`). Others stay as they are.
 */
function alignAuthors(local: AuthorName[], names: AuthorName[]): AuthorName[] {
  const byKey = new Map<string, AuthorName[]>();
  for (const name of names) {
    // Japanese names are also written without a space between the family and the given name
    for (const key of new Set([nameKey(wholeName(name)), nameKey(formsOf(name).at(-1) ?? "")])) {
      byKey.set(key, [...(byKey.get(key) ?? []), name]);
    }
  }
  return local.map((author) => {
    const keys = [wholeName(author), formsOf(author).at(-1) ?? ""].map(nameKey);
    const found = keys.flatMap((key) => byKey.get(key) ?? []);
    return found.find((name) => isSameWholeName(author, name)) ?? author;
  });
}

const isJapaneseName = (name: AuthorName): boolean => isJapanese(wholeName(name));

/** The authors of the record, each in the language of the author in this place of the reference */
function chooseByPlace(local: AuthorName[], authors: AuthorName[][]): AuthorName[] | undefined {
  const chosen: AuthorName[] = [];
  for (const [i, names] of authors.entries()) {
    const author = local[i] ?? {};
    const candidates = names.filter((name) => isJapaneseName(name) === isJapaneseName(author));
    const name =
      candidates.find((candidate) => isSameAuthors([author], [candidate])) ?? candidates[0];
    if (!name) return undefined;
    chosen.push(name);
  }
  return chosen;
}

/** The authors of the record in one language. A Japanese list can have authors without a Japanese name */
function chooseByLanguage(authors: AuthorName[][], isWanted: boolean): AuthorName[] | undefined {
  const chosen = authors.map((names) => names.find((name) => isJapaneseName(name) === isWanted));
  if (!(isWanted ? chosen.some(Boolean) : chosen.every(Boolean))) return undefined;
  return chosen.map((name, i) => name ?? authors[i]?.[0] ?? {});
}

function chooseAuthors(
  local: AuthorName[],
  authors: AuthorName[][],
  language: boolean | undefined
): Choice<AuthorName[]> {
  if (authors.length === 0) return {};
  const isWanted = local.length > 0 ? local.some(isJapaneseName) : language;
  if (isWanted === undefined) return { value: authors.map(([name = {}]) => name) };
  const value =
    local.length === authors.length
      ? chooseByPlace(local, authors)
      : chooseByLanguage(authors, isWanted);
  return value ? { value } : { reason: reasonFor(isWanted) };
}

/** The date of a dataset or of software can be that of another version than the one that is cited */
const UNDATED_TYPES = ["dataset", "software"];
const isUndated = (type: string | undefined) => UNDATED_TYPES.includes(type?.toLowerCase() ?? "");

const yearOf = (issued: { "date-parts"?: number[][] } | undefined) =>
  Number(issued?.["date-parts"]?.[0]?.[0]);

/**
 * Whether a reference is that of another work although neither title nor authors could be compared:
 * at least two of journal, year, volume and pages differ, and none of them is the same. The issue does not
 * count, as its small numbers are often the same by chance, nor years next to each other. A journal with a
 * similar Japanese name counts for neither, as it can be the same in old characters or another journal.
 */
function isOtherWork(
  local: LocalMetadataFields,
  remote: RemoteMetadata,
  { fieldDiffs }: MetadataComparisonResult
): boolean {
  const pairs = {
    "container-title": [local["container-title"], remote.containerTitle],
    issued: [yearOf(local.issued), yearOf(remote.issued)],
    volume: [local.volume, remote.volume],
    page: [local.page, remote.page],
  };
  const differs = (field: string) => fieldDiffs.some((diff) => diff.field === field);
  const both = Object.entries(pairs).filter(([field, [a, b]]) => {
    if (!a || !b) return false;
    const isJournal = field === "container-title";
    return !(isJournal && differs(field) && isJournalInOtherSpelling(String(a), String(b)));
  });
  const differing = both.filter(([field]) => differs(field));
  const isFar = Math.abs(yearOf(local.issued) - yearOf(remote.issued)) > 1;
  const counted = differing.filter(([field]) => field !== "issued" || isFar);
  return both.length === differing.length && counted.length >= 2;
}

/** The authors with a name; a list without any, stored by earlier versions, is like none */
const namedAuthors = (authors: AuthorName[] = []): AuthorName[] =>
  authors.filter((author) => wholeName(author).trim());

const withoutUndefined = (fields: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/** A text; undefined if it is blank */
const filled = (text: string | undefined) => (text?.trim() ? text : undefined);

/** Compare a reference with the record of the agency of its DOI */
export function compareWithRecord(item: CslItem, record: AgencyRecord): AgencyComparison {
  const local = localFieldsOf(item);
  const language = languageOf(local);
  const localAuthors = alignAuthors(namedAuthors(local.author), record.authors.flat());

  const title = chooseTitle(filled(local.title), record.titles, language);
  const author = chooseAuthors(localAuthors, record.authors, language);
  const journal = chooseJournal(filled(local["container-title"]), record, language);
  const page = choosePage(local.page, record.pages);
  const hasDate = !isUndated(record.type) && !isUndated(local.type);

  // Not the type: those of the agencies are coarser than those of CSL
  const remote: RemoteMetadata = withoutUndefined({
    title: title.value,
    author: author.value,
    containerTitle: journal.value,
    page: page.value,
    volume: record.volume,
    issue: record.issue,
    issued: hasDate ? record.issued : undefined,
  });
  const { containerTitle, ...values } = remote;

  const comparison = compareMetadata(local, remote, { localAuthors, acceptsNearNames: true });
  const isIdentityCompared =
    (filled(local.title) && remote.title !== undefined) ||
    (localAuthors.length > 0 && remote.author !== undefined);
  const isMismatch = !isIdentityCompared && isOtherWork(local, remote, comparison);

  const choices = { title, author, "container-title": journal };
  return {
    ...comparison,
    ...(isMismatch && { classification: "metadata_mismatch" as const }),
    values: withoutUndefined({ ...values, "container-title": containerTitle }),
    notCompared: Object.entries(choices).flatMap(([field, { reason }]) =>
      reason ? [{ field, reason }] : []
    ),
    isCompared: Object.keys(remote).length > 0,
  };
}

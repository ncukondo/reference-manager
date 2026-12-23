import {
  type AmbiguousMatch,
  AmbiguousReferenceError,
} from "../../core/ambiguous-reference-error.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryAccess, LibraryDraft } from "../../core/library-interface.js";
import type { CheckConfig } from "../check/checker.js";
import {
  type CheckedReference,
  hasSameIdentifiers,
  hasSavedFailure,
  isAboutOtherWork,
  toSavedCheck,
  withPreviousCheck,
} from "../check/saved-check.js";
import type { CheckResult } from "../check/types.js";
import { checkFailed, checkedParts } from "../check/unverified.js";
import { RequestRun, type ServiceWait } from "../import/request-run.js";
import { describeAmbiguity } from "./ambiguity.js";

export interface CheckOperationOptions {
  identifiers?: string[];
  idType?: IdentifierType;
  all?: boolean;
  searchQuery?: string;
  skipDays?: number;
  save?: boolean;
  metadata?: boolean;
  config?: { email?: string; pubmed?: { email?: string; apiKey?: string } };
  /**
   * Stops the checks: no request is sent any more, and the results until then are saved and returned,
   * with the number of references that were not checked. It does not keep them from being saved.
   */
  stop?: AbortSignal;
  /** Waited for before anything that can block the process for long while the results are saved */
  beforeSave?: () => Promise<void>;
  /** Called before the first check, after each one, and when a service has to be waited for */
  onProgress?: (progress: CheckProgress) => void;
}

/** How far the checks are. Only references that are checked count, not those skipped as checked recently. */
export interface CheckProgress {
  checked: number;
  total: number;
  /** Given once for each wait: all requests to the service wait until then */
  waiting?: ServiceWait;
}

/** A result that was not saved into its reference as it is, and why. */
export interface UnsavedCheckResult {
  id: string;
  reason: string;
  /** Set if it was saved, but beside findings of these types of another check, which it does not show */
  kept?: string[];
}

/**
 * An id or uuid that several references of the library have, as in a hand-edited or merged
 * library. Commands refuse it, as it is not certain which reference is meant.
 */
export interface RepeatedIdentifier {
  key: "id" | "uuid";
  value: string;
  /** The references that have it; a uuid only if the library file has it */
  references: AmbiguousMatch[];
  /** Names them, and tells how to choose one or correct the library file */
  message: string;
}

export interface CheckOperationResult {
  results: CheckResult[];
  /** Results that could not be saved, or not as they are here; absent if all were */
  notSaved?: UnsavedCheckResult[];
  /** Of the whole library, not only of the checked references; absent if there are none */
  repeated?: RepeatedIdentifier[];
  /** How many references are missing in `results`, as the checks were stopped; absent if none are */
  notChecked?: number;
  summary: {
    total: number;
    ok: number;
    warnings: number;
    /** Not fully checked, and without findings; those with findings count as warnings */
    unverified: number;
    skipped: number;
    /** Fields of all results that are only written in another way than remotely: no findings (#209) */
    notationDifferences: number;
  };
}

const CHECK_CONCURRENCY = 5;

interface IndexedTask {
  index: number;
  item: CslItem;
  skip: boolean;
}

/** What the sources said of a reference, without anything of its previous check */
interface Answer extends CheckedReference {
  result: CheckResult;
  /** With what is kept of the previous check: the result that the user gets */
  shown: CheckResult;
}

/**
 * Check references for status changes (retractions, version updates, etc.).
 *
 * @param library - The library to check references in
 * @param options - Check operation options
 * @returns Check results with summary
 */
export async function checkReferences(
  library: LibraryAccess,
  options: CheckOperationOptions
): Promise<CheckOperationResult> {
  const { checkReference } = await import("../check/checker.js");
  const save = options.save !== false;
  const skipDays = options.skipDays ?? 7;

  const repeated = await findRepeatedIdentifiers(library);
  const items = await resolveItems(library, options);
  const tasks = items.map((item, index) => ({
    index,
    item,
    skip: shouldSkipRecentCheck(item, skipDays),
  }));

  // By the index of the reference; one that was not checked has none
  const results: (CheckResult | undefined)[] = new Array(items.length).fill(undefined);

  fillSkippedResults(tasks, results);

  const toCheck = tasks.filter((t) => !t.skip);
  const checkConfig = {
    ...options.config,
    ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
  };
  await checkInParallel(toCheck, results, checkReference, checkConfig, options);

  const metadata = checkConfig.metadata !== false;
  const answers = toCheck.flatMap(({ item, index }) => {
    const result = results[index];
    if (!result || result.status === "skipped") return [];
    const shown = withPreviousCheck(result, item.custom?.check, { item, metadata });
    results[index] = shown;
    return [{ item, result, shown, metadata }];
  });
  const notSaved = save ? await saveAllResults(library, answers, options.beforeSave) : [];

  const given = results.filter((result) => result !== undefined);
  const notChecked = results.length - given.length;
  return {
    results: given,
    ...(notSaved.length > 0 && { notSaved }),
    ...(repeated.length > 0 && { repeated }),
    ...(notChecked > 0 && { notChecked }),
    summary: computeSummary(given),
  };
}

/** Ids and uuids that several references have, with what the library says about each. */
async function findRepeatedIdentifiers(library: LibraryAccess): Promise<RepeatedIdentifier[]> {
  const items = await library.getAll();
  const repeated: RepeatedIdentifier[] = [];
  for (const key of ["id", "uuid"] as const) {
    const keyOf = (item: CslItem) => (key === "id" ? item.id : item.custom?.uuid);
    for (const [value, count] of countValues(items, keyOf)) {
      if (count < 2) continue;
      repeated.push({ key, value, ...(await describeRepeated(library, key, value)) });
    }
  }
  return repeated;
}

/** How many references have each value. */
function countValues(
  items: CslItem[],
  keyOf: (item: CslItem) => string | undefined
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const value = keyOf(item);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/** What a lookup of the value says: it knows which uuids are in the library file. */
async function describeRepeated(
  library: LibraryAccess,
  key: "id" | "uuid",
  value: string
): Promise<Pick<RepeatedIdentifier, "references" | "message">> {
  try {
    await library.find(value, { idType: key });
  } catch (error) {
    if (error instanceof AmbiguousReferenceError) {
      return { references: error.matches, message: error.description };
    }
    throw error;
  }
  return { references: [], message: `Several references have the ${key} "${value}".` };
}

/**
 * Fill results for items that should be skipped (recently checked).
 */
function fillSkippedResults(tasks: IndexedTask[], results: (CheckResult | undefined)[]): void {
  for (const task of tasks) {
    if (task.skip) {
      results[task.index] = {
        id: task.item.id,
        uuid: task.item.custom?.uuid ?? "",
        status: "skipped",
        findings: [],
        checkedAt: task.item.custom?.check?.checked_at ?? "",
        checkedSources: [],
      };
    }
  }
}

/**
 * Check items in parallel with concurrency control, until `stop` is aborted.
 */
async function checkInParallel(
  tasks: IndexedTask[],
  results: (CheckResult | undefined)[],
  checkFn: (item: CslItem, config?: CheckConfig) => Promise<CheckResult>,
  checkConfig: CheckConfig,
  { stop, onProgress }: Pick<CheckOperationOptions, "stop" | "onProgress">
): Promise<void> {
  const total = tasks.length;
  let checked = 0;
  const run = new RequestRun({
    signal: stop,
    onWait: (waiting) => onProgress?.({ checked, total, waiting }),
  });
  const config = { ...checkConfig, run };

  const check = async (task: IndexedTask) => {
    let result: CheckResult;
    try {
      result = await checkFn(task.item, config);
    } catch (error) {
      result = buildFailedResult(task.item, error, config);
    }
    // Its requests may have failed only because they were given up, which says nothing of the services
    if (stop?.aborted) return;
    results[task.index] = result;
    checked++;
    onProgress?.({ checked, total });
  };

  if (total > 0) onProgress?.({ checked, total });
  for (let i = 0; i < total && !stop?.aborted; i += CHECK_CONCURRENCY) {
    await Promise.all(tasks.slice(i, i + CHECK_CONCURRENCY).map(check));
  }
}

/**
 * The result of a reference whose check threw: nothing is known of it.
 */
function buildFailedResult(item: CslItem, error: unknown, config: CheckConfig): CheckResult {
  return {
    id: item.id,
    uuid: item.custom?.uuid ?? "",
    status: "unverified",
    findings: [],
    unverified: [checkFailed(checkedParts(config.metadata !== false), error)],
    checkedAt: new Date().toISOString(),
    checkedSources: [],
  };
}

/**
 * Save all results in one write (not at intervals: each write makes a backup, which pushes out the
 * older ones that `ref conflicts merge` needs), into the references as they are now, with the findings of the check
 * saved there that these results leave open.
 * @returns Those that could not be saved: the reference was removed or got another DOI or PMID since
 *   the check began, or it cannot be told apart from another one. Also those saved with a finding of
 *   another check that they do not show
 */
async function saveAllResults(
  library: LibraryAccess,
  answers: Answer[],
  beforeSave: () => Promise<void> = async () => {}
): Promise<UnsavedCheckResult[]> {
  if (answers.length === 0) return [];
  await beforeSave();
  const setResults = (draft: LibraryDraft) => {
    const notSaved: UnsavedCheckResult[] = [];
    for (const { item, result, shown, metadata } of answers) {
      const found = draft.findAgain(item);
      if (!found.item) {
        const reason =
          found.problem === "removed"
            ? "It was removed meanwhile"
            : describeAmbiguity(item.id, found.ambiguity);
        notSaved.push({ id: item.id, reason });
        continue;
      }
      if (!hasSameIdentifiers(found.item, item)) {
        notSaved.push({ id: item.id, reason: "Its DOI or PMID was changed meanwhile" });
        continue;
      }
      // Only this field: the others may have changed since the item was read
      const saved = found.item.custom?.check;
      const merged = withPreviousCheck(result, saved, { item, metadata });
      draft.update(found.item, {
        custom: { check: toSavedCheck(merged, item) },
      } as Partial<CslItem>);
      const others = typesNotShown(merged, shown);
      if (others.length > 0) {
        const reason = `Another check saved a finding meanwhile (${others.join(", ")}), which stays in the library. Check again with \`--days 0\``;
        notSaved.push({ id: item.id, reason, kept: others });
      }
    }
    return notSaved;
  };
  // Again under the lock, as the checks can have been stopped while it was waited for
  return library.write(setResults, { beforeSave });
}

/** The types of the saved findings that the result shown to the user does not have */
function typesNotShown(saved: CheckResult, shown: CheckResult): string[] {
  const known = new Set(shown.findings.map(({ type }) => type));
  return [...new Set(saved.findings.map(({ type }) => type))].filter((type) => !known.has(type));
}

/**
 * Resolve target references based on options.
 */
async function resolveItems(
  library: LibraryAccess,
  options: CheckOperationOptions
): Promise<CslItem[]> {
  if (options.all) {
    return library.getAll();
  }

  if (options.searchQuery) {
    const { searchReferences } = await import("./search.js");
    const result = await searchReferences(library, { query: options.searchQuery });
    return result.items;
  }

  if (options.identifiers && options.identifiers.length > 0) {
    const idType = options.idType ?? "id";
    const items: CslItem[] = [];
    for (const identifier of options.identifiers) {
      const item = await library.find(identifier, { idType });
      if (!item) {
        throw new Error(`Reference not found: ${identifier}`);
      }
      items.push(item);
    }
    return items;
  }

  return [];
}

/**
 * Check if a reference was recently checked and should be skipped.
 */
function shouldSkipRecentCheck(item: CslItem, skipDays: number): boolean {
  if (skipDays <= 0) return false;

  const check = item.custom?.check;
  // What failed, or is about another DOI or PMID, is asked again however recent it is (#192)
  if (!check?.checked_at || hasSavedFailure(check) || isAboutOtherWork(check, item)) return false;
  const checkedAt = check.checked_at;

  const checkedAtDate = new Date(checkedAt);
  const now = new Date();
  const daysSince = (now.getTime() - checkedAtDate.getTime()) / (1000 * 60 * 60 * 24);
  return daysSince < skipDays;
}

/**
 * Compute summary from results.
 */
function computeSummary(results: CheckResult[]): CheckOperationResult["summary"] {
  return {
    total: results.length,
    ok: results.filter((r) => r.status === "ok").length,
    warnings: results.filter((r) => r.status === "warning").length,
    unverified: results.filter((r) => r.status === "unverified").length,
    skipped: results.filter((r) => r.status === "skipped").length,
    notationDifferences: results.reduce((n, r) => n + (r.notationDiffs?.length ?? 0), 0),
  };
}

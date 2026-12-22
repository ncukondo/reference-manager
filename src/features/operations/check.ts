import {
  type AmbiguousMatch,
  AmbiguousReferenceError,
} from "../../core/ambiguous-reference-error.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryAccess } from "../../core/library-interface.js";
import type { CheckConfig } from "../check/checker.js";
import type { CheckResult } from "../check/types.js";
import { checkFailed, checkedParts, isWorthRetrying } from "../check/unverified.js";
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
}

/** A result that was not saved into its reference, and why. */
export interface UnsavedCheckResult {
  id: string;
  reason: string;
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
  /** Results that could not be saved; absent if all were */
  notSaved?: UnsavedCheckResult[];
  /** Of the whole library, not only of the checked references; absent if there are none */
  repeated?: RepeatedIdentifier[];
  summary: {
    total: number;
    ok: number;
    warnings: number;
    /** Not fully checked, and without findings; those with findings count as warnings */
    unverified: number;
    skipped: number;
  };
}

/**
 * Check references for status changes (retractions, version updates, etc.).
 *
 * @param library - The library to check references in
 * @param options - Check operation options
 * @returns Check results with summary
 */
const CHECK_CONCURRENCY = 5;

interface IndexedTask {
  index: number;
  item: CslItem;
  skip: boolean;
}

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

  const results: CheckResult[] = new Array(items.length);

  fillSkippedResults(tasks, results);

  const toCheck = tasks.filter((t) => !t.skip);
  const checkConfig = {
    ...options.config,
    ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
  };
  await checkInParallel(toCheck, results, checkReference, checkConfig);

  const notSaved = save ? await saveAllResults(library, toCheck, results) : [];

  return {
    results,
    ...(notSaved.length > 0 && { notSaved }),
    ...(repeated.length > 0 && { repeated }),
    summary: computeSummary(results),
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
function fillSkippedResults(tasks: IndexedTask[], results: CheckResult[]): void {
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
 * Check items in parallel with concurrency control.
 */
async function checkInParallel(
  tasks: IndexedTask[],
  results: CheckResult[],
  checkFn: (item: CslItem, config?: CheckConfig) => Promise<CheckResult>,
  config: CheckConfig
): Promise<void> {
  for (let i = 0; i < tasks.length; i += CHECK_CONCURRENCY) {
    const chunk = tasks.slice(i, i + CHECK_CONCURRENCY);
    const settled = await Promise.allSettled(chunk.map((task) => checkFn(task.item, config)));

    for (const [j, task] of chunk.entries()) {
      const outcome = settled[j];
      results[task.index] =
        outcome?.status === "fulfilled"
          ? outcome.value
          : buildFailedResult(task.item, outcome?.reason, config);
    }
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
 * Save all results in one write, into the references as they are now. Where a service failed, the
 * previous check stays, so that the next run asks again (#192).
 * @returns Those that could not be saved: the reference was removed since the check began, or it
 *   cannot be told apart from another one
 */
async function saveAllResults(
  library: LibraryAccess,
  tasks: IndexedTask[],
  results: CheckResult[]
): Promise<UnsavedCheckResult[]> {
  const checked = tasks.flatMap(({ item, index }) => {
    const result = results[index];
    const isCheck = result && result.status !== "skipped" && !isWorthRetrying(result);
    return isCheck ? [{ item, result }] : [];
  });
  if (checked.length === 0) return [];
  return library.write((draft) => {
    const notSaved: UnsavedCheckResult[] = [];
    for (const { item, result } of checked) {
      const found = draft.findAgain(item);
      if (!found.item) {
        const reason =
          found.problem === "removed"
            ? "It was removed meanwhile"
            : describeAmbiguity(item.id, found.ambiguity);
        notSaved.push({ id: item.id, reason });
        continue;
      }
      // Only this field: the others may have changed since the item was read
      draft.update(found.item, { custom: { check: toCheckData(result) } } as Partial<CslItem>);
    }
    return notSaved;
  });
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

  const checkedAt = item.custom?.check?.checked_at;
  if (!checkedAt) return false;

  const checkedAtDate = new Date(checkedAt);
  const now = new Date();
  const daysSince = (now.getTime() - checkedAtDate.getTime()) / (1000 * 60 * 60 * 24);
  return daysSince < skipDays;
}

/** Convert a check result to the custom.check field of a reference. */
function toCheckData(result: CheckResult) {
  return {
    checked_at: result.checkedAt,
    status: result.status === "warning" ? (result.findings[0]?.type ?? "warning") : result.status,
    findings: result.findings.map((f) => ({
      type: f.type,
      message: f.message,
      ...(f.details ? { details: snakeCaseKeys(f.details) } : {}),
    })),
    ...(result.unverified && { unverified: result.unverified }),
  };
}

/**
 * Convert camelCase keys to snake_case for storage.
 */
function snakeCaseKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    const snakeKey = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    result[snakeKey] = value;
  }
  return result;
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
  };
}

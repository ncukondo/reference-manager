/**
 * What `ref conflicts merge` has merged on this computer, and which of it the user has undone (ADR-019).
 *
 * After an undone merge, the backups still have states that came from it: one can be just the content of the
 * copy, which would then hold nothing new. Only `ref conflicts ignore --undo` tells that a merge was undone:
 * from the backups alone, that looks like many other things.
 */

import type { BackupEntry } from "../../utils/backup";

/** The library before the first write of a run of merges */
export interface MergeOrigin {
  /** SHA-256 */
  library: string;
  /** Time of the latest backup then: what is later came from the run, or after it */
  since: number;
}

export interface MergeRecord extends MergeOrigin {
  /** SHA-256 of the copy */
  copy: string;
  /** SHA-256 of the library after the merge of the copy */
  result: string;
  /** When the user said that the merge was undone: backups until then prove nothing about this copy */
  undone?: number;
}

/** The latest are kept */
export const MAX_MERGE_RECORDS = 200;
/** A backup dated further ahead than this was made while the clock was wrong */
const CLOCK_TOLERANCE_MS = 60 * 1000;

const isRecord = (value: unknown): value is MergeRecord => {
  if (typeof value !== "object" || value === null) return false;
  const { copy, library, since, result, undone } = value as Record<string, unknown>;
  return (
    typeof copy === "string" &&
    typeof library === "string" &&
    typeof result === "string" &&
    Number.isFinite(since) &&
    (undone === undefined || Number.isFinite(undone))
  );
};

/** What is damaged is left out */
export const parseMergeRecords = (value: unknown): MergeRecord[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** Of the backups; undefined if there is none */
const latestTime = (backups: BackupEntry[], now: number): number | undefined =>
  backups.map(({ time }) => time).find((time) => time <= now + CLOCK_TOLERANCE_MS);

const hasContent = ({ hash }: BackupEntry, content: string) => content.startsWith(hash);

/**
 * Where a run of merges starts.
 * @param library - SHA-256 of the library before its first write
 * @param backups - As they are before that write
 */
export const findOrigin = (
  library: string | null,
  backups: BackupEntry[],
  now = Date.now()
): MergeOrigin => ({ library: library ?? "", since: latestTime(backups, now) ?? 0 });

/** The copy was merged, and that was not undone */
export const isMergeRecorded = (records: MergeRecord[], copy: string): boolean =>
  records.some((record) => record.copy === copy && record.undone === undefined);

/** Latest first, and no more than are kept */
export const addMergeRecord = (records: MergeRecord[], record: MergeRecord): MergeRecord[] =>
  [record, ...records].slice(0, MAX_MERGE_RECORDS);

/** All records of the copy, also those undone before: the backup may have been restored only since */
export const undoMergeRecords = (
  records: MergeRecord[],
  copy: string,
  backups: BackupEntry[],
  now = Date.now()
): MergeRecord[] => {
  // Within a millisecond, the times of backups run ahead
  const undone = Math.max(now, latestTime(backups, now) ?? 0);
  return records.map((record) => (record.copy === copy ? { ...record, undone } : record));
};

/** When it was last said that a merge of the copy was undone */
export const lastUndone = (records: MergeRecord[], copy: string): number =>
  records.reduce(
    (last, record) => (record.copy === copy ? Math.max(last, record.undone ?? 0) : last),
    0
  );

const isBefore = (record: MergeRecord, library: string | null | undefined) =>
  record.library === library && record.result !== library;

/** The library is exactly as before a merge of the copy that changed it: it does not have what came from the copy */
export const isBeforeMerge = (
  records: MergeRecord[],
  copy: string,
  library: string | null | undefined
): boolean => records.some((record) => record.copy === copy && isBefore(record, library));

/**
 * The backups that tell something about a copy: not those from a merge of it until that was undone.
 *
 * The library went back to the state before the merge. While it is exactly that, all that came since is left out,
 * also if nothing was said. It is an earlier state only once the library has changed again, and then its latest
 * backup counts, so that a merge is like the first one.
 *
 * @param backups - Newest first
 * @param library - SHA-256 of the library now, if it is known
 */
export function withoutUndoneMerges(
  backups: BackupEntry[],
  records: MergeRecord[],
  copy: string,
  library: string | null | undefined
): BackupEntry[] {
  const undone = records.flatMap((record) => {
    if (record.copy !== copy) return [];
    const until = isBefore(record, library) ? Number.POSITIVE_INFINITY : record.undone;
    return until === undefined ? [] : [{ ...record, until }];
  });
  if (undone.length === 0) return backups;
  return backups.filter((backup, i) =>
    undone.every((record) => {
      if (backup.time <= record.since) return true;
      if (!hasContent(backup, record.library)) return backup.time > record.until;
      const isLatest = !backups.slice(0, i).some((later) => later.hash === backup.hash);
      return isLatest && !(library && hasContent(backup, library));
    })
  );
}

/**
 * Which of this computer's backups lead to the library as it is now (ADR-019).
 *
 * After a backup has been decompressed over the library, the states that came after it are a branch that was
 * given up: what they had is no longer in the library. They prove nothing about a copy then, and are no
 * common ancestor.
 */

import type { BackupEntry } from "../../utils/backup";

/**
 * Hashes, as in the names of backups, of states that were given up, with the time of their latest backup then:
 * a later one shows that the library has had the state again
 */
export type GivenUpStates = ReadonlyMap<string, number>;

/** Of the states given up, the latest are remembered */
export const MAX_GIVEN_UP = 200;

export interface CurrentLine {
  /** Newest first. Without the states that were given up, and without earlier backups of the same content */
  backups: BackupEntry[];
  /** By the backups, or remembered; not those that came back. Latest first, `MAX_GIVEN_UP` at most */
  givenUp: GivenUpStates;
  /** The library has the content of a backup: it was restored, and nothing was written since */
  isRestored: boolean;
}

/**
 * A write does not back up the content that the newest backup has already, so content that comes up again was
 * restored, and the library is back where it had it first: what came after that was given up. The same if it is
 * that of the library now. Of equal states the latest counts, as if there had been no detour.
 *
 * Thinning can delete one of the backups that show this, so what was found once has to be remembered.
 *
 * @param backups - Newest first, as `listBackups()` gives them
 * @param libraryHash - SHA-256 of the library now, if it is known
 * @param remembered - `givenUp` as it was found before
 */
export function findCurrentLine(
  backups: BackupEntry[],
  libraryHash: string | null | undefined,
  remembered: GivenUpStates = new Map()
): CurrentLine {
  /** What led to each state when the library had it first */
  const ancestors = new Map<string, BackupEntry[]>();
  let line: BackupEntry[] = [];
  for (const backup of [...backups].reverse()) {
    const before = ancestors.get(backup.hash) ?? line;
    ancestors.set(backup.hash, before);
    line = [...before, backup];
  }
  const current = libraryHash && [...ancestors.keys()].find((hash) => libraryHash.startsWith(hash));
  if (current) line = ancestors.get(current) ?? line;

  const onLine = new Map(line.map(({ hash, time }) => [hash, time]));
  const givenUp = new Map<string, number>();
  for (const [hash, time] of remembered) {
    const isBack = libraryHash?.startsWith(hash) || (onLine.get(hash) ?? 0) > time;
    if (!isBack) givenUp.set(hash, time);
  }
  for (const { hash, time } of backups) {
    if (onLine.has(hash) || hash === current) continue;
    givenUp.set(hash, Math.max(time, givenUp.get(hash) ?? 0));
  }
  return {
    backups: line.filter(({ hash }) => !givenUp.has(hash)).reverse(),
    givenUp: new Map([...givenUp].sort(([, a], [, b]) => b - a).slice(0, MAX_GIVEN_UP)),
    isRestored: Boolean(current),
  };
}

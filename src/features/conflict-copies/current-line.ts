/**
 * Which of this computer's backups lead to the library as it is now (ADR-019).
 *
 * After a backup has been decompressed over the library, the states that came after it are a branch that was
 * given up: what they had is no longer in the library. They prove nothing about a copy then, and are no
 * common ancestor.
 */

import type { BackupEntry } from "../../utils/backup";

export interface CurrentLine {
  /** Newest first. Without the states that were given up, and without earlier backups of the same content */
  backups: BackupEntry[];
  /** Hashes, as in the names of backups, of states that were given up and did not come back */
  givenUp: ReadonlySet<string>;
  /** The library has the content of a backup: it was restored, and nothing was written since */
  isRestored: boolean;
}

/**
 * A write does not back up the content that the newest backup has already, so content that comes up again was
 * restored: what lies between the two was given up. The same if it is that of the library now. Of the two, the
 * later one counts, as if there had been no detour.
 *
 * @param backups - Newest first, as `listBackups()` gives them
 * @param libraryHash - SHA-256 of the library now, if it is known
 */
export function findCurrentLine(
  backups: BackupEntry[],
  libraryHash: string | null | undefined
): CurrentLine {
  const line: BackupEntry[] = [];
  const goBackTo = (isSame: (backup: BackupEntry) => boolean): boolean => {
    const index = line.findIndex(isSame);
    if (index >= 0) line.length = index;
    return index >= 0;
  };
  for (const backup of [...backups].reverse()) {
    goBackTo(({ hash }) => hash === backup.hash);
    line.push(backup);
  }
  const isRestored = libraryHash ? goBackTo(({ hash }) => libraryHash.startsWith(hash)) : false;

  const kept = new Set(line.map(({ hash }) => hash));
  const givenUp = new Set(
    backups
      .map(({ hash }) => hash)
      .filter((hash) => !kept.has(hash) && !(isRestored && libraryHash?.startsWith(hash)))
  );
  return { backups: line.reverse(), givenUp, isRestored };
}

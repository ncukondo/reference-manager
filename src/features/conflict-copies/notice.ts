/**
 * Tell the user about conflict copies on every command that loads the library (ADR-019, section 2).
 */

import { toVisibleLine } from "../../utils/printable";
import { reportWarning } from "../../utils/warnings";
import { type ConflictCopy, type FindConflictCopiesOptions, findConflictCopies } from "./find";

const WHAT: Partial<Record<ConflictCopy["verdict"], string>> = {
  "has-changes": "may be a sync conflict copy with changes that are not in the library",
  unreadable:
    "may be a sync conflict copy, but it cannot be read: it may be damaged or not yet synced completely",
};

/**
 * The notice does not hold up a command for the cache: it stops waiting for the library's lock once
 * that has not changed hands for this long, and a later command saves the verdicts
 */
const NOTICE_LOCK_TIMEOUT_MS = 2000;

export function formatConflictCopyNotice(copy: Pick<ConflictCopy, "name" | "verdict">): string {
  return `${toVisibleLine(copy.name)} beside the library ${WHAT[copy.verdict]}. Run 'ref conflicts' to see what to do.`;
}

/**
 * Warn on stderr about each copy with changes, or that cannot be read, that is neither ignored nor
 * merged. Never fails: the command goes on whatever happens here.
 */
export async function noticeConflictCopies(options: FindConflictCopiesOptions): Promise<void> {
  try {
    const found = await findConflictCopies({
      lockTimeoutMs: NOTICE_LOCK_TIMEOUT_MS,
      onLockWaiting: () => {},
      ...options,
    });
    for (const copy of found) {
      if (copy.ignored || copy.merged) continue;
      if (WHAT[copy.verdict]) reportWarning(formatConflictCopyNotice(copy));
    }
  } catch {
    // The folder cannot be listed now; the next command looks again
  }
}

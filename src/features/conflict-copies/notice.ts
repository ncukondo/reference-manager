/**
 * Tell the user about conflict copies on every command that loads the library (ADR-019, section 2).
 */

import { reportWarning } from "../../utils/warnings";
import { type FindConflictCopiesOptions, findConflictCopies } from "./find";

export function formatConflictCopyNotice(name: string): string {
  const what = "may be a sync conflict copy with changes that are not in the library";
  return `${name} beside the library ${what}. Run 'ref conflicts' to see what to do.`;
}

/**
 * Warn on stderr about each copy with changes that is not ignored. Never fails: the command goes on
 * whatever happens here.
 */
export async function noticeConflictCopies(options: FindConflictCopiesOptions): Promise<void> {
  try {
    for (const copy of await findConflictCopies(options)) {
      if (copy.verdict === "has-changes" && !copy.ignored) {
        reportWarning(formatConflictCopyNotice(copy.name));
      }
    }
  } catch {
    // The folder cannot be listed now; the next command looks again
  }
}

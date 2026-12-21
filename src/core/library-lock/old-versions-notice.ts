import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** In the lock directory, which all processes of an account share */
export const NOTICE_MARKER = "old-versions-notice";

const NOTICE = `Note (shown once): this version of reference-manager keeps simultaneous writes to the library apart.
An older version that is still running does not know this and can overwrite your changes. Please end:
  - MCP clients and extensions that run reference-manager, and remove its entry from them
  - \`ref server\` processes started by an older version (\`ref server\` tells whether one is running)`;

/**
 * Tell the user to end processes that do not know the lock: they are outside its protection, and we
 * cannot detect what they overwrite (ADR-018, section 6).
 */
export function reportOldVersionsOnce(lockDirectory: string): void {
  try {
    // Fails if it exists, so only one of several processes shows the notice
    writeFileSync(join(lockDirectory, NOTICE_MARKER), `${new Date().toISOString()}\n`, {
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    return;
  }
  process.stderr.write(`${NOTICE}\n`);
}

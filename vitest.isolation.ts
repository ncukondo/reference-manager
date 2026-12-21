import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTICE_MARKER } from "./src/core/library-lock/old-versions-notice";

/**
 * Tests load the default configuration and spawn the CLI. Point the user
 * directories at a temporary one so that they neither read the developer's
 * config nor write backups to the developer's cache.
 *
 * env-paths honours the XDG variables on Linux only. On other platforms, tests
 * that write a library must pass a backup directory themselves.
 *
 * The lock directory does not follow HOME or the XDG variables, on any platform.
 *
 * REFERENCE_MANAGER_NO_OPEN keeps `ref` from opening files and URLs with the
 * system's applications (`fulltext open`, `attach open`, `url --open`, ...):
 * a test must never start the developer's PDF viewer or browser.
 */
const isolatedHome = join(tmpdir(), `reference-manager-vitest-${process.pid}`);

export const isolatedEnv = {
  XDG_CONFIG_HOME: join(isolatedHome, "config"),
  XDG_DATA_HOME: join(isolatedHome, "data"),
  XDG_CACHE_HOME: join(isolatedHome, "cache"),
  REFERENCE_MANAGER_LOCK_DIR: join(isolatedHome, "locks"),
  REFERENCE_MANAGER_NO_OPEN: "1",
};

/** Vitest global setup */
export default function setup(): () => void {
  // Otherwise the first test that writes a library would get the notice about old versions
  const lockDirectory = isolatedEnv.REFERENCE_MANAGER_LOCK_DIR;
  mkdirSync(lockDirectory, { recursive: true });
  writeFileSync(join(lockDirectory, NOTICE_MARKER), "");
  return () => rmSync(isolatedHome, { recursive: true, force: true });
}

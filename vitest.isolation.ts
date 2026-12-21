import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Tests load the default configuration and spawn the CLI. Point the user
 * directories at a temporary one so that they neither read the developer's
 * config nor write backups to the developer's cache.
 *
 * env-paths honours the XDG variables on Linux only. On other platforms, tests
 * that write a library must pass a backup directory themselves.
 *
 * The lock directory does not follow HOME or the XDG variables, on any platform.
 */
const isolatedHome = join(tmpdir(), `reference-manager-vitest-${process.pid}`);

export const isolatedEnv = {
  XDG_CONFIG_HOME: join(isolatedHome, "config"),
  XDG_DATA_HOME: join(isolatedHome, "data"),
  XDG_CACHE_HOME: join(isolatedHome, "cache"),
  REFERENCE_MANAGER_LOCK_DIR: join(isolatedHome, "locks"),
};

/** Vitest global setup: only cleans up afterwards. */
export default function setup(): () => void {
  return () => rmSync(isolatedHome, { recursive: true, force: true });
}

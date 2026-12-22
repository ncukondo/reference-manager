import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTICE_MARKER } from "./src/core/library-lock/old-versions-notice";

/**
 * Tests load the default configuration and spawn the CLI. Point the user
 * directories at a temporary one so that they neither read the developer's
 * config nor write backups to the developer's cache.
 *
 * env-paths honours the XDG variables on Linux only. On macOS and Windows it
 * takes the folders from HOME (USERPROFILE) and APPDATA / LOCALAPPDATA, which
 * point into the temporary one as well.
 *
 * The lock directory does not follow HOME or the XDG variables, on any platform.
 *
 * REFERENCE_MANAGER_NO_OPEN keeps `ref` from opening files and URLs with the
 * system's applications (`fulltext open`, `attach open`, `url --open`, ...):
 * a test must never start the developer's PDF viewer or browser.
 */
const isolatedHome = join(tmpdir(), `reference-manager-vitest-${process.pid}`);

const home = join(isolatedHome, "home");

export const isolatedEnv = {
  // env-paths reads these on macOS and Windows, where it ignores the XDG variables; the same set
  // as isolateFrom() of test-fixtures/cli-process.ts
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(isolatedHome, "appdata"),
  LOCALAPPDATA: join(isolatedHome, "localappdata"),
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
  mkdirSync(home, { recursive: true });
  writeFileSync(join(lockDirectory, NOTICE_MARKER), "");
  return () => rmSync(isolatedHome, { recursive: true, force: true });
}

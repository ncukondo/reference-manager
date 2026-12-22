/**
 * Write target resolution for config set/unset commands
 *
 * Determines which config file to write to based on flags and file existence.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { getDefaultCurrentDirConfigFilename } from "../../config/defaults.js";
import { UserInputError } from "../../utils/errors.js";

/**
 * Options for resolving write target
 */
export interface ResolveWriteTargetOptions {
  /** The global --config file: the only file to change */
  configPath?: string;
  /** Force write to local config (create if not exists) */
  local?: boolean;
  /** Force write to user config (ignore local even if exists) */
  user?: boolean;
  /** Current working directory */
  cwd: string;
  /** User config file path */
  userConfigPath: string;
}

/**
 * Resolve the config file path to write to.
 *
 * Priority:
 * 1. --config <file> → that file (create if not exists); an error with --local or --user
 * 2. --local flag → local config (create if not exists)
 * 3. --user flag → user config (ignore local even if exists)
 * 4. No flags:
 *    - If local config exists → local config
 *    - Otherwise → user config
 */
export function resolveWriteTarget(options: ResolveWriteTargetOptions): string {
  const { configPath, local, user, cwd, userConfigPath } = options;
  const localConfigPath = join(cwd, getDefaultCurrentDirConfigFilename());

  // A script that names its config must never change another one
  if (configPath) {
    if (local || user) {
      throw new UserInputError(
        `--config cannot be combined with --${local ? "local" : "user"}: give only one of them`
      );
    }
    return configPath;
  }

  // --local flag takes highest precedence
  if (local) {
    return localConfigPath;
  }

  // --user flag forces user config
  if (user) {
    return userConfigPath;
  }

  // Auto-detect: use local if exists, otherwise user
  if (existsSync(localConfigPath)) {
    return localConfigPath;
  }

  return userConfigPath;
}

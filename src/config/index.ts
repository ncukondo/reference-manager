/**
 * Configuration module
 *
 * Provides configuration loading and management for reference-manager.
 */

// Export types and schemas
export type {
  Config,
  LogLevel,
  BackupConfig,
  PartialConfig,
  DeepPartialConfig,
} from "./schema.js";

export {
  configSchema,
  logLevelSchema,
  backupConfigSchema,
  partialConfigSchema,
  normalizePartialConfig,
} from "./schema.js";

// Export defaults
export {
  defaultConfig,
  getDefaultBackupDirectory,
  getDefaultLibraryPath,
  getDefaultUserConfigPath,
  getDefaultCurrentDirConfigFilename,
} from "./defaults.js";

// Export loader
export { loadConfig, type LoadConfigOptions } from "./loader.js";

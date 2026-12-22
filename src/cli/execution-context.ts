/**
 * Execution Context for CLI Commands
 *
 * What CLI commands work with. Every command loads the library file itself (ADR-018).
 */

import type { Config } from "../config/schema.js";
import type { Library, LibraryLoadOptions } from "../core/library.js";
import { noticeConflictCopies } from "../features/conflict-copies/notice.js";
import { OperationsLibrary } from "../features/operations/operations-library.js";
import { interruptionSignal } from "./interruption.js";

export interface ExecutionContext {
  library: OperationsLibrary;
}

/**
 * Load the library that is configured. An interruption (Ctrl+C) keeps it from being changed.
 * Conflict copies of sync clients beside it are named on stderr (ADR-019).
 *
 * @param config - The application configuration
 * @param loadLibrary - Function to load the library (injected for testability)
 */
export async function createExecutionContext(
  config: Config,
  loadLibrary: (path: string, options?: LibraryLoadOptions) => Promise<Library>
): Promise<ExecutionContext> {
  const library = await loadLibrary(config.library, {
    backup: config.backup,
    signal: interruptionSignal,
  });
  await noticeConflictCopies({
    libraryPath: config.library,
    backupDirectory: config.backup.directory,
    library,
    signal: interruptionSignal,
  });
  return { library: new OperationsLibrary(library, config.citation) };
}

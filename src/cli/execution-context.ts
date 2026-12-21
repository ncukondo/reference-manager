/**
 * Execution Context for CLI Commands
 *
 * What CLI commands work with. Every command loads the library file itself (ADR-018).
 */

import type { Config } from "../config/schema.js";
import type { Library, LibraryLoadOptions } from "../core/library.js";
import type { ILibraryOperations } from "../features/operations/library-operations.js";
import { OperationsLibrary } from "../features/operations/operations-library.js";
import { interruptionSignal } from "./interruption.js";

/**
 * Always "local" since commands do not use a server any more. Goes in step 3b of ADR-018, together
 * with the server.
 */
export type ExecutionMode = "local" | "server";

export interface ExecutionContext {
  mode: ExecutionMode;
  library: ILibraryOperations;
}

/**
 * Load the library that is configured. An interruption (Ctrl+C) keeps it from being changed.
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
  return { mode: "local", library: new OperationsLibrary(library, config.citation) };
}

import type { Config } from "../config/schema.js";
import {
  getPortfilePath,
  isProcessRunning,
  readPortfile,
  removePortfile,
} from "../server/portfile.js";
import {
  SERVER_START_TIMEOUT_MS,
  type ServerDaemon,
  spawnServerDaemon,
  waitForServerStart,
} from "./server-daemon.js";
import { getServerStartArgs } from "./spawn-args.js";

/**
 * Server connection information.
 */
export interface ServerConnection {
  baseUrl: string;
  pid: number;
}

/**
 * Get server connection if available.
 * @param libraryPath - Path to the library file
 * @param config - Configuration
 * @returns Server connection or null if not available
 */
export async function getServerConnection(
  libraryPath: string,
  config: Config
): Promise<ServerConnection | null> {
  const portfilePath = getPortfilePath();
  const portfileData = await readPortfile(portfilePath);

  // Check if portfile exists
  if (!portfileData) {
    // No server running
    if (config.server.autoStart) {
      // Auto-start server
      const daemon = await startServerDaemon(libraryPath, config);
      await waitForPortfile(SERVER_START_TIMEOUT_MS, daemon);
      // Retry connection
      return await getServerConnection(libraryPath, config);
    }
    return null;
  }

  // Check if process is running
  if (!isProcessRunning(portfileData.pid)) {
    // Stale portfile, remove it
    await removePortfile(portfilePath);
    return null;
  }

  // Check if library path matches
  if (!portfileData.library || portfileData.library !== libraryPath) {
    // Server is serving a different library
    return null;
  }

  // Server is running and serving our library
  return {
    baseUrl: `http://localhost:${portfileData.port}`,
    pid: portfileData.pid,
  };
}

/**
 * Start server in daemon mode.
 * Spawns server process directly (without --daemon flag) in background.
 * @param libraryPath - Path to the library file
 * @param config - Configuration; its --config file and backup flags are passed on to the server
 * @returns The started process, for waitForPortfile
 */
export async function startServerDaemon(
  libraryPath: string,
  config: Config
): Promise<ServerDaemon> {
  return spawnServerDaemon(getServerStartArgs(libraryPath, config), getPortfilePath());
}

/**
 * Wait for portfile to appear.
 * @param timeoutMs - Timeout in milliseconds
 * @param daemon - The process being started; if it exits first, its error is thrown at once
 */
export async function waitForPortfile(timeoutMs: number, daemon?: ServerDaemon): Promise<void> {
  await waitForServerStart(getPortfilePath(), timeoutMs, daemon);
}

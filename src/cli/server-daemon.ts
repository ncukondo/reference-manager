import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import * as path from "node:path";
import { portfileExists } from "../server/portfile.js";
import { getCliSpawnArgs } from "./spawn-args.js";

/**
 * Upper bound for a background server to load a large library and write its portfile.
 * A failure ends the wait at once, so this only matters for a slow or hanging start.
 */
export const SERVER_START_TIMEOUT_MS = 30000;

const POLL_INTERVAL_MS = 50;
const STOP_TIMEOUT_MS = 2000;
const MAX_LOG_CHARS = 4000;

/** A server process running in the background, observed until it has started. */
export interface ServerDaemon {
  pid: number | undefined;
  /** File that receives the server's stderr; undefined if it could not be created */
  logPath: string | undefined;
  /** Why the process is gone, or null while it is running */
  getExitReason(): string | null;
  /** Kill the process and wait until it is gone */
  stop(): Promise<void>;
}

/**
 * Create an empty log next to the portfile.
 * The child outlives this process, so its stderr must be a file: a pipe would break on our exit.
 */
function openLog(portfilePath: string): { fd: number; logPath: string } | undefined {
  const logPath = path.join(path.dirname(portfilePath), "server.log");
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    rmSync(logPath, { force: true });
    return { fd: openSync(logPath, "ax", 0o600), logPath };
  } catch {
    // Diagnostics only: the server can run without a log
    return undefined;
  }
}

function readLog(logPath: string | undefined): string {
  if (!logPath) return "";
  try {
    return readFileSync(logPath, "utf-8")
      .trim()
      .replace(/^Error: /, "")
      .slice(0, MAX_LOG_CHARS);
  } catch {
    return "";
  }
}

/**
 * Start the server as a detached background process.
 * @param cliArgs - CLI arguments for the child, without --daemon
 * @param portfilePath - Portfile the server will write; its directory also holds the log
 */
export function spawnServerDaemon(cliArgs: string[], portfilePath: string): ServerDaemon {
  const { command, args } = getCliSpawnArgs(cliArgs);
  const log = openLog(portfilePath);
  let exitReason: string | null = null;

  const child = spawn(command, args, {
    detached: true,
    stdio: ["ignore", "ignore", log ? log.fd : "ignore"],
    // Keep Node's own warnings from hiding the server's error message
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  if (log) closeSync(log.fd); // the child has its own copy

  child.on("error", (error) => {
    exitReason = error.message;
  });
  child.on("exit", (code, signal) => {
    exitReason = signal
      ? `process was terminated by ${signal}`
      : `process exited with code ${code}`;
  });
  child.unref(); // Allow parent to exit

  const stop = async (): Promise<void> => {
    // SIGKILL, because the CLI does not exit on SIGTERM until the server is listening. Nothing is
    // lost: without a portfile, no client has reached this server.
    child.kill("SIGKILL");
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (exitReason === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };

  return { pid: child.pid, logPath: log?.logPath, getExitReason: () => exitReason, stop };
}

/**
 * Wait until the server has written its portfile. A server that takes too long is stopped, so
 * that it cannot come up after its failure was reported.
 * @param portfilePath - Path to the portfile
 * @param timeoutMs - Timeout in milliseconds
 * @param daemon - The process being started; if it exits first, waiting ends with its error
 * @throws Error with the reason the server did not start
 */
export async function waitForServerStart(
  portfilePath: string,
  timeoutMs: number,
  daemon?: ServerDaemon
): Promise<void> {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    // Read this before the portfile check. The child also exits when another process has started
    // the server first, and then the portfile is already there.
    const exitReason = daemon?.getExitReason() ?? null;
    if (await portfileExists(portfilePath)) {
      return;
    }
    if (exitReason !== null) {
      throw new Error(`Server failed to start: ${readLog(daemon?.logPath) || exitReason}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  await daemon?.stop();
  const output = readLog(daemon?.logPath);
  throw new Error(
    [
      `Server failed to start: portfile not created within ${timeoutMs}ms`,
      ...(output ? [output] : []),
      ...(daemon?.logPath ? [`Server log: ${daemon.logPath}`] : []),
    ].join("\n")
  );
}

/**
 * `ref server` - only a notice, as the HTTP server was removed (ADR-018).
 */

import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { ExitCode, exitWithError } from "../helpers.js";

export const SERVER_COMMAND = "server";

const NOTICE = `The HTTP server was removed. Nothing replaces it: every command reads and writes the library file
directly, also when several run at the same time. Remove \`ref server\` from your scripts.`;

/** Where servers of older versions wrote their process id */
const getPortfilePath = () => join(tmpdir(), "reference-manager", "server.port");

/** @returns The process id in the old portfile, if there is such a process */
function findOldServer(): number | undefined {
  try {
    const { pid } = JSON.parse(readFileSync(getPortfilePath(), "utf-8"));
    if (!Number.isInteger(pid) || pid <= 0) return undefined;
    process.kill(pid, 0); // only checks that it exists
    return pid;
  } catch {
    // No portfile, no such process, or one of another user, which is not our server
    return undefined;
  }
}

/** Not ended here, as the operating system can have given the id to another program since. */
function describeOldServer(pid: number): string {
  const [show, end] =
    process.platform === "win32"
      ? [`tasklist /FI "PID eq ${pid}"`, `taskkill /F /PID ${pid}`]
      : [`ps -p ${pid} -o args`, `kill ${pid}`];
  return `
A server that an older version started may still be running, as process ${pid}. It can overwrite your changes.
Check that it is \`ref server\` and not another program (${show}), and end it (${end}).`;
}

export function registerServerCommand(program: Command): void {
  program
    .command(SERVER_COMMAND, { hidden: true })
    .description("Removed. Every command works on the library file directly")
    .action(() => {
      const pid = findOldServer();
      exitWithError(NOTICE + (pid === undefined ? "" : describeOldServer(pid)), ExitCode.ERROR);
    });
}

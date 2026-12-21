import { spawnSync } from "node:child_process";
import { userInfo as osUserInfo } from "node:os";
import { isAbsolute } from "node:path";

/**
 * The home directory of the account that runs this process, as the system knows it.
 *
 * It must not depend on the environment: two processes that disagree about it would use different
 * locks, and each would overwrite the other's changes. So there is no silent fallback either.
 * See ADR-018, section 2.
 */

export interface ShellResult {
  /** Exit code; null if the shell did not run or was stopped */
  status: number | null;
  stdout: string;
  /** Why there is no exit code */
  error?: string;
}

export type RunShell = (command: string) => ShellResult;

/** Names that are safe to use unquoted in a shell command */
const ACCOUNT_NAME = /^[A-Za-z_][A-Za-z0-9_.@-]*$/;

/** The user database may be on a server that does not answer */
const SHELL_TIMEOUT_MS = 5000;

/** @throws if the home directory cannot be determined */
export function getAccountHome(): string {
  // Bun takes the result of os.userInfo() from the environment
  if (!process.versions.bun) return homeFromUserInfo();
  return process.platform === "win32" ? homeFromWindowsProfile() : homeFromShell();
}

function requireAbsolute(home: string | undefined, source: string): string {
  if (home && isAbsolute(home)) return home;
  throw new Error(`the home directory of the account is unknown (${source}: "${home ?? ""}")`);
}

/** Only for a user id without an account, as in some containers */
function homeWithoutAccount(): string {
  return requireAbsolute(process.env.HOME, "no account for this user id, HOME");
}

/** For Node, which asks the system. */
export function homeFromUserInfo(userInfo: () => { homedir: string } = osUserInfo): string {
  let home: string;
  try {
    home = userInfo().homedir;
  } catch (error) {
    const isMissing = (error as { info?: { code?: string } }).info?.code === "ENOENT";
    if (isMissing && process.platform !== "win32") return homeWithoutAccount();
    throw error;
  }
  return requireAbsolute(home, "user database");
}

export function runShell(command: string, timeoutMs = SHELL_TIMEOUT_MS): ShellResult {
  const { status, stdout, error } = spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf-8",
    env: { PATH: "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });
  if (!error) return { status, stdout };
  const isTimeout = (error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  const reason = isTimeout ? `no answer after ${timeoutMs / 1000} s` : error.message;
  return { status: null, stdout: "", error: reason };
}

function describeFailure(command: string, { status, error }: ShellResult): string {
  return `"${command}" failed: ${error ?? `exit code ${status}`}`;
}

/** For Bun on Linux and macOS. The shell looks up both in the same user database as Node. */
export function homeFromShell(
  run: RunShell = (command) => runShell(command),
  userId: number | undefined = process.geteuid?.()
): string {
  // Not $USER or $LOGNAME: the name that belongs to the user id
  const id = run("id -un");
  const name = id.stdout.replace(/\n$/, "");
  // Without an account, `id` prints the number. On macOS it does not count that as an error
  if (name === String(userId) && (id.status !== 0 || process.platform === "darwin")) {
    return homeWithoutAccount();
  }
  if (id.status !== 0) {
    throw new Error(`the account name is unknown (${describeFailure("id -un", id)})`);
  }
  if (!ACCOUNT_NAME.test(name)) {
    throw new Error(`the account name "${name}" cannot be used to find the home directory`);
  }

  // A name that the shell does not know stays as it is, which is not an absolute path
  const command = `printf %s ~${name}`;
  const home = run(command);
  if (home.status !== 0) {
    throw new Error(
      `the home directory of the account is unknown (${describeFailure(command, home)})`
    );
  }
  return requireAbsolute(home.stdout, `~${name}`);
}

/** For Bun on Windows: the function that Node uses there. */
function homeFromWindowsProfile(): string {
  const { dlopen } = process.getBuiltinModule("bun:ffi") as typeof import("bun:ffi");
  const library = dlopen("userenv.dll", {
    GetUserProfileDirectoryW: { args: ["i64", "ptr", "ptr"], returns: "i32" },
  });
  try {
    const buffer = new Uint16Array(32768);
    const size = new Uint32Array([buffer.length]);
    // The constant that GetCurrentProcessToken() returns
    const currentProcessToken = -4n;
    const found = library.symbols.GetUserProfileDirectoryW?.(currentProcessToken, buffer, size);
    const end = buffer.indexOf(0);
    const home = found ? Buffer.from(buffer.buffer, 0, end * 2).toString("utf16le") : undefined;
    return requireAbsolute(home, "user profile");
  } finally {
    library.close();
  }
}

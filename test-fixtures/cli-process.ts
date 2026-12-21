/**
 * Runs `ref` as its own process, with Node or as a Bun binary, for the e2e tests.
 *
 * The binary needs REFERENCE_MANAGER_TEST_BUN, the path of a `bun` executable. In CI it must be the
 * version that builds the released binaries, as others can behave differently.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

/** Command line that runs the program */
export type Runtime = [string, ...string[]];

export const BUN = process.env.REFERENCE_MANAGER_TEST_BUN;
export const isWindows = process.platform === "win32";

export const nodeCli: Runtime = [process.execPath, resolve("bin/cli.js")];

/** With the options of scripts/build-binary.sh */
export function buildBinary(entry: string, directory: string, name: string): Runtime {
  if (!BUN) throw new Error("REFERENCE_MANAGER_TEST_BUN is not set");
  const file = join(directory, isWindows ? `${name}.exe` : name);
  const options = ["--external", "playwright-core", "--loader", ".md:text"];
  execFileSync(BUN, ["build", "--compile", ...options, resolve(entry), "--outfile", file], {
    stdio: "pipe",
  });
  return [file];
}

/**
 * An environment in which `ref` sees nothing of the user's files, nor the portfile that a server of
 * an older version may have left. The lock directory is that of all tests.
 */
export function isolateFrom(directory: string): NodeJS.ProcessEnv {
  const { REFERENCE_MANAGER_CONFIG, REFERENCE_MANAGER_LIBRARY, ...env } = process.env;
  const names = [
    ...["TMPDIR", "TEMP", "TMP"],
    ...["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"], // Linux; macOS uses HOME
    ...["USERPROFILE", "APPDATA", "LOCALAPPDATA"], // Windows
  ];
  return { ...env, ...Object.fromEntries(names.map((name) => [name, directory])) };
}

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunningProcess {
  child: ChildProcess;
  /** What it has written until now */
  output: { stdout: string; stderr: string };
  closed: Promise<ProcessResult>;
  /** Resolves when stdout or stderr contains the text. Fails if the process ends before. */
  waitFor(text: string): Promise<void>;
}

export function startProcess(
  [file, ...first]: Runtime,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; detached?: boolean } = {}
): RunningProcess {
  const child = spawn(file, [...first, ...args], options);
  child.stdin.on("error", () => {}); // it can be gone already
  child.stdin.end();
  const output = { stdout: "", stderr: "" };
  let check = () => {};
  for (const name of ["stdout", "stderr"] as const) {
    child[name].setEncoding("utf-8").on("data", (text) => {
      output[name] += stripVTControlCharacters(text);
      check();
    });
  }
  const closed = once(child, "close").then(([code]) => ({ code, ...output }));
  const waitFor = (text: string) =>
    new Promise<void>((resolve, reject) => {
      check = () => {
        if ((output.stdout + output.stderr).includes(text)) resolve();
      };
      check();
      closed.then(() => reject(new Error(`Ended before "${text}": ${JSON.stringify(output)}`)));
    });
  return { child, output, closed, waitFor };
}

export async function killProcess({ child }: Pick<RunningProcess, "child">): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "close");
  child.kill("SIGKILL");
  await closed;
}

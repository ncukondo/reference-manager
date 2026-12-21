/**
 * One process of `library-lock.e2e.test.ts`, which runs it with Node and as a Bun binary.
 *
 * directory                          print the lock directory (it is not created)
 * once <library>                     take and release the lock. SIGINT is handled as in the CLI
 * hold <library>                     take the lock, lose every reference to it, collect garbage, stay
 * attempts <library> <count>         try that often to take the lock without waiting, count the results
 * rounds <library> <folder> <count>  after a line on stdin, increment a counter that often
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLibraryLock } from "../src/core/library-lock";
import { getLockDirectory } from "../src/core/library-lock/lock-place";

const print = (line: string) => process.stdout.write(`${line}\n`);
const { signal } = new AbortController();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function collectGarbage(): Promise<void> {
  const bun = (globalThis as { Bun?: { gc(force: boolean): void } }).Bun;
  const collect = bun ? () => bun.gc(true) : globalThis.gc;
  if (!collect) throw new Error("Run Node with --expose-gc");
  for (let i = 0; i < 20; i++) {
    collect();
    // Finalizers run between tasks
    await sleep(5);
  }
}

function hold(library: string): void {
  // Nothing refers to these promises, so only the module itself can keep the lock
  withLibraryLock(library, { signal }, () => {
    setTimeout(async () => {
      await collectGarbage();
      print("held");
    });
    return new Promise(() => undefined);
  });
  setInterval(() => undefined, 1000);
}

async function takeOnce(library: string): Promise<void> {
  const controller = new AbortController();
  process.on("SIGINT", () => {
    process.exitCode = 130;
    controller.abort();
  });
  print("ready");
  await withLibraryLock(library, { signal: controller.signal }, () => print("locked"));
}

async function runAttempts(library: string, count: number): Promise<void> {
  const results: Record<string, number> = {};
  for (let i = 0; i < count; i++) {
    const result = await withLibraryLock(library, { signal, timeoutMs: 0 }, () => "locked").catch(
      (error) => `${error.name}`
    );
    results[result] = (results[result] ?? 0) + 1;
    // At the pace of waiting processes. Windows then wakes them up at the same moments
    await sleep(10 + Math.random() * 20);
  }
  print(JSON.stringify(results));
}

async function runRounds(library: string, folder: string, count: number): Promise<void> {
  const counter = join(folder, "counter");
  const log = join(folder, "log");
  print("ready");
  await new Promise((resolve) => process.stdin.once("data", resolve));
  process.stdin.destroy();
  for (let i = 0; i < count; i++) {
    await withLibraryLock(library, { signal }, async () => {
      appendFileSync(log, `+${process.pid}\n`);
      const value = Number(readFileSync(counter, "utf-8"));
      // Give others a chance to break in, also between two tasks of this process
      if (i % 5 === 0) await sleep(1);
      writeFileSync(counter, String(value + 1));
      appendFileSync(log, `-${process.pid}\n`);
    });
  }
}

const [command, library = "", folder = "", count = ""] = process.argv.slice(2);
try {
  if (command === "directory") print(getLockDirectory());
  else if (command === "once") await takeOnce(library);
  else if (command === "hold") hold(library);
  else if (command === "attempts") await runAttempts(library, Number(folder));
  else if (command === "rounds") await runRounds(library, folder, Number(count));
  else throw new Error(`Unknown command: ${command}`);
} catch (error) {
  process.stderr.write(`${error}\n`);
  process.exitCode ??= 1;
}

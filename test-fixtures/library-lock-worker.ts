/**
 * One process of `library-lock.e2e.test.ts`, which runs it with Node and as a Bun binary.
 *
 * directory                          print the lock directory (it is not created)
 * once <library>                     take and release the lock
 * hold <library>                     take the lock, lose every reference to it, collect garbage, stay
 * rounds <library> <folder> <count>  after a line on stdin, increment a counter that often
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireLibraryLock, getLockDirectory, withLibraryLock } from "../src/core/library-lock";

const print = (line: string) => process.stdout.write(`${line}\n`);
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

async function hold(library: string): Promise<void> {
  await acquireLibraryLock(library);
  await collectGarbage();
  print("held");
  setInterval(() => undefined, 1000);
}

async function runRounds(library: string, folder: string, count: number): Promise<void> {
  const counter = join(folder, "counter");
  const log = join(folder, "log");
  print("ready");
  await new Promise((resolve) => process.stdin.once("data", resolve));
  process.stdin.destroy();
  for (let i = 0; i < count; i++) {
    await withLibraryLock(library, async () => {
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
  else if (command === "once") await withLibraryLock(library, () => print("locked"));
  else if (command === "hold") await hold(library);
  else if (command === "rounds") await runRounds(library, folder, Number(count));
  else throw new Error(`Unknown command: ${command}`);
} catch (error) {
  process.stderr.write(`${error}\n`);
  process.exitCode = 1;
}

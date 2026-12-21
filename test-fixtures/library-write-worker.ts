/**
 * One process of `locked-writes.e2e.test.ts`, which runs it with Node and as a Bun binary.
 *
 * write <library> <backups> <name>   Add references <name>-1, <name>-2, ... until it is killed. Each
 *                                    one is printed when the write has reported success
 * hold <library>                     Take the lock, print "held", and stay
 */
import { Library } from "../src/core/library";
import { withLibraryLock } from "../src/core/library-lock";

const [command, libraryPath = "", backups = "", name = ""] = process.argv.slice(2);

if (command === "write") {
  const backup = { directory: backups, maxGenerations: 3, maxAgeDays: 1 };
  const library = await Library.load(libraryPath, { backup });
  for (let i = 1; ; i++) {
    const { id } = await library.write((draft) => draft.add({ id: `${name}-${i}`, type: "book" }));
    process.stdout.write(`${id}\n`);
  }
} else if (command === "hold") {
  setInterval(() => undefined, 1000);
  await withLibraryLock(libraryPath, { signal: new AbortController().signal }, () => {
    process.stdout.write("held\n");
    return new Promise(() => undefined);
  });
}

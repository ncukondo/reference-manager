import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "..");
const toName = (file: string) => relative(SRC, file).replace(/\\/g, "/");

/** Import paths are written with .js, without an extension, or as a directory. */
function resolveImport(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier).replace(/\.js$/, "");
  return [base, `${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")].find(
    (file) => /\.tsx?$/.test(file) && existsSync(file)
  );
}

/** Everything that these files import, statically or with `import()`, directly or not. */
function findReachable(entries: string[]): { files: string[]; packages: Set<string> } {
  const files = new Set(entries.map((entry) => resolve(SRC, entry)));
  const packages = new Set<string>();
  for (const file of files) {
    for (const { fileName } of ts.preProcessFile(readFileSync(file, "utf-8")).importedFiles) {
      if (!fileName.startsWith(".")) packages.add(fileName);
      const imported = fileName.startsWith(".") ? resolveImport(file, fileName) : undefined;
      if (imported) files.add(imported);
    }
  }
  return { files: [...files].map(toName), packages };
}

/**
 * A server of this version would write without the lock between processes, so no command may start
 * or contact one while its code still exists (ADR-018, step 3a).
 */
describe("what the CLI can reach", () => {
  const { files, packages } = findReachable(["cli/index.ts", "cli/entry-bun.ts"]);

  it("follows static and dynamic imports", () => {
    expect(files).toContain("core/library-lock/library-lock.ts");
    expect(files).toContain("features/check/checker.ts"); // only by import()
    expect(files.length).toBeGreaterThan(100);
  });

  it("does not include the server, its client, or the file watcher", () => {
    const parts =
      /^server\/|^cli\/(server-(client|daemon|detection)|spawn-args|commands\/server)\.ts$|file-watcher/;
    expect(files.filter((file) => parts.test(file))).toEqual([]);
    for (const name of ["hono", "@hono/node-server", "chokidar"]) {
      expect(packages).not.toContain(name);
    }
  });

  it("finds them where they are still used", () => {
    const { files, packages } = findReachable(["cli/commands/server.ts"]);
    expect(files).toEqual(
      expect.arrayContaining(["server/index.ts", "cli/server-daemon.ts", "cli/spawn-args.ts"])
    );
    expect(packages).toContain("hono");
  });
});

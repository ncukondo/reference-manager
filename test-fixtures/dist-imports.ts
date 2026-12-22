/**
 * Which packages the built files load, so that a test can check they are all in `dependencies`
 * (#161): one that is only in `devDependencies` is missing where `ref` is installed from npm.
 */
import { readFileSync, readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";

/**
 * Import statements start a line or follow `;` or `}`; within a string, the quotes around the
 * specifier would be escaped, so neither form matches there.
 */
const IMPORTS = [
  /(?:^|[;}])\s*(?:import|export)\b[^;"'`]*?\bfrom\s*["']([^"']+)["']/gm,
  /(?:^|[;}])\s*import\s*["']([^"']+)["']/gm,
  // The build renames `require` of createRequire (`require2`)
  /\b(?:import|require\w*)\(\s*["']([^"']+)["']\s*\)/g,
  // Resolved only, to be loaded by path (@mozilla/readability)
  /\b(?:require\w*|import\.meta)\.resolve\(\s*["']([^"']+)["']\s*\)/g,
];

/** Packages that `code` loads by name (not relative files, Node.js or Bun modules) */
export function loadedPackages(code: string): string[] {
  const specifiers = IMPORTS.flatMap((pattern) =>
    [...code.matchAll(pattern)].map((match) => match[1] as string)
  );
  const packages = specifiers
    .filter((specifier) => !/^[./]/.test(specifier) && !specifier.startsWith("bun:"))
    // `punycode/` is the userland package, `punycode` the module of Node.js
    .filter((specifier) => !isBuiltin(specifier))
    .map(packageName);
  return [...new Set(packages)];
}

/** The package of an import specifier: `@scope/name/file.js` -> `@scope/name` */
export function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/");
}

function jsFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Packages that the .js files in `directories` load and `declared` does not hold */
export function findUndeclaredImports(
  directories: string[],
  declared: string[]
): { name: string; files: string[] }[] {
  const filesOf = new Map<string, string[]>();
  for (const file of directories.flatMap(jsFiles).sort()) {
    for (const name of loadedPackages(readFileSync(file, "utf-8"))) {
      if (!declared.includes(name)) filesOf.set(name, [...(filesOf.get(name) ?? []), file]);
    }
  }
  return [...filesOf]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, files]) => ({ name, files }));
}

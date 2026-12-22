/**
 * Every package that the build loads must be in `dependencies` (#161): npm does not install
 * `devDependencies` for a user, so `ref` would fail there although every test passes here.
 * test-fixtures/test-packed-install.sh installs the packed package in CI to check the rest.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { findUndeclaredImports } from "../test-fixtures/dist-imports.js";

const packageJson = JSON.parse(readFileSync(resolve("package.json"), "utf-8")) as {
  dependencies: Record<string, string>;
  files: string[];
};

it("should load only packages that are dependencies, from the published files", () => {
  // The published files are the build and bin/; the tests run after `npm run build`
  expect(packageJson.files.sort()).toEqual(["bin", "dist"]);
  const directories = packageJson.files.map((name) => resolve(name));

  expect(findUndeclaredImports(directories, Object.keys(packageJson.dependencies))).toEqual([]);
});

it("should see the imports of the build, so that the check above means something", () => {
  const found = findUndeclaredImports([resolve("dist")], []).map(({ name }) => name);

  expect(found).toEqual(
    expect.arrayContaining(["@citation-js/core", "@mozilla/readability", "commander", "zod"])
  );
});

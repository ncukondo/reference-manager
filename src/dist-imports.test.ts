/** The check that every package the build loads is a dependency (#161), on made-up files */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findUndeclaredImports,
  loadedPackages,
  packageName,
} from "../test-fixtures/dist-imports.js";

describe("loadedPackages", () => {
  it("should find static, side-effect, re-export, dynamic and require imports", () => {
    const code = [
      'import { a } from "alpha";',
      "import {",
      "  b,",
      "  c",
      '} from "beta/sub.js";',
      'import "gamma";',
      'export { d } from "@scope/delta";',
      'export * from "epsilon";',
      'const e = await import("zeta");',
      'const f = require("eta");',
    ].join("\n");

    expect(loadedPackages(code).sort()).toEqual(
      ["@scope/delta", "alpha", "beta", "epsilon", "eta", "gamma", "zeta"].sort()
    );
  });

  it("should find packages that are only resolved, also with a renamed require", () => {
    const code = [
      'const a = require.resolve("res-one/file.js");',
      'const b = require2.resolve("@scope/res-two/Readability.js");',
      'const c = import.meta.resolve("res-three");',
      'const d = require2("res-four");',
    ].join("\n");

    expect(loadedPackages(code).sort()).toEqual(
      ["@scope/res-two", "res-four", "res-one", "res-three"].sort()
    );
  });

  it("should ignore relative files and the modules of Node.js and Bun", () => {
    const code = [
      'import { x } from "./chunks/x.js";',
      'import "../dist/cli.js";',
      'import * as fs from "node:fs";',
      'import path from "path";',
      'import { Database } from "bun:sqlite";',
      'const p = require("punycode");',
    ].join("\n");

    expect(loadedPackages(code)).toEqual([]);
  });

  it("should not take an import inside a string, such as an embedded document", () => {
    const code = 'const doc = "Use it:\\nimport { Cite } from \\"citation\\";\\n";';

    expect(loadedPackages(code)).toEqual([]);
  });
});

describe("packageName", () => {
  it.each([
    ["commander", "commander"],
    ["tabtab/lib/installer.js", "tabtab"],
    ["@citation-js/core", "@citation-js/core"],
    ["@scope/name/deep/file.js", "@scope/name"],
    ["punycode/", "punycode"],
  ])("should give the package of %s", (specifier, name) => {
    expect(packageName(specifier)).toBe(name);
  });
});

describe("findUndeclaredImports", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "dist-imports-"));
    mkdirSync(join(directory, "chunks"));
    writeFileSync(join(directory, "cli.js"), 'import "declared";\nimport "dev-only";\n');
    writeFileSync(join(directory, "chunks", "a.js"), 'import { x } from "dev-only/sub";\n');
    writeFileSync(join(directory, "chunks", "a.js.map"), '{"sources":["import \\"in-map\\""]}');
    writeFileSync(join(directory, "index.d.ts"), 'import type { T } from "types-only";\n');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("should name each package that is not declared, with the files that load it", () => {
    expect(findUndeclaredImports([directory], ["declared"])).toEqual([
      { name: "dev-only", files: [join(directory, "chunks", "a.js"), join(directory, "cli.js")] },
    ]);
  });

  it("should find nothing when all are declared", () => {
    expect(findUndeclaredImports([directory], ["declared", "dev-only"])).toEqual([]);
  });
});

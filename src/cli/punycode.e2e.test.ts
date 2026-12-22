/**
 * `ref` must not load the `punycode` module of Node.js (#161). @citation-js/core loads node-fetch 2,
 * whose whatwg-url 5 and tr46 0.0.3 require it; Node 22 then prints a deprecation warning (DEP0040)
 * on every run. Node 24 prints none for packages in node_modules, so the test asks Node which of its
 * own modules were loaded instead of only reading stderr.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolateFrom, nodeCli, startProcess } from "../../test-fixtures/cli-process.js";

const MARKER = "built-in punycode was loaded";

let directory: string;
let hook: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "punycode-"));
  hook = join(directory, "report.mjs");
  writeFileSync(
    hook,
    `process.on("exit", () => {
      if (process.moduleLoadList.includes("NativeModule punycode")) {
        process.stderr.write(${JSON.stringify(`${MARKER}\n`)});
      }
    });\n`
  );
  writeFileSync(join(directory, "config.toml"), "");
  writeFileSync(join(directory, "library.json"), "[]");
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

async function run(args: string[]) {
  const [node, ...rest] = nodeCli;
  const options = ["--config", join(directory, "config.toml"), "--library"];
  return startProcess(
    [node, "--import", pathToFileURL(hook).href, ...rest],
    [...options, join(directory, "library.json"), ...args],
    { env: { ...isolateFrom(directory), REFERENCE_MANAGER_NO_UPDATE_CHECK: "1" } }
  ).closed;
}

describe("the deprecated punycode module of Node.js", () => {
  it("should be seen by the check when something loads it", () => {
    const { stderr } = spawnSync(
      process.execPath,
      ["--no-deprecation", "--import", pathToFileURL(hook).href, "-e", "require('punycode')"],
      { encoding: "utf-8" }
    );

    expect(stderr).toContain(MARKER);
  });

  it.each([[["--version"]], [["list"]], [["cite", "--help"]]])(
    "should not be loaded by ref %j",
    async (args) => {
      const { code, stderr } = await run(args);

      expect(code).toBe(0);
      expect(stderr).not.toContain(MARKER);
      expect(stderr).not.toContain("DEP0040");
    }
  );
});

/** Exit codes depend on the kind of an error, not on words in a path that its message names. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolateFrom, nodeCli, startProcess } from "../../test-fixtures/cli-process.js";

// Words that commands used to look for in messages
const DIRECTORY = "validation not found No identifier Parse error";

describe("exit codes", () => {
  let root: string;
  let library: string;
  let config: string;

  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    startProcess(nodeCli, ["--config", config, "--library", library, ...args], {
      env: { ...isolateFrom(root), ...env },
    }).closed;
  const countBackups = (text: string) => text.match(/\.json\.gz/g)?.length ?? 0;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "exit-codes-e2e-"));
    const directory = path.join(root, DIRECTORY);
    fs.mkdirSync(directory);
    library = path.join(directory, "library.json");
    config = path.join(root, "config.toml");
    fs.writeFileSync(
      config,
      `[backup]\ndirectory = ${JSON.stringify(path.join(directory, "backups"))}\n`
    );
    fs.writeFileSync(library, JSON.stringify([{ id: "a", type: "book", title: "Old" }]));
    // Creates a backup
    expect(await run(["update", "a", "--set", "title=New"])).toMatchObject({ code: 0 });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("is 4 for a damaged library, whatever its path", async () => {
    fs.writeFileSync(library, "[{");
    const commands = [
      ["update", "a", "--set", "title=x"],
      ["remove", "a", "--force"],
    ];
    for (const { code, stderr } of await Promise.all(commands.map((args) => run(args)))) {
      expect(stderr).toContain("Failed to parse JSON");
      expect(countBackups(stderr)).toBe(1);
      expect(code).toBe(4);
    }
  });

  it("is 4 for a missing library with backups, which are named once", async () => {
    fs.rmSync(library);
    const { code, stderr } = await run(["update", "a", "--set", "title=x"]);
    expect(stderr).toContain("Nothing was changed");
    expect(countBackups(stderr)).toBe(1);
    expect(code).toBe(4);
  });

  it("is 4 for an input file that cannot be read", async () => {
    const { code } = await run(["update", "a", path.join(root, DIRECTORY, "missing.json")]);
    expect(code).toBe(4);
  });

  it("stays 1 or 3 for wrong input", async () => {
    const input = path.join(root, "input.json");
    fs.writeFileSync(input, "{");
    const results = await Promise.all([
      run(["update", "a", input]),
      run(["update", "b", "--set", "title=x"]),
      run(["remove", "b", "--force"]),
      run(["remove", "--force"]),
      run(["--config", path.join(root, "missing.toml"), "update", "a", "--set", "title=x"]),
      run(["--config", path.join(root, "missing.toml"), "remove", "a", "--force"]),
    ]);
    expect(results.map(({ code }) => code)).toEqual([3, 1, 1, 1, 1, 1]);
  });

  it.skipIf(process.platform === "win32")("is 1 if an edited reference was removed", async () => {
    const editor = path.join(root, "editor.mjs");
    fs.writeFileSync(
      editor,
      `import { readFileSync, writeFileSync } from "node:fs";
       const file = process.argv.at(-1);
       writeFileSync(file, readFileSync(file, "utf-8").replace("New", "Edited"));
       writeFileSync(${JSON.stringify(library)}, "[]");`
    );
    const { code, stderr } = await run(
      ["edit", "a", "--editor", `"${process.execPath}" "${editor}"`],
      { REF_SKIP_TTY_CHECK: "1" }
    );
    expect(stderr).toContain("Failed: 1");
    expect(code).toBe(1);
  });
});

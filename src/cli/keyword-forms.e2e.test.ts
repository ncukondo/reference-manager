/**
 * End-to-end: `keyword` has one form on every path (#153). The CLI runs with its own home, config,
 * cache, temporary and lock folders, so nothing outside the test folder is read or written.
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI_PATH = path.resolve("bin/cli.js");
const KEYWORD = "alpha; Diabetes Mellitus, Type 2";
const CUSTOM = {
  uuid: "123e4567-e89b-12d3-a456-426614174153",
  created_at: "2024-01-01T00:00:00.000Z",
  timestamp: "2024-01-01T00:00:00.000Z",
};

/** The environment of this process without the settings of reference-manager */
function inheritedEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("REFERENCE_MANAGER_"))
  );
}

describe("keyword forms E2E (#153)", () => {
  let testDir: string;
  let libraryPath: string;
  let configPath: string;

  const runCli = (args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      const proc = spawn(
        "node",
        [CLI_PATH, "--config", configPath, "--library", libraryPath, ...args],
        {
          cwd: testDir,
          env: {
            ...inheritedEnv(),
            HOME: path.join(testDir, "home"),
            USERPROFILE: path.join(testDir, "home"),
            APPDATA: path.join(testDir, "appdata"),
            LOCALAPPDATA: path.join(testDir, "localappdata"),
            XDG_CONFIG_HOME: path.join(testDir, "config"),
            XDG_CACHE_HOME: path.join(testDir, "cache"),
            XDG_DATA_HOME: path.join(testDir, "data"),
            XDG_STATE_HOME: path.join(testDir, "state"),
            TMPDIR: path.join(testDir, "tmp"),
            TEMP: path.join(testDir, "tmp"),
            TMP: path.join(testDir, "tmp"),
            REFERENCE_MANAGER_LOCK_DIR: path.join(testDir, "locks"),
            REFERENCE_MANAGER_NO_OPEN: "1",
            NODE_ENV: "test",
            // Some Node versions (22.13.0) print a warning about `punycode`, used by a dependency
            NODE_OPTIONS: "--disable-warning=DEP0040",
          },
        }
      );

      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (data) => {
        stdout += data.toString();
      });
      proc.stderr.on("data", (data) => {
        stderr += data.toString();
      });
      proc.on("close", (code) => {
        resolve({ exitCode: code ?? 0, stdout, stderr });
      });
      proc.stdin.end();
    });

  const writeLibrary = (items: unknown[]) =>
    fs.writeFile(libraryPath, JSON.stringify(items, null, 2), "utf-8");
  const readLibrary = async () => JSON.parse(await fs.readFile(libraryPath, "utf-8"));

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), "keyword-forms-e2e-"));
    for (const dir of ["home", "tmp", "config", "cache", "data", "state", "locks"]) {
      await fs.mkdir(path.join(testDir, dir), { recursive: true });
    }
    libraryPath = path.join(testDir, "library.json");
    configPath = path.join(testDir, "config.toml");
    await fs.writeFile(configPath, "[server]\nauto_start = false\n", "utf-8");
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it("keeps an array keyword of the library file when another field is updated", async () => {
    await writeLibrary([
      {
        id: "arr-2024",
        type: "article-journal",
        title: "Old",
        keyword: ["alpha", "Diabetes Mellitus, Type 2"],
        custom: CUSTOM,
      },
    ]);

    const result = await runCli(["update", "arr-2024", "--set", "title=New"]);

    expect(result.exitCode).toBe(0);
    const [saved] = await readLibrary();
    expect(saved.title).toBe("New");
    expect(saved.keyword).toBe(KEYWORD);
  });

  it("refuses to load a keyword of another type instead of dropping it", async () => {
    const items = [{ id: "num-2024", type: "book", keyword: 5, custom: CUSTOM }];
    await writeLibrary(items);

    const result = await runCli(["update", "num-2024", "--set", "title=New"]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("[num-2024] keyword");
    expect(await readLibrary()).toEqual(items);
  });

  it("adds the string and the array form alike", async () => {
    await writeLibrary([]);
    const input = path.join(testDir, "input.json");
    await fs.writeFile(
      input,
      JSON.stringify([
        { id: "str-2024", type: "book", title: "String", keyword: KEYWORD },
        {
          id: "arr-2024",
          type: "book",
          title: "Array",
          keyword: ["alpha", "Diabetes Mellitus, Type 2"],
        },
      ])
    );

    const result = await runCli(["add", input]);

    expect(result.exitCode).toBe(0);
    const saved = await readLibrary();
    expect(saved.map((item: { keyword: unknown }) => item.keyword)).toEqual([KEYWORD, KEYWORD]);
  });

  it("gives the same string in list -o json and export -o json", async () => {
    await writeLibrary([
      { id: "out-2024", type: "book", title: "Out", keyword: KEYWORD, custom: CUSTOM },
    ]);

    const list = await runCli(["list", "-o", "json"]);
    const exported = await runCli(["export", "out-2024", "-o", "json"]);

    expect(JSON.parse(list.stdout).items[0].keyword).toBe(KEYWORD);
    expect(JSON.parse(exported.stdout).keyword).toBe(KEYWORD);
  });

  it("takes --set keyword in the string form and removes it with an empty value", async () => {
    await writeLibrary([{ id: "set-2024", type: "book", title: "Set", custom: CUSTOM }]);

    await runCli(["update", "set-2024", "--set", `keyword=${KEYWORD}`]);
    expect((await readLibrary())[0].keyword).toBe(KEYWORD);

    await runCli(["update", "set-2024", "--set", "keyword+=gamma; delta"]);
    expect((await readLibrary())[0].keyword).toBe(`${KEYWORD}; gamma; delta`);

    await runCli(["update", "set-2024", "--set", "keyword="]);
    expect((await readLibrary())[0]).not.toHaveProperty("keyword");
  });
});

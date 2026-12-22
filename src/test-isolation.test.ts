import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parse as parseTOML } from "@iarna/toml";
import { beforeAll, describe, expect, it } from "vitest";
import { ENV_OVERRIDE_MAP } from "./config/env-override.js";

const isInside = (directory: string, path: string) =>
  path !== directory && !relative(directory, path).startsWith("..");

/** The default lock directory ignores HOME, so only the variable keeps tests out of the real one. */
describe("isolation from the user's lock directory", () => {
  it("should run every test with a temporary lock directory", () => {
    const directory = process.env.REFERENCE_MANAGER_LOCK_DIR ?? "";
    expect(directory).not.toBe("");
    expect(relative(tmpdir(), directory)).not.toMatch(/^\.\./);
  });
});

/** A test must never start the developer's PDF viewer or browser (`fulltext open`, `url --open`, ...). */
describe("isolation from the system's applications", () => {
  it("should run every test with opening turned off", () => {
    expect(process.env.REFERENCE_MANAGER_NO_OPEN).toBe("1");
  });
});

/**
 * The verification scripts in test-fixtures/ run the CLI by hand. Each one sources
 * test-fixtures/lib/isolation.sh, so that it neither reads the user's config nor writes to the
 * user's library, cache, backups or lock directory (#155).
 */
describe("isolation of the verification scripts", () => {
  const ISOLATION = "test-fixtures/lib/isolation.sh";

  describe.skipIf(process.platform === "win32")("test-fixtures/lib/isolation.sh", () => {
    /** Source the file in bash, then report the environment that a `ref` started there would get */
    function sourceIsolation(env: NodeJS.ProcessEnv) {
      const report =
        "const fs = require('node:fs');" +
        "const [testDir, config] = process.argv.slice(1);" +
        "const exists = (p) => fs.existsSync(p);" +
        "console.log(JSON.stringify({ testDir, config, env: process.env," +
        " configText: exists(config) ? fs.readFileSync(config, 'utf-8') : null," +
        " homeExists: exists(process.env.HOME), tmpExists: exists(process.env.TMPDIR) }));";
      const script = `set -euo pipefail; source ${ISOLATION}; node -e "$1" "$TEST_DIR" "$CONFIG"`;
      const output = execFileSync("bash", ["-c", script, "bash", report], {
        env,
        encoding: "utf-8",
      });
      return JSON.parse(output) as {
        testDir: string;
        config: string;
        env: Record<string, string | undefined>;
        configText: string | null;
        homeExists: boolean;
        tmpExists: boolean;
      };
    }

    const userEnv = Object.fromEntries(
      [...Object.keys(ENV_OVERRIDE_MAP), "REFERENCE_MANAGER_CONFIG", "REF_SKIP_TTY_CHECK"].map(
        (name) => [name, name === "REF_SKIP_TTY_CHECK" ? "1" : `/user/${name}`]
      )
    );
    let result: ReturnType<typeof sourceIsolation>;
    beforeAll(() => {
      result = sourceIsolation({ ...process.env, ...userEnv });
    });

    it("should make a test directory in the temp directory and remove it on exit", () => {
      expect(isInside(realpathSync(tmpdir()), result.testDir)).toBe(true);
      expect(existsSync(result.testDir)).toBe(false);
    });

    it.each([
      "HOME",
      "USERPROFILE",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
      "XDG_STATE_HOME",
      "APPDATA",
      "LOCALAPPDATA",
      "TMPDIR",
      "TEMP",
      "TMP",
      "REFERENCE_MANAGER_LOCK_DIR",
    ])("should point %s into the test directory", (name) => {
      expect(isInside(result.testDir, result.env[name] ?? "")).toBe(true);
    });

    it("should create HOME and the temp directory", () => {
      expect(result.homeExists).toBe(true);
      expect(result.tmpExists).toBe(true);
    });

    it("should turn opening off", () => {
      expect(result.env.REFERENCE_MANAGER_NO_OPEN).toBe("1");
    });

    it("should turn the update check off, a request to GitHub", () => {
      expect(result.env.REFERENCE_MANAGER_NO_UPDATE_CHECK).toBe("1");
    });

    it.each(Object.keys(userEnv))("should unset an inherited %s", (name) => {
      expect(result.env[name]).toBeUndefined();
    });

    it("should write a config whose backups and attachments stay in the test directory", () => {
      expect(isInside(result.testDir, result.config)).toBe(true);
      const config = parseTOML(result.configText ?? "") as {
        backup?: { directory?: string };
        attachments?: { directory?: string };
      };
      expect(isInside(result.testDir, config.backup?.directory ?? "")).toBe(true);
      expect(isInside(result.testDir, config.attachments?.directory ?? "")).toBe(true);
    });
  });

  const scripts = readdirSync("test-fixtures").filter((name) => /^test-.*\.sh$/.test(name));
  const read = (name: string) => readFileSync(join("test-fixtures", name), "utf-8");

  it("should find the scripts", () => {
    expect(scripts.length).toBeGreaterThan(0);
  });

  it.each(scripts)("should source the isolation in %s", (name) => {
    expect(read(name)).toMatch(/^(source|\.) "\$SCRIPT_DIR\/lib\/isolation\.sh"$/m);
  });

  it.each(scripts)("should not undo or replace the isolation in %s", (name) => {
    const script = read(name);
    // isolation.sh removes the test directory on exit; a trap of the script would replace it
    expect(script).not.toMatch(/^\s*trap\b/m);
    expect(script).not.toMatch(
      /^\s*(export\s+|unset\s+)?(HOME|USERPROFILE|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|XDG_\w+|REFERENCE_MANAGER_\w+|REF_SKIP_TTY_CHECK)\b/m
    );
  });

  it.each(scripts)("should start the CLI with --config and --library in %s", (name) => {
    const script = read(name);
    expect(script).toMatch(/--config "\$CONFIG" --library "\$\w+"/);
    // Every other line that runs the CLI passes --config too
    const unisolated = script
      .split("\n")
      .filter((line) => !/^\s*#/.test(line) && /\bnode\b.*bin\/cli\.js/.test(line))
      .filter((line) => !/--config ["']?\$CONFIG\b/.test(line));
    expect(unisolated).toEqual([]);
  });
});

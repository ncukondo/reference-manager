import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parse as parseTOML } from "@iarna/toml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENV_OVERRIDE_MAP } from "./config/env-override.js";
import { getPaths } from "./config/paths.js";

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

/**
 * env-paths reads the XDG variables on Linux only; macOS and Windows take the folders from the home
 * folder and APPDATA / LOCALAPPDATA. So the tests point those into the temp directory too, and the
 * config, data and cache folders (backups, texts of `ref edit`) are never the developer's (#161).
 */
describe("isolation from the user's folders", () => {
  const isTemporary = (path: string) =>
    /^reference-manager-vitest-\d+$/.test(relative(tmpdir(), path).split(/[\\/]/)[0] ?? "");

  it.each(["config", "data", "cache"] as const)("should give a temporary %s folder", (name) => {
    expect(isTemporary(getPaths()[name])).toBe(true);
  });

  it("should give a temporary home folder, also to the processes that tests start", () => {
    expect(isTemporary(homedir())).toBe(true);
    for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
      expect(isTemporary(process.env[name] ?? "")).toBe(true);
    }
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
  const ISOLATION = resolve("test-fixtures/lib/isolation.sh");

  describe.skipIf(process.platform === "win32")("test-fixtures/lib/isolation.sh", () => {
    /** Source the file in bash, then report the environment that a `ref` started there would get */
    function sourceIsolation(env: NodeJS.ProcessEnv, cwd?: string, after = "") {
      const report =
        "const fs = require('node:fs');" +
        "const [testDir, config] = process.argv.slice(1);" +
        "const exists = (p) => fs.existsSync(p);" +
        "console.log(JSON.stringify({ testDir, config, env: process.env, cwd: process.cwd()," +
        " configText: exists(config) ? fs.readFileSync(config, 'utf-8') : null," +
        " homeExists: exists(process.env.HOME), tmpExists: exists(process.env.TMPDIR) }));";
      const script =
        `set -euo pipefail; source "${ISOLATION}"; ` +
        `node -e "$1" "$TEST_DIR" "$CONFIG"; ${after}`;
      const output = execFileSync("bash", ["-c", script, "bash", report], {
        env,
        encoding: "utf-8",
        ...(cwd && { cwd }),
      });
      return JSON.parse(output) as {
        testDir: string;
        config: string;
        env: Record<string, string | undefined>;
        cwd: string;
        configText: string | null;
        homeExists: boolean;
        tmpExists: boolean;
      };
    }

    const parseConfig = (text: string | null) =>
      parseTOML(text ?? "") as {
        backup?: { directory?: string };
        attachments?: { directory?: string };
      };

    /** A directory of the caller with a local config: `ref` reads one in its working directory */
    let callerDirectory: string;

    const userEnv = Object.fromEntries(
      [...Object.keys(ENV_OVERRIDE_MAP), "REFERENCE_MANAGER_CONFIG", "REF_SKIP_TTY_CHECK"].map(
        (name) => [name, name === "REF_SKIP_TTY_CHECK" ? "1" : `/user/${name}`]
      )
    );
    let result: ReturnType<typeof sourceIsolation>;
    beforeAll(() => {
      callerDirectory = mkdtempSync(join(tmpdir(), "isolation-caller-"));
      writeFileSync(join(callerDirectory, ".reference-manager.config.toml"), 'email = "x@y.z"\n');
      result = sourceIsolation({ ...process.env, ...userEnv }, callerDirectory);
    });
    afterAll(() => {
      rmSync(callerDirectory, { recursive: true, force: true });
    });

    it("should work in the test directory, so that no local config of the caller is read", () => {
      expect(result.cwd).toBe(result.testDir);
      expect(existsSync(join(result.cwd, ".reference-manager.config.toml"))).toBe(false);
    });

    it("should remove the test directory it made, even if a script changes TEST_DIR", () => {
      const keep = mkdtempSync(join(tmpdir(), "isolation-keep-"));
      try {
        const changed = sourceIsolation(process.env, undefined, `TEST_DIR="${keep}"`);
        expect(existsSync(changed.testDir)).toBe(false);
        expect(existsSync(keep)).toBe(true);
      } finally {
        rmSync(keep, { recursive: true, force: true });
      }
    });

    it("should write the paths of the config as Windows ones when cygpath exists (Git Bash)", () => {
      const bin = mkdtempSync(join(tmpdir(), "isolation-cygpath-"));
      try {
        const cygpath = join(bin, "cygpath");
        writeFileSync(cygpath, '#!/bin/sh\n[ "$1" = -m ] && printf \'C:/msys64%s\\n\' "$2"\n');
        chmodSync(cygpath, 0o755);
        const windows = sourceIsolation({ ...process.env, PATH: `${bin}:${process.env.PATH}` });
        const config = parseConfig(windows.configText);
        expect(config.backup?.directory).toBe(`C:/msys64${windows.testDir}/backups`);
        expect(config.attachments?.directory).toBe(`C:/msys64${windows.testDir}/attachments`);
      } finally {
        rmSync(bin, { recursive: true, force: true });
      }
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
      const config = parseConfig(result.configText);
      expect(isInside(result.testDir, config.backup?.directory ?? "")).toBe(true);
      expect(isInside(result.testDir, config.attachments?.directory ?? "")).toBe(true);
    });
  });

  const scripts = readdirSync("test-fixtures").filter((name) => /^test-.*\.sh$/.test(name));
  const read = (name: string) => readFileSync(join("test-fixtures", name), "utf-8");

  it("should find the scripts", () => {
    expect(scripts.length).toBeGreaterThan(0);
  });

  const SOURCE = /^(source|\.) "\$SCRIPT_DIR\/lib\/isolation\.sh"$/m;
  const isCode = (line: string) => !/^\s*#/.test(line);

  it.each(scripts)("should source the isolation in %s", (name) => {
    expect(read(name)).toMatch(SOURCE);
  });

  it.each(scripts)("should stop at the first error, also before the isolation, in %s", (name) => {
    const script = read(name);
    const strict = script.search(/^set -euo pipefail$/m);
    expect(strict).toBeGreaterThanOrEqual(0);
    expect(strict).toBeLessThan(script.search(SOURCE));
  });

  it.each(scripts)("should run nothing before the isolation in %s", (name) => {
    const script = read(name);
    const before = script.slice(0, script.search(SOURCE)).split("\n").filter(isCode);
    const runs = before.filter((line) =>
      /\bnode\b|(^|[;{(|&])\s*(ref|cli)\b|(^|[;{(|&]|\bcommand)\s*"?\$\{?(REF|CLI|BINARY)\b/.test(
        line
      )
    );
    expect(runs).toEqual([]);
  });

  it.each(scripts)("should change directory only within the test directory in %s", (name) => {
    // isolation.sh works in TEST_DIR, where no local .reference-manager.config.toml is
    const moves = read(name)
      .split("\n")
      .filter((line) => isCode(line) && /^\s*cd\b/.test(line))
      .filter((line) => !/^\s*cd "\$TEST_DIR[/"]/.test(line));
    expect(moves).toEqual([]);
  });

  it.each(scripts)("should not undo or replace the isolation in %s", (name) => {
    const script = read(name);
    // isolation.sh removes the test directory on exit; a trap of the script would replace it
    expect(script).not.toMatch(/^\s*trap\b/m);
    expect(script).not.toMatch(
      /^\s*(export\s+|unset\s+)?(TEST_DIR|CONFIG|HOME|USERPROFILE|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|XDG_\w+|REFERENCE_MANAGER_\w+|REF_SKIP_TTY_CHECK)\b/m
    );
  });

  it.each(scripts)("should start the CLI with --config and --library in %s", (name) => {
    const script = read(name);
    expect(script).toMatch(/--config "\$CONFIG" --library "\$\w+"/);
    // Every other line that runs the CLI passes --config too: node with bin/cli.js or $CLI, and
    // a binary or command line in $BINARY or $CLI
    const launcher =
      /\bnode\s+["']?(\$\{?CLI\b|\S*bin\/cli\.js)|\$\{CLI:-|(^|[;{(]|\bcommand)\s*"?\$\{?BINARY\b/;
    const unisolated = script
      .split("\n")
      .filter((line) => isCode(line) && launcher.test(line))
      .filter((line) => !/--config ["']?\$CONFIG\b/.test(line));
    expect(unisolated).toEqual([]);
  });
});

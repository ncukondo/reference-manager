import * as os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type RunShell,
  type ShellResult,
  getAccountHome,
  homeFromShell,
  homeFromUserInfo,
  runShell,
} from "./account-home";

const isWindows = process.platform === "win32";
/** A directory that is absolute on every platform */
const otherHome = os.tmpdir();

function noAccount(): never {
  // The error of os.userInfo() for a user id without an account
  throw Object.assign(new Error("A system error occurred: uv_os_get_passwd returned ENOENT"), {
    code: "ERR_SYSTEM_ERROR",
    info: { code: "ENOENT" },
  });
}

/** A shell that answers `id -un` with `id` and everything else with `home` */
function fakeShell(id: ShellResult, home: ShellResult = { status: 0, stdout: "/home/someone" }) {
  const commands: string[] = [];
  const run: RunShell = (command) => {
    commands.push(command);
    return command === "id -un" ? id : home;
  };
  return { run, commands };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getAccountHome", () => {
  it("should not depend on the environment", () => {
    const expected = os.userInfo().homedir;
    for (const name of ["HOME", "USER", "LOGNAME", "USERPROFILE", "USERNAME"]) {
      vi.stubEnv(name, otherHome);
    }
    expect(getAccountHome()).toBe(expected);
  });
});

describe("homeFromUserInfo", () => {
  it("should return the home of the account", () => {
    expect(homeFromUserInfo(() => ({ homedir: otherHome }))).toBe(otherHome);
  });

  it.skipIf(isWindows)("should use HOME if the user id has no account", () => {
    vi.stubEnv("HOME", "/home/container");
    expect(homeFromUserInfo(noAccount)).toBe("/home/container");
  });

  it.skipIf(isWindows).each(["", "relative/home"])(
    "should fail without an account if HOME is '%s'",
    (home) => {
      vi.stubEnv("HOME", home);
      expect(() => homeFromUserInfo(noAccount)).toThrow(/home directory/);
    }
  );

  it("should not use HOME if the account cannot be read for another reason", () => {
    vi.stubEnv("HOME", otherHome);
    const fail = () => {
      throw Object.assign(new Error("EIO"), { info: { code: "EIO" } });
    };
    expect(() => homeFromUserInfo(fail)).toThrow(/EIO/);
  });

  it.each(["", "relative/home"])("should fail if the account's home is '%s'", (homedir) => {
    vi.stubEnv("HOME", otherHome);
    expect(() => homeFromUserInfo(() => ({ homedir }))).toThrow(/home directory/);
  });
});

describe.skipIf(isWindows)("homeFromShell", () => {
  it("should find the same directory as Node, whatever the environment says", () => {
    const expected = os.userInfo().homedir;
    for (const name of ["HOME", "USER", "LOGNAME", "PATH", "ENV"]) vi.stubEnv(name, "/nowhere");
    expect(homeFromShell()).toBe(expected);
  });

  it.each(["a", "_x", "First.Last-2@example"])("should expand the account name %s", (name) => {
    const { run, commands } = fakeShell({ status: 0, stdout: `${name}\n` });
    expect(homeFromShell(run)).toBe("/home/someone");
    expect(commands[1]).toContain(`~${name}`);
  });

  it.each(["", "a b", "a;b", "$(x)", "-a", "1a", "a/b", "DOMAIN\\a", "é", "a\nb"])(
    "should fail for the unusable account name '%s' without expanding it",
    (name) => {
      vi.stubEnv("HOME", "/home/other");
      const { run, commands } = fakeShell({ status: 0, stdout: `${name}\n` });
      expect(() => homeFromShell(run)).toThrow(/account name/);
      expect(commands).toEqual(["id -un"]);
    }
  );

  it("should fail if the shell does not know the name", () => {
    vi.stubEnv("HOME", "/home/other");
    const run: RunShell = (command) =>
      command === "id -un" ? { status: 0, stdout: "no-such-account-x\n" } : runRealShell(command);
    expect(() => homeFromShell(run)).toThrow(/home directory/);
  });

  it("should use HOME if the user id has no account", () => {
    vi.stubEnv("HOME", "/home/container");
    // `id -un` prints the number and reports an error
    expect(homeFromShell(fakeShell({ status: 1, stdout: "12345\n" }).run, 12345)).toBe(
      "/home/container"
    );
  });

  it.each([
    ["the shell does not run", { status: null, stdout: "", error: "spawnSync /bin/sh ENOENT" }],
    ["id is missing", { status: 127, stdout: "" }],
    ["another number is printed", { status: 1, stdout: "999\n" }],
  ])("should not use HOME but name the failed command if %s", (_, id) => {
    vi.stubEnv("HOME", "/home/container");
    const reason = id.error ?? `exit code ${id.status}`;
    expect(() => homeFromShell(fakeShell(id).run, 12345)).toThrow(
      new RegExp(`"id -un" failed: ${reason}`)
    );
  });

  it("should give up on a command that takes too long", () => {
    const start = performance.now();
    const result = runShell("sleep 20", 200);
    expect(performance.now() - start).toBeLessThan(10000);
    expect(result).toEqual({ status: null, stdout: "", error: "no answer after 0.2 s" });
  });

  it("should fail if expanding the name fails", () => {
    const { run } = fakeShell({ status: 0, stdout: "someone\n" }, { status: 2, stdout: "" });
    expect(() => homeFromShell(run)).toThrow(/home directory/);
  });
});

function runRealShell(command: string): ShellResult {
  const { spawnSync } = process.getBuiltinModule("node:child_process");
  const { status, stdout } = spawnSync("/bin/sh", ["-c", command], { encoding: "utf-8" });
  return { status, stdout };
}

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Config } from "../config/schema.js";
import { getCliSpawnArgs, getServerStartArgs } from "./spawn-args.js";

describe("getCliSpawnArgs", () => {
  let originalArgv: string[];
  let originalExecPath: string;

  beforeEach(() => {
    originalArgv = process.argv;
    originalExecPath = process.execPath;
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.execPath = originalExecPath;
  });

  test("runtime mode: returns runtime as command with script path prepended", () => {
    process.execPath = "/usr/bin/node";
    process.argv = ["/usr/bin/node", "/path/to/ref.js", "list"];

    const result = getCliSpawnArgs(["server", "start", "--library", "/lib.json"]);

    expect(result).toEqual({
      command: "/usr/bin/node",
      args: ["/path/to/ref.js", "server", "start", "--library", "/lib.json"],
    });
  });

  test("compiled binary mode: returns binary as command without script path", () => {
    process.execPath = "/usr/local/bin/ref";
    process.argv = ["/usr/local/bin/ref", "/usr/local/bin/ref", "list"];

    const result = getCliSpawnArgs(["server", "start", "--library", "/lib.json"]);

    expect(result).toEqual({
      command: "/usr/local/bin/ref",
      args: ["server", "start", "--library", "/lib.json"],
    });
  });

  test("bun runtime mode: returns bun as command with script path prepended", () => {
    process.execPath = "/usr/local/bin/bun";
    process.argv = ["/usr/local/bin/bun", "/path/to/entry-bun.ts", "list"];

    const result = getCliSpawnArgs(["server", "start"]);

    expect(result).toEqual({
      command: "/usr/local/bin/bun",
      args: ["/path/to/entry-bun.ts", "server", "start"],
    });
  });

  test("compiled binary: handles empty cliArgs", () => {
    process.execPath = "/usr/local/bin/ref";
    process.argv = ["/usr/local/bin/ref", "/usr/local/bin/ref"];

    const result = getCliSpawnArgs([]);

    expect(result).toEqual({
      command: "/usr/local/bin/ref",
      args: [],
    });
  });

  test("runtime mode: falls back to execPath when argv[1] is missing", () => {
    process.execPath = "/usr/bin/node";
    process.argv = ["/usr/bin/node"];

    const result = getCliSpawnArgs(["server", "start"]);

    expect(result).toEqual({
      command: "/usr/bin/node",
      args: ["/usr/bin/node", "server", "start"],
    });
  });

  test("compiled binary mode: detects bun virtual FS path (/$bunfs/)", () => {
    process.execPath = "/usr/local/bin/ref";
    process.argv = ["/usr/local/bin/ref", "/$bunfs/root/ref-linux-x64", "list"];

    const result = getCliSpawnArgs(["server", "start", "--library", "/lib.json"]);

    expect(result).toEqual({
      command: "/usr/local/bin/ref",
      args: ["server", "start", "--library", "/lib.json"],
    });
  });
});

describe("getServerStartArgs", () => {
  const backup = { maxGenerations: 50, maxAgeDays: 365, directory: "/backups" };
  const config = (overrides: Partial<Config>) => ({ backup, ...overrides }) as Config;

  test("passes library and port", () => {
    expect(getServerStartArgs("/lib.json", config({}), 4000)).toEqual([
      "server",
      "start",
      "--library",
      "/lib.json",
      "--port",
      "4000",
    ]);
  });

  test("passes the config file so that the server uses the same settings", () => {
    expect(getServerStartArgs("/lib.json", config({ configPath: "/c.toml" }))).toEqual(
      expect.arrayContaining(["--config", "/c.toml"])
    );
  });

  test("passes backup flags only when they were given", () => {
    expect(getServerStartArgs("/lib.json", config({}))).not.toContain("--backup-dir");
    const args = getServerStartArgs(
      "/lib.json",
      config({ backup: { ...backup, enabled: false, overriddenByCli: true } })
    );
    expect(args).toEqual(expect.arrayContaining(["--backup-dir", "/backups", "--no-backup"]));
  });
});

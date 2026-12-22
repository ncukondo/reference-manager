/**
 * Tests for write target resolution
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveWriteTarget } from "./write-target.js";

describe("resolveWriteTarget", () => {
  let testDir: string;
  let userConfigPath: string;
  let localConfigPath: string;

  beforeEach(() => {
    testDir = join(
      tmpdir(),
      `write-target-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    mkdirSync(testDir, { recursive: true });
    userConfigPath = join(testDir, "user-config", "config.toml");
    localConfigPath = join(testDir, ".reference-manager.config.toml");
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  describe("with --local flag", () => {
    it("should return local config path even if it does not exist", () => {
      const result = resolveWriteTarget({
        local: true,
        cwd: testDir,
        userConfigPath,
      });

      expect(result).toBe(localConfigPath);
      expect(existsSync(result)).toBe(false);
    });

    it("should return local config path when it exists", () => {
      writeFileSync(localConfigPath, 'log_level = "info"\n');

      const result = resolveWriteTarget({
        local: true,
        cwd: testDir,
        userConfigPath,
      });

      expect(result).toBe(localConfigPath);
    });
  });

  describe("with --user flag", () => {
    it("should return user config path even if local config exists", () => {
      writeFileSync(localConfigPath, 'log_level = "info"\n');

      const result = resolveWriteTarget({
        user: true,
        cwd: testDir,
        userConfigPath,
      });

      expect(result).toBe(userConfigPath);
    });

    it("should return user config path when local config does not exist", () => {
      const result = resolveWriteTarget({
        user: true,
        cwd: testDir,
        userConfigPath,
      });

      expect(result).toBe(userConfigPath);
    });
  });

  describe("without flags (auto-detection)", () => {
    it("should return local config path when it exists", () => {
      writeFileSync(localConfigPath, 'log_level = "info"\n');

      const result = resolveWriteTarget({
        cwd: testDir,
        userConfigPath,
      });

      expect(result).toBe(localConfigPath);
    });

    it("should return user config path when local config does not exist", () => {
      const result = resolveWriteTarget({
        cwd: testDir,
        userConfigPath,
      });

      expect(result).toBe(userConfigPath);
    });
  });

  describe("with --config <file>", () => {
    const configPath = () => join(testDir, "chosen", "config.toml");

    it("should return the given file even if local config exists", () => {
      writeFileSync(localConfigPath, 'log_level = "info"\n');

      const result = resolveWriteTarget({ configPath: configPath(), cwd: testDir, userConfigPath });

      expect(result).toBe(configPath());
    });

    it("should return the given file even if it does not exist", () => {
      const result = resolveWriteTarget({ configPath: configPath(), cwd: testDir, userConfigPath });

      expect(result).toBe(configPath());
    });

    it.each([{ local: true }, { user: true }])("should reject it with %o", (flag) => {
      expect(() =>
        resolveWriteTarget({ ...flag, configPath: configPath(), cwd: testDir, userConfigPath })
      ).toThrow(/--config/);
    });
  });

  describe("flag priority", () => {
    it("--local takes precedence over --user", () => {
      // Both flags set (edge case, shouldn't happen in practice)
      const result = resolveWriteTarget({
        local: true,
        user: true,
        cwd: testDir,
        userConfigPath,
      });

      // --local should win
      expect(result).toBe(localConfigPath);
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  getAllConfigKeys,
  getConfigKeyInfo,
  getConfigSections,
  isRemovedConfigKey,
  isSecretConfigKey,
  isValidConfigKey,
  parseConfigKey,
} from "./key-parser.js";

describe("key-parser", () => {
  describe("parseConfigKey", () => {
    it("parses simple keys", () => {
      expect(parseConfigKey("library")).toEqual(["library"]);
      expect(parseConfigKey("log_level")).toEqual(["log_level"]);
    });

    it("parses nested keys", () => {
      expect(parseConfigKey("citation.default_style")).toEqual(["citation", "default_style"]);
      expect(parseConfigKey("backup.max_generations")).toEqual(["backup", "max_generations"]);
    });

    it("parses deeply nested keys", () => {
      expect(parseConfigKey("cli.tui.limit")).toEqual(["cli", "tui", "limit"]);
      expect(parseConfigKey("cli.edit.default_format")).toEqual(["cli", "edit", "default_format"]);
    });
  });

  describe("isValidConfigKey", () => {
    it("returns true for valid simple keys", () => {
      expect(isValidConfigKey("library")).toBe(true);
      expect(isValidConfigKey("log_level")).toBe(true);
    });

    it("returns true for valid nested keys", () => {
      expect(isValidConfigKey("citation.default_style")).toBe(true);
      expect(isValidConfigKey("citation.csl_directory")).toBe(true);
      expect(isValidConfigKey("citation.default_key_format")).toBe(true);
      expect(isValidConfigKey("backup.max_generations")).toBe(true);
      expect(isValidConfigKey("fulltext.preferred_type")).toBe(true);
    });

    it("returns true for valid deeply nested keys", () => {
      expect(isValidConfigKey("cli.tui.limit")).toBe(true);
      expect(isValidConfigKey("cli.tui.debounce_ms")).toBe(true);
      expect(isValidConfigKey("cli.edit.default_format")).toBe(true);
    });

    it("returns false for invalid keys", () => {
      expect(isValidConfigKey("invalid")).toBe(false);
      expect(isValidConfigKey("citation.invalid")).toBe(false);
      expect(isValidConfigKey("cli.tui.invalid")).toBe(false);
    });

    it("returns false for partial paths", () => {
      expect(isValidConfigKey("citation")).toBe(false);
      expect(isValidConfigKey("cli")).toBe(false);
      expect(isValidConfigKey("cli.tui")).toBe(false);
    });

    it("returns false for empty string", () => {
      expect(isValidConfigKey("")).toBe(false);
    });

    it("returns true for dynamic converter keys", () => {
      expect(isValidConfigKey("fulltext.converters.my-tool.command")).toBe(true);
      expect(isValidConfigKey("fulltext.converters.my-tool.check_command")).toBe(true);
      expect(isValidConfigKey("fulltext.converters.my-tool.output_mode")).toBe(true);
      expect(isValidConfigKey("fulltext.converters.my-tool.timeout")).toBe(true);
      expect(isValidConfigKey("fulltext.converters.my-tool.progress")).toBe(true);
      expect(isValidConfigKey("fulltext.converters.my-tool.command_windows")).toBe(true);
      expect(isValidConfigKey("fulltext.converters.my-tool.check_command_windows")).toBe(true);
    });

    it("returns false for invalid dynamic converter keys", () => {
      expect(isValidConfigKey("fulltext.converters.my-tool.invalid")).toBe(false);
      expect(isValidConfigKey("fulltext.converters.my-tool")).toBe(false);
      expect(isValidConfigKey("fulltext.converters")).toBe(false);
    });
  });

  describe("getConfigKeyInfo", () => {
    it("returns info for string keys", () => {
      const info = getConfigKeyInfo("library");
      expect(info).not.toBeNull();
      expect(info?.type).toBe("string");
      expect(info?.description).toBeDefined();
    });

    it("returns info for enum keys", () => {
      const info = getConfigKeyInfo("log_level");
      expect(info).not.toBeNull();
      expect(info?.type).toBe("enum");
      expect(info?.enumValues).toContain("silent");
      expect(info?.enumValues).toContain("info");
      expect(info?.enumValues).toContain("debug");
    });

    it("returns info for integer keys", () => {
      const info = getConfigKeyInfo("cli.default_limit");
      expect(info).not.toBeNull();
      expect(info?.type).toBe("integer");
    });

    it("returns info for boolean keys", () => {
      const info = getConfigKeyInfo("fulltext.auto_fetch_on_add");
      expect(info).not.toBeNull();
      expect(info?.type).toBe("boolean");
    });

    it("returns info for array keys", () => {
      const info = getConfigKeyInfo("citation.csl_directory");
      expect(info).not.toBeNull();
      expect(info?.type).toBe("string[]");
    });

    it("returns info for nested keys", () => {
      const info = getConfigKeyInfo("cli.tui.limit");
      expect(info).not.toBeNull();
      expect(info?.type).toBe("integer");
    });

    it("returns null for invalid keys", () => {
      expect(getConfigKeyInfo("invalid")).toBeNull();
      expect(getConfigKeyInfo("citation.invalid")).toBeNull();
    });

    it("returns info for dynamic converter keys", () => {
      const commandInfo = getConfigKeyInfo("fulltext.converters.my-tool.command");
      expect(commandInfo).not.toBeNull();
      expect(commandInfo?.type).toBe("string");

      const outputModeInfo = getConfigKeyInfo("fulltext.converters.my-tool.output_mode");
      expect(outputModeInfo).not.toBeNull();
      expect(outputModeInfo?.type).toBe("enum");
      expect(outputModeInfo?.enumValues).toContain("file");
      expect(outputModeInfo?.enumValues).toContain("stdout");

      const timeoutInfo = getConfigKeyInfo("fulltext.converters.my-tool.timeout");
      expect(timeoutInfo).not.toBeNull();
      expect(timeoutInfo?.type).toBe("integer");
    });

    it("returns null for invalid dynamic converter keys", () => {
      expect(getConfigKeyInfo("fulltext.converters.my-tool.invalid")).toBeNull();
    });
  });

  describe("getAllConfigKeys", () => {
    it("returns all valid config keys", () => {
      const keys = getAllConfigKeys();

      // Check some expected keys exist
      expect(keys).toContain("library");
      expect(keys).toContain("log_level");
      expect(keys).toContain("citation.default_style");
      expect(keys).toContain("cli.tui.limit");
      expect(keys).toContain("fulltext.auto_fetch_on_add");
    });

    it("does not include section-only keys", () => {
      const keys = getAllConfigKeys();

      // These are sections, not leaf values
      expect(keys).not.toContain("citation");
      expect(keys).not.toContain("cli");
      expect(keys).not.toContain("cli.tui");
    });

    it("returns keys sorted alphabetically", () => {
      const keys = getAllConfigKeys();
      const sorted = [...keys].sort();
      expect(keys).toEqual(sorted);
    });

    it("can filter by section", () => {
      const citationKeys = getAllConfigKeys("citation");

      expect(citationKeys).toContain("citation.default_style");
      expect(citationKeys).toContain("citation.csl_directory");
      expect(citationKeys).toContain("citation.default_key_format");
      expect(citationKeys).not.toContain("library");
      expect(citationKeys).not.toContain("cli.tui.limit");
    });
  });

  describe("isSecretConfigKey", () => {
    it.each(["pubmed.api_key", "fulltext.sources.core_api_key"])("treats %s as secret", (key) => {
      expect(isSecretConfigKey(key)).toBe(true);
    });

    it.each(["pubmed.email", "library", "fulltext.sources.ncbi_email", "nope.key"])(
      "does not treat %s as secret",
      (key) => {
        expect(isSecretConfigKey(key)).toBe(false);
      }
    );

    it("treats every key whose name says key, token or password as secret", () => {
      const named = getAllConfigKeys().filter((key) => /(_key|token|password|secret)$/.test(key));
      expect(named.length).toBeGreaterThan(0);
      for (const key of named) expect(isSecretConfigKey(key)).toBe(true);
    });
  });

  describe("getConfigSections", () => {
    it("lists every section that has keys, sorted (#160)", () => {
      const sections = getConfigSections();
      expect(sections).toEqual([...sections].sort());
      for (const key of getAllConfigKeys().filter((k) => k.includes("."))) {
        expect(sections).toContain(key.split(".")[0]);
      }
      expect(sections).toContain("attachments");
      expect(sections).toContain("url");
      expect(sections).not.toContain("library");
      expect(sections).not.toContain("server");
    });
  });

  describe("isRemovedConfigKey", () => {
    it.each(["mcp.default_limit", "mcp"])("knows %j of the removed MCP server", (key) => {
      expect(isRemovedConfigKey(key)).toBe(true);
    });

    it.each([
      "server.auto_start",
      "server.auto_stop_minutes",
      "server",
      "watch.debounce_ms",
      "watch.poll_interval_ms",
      "watch.retry_interval_ms",
      "watch.max_retries",
      "watch.use_polling",
      "watch",
    ])("knows %j of the removed HTTP server and file watcher", (key) => {
      expect(isRemovedConfigKey(key)).toBe(true);
    });

    it.each([
      "cli.default_limit",
      "mcp.",
      "cli",
      "mcpx.default_limit",
      "constructor.name",
      "no.such",
      "",
    ])("is false for %j", (key) => {
      expect(isRemovedConfigKey(key)).toBe(false);
    });

    it("does not count removed keys as valid ones", () => {
      expect(isValidConfigKey("mcp.default_limit")).toBe(false);
      expect(getAllConfigKeys("mcp")).toEqual([]);
      expect(isValidConfigKey("server.auto_start")).toBe(false);
      expect(isValidConfigKey("watch.use_polling")).toBe(false);
      expect(getAllConfigKeys("server")).toEqual([]);
      expect(getAllConfigKeys("watch")).toEqual([]);
    });
  });
});

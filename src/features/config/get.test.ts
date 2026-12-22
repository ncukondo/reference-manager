import { describe, expect, it } from "vitest";
import type { Config } from "../../config/schema.js";
import { getConfigValue } from "./get.js";

// Mock config for testing
const mockConfig: Config = {
  library: "/test/library.json",
  logLevel: "info",
  backup: {
    maxGenerations: 50,
    maxAgeDays: 365,
    directory: "/test/backups",
  },
  citation: {
    defaultStyle: "apa",
    cslDirectory: ["/test/csl"],
    defaultLocale: "en-US",
    defaultFormat: "text",
  },
  pubmed: {
    email: "test@example.com",
    apiKey: undefined,
  },
  fulltext: {
    directory: "/test/fulltext",
    autoFetchOnAdd: false,
  },
  cli: {
    defaultLimit: 0,
    defaultSort: "updated",
    defaultOrder: "desc",
    tui: {
      limit: 20,
      debounceMs: 200,
    },
    edit: {
      defaultFormat: "yaml",
    },
  },
};

describe("getConfigValue", () => {
  describe("simple values", () => {
    it("gets simple string value", () => {
      const result = getConfigValue(mockConfig, "library", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe("/test/library.json");
    });

    it("gets enum value", () => {
      const result = getConfigValue(mockConfig, "log_level", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe("info");
    });
  });

  describe("nested values", () => {
    it("gets nested string value", () => {
      const result = getConfigValue(mockConfig, "citation.default_style", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe("apa");
    });

    it("gets nested array value", () => {
      const result = getConfigValue(mockConfig, "citation.csl_directory", {});
      expect(result.found).toBe(true);
      expect(result.value).toEqual(["/test/csl"]);
    });

    it("gets nested boolean value", () => {
      const result = getConfigValue(mockConfig, "fulltext.auto_fetch_on_add", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe(false);
    });

    it("gets nested integer value", () => {
      const result = getConfigValue(mockConfig, "cli.default_limit", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe(0);
    });
  });

  describe("deeply nested values", () => {
    it("gets deeply nested value", () => {
      const result = getConfigValue(mockConfig, "cli.tui.limit", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe(20);
    });

    it("gets another deeply nested value", () => {
      const result = getConfigValue(mockConfig, "cli.edit.default_format", {});
      expect(result.found).toBe(true);
      expect(result.value).toBe("yaml");
    });
  });

  describe("missing keys", () => {
    it("returns found=false for invalid key", () => {
      const result = getConfigValue(mockConfig, "invalid.key", {});
      expect(result.found).toBe(false);
      expect(result.error).toContain("Unknown");
    });

    it("says that the key is unknown, so that the command can tell (#160)", () => {
      const result = getConfigValue(mockConfig, "invalid.key", {});
      expect(result.reason).toBe("unknown_key");
    });

    it("says that a key of a removed feature was removed (#160)", () => {
      const result = getConfigValue(mockConfig, "server.port", {});
      expect(result).toEqual({
        found: false,
        reason: "removed_key",
        error: "Configuration key 'server.port' was removed and has no effect",
      });
    });
  });

  describe("unset values", () => {
    it("returns found=false for unset optional value", () => {
      const result = getConfigValue(mockConfig, "pubmed.api_key", {});
      expect(result.found).toBe(false);
      expect(result.error).toContain("not set");
      expect(result.reason).toBe("not_set");
    });
  });

  describe("secret values", () => {
    it("returns an API key in full when it is asked for by name", () => {
      const config = {
        ...mockConfig,
        pubmed: { ...mockConfig.pubmed, apiKey: "pubmed-secret-1234" },
      };
      expect(getConfigValue(config, "pubmed.api_key", {})).toEqual({
        found: true,
        value: "pubmed-secret-1234",
      });
    });
  });

  describe("environment override", () => {
    it("returns env value when override is active", () => {
      const result = getConfigValue(mockConfig, "library", {
        envOverride: "/env/library.json",
      });
      expect(result.found).toBe(true);
      expect(result.value).toBe("/env/library.json");
      expect(result.fromEnv).toBe(true);
    });

    it("ignores env override with configOnly option", () => {
      const result = getConfigValue(mockConfig, "library", {
        envOverride: "/env/library.json",
        configOnly: true,
      });
      expect(result.found).toBe(true);
      expect(result.value).toBe("/test/library.json");
      expect(result.fromEnv).toBeFalsy();
    });
  });
});

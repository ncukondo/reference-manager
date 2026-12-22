/**
 * Tests for configuration loader
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "./defaults.js";
import { type LoadConfigOptions, loadConfig } from "./loader.js";
import { getPaths } from "./paths.js";
import type { Config } from "./schema.js";

describe("Config Loader", () => {
  let testDir: string;

  /** Every environment variable `loadConfig` reads, cleared before each test. */
  const LOADER_ENV_VARS = [
    "REFERENCE_MANAGER_CONFIG",
    "REFERENCE_MANAGER_LIBRARY",
    "REFERENCE_MANAGER_EMAIL",
    "EMAIL",
    "PUBMED_EMAIL",
    "PUBMED_API_KEY",
    "UNPAYWALL_EMAIL",
    "CORE_API_KEY",
    "REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE",
    "NCBI_EMAIL",
    "NCBI_TOOL",
    "REFERENCE_MANAGER_ATTACHMENTS_DIR",
    "REFERENCE_MANAGER_CLI_DEFAULT_LIMIT",
    "REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY",
    "REFERENCE_MANAGER_MCP_DEFAULT_LIMIT",
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};

  function restoreEnvVar(name: string, original: string | undefined): void {
    if (original === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = original;
    }
  }

  /**
   * Load config with the host environment kept out of the result.
   *
   * Without an explicit `userConfigPath`, `loadConfig` falls back to
   * `getDefaultUserConfigPath()` and reads the developer's real
   * `~/.config/reference-manager/config.toml`, which makes every default-value
   * assertion fail on a machine that has one (#105). Default it to a path inside
   * the per-test temp directory that is never created; callers that exercise
   * user-config handling pass their own.
   */
  function loadTestConfig(options: LoadConfigOptions = {}): Config {
    return loadConfig({
      cwd: testDir,
      userConfigPath: join(testDir, "absent-user-config.toml"),
      ...options,
    });
  }

  beforeEach(() => {
    // Create a temporary test directory
    testDir = join(tmpdir(), `config-test-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    // Save and clear environment variables so the host shell cannot leak in
    for (const name of LOADER_ENV_VARS) {
      savedEnv[name] = process.env[name];
      delete process.env[name];
    }
  });

  afterEach(() => {
    // Clean up test directory
    rmSync(testDir, { recursive: true, force: true });

    // Restore environment variables
    for (const name of LOADER_ENV_VARS) {
      restoreEnvVar(name, savedEnv[name]);
    }
  });

  describe("Default configuration", () => {
    it("should return default config when no config files exist", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config).toEqual(defaultConfig);
    });

    it("should use default values for all fields", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.logLevel).toBe("info");
      expect(config.backup.maxGenerations).toBe(50);
      expect(config.backup.maxAgeDays).toBe(365);
    });
  });

  describe("Current directory config", () => {
    it("should load config from current directory", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
library = "/custom/library.json"
log_level = "debug"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.library).toBe("/custom/library.json");
      expect(config.logLevel).toBe("debug");
    });

    it("should merge partial config with defaults", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
log_level = "silent"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.logLevel).toBe("silent");
      expect(config.library).toBe(defaultConfig.library); // Default value
    });

    it("should support snake_case field names", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
log_level = "debug"

[backup]
max_generations = 100
max_age_days = 30
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.logLevel).toBe("debug");
      expect(config.backup.maxGenerations).toBe(100);
      expect(config.backup.maxAgeDays).toBe(30);
    });

    it("should expand ~ in backup.directory", () => {
      writeFileSync(
        join(testDir, ".reference-manager.config.toml"),
        `[backup]
directory = "~/my-backups"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.backup.directory).toBe(join(homedir(), "my-backups"));
    });
  });

  describe("Environment variable config", () => {
    it("should load config from REFERENCE_MANAGER_CONFIG", () => {
      const configPath = join(testDir, "custom-config.toml");
      writeFileSync(
        configPath,
        `
library = "/env/library.json"
log_level = "silent"
`
      );

      process.env.REFERENCE_MANAGER_CONFIG = configPath;

      const config = loadTestConfig({ cwd: testDir });
      expect(config.library).toBe("/env/library.json");
      expect(config.logLevel).toBe("silent");
    });

    it("should load library from REFERENCE_MANAGER_LIBRARY", () => {
      process.env.REFERENCE_MANAGER_LIBRARY = "/env/direct-library.json";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.library).toBe("/env/direct-library.json");
    });

    it("should prioritize REFERENCE_MANAGER_LIBRARY over config file", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
library = "/config/library.json"
`
      );

      process.env.REFERENCE_MANAGER_LIBRARY = "/env/library.json";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.library).toBe("/env/library.json");
    });

    it("should expand tilde in REFERENCE_MANAGER_LIBRARY", () => {
      process.env.REFERENCE_MANAGER_LIBRARY = "~/my-library.json";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.library).toBe(join(homedir(), "my-library.json"));
    });
  });

  describe("User config", () => {
    it("should load config from user config path", () => {
      const userConfigPath = join(testDir, "config.toml");
      writeFileSync(
        userConfigPath,
        `
library = "/user/library.json"
log_level = "info"
`
      );

      const config = loadTestConfig({ cwd: testDir, userConfigPath });
      expect(config.library).toBe("/user/library.json");
      expect(config.logLevel).toBe("info");
    });
  });

  describe("Configuration priority", () => {
    it("should prioritize current directory over environment variable", () => {
      // Create environment config
      const envConfigPath = join(testDir, "env-config.toml");
      writeFileSync(
        envConfigPath,
        `
library = "/env/library.json"
log_level = "silent"
`
      );
      process.env.REFERENCE_MANAGER_CONFIG = envConfigPath;

      // Create current directory config
      const currentConfigPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        currentConfigPath,
        `
library = "/current/library.json"
log_level = "debug"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.library).toBe("/current/library.json");
      expect(config.logLevel).toBe("debug");
    });

    it("should prioritize current directory over user config", () => {
      // Create user config
      const userConfigPath = join(testDir, "user-config.toml");
      writeFileSync(
        userConfigPath,
        `
library = "/user/library.json"
log_level = "info"
`
      );

      // Create current directory config
      const currentConfigPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        currentConfigPath,
        `
library = "/current/library.json"
log_level = "debug"
`
      );

      const config = loadTestConfig({ cwd: testDir, userConfigPath });
      expect(config.library).toBe("/current/library.json");
      expect(config.logLevel).toBe("debug");
    });

    it("should prioritize environment variable over user config", () => {
      // Create user config
      const userConfigPath = join(testDir, "user-config.toml");
      writeFileSync(
        userConfigPath,
        `
library = "/user/library.json"
log_level = "info"
`
      );

      // Create environment config
      const envConfigPath = join(testDir, "env-config.toml");
      writeFileSync(
        envConfigPath,
        `
library = "/env/library.json"
log_level = "silent"
`
      );
      process.env.REFERENCE_MANAGER_CONFIG = envConfigPath;

      const config = loadTestConfig({ cwd: testDir, userConfigPath });
      expect(config.library).toBe("/env/library.json");
      expect(config.logLevel).toBe("silent");
    });

    it("should merge configs with correct priority", () => {
      // User config: sets library and backup
      const userConfigPath = join(testDir, "user-config.toml");
      writeFileSync(
        userConfigPath,
        `
library = "/user/library.json"

[backup]
max_generations = 30
`
      );

      // Environment config: sets log_level
      const envConfigPath = join(testDir, "env-config.toml");
      writeFileSync(
        envConfigPath,
        `
log_level = "silent"

[backup]
max_age_days = 60
`
      );
      process.env.REFERENCE_MANAGER_CONFIG = envConfigPath;

      // Current directory config: sets cli.default_limit
      const currentConfigPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        currentConfigPath,
        `
[cli]
default_limit = 7
`
      );

      const config = loadTestConfig({ cwd: testDir, userConfigPath });

      // Current directory wins for cli
      expect(config.cli.defaultLimit).toBe(7);

      // Environment wins for log_level and backup.maxAgeDays
      expect(config.logLevel).toBe("silent");
      expect(config.backup.maxAgeDays).toBe(60);

      // User config for library (not overridden)
      expect(config.library).toBe("/user/library.json");

      // User config for backup.maxGenerations (not overridden)
      expect(config.backup.maxGenerations).toBe(30);
    });
  });

  describe("Settings of the removed HTTP server and file watcher", () => {
    const oldSettings = [
      [
        "valid values",
        "[server]\nauto_start = true\nauto_stop_minutes = 5\n[watch]\ndebounce_ms = 1\n",
      ],
      [
        "values that used to be refused",
        '[server]\nauto_start = "yes"\nauto_stop_minutes = -1\n[watch]\ndebounce_ms = -1\npoll_interval_ms = 0\nuse_polling = "on"\n',
      ],
      ["camelCase keys", '[server]\nautoStart = "yes"\n[watch]\nusePolling = 3\n'],
      ["unknown keys", "[server]\nother = -1\n[watch.nested]\nkey = true\n"],
      ["something that is not a table", 'server = 3\nwatch = "no"\n'],
    ];

    it.each(oldSettings)("ignores %s in a config file", (_label, settings) => {
      const configPath = join(testDir, "old.toml");
      writeFileSync(configPath, settings);

      expect(loadTestConfig({ configPath })).toEqual(defaultConfig);
    });

    it.each(oldSettings)("ignores %s in every place a config file is read", (_label, settings) => {
      const userConfigPath = join(testDir, "user.toml");
      const envConfigPath = join(testDir, "env.toml");
      writeFileSync(userConfigPath, settings);
      writeFileSync(envConfigPath, settings);
      writeFileSync(join(testDir, ".reference-manager.config.toml"), settings);
      process.env.REFERENCE_MANAGER_CONFIG = envConfigPath;

      expect(loadTestConfig({ userConfigPath })).toEqual(defaultConfig);
    });

    it("still reads the other settings of such a file", () => {
      const configPath = join(testDir, "old.toml");
      writeFileSync(
        configPath,
        '[server]\nauto_start = "yes"\n[watch]\ndebounce_ms = -1\n[cli]\ndefault_limit = 7\n'
      );

      const config = loadTestConfig({ configPath });
      expect(config.cli.defaultLimit).toBe(7);
      expect(config).not.toHaveProperty("server");
      expect(config).not.toHaveProperty("watch");
    });
  });

  describe("Settings of the removed MCP server", () => {
    it.each([
      ["a valid value", "[mcp]\ndefault_limit = 50\n"],
      ["a value that used to be refused", '[mcp]\ndefault_limit = "many"\n'],
      ["unknown keys", "[mcp]\nother = -1\n[mcp.nested]\nkey = true\n"],
      ["something that is not a table", "mcp = 3\n"],
    ])("ignores %s in a config file", (_label, mcpSettings) => {
      const configPath = join(testDir, "old.toml");
      writeFileSync(configPath, mcpSettings);

      expect(loadTestConfig({ configPath })).toEqual(defaultConfig);
    });

    it.each(["50", "many", "-1", ""])("ignores REFERENCE_MANAGER_MCP_DEFAULT_LIMIT=%j", (value) => {
      process.env.REFERENCE_MANAGER_MCP_DEFAULT_LIMIT = value;

      expect(loadTestConfig()).toEqual(defaultConfig);
    });

    it("still reads the other settings of such a file", () => {
      const configPath = join(testDir, "old.toml");
      writeFileSync(configPath, "[mcp]\ndefault_limit = 50\n[cli]\ndefault_limit = 7\n");

      const config = loadTestConfig({ configPath });
      expect(config.cli.defaultLimit).toBe(7);
      expect(config).not.toHaveProperty("mcp");
    });
  });

  describe("Error handling", () => {
    it("should throw error for invalid TOML syntax", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, "invalid toml syntax [[[");

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should throw error for invalid log level", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
log_level = "invalid"
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should throw error for invalid backup config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[backup]
max_generations = -1
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should ignore non-existent environment config file", () => {
      process.env.REFERENCE_MANAGER_CONFIG = "/non/existent/config.toml";

      const config = loadTestConfig({ cwd: testDir });
      expect(config).toEqual(defaultConfig);
    });
  });

  describe("CLI arguments override", () => {
    it("should override config with CLI arguments", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
library = "/config/library.json"
log_level = "info"
`
      );

      const config = loadTestConfig({
        cwd: testDir,
        overrides: {
          library: "/cli/library.json",
          logLevel: "debug",
        },
      });

      expect(config.library).toBe("/cli/library.json");
      expect(config.logLevel).toBe("debug");
    });

    it("should allow partial CLI overrides", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
library = "/config/library.json"
log_level = "info"
`
      );

      const config = loadTestConfig({
        cwd: testDir,
        overrides: {
          logLevel: "debug",
        },
      });

      expect(config.library).toBe("/config/library.json");
      expect(config.logLevel).toBe("debug");
    });
  });

  describe("Citation configuration", () => {
    it("should use default citation settings when not specified", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultStyle).toBe("apa");
      expect(config.citation.cslDirectory).toEqual([join(getPaths().data, "csl")]);
      expect(config.citation.defaultLocale).toBe("en-US");
      expect(config.citation.defaultFormat).toBe("text");
      expect(config.citation.defaultKeyFormat).toBe("pandoc");
    });

    it("should load citation.default_style from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_style = "vancouver"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultStyle).toBe("vancouver");
    });

    it("should load citation.csl_directory as string from config and convert to array", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
csl_directory = "/custom/csl"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.cslDirectory).toEqual(["/custom/csl"]);
    });

    it("should load citation.csl_directory as array from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
csl_directory = ["/custom/csl1", "/custom/csl2"]
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.cslDirectory).toEqual(["/custom/csl1", "/custom/csl2"]);
    });

    it("should load citation.default_locale from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_locale = "de-DE"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultLocale).toBe("de-DE");
    });

    it("should load citation.default_format from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_format = "html"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultFormat).toBe("html");
    });

    it("should support snake_case field names for citation config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_style = "chicago"
csl_directory = "/custom/csl"
default_locale = "fr-FR"
default_format = "rtf"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultStyle).toBe("chicago");
      expect(config.citation.cslDirectory).toEqual(["/custom/csl"]);
      expect(config.citation.defaultLocale).toBe("fr-FR");
      expect(config.citation.defaultFormat).toBe("rtf");
    });

    it("should throw error for invalid citation.default_format", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_format = "invalid"
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should load citation.default_key_format from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_key_format = "latex"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultKeyFormat).toBe("latex");
    });

    it("should merge partial citation config with defaults", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[citation]
default_style = "harvard"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.citation.defaultStyle).toBe("harvard");
      expect(config.citation.defaultLocale).toBe("en-US"); // Default
      expect(config.citation.defaultFormat).toBe("text"); // Default
      expect(config.citation.defaultKeyFormat).toBe("pandoc"); // Default
    });
  });

  describe("PubMed configuration", () => {
    it("should use default pubmed settings when not specified", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBeUndefined();
      expect(config.pubmed.apiKey).toBeUndefined();
    });

    it("should load pubmed.email from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[pubmed]
email = "user@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("user@example.com");
    });

    it("should load pubmed.api_key from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[pubmed]
api_key = "my-api-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.apiKey).toBe("my-api-key");
    });

    it("should load both pubmed email and api_key from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[pubmed]
email = "user@example.com"
api_key = "my-api-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("user@example.com");
      expect(config.pubmed.apiKey).toBe("my-api-key");
    });

    it("should load pubmed.email from PUBMED_EMAIL environment variable", () => {
      process.env.PUBMED_EMAIL = "env@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("env@example.com");
    });

    it("should load pubmed.apiKey from PUBMED_API_KEY environment variable", () => {
      process.env.PUBMED_API_KEY = "env-api-key";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.apiKey).toBe("env-api-key");
    });

    it("should prioritize environment variables over config file for pubmed", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[pubmed]
email = "config@example.com"
api_key = "config-api-key"
`
      );

      process.env.PUBMED_EMAIL = "env@example.com";
      process.env.PUBMED_API_KEY = "env-api-key";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("env@example.com");
      expect(config.pubmed.apiKey).toBe("env-api-key");
    });

    it("should use config file value when environment variable is not set", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[pubmed]
email = "config@example.com"
api_key = "config-api-key"
`
      );

      // Environment variables not set

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("config@example.com");
      expect(config.pubmed.apiKey).toBe("config-api-key");
    });

    it("should support camelCase field names for pubmed config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[pubmed]
email = "user@example.com"
apiKey = "my-api-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("user@example.com");
      expect(config.pubmed.apiKey).toBe("my-api-key");
    });
  });

  describe("top-level email fallback", () => {
    it("should load top-level email from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = "shared@example.com"\n`);

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBe("shared@example.com");
    });

    it("should load top-level email from REFERENCE_MANAGER_EMAIL environment variable", () => {
      process.env.REFERENCE_MANAGER_EMAIL = "env-shared@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBe("env-shared@example.com");
      expect(config.pubmed.email).toBe("env-shared@example.com");
      expect(config.fulltext.sources.unpaywallEmail).toBe("env-shared@example.com");
      expect(config.fulltext.sources.ncbiEmail).toBe("env-shared@example.com");
    });

    it("should prioritize REFERENCE_MANAGER_EMAIL over the config file", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = "shared@example.com"\n`);
      process.env.REFERENCE_MANAGER_EMAIL = "env-shared@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBe("env-shared@example.com");
    });

    // EMAIL is a general variable that other programs (git, mail tools) read: an address set for
    // them is not one the user chose to send to the services (#162).
    it("should ignore the general EMAIL environment variable", () => {
      process.env.EMAIL = "general@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBeUndefined();
      expect(config.pubmed.email).toBeUndefined();
      expect(config.fulltext.sources.unpaywallEmail).toBeUndefined();
      expect(config.fulltext.sources.ncbiEmail).toBeUndefined();
    });

    // A blank address is no address, whichever path reads it (#162)
    it("should treat a blank email in the config as unset", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `email = "   "\n\n[pubmed]\nemail = "  "\n\n[fulltext.sources]\nunpaywall_email = " "\nncbi_email = " "\n`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBeUndefined();
      expect(config.pubmed.email).toBeUndefined();
      expect(config.fulltext.sources.unpaywallEmail).toBeUndefined();
      expect(config.fulltext.sources.ncbiEmail).toBeUndefined();
    });

    it("should trim the addresses", () => {
      process.env.REFERENCE_MANAGER_EMAIL = "  env-shared@example.com ";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBe("env-shared@example.com");
      expect(config.pubmed.email).toBe("env-shared@example.com");
    });

    it("should use the service's own address when the shared one is blank", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = " "\n\n[pubmed]\nemail = "pubmed@example.com"\n`);

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("pubmed@example.com");
    });

    // Like the other variables, a set REFERENCE_MANAGER_EMAIL wins over the config even when empty:
    // it is how to send no address without editing the config
    it.each(["", "  "])(
      "should send no address when REFERENCE_MANAGER_EMAIL is %j, whatever the config says",
      (value) => {
        const configPath = join(testDir, ".reference-manager.config.toml");
        writeFileSync(configPath, `email = "shared@example.com"\n`);
        process.env.REFERENCE_MANAGER_EMAIL = value;

        const config = loadTestConfig({ cwd: testDir });
        expect(config.email).toBeUndefined();
        expect(config.pubmed.email).toBeUndefined();
        expect(config.fulltext.sources.unpaywallEmail).toBeUndefined();
        expect(config.fulltext.sources.ncbiEmail).toBeUndefined();
      }
    );

    it("should keep the config email when EMAIL is set", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = "shared@example.com"\n`);
      process.env.EMAIL = "general@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.email).toBe("shared@example.com");
    });

    it("should use top-level email as fallback for pubmed.email", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = "shared@example.com"\n`);

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("shared@example.com");
    });

    it("should use top-level email as fallback for fulltext sources", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = "shared@example.com"\n`);

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.unpaywallEmail).toBe("shared@example.com");
      expect(config.fulltext.sources.ncbiEmail).toBe("shared@example.com");
    });

    it("should prioritize service-specific email over top-level email", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
email = "shared@example.com"

[pubmed]
email = "pubmed@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("pubmed@example.com");
    });

    it("should prioritize PUBMED_EMAIL env over top-level email", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(configPath, `email = "shared@example.com"\n`);
      process.env.PUBMED_EMAIL = "pubmed-env@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.pubmed.email).toBe("pubmed-env@example.com");
    });
  });

  describe("configPath option (--config flag)", () => {
    it("should load config from configPath", () => {
      const configFilePath = join(testDir, "custom-config.toml");
      writeFileSync(
        configFilePath,
        `
library = "/custom/library.json"
log_level = "debug"
`
      );

      const config = loadTestConfig({ cwd: testDir, configPath: configFilePath });
      expect(config.library).toBe("/custom/library.json");
      expect(config.logLevel).toBe("debug");
    });

    it("should prioritize configPath over env config", () => {
      const envConfigPath = join(testDir, "env-config.toml");
      writeFileSync(envConfigPath, `library = "/env/library.json"\n`);
      process.env.REFERENCE_MANAGER_CONFIG = envConfigPath;

      const cliConfigPath = join(testDir, "cli-config.toml");
      writeFileSync(cliConfigPath, `library = "/cli/library.json"\n`);

      const config = loadTestConfig({ cwd: testDir, configPath: cliConfigPath });
      expect(config.library).toBe("/cli/library.json");
    });

    it("should prioritize configPath over user config", () => {
      const userConfigPath = join(testDir, "user-config.toml");
      writeFileSync(userConfigPath, `library = "/user/library.json"\n`);

      const cliConfigPath = join(testDir, "cli-config.toml");
      writeFileSync(cliConfigPath, `library = "/cli/library.json"\n`);

      const config = loadTestConfig({ cwd: testDir, userConfigPath, configPath: cliConfigPath });
      expect(config.library).toBe("/cli/library.json");
    });

    it("should prioritize configPath over current directory config", () => {
      const currentConfigPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(currentConfigPath, `library = "/current/library.json"\n`);

      const cliConfigPath = join(testDir, "cli-config.toml");
      writeFileSync(cliConfigPath, `library = "/cli/library.json"\n`);

      const config = loadTestConfig({ cwd: testDir, configPath: cliConfigPath });
      expect(config.library).toBe("/cli/library.json");
    });

    it("should throw error if configPath file does not exist", () => {
      expect(() =>
        loadTestConfig({ cwd: testDir, configPath: "/non/existent/config.toml" })
      ).toThrow("Config file not found: /non/existent/config.toml");
    });

    it("should merge configPath with defaults for unspecified fields", () => {
      const cliConfigPath = join(testDir, "cli-config.toml");
      writeFileSync(
        cliConfigPath,
        `
[citation]
default_style = "vancouver"
`
      );

      const config = loadTestConfig({ cwd: testDir, configPath: cliConfigPath });
      expect(config.citation.defaultStyle).toBe("vancouver");
      expect(config.library).toBe(defaultConfig.library); // default
      expect(config.logLevel).toBe("info"); // default
    });
  });

  describe("cli.tui configuration", () => {
    it("should use default interactive config when not specified", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.cli.tui.limit).toBe(20);
      expect(config.cli.tui.debounceMs).toBe(200);
    });

    it("should load interactive config from TOML with camelCase", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
limit = 30
debounceMs = 300
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.cli.tui.limit).toBe(30);
      expect(config.cli.tui.debounceMs).toBe(300);
    });

    it("should load interactive config from TOML with snake_case", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
limit = 25
debounce_ms = 250
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.cli.tui.limit).toBe(25);
      expect(config.cli.tui.debounceMs).toBe(250);
    });

    it("should merge partial interactive config with defaults", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
limit = 50
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.cli.tui.limit).toBe(50);
      expect(config.cli.tui.debounceMs).toBe(200); // default
    });

    it("should reject negative limit", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
limit = -1
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should reject negative debounce_ms", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
debounce_ms = -1
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should accept zero limit", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
limit = 0
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.cli.tui.limit).toBe(0);
    });

    it("should accept zero debounce_ms", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[cli.tui]
debounce_ms = 0
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.cli.tui.debounceMs).toBe(0);
    });
  });

  describe("Fulltext configuration", () => {
    it("should use default fulltext settings when not specified", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferSources).toEqual(["pmc", "arxiv", "unpaywall", "core"]);
      expect(config.fulltext.sources.unpaywallEmail).toBeUndefined();
      expect(config.fulltext.sources.coreApiKey).toBeUndefined();
      expect(config.fulltext.sources.ncbiEmail).toBeUndefined();
      expect(config.fulltext.sources.ncbiTool).toBeUndefined();
    });

    it("should load fulltext.prefer_sources from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
prefer_sources = ["unpaywall", "pmc"]
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferSources).toEqual(["unpaywall", "pmc"]);
    });

    it("should load fulltext.sources.unpaywall_email from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
unpaywall_email = "user@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.unpaywallEmail).toBe("user@example.com");
    });

    it("should load fulltext.sources.core_api_key from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
core_api_key = "my-core-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.coreApiKey).toBe("my-core-key");
    });

    it("should load both fulltext sources from config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
prefer_sources = ["pmc", "core"]

[fulltext.sources]
unpaywall_email = "user@example.com"
core_api_key = "my-core-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferSources).toEqual(["pmc", "core"]);
      expect(config.fulltext.sources.unpaywallEmail).toBe("user@example.com");
      expect(config.fulltext.sources.coreApiKey).toBe("my-core-key");
    });

    it("should load fulltext.sources.unpaywallEmail from UNPAYWALL_EMAIL environment variable", () => {
      process.env.UNPAYWALL_EMAIL = "env@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.unpaywallEmail).toBe("env@example.com");
    });

    it("should load fulltext.sources.coreApiKey from CORE_API_KEY environment variable", () => {
      process.env.CORE_API_KEY = "env-core-key";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.coreApiKey).toBe("env-core-key");
    });

    it("should prioritize environment variables over config file for fulltext", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
unpaywall_email = "config@example.com"
core_api_key = "config-core-key"
`
      );

      process.env.UNPAYWALL_EMAIL = "env@example.com";
      process.env.CORE_API_KEY = "env-core-key";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.unpaywallEmail).toBe("env@example.com");
      expect(config.fulltext.sources.coreApiKey).toBe("env-core-key");
    });

    it("should use config file value when environment variable is not set", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
unpaywall_email = "config@example.com"
core_api_key = "config-core-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.unpaywallEmail).toBe("config@example.com");
      expect(config.fulltext.sources.coreApiKey).toBe("config-core-key");
    });

    it("should support camelCase field names for fulltext config", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
preferSources = ["arxiv", "pmc"]

[fulltext.sources]
unpaywallEmail = "user@example.com"
coreApiKey = "my-core-key"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferSources).toEqual(["arxiv", "pmc"]);
      expect(config.fulltext.sources.unpaywallEmail).toBe("user@example.com");
      expect(config.fulltext.sources.coreApiKey).toBe("my-core-key");
    });

    it("should merge partial fulltext config with defaults", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
unpaywall_email = "user@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.unpaywallEmail).toBe("user@example.com");
      expect(config.fulltext.sources.coreApiKey).toBeUndefined();
      expect(config.fulltext.preferSources).toEqual(["pmc", "arxiv", "unpaywall", "core"]);
    });

    it("should reject invalid prefer_sources values", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
prefer_sources = ["invalid_source"]
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should default autoFetchOnAdd to false", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.autoFetchOnAdd).toBe(false);
    });

    it("should load fulltext.auto_fetch_on_add from config (snake_case)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
auto_fetch_on_add = true
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.autoFetchOnAdd).toBe(true);
    });

    it("should load fulltext.autoFetchOnAdd from config (camelCase)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
autoFetchOnAdd = true
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.autoFetchOnAdd).toBe(true);
    });

    it("should merge autoFetchOnAdd with other fulltext settings", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
auto_fetch_on_add = true
prefer_sources = ["unpaywall", "pmc"]

[fulltext.sources]
unpaywall_email = "user@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.autoFetchOnAdd).toBe(true);
      expect(config.fulltext.preferSources).toEqual(["unpaywall", "pmc"]);
      expect(config.fulltext.sources.unpaywallEmail).toBe("user@example.com");
    });

    it("should default preferredType to undefined", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferredType).toBeUndefined();
    });

    it("should load fulltext.preferred_type from config (snake_case)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
preferred_type = "markdown"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferredType).toBe("markdown");
    });

    it("should load fulltext.preferredType from config (camelCase)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
preferredType = "pdf"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferredType).toBe("pdf");
    });

    it("should reject invalid preferred_type values", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
preferred_type = "invalid"
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });

    it("should load preferred_type from REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE env var", () => {
      process.env.REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE = "markdown";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferredType).toBe("markdown");
    });

    it("should prioritize env var over config file for preferred_type", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
preferred_type = "pdf"
`
      );

      process.env.REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE = "markdown";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferredType).toBe("markdown");
    });

    it("should reject invalid REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE env var values", () => {
      process.env.REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE = "html";

      expect(() => loadTestConfig({ cwd: testDir })).toThrow(
        'Invalid value for REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE: "html". Must be "pdf" or "markdown".'
      );
    });

    it("should merge preferred_type with other fulltext settings", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext]
preferred_type = "markdown"
auto_fetch_on_add = true
prefer_sources = ["unpaywall", "pmc"]
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.preferredType).toBe("markdown");
      expect(config.fulltext.autoFetchOnAdd).toBe(true);
      expect(config.fulltext.preferSources).toEqual(["unpaywall", "pmc"]);
    });

    it("should load fulltext.sources.ncbi_email from config (snake_case)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
ncbi_email = "ncbi@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiEmail).toBe("ncbi@example.com");
    });

    it("should load fulltext.sources.ncbiEmail from config (camelCase)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
ncbiEmail = "ncbi@example.com"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiEmail).toBe("ncbi@example.com");
    });

    it("should load fulltext.sources.ncbi_tool from config (snake_case)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
ncbi_tool = "my-tool"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiTool).toBe("my-tool");
    });

    it("should load fulltext.sources.ncbiTool from config (camelCase)", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
ncbiTool = "my-tool"
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiTool).toBe("my-tool");
    });

    it("should load ncbiEmail from NCBI_EMAIL environment variable", () => {
      process.env.NCBI_EMAIL = "env-ncbi@example.com";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiEmail).toBe("env-ncbi@example.com");
    });

    it("should load ncbiTool from NCBI_TOOL environment variable", () => {
      process.env.NCBI_TOOL = "env-tool";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiTool).toBe("env-tool");
    });

    it("should prioritize environment variables over config file for NCBI settings", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[fulltext.sources]
ncbi_email = "config@example.com"
ncbi_tool = "config-tool"
`
      );

      process.env.NCBI_EMAIL = "env@example.com";
      process.env.NCBI_TOOL = "env-tool";

      const config = loadTestConfig({ cwd: testDir });
      expect(config.fulltext.sources.ncbiEmail).toBe("env@example.com");
      expect(config.fulltext.sources.ncbiTool).toBe("env-tool");
    });
  });

  describe("URL configuration", () => {
    it("should have default URL config values", () => {
      const config = loadTestConfig({ cwd: testDir });
      expect(config.url.archiveFormat).toBe("mhtml");
      expect(config.url.browserPath).toBe("");
      expect(config.url.timeout).toBe(30);
    });

    it("should load URL config from TOML with snake_case", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[url]
archive_format = "html"
browser_path = "/usr/bin/chromium"
timeout = 60
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.url.archiveFormat).toBe("html");
      expect(config.url.browserPath).toBe("/usr/bin/chromium");
      expect(config.url.timeout).toBe(60);
    });

    it("should load URL config from TOML with camelCase", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[url]
archiveFormat = "html"
browserPath = "/usr/bin/chromium"
timeout = 45
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.url.archiveFormat).toBe("html");
      expect(config.url.browserPath).toBe("/usr/bin/chromium");
      expect(config.url.timeout).toBe(45);
    });

    it("should merge partial URL config with defaults", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[url]
timeout = 120
`
      );

      const config = loadTestConfig({ cwd: testDir });
      expect(config.url.archiveFormat).toBe("mhtml"); // default
      expect(config.url.browserPath).toBe(""); // default
      expect(config.url.timeout).toBe(120);
    });

    it("should reject invalid archive_format", () => {
      const configPath = join(testDir, ".reference-manager.config.toml");
      writeFileSync(
        configPath,
        `
[url]
archive_format = "pdf"
`
      );

      expect(() => loadTestConfig({ cwd: testDir })).toThrow();
    });
  });
});

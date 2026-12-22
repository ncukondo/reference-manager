/**
 * Config CLI command - manage configuration settings
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Command } from "commander";
import { getDefaultUserConfigPath } from "../../config/defaults.js";
import { getEnvOverrideInfo } from "../../config/env-override.js";
import { getConfigSections } from "../../config/key-parser.js";
import { parseValueForKey } from "../../config/value-validator.js";
import { createConfigTemplate, getConfigEditTarget } from "../../features/config/edit.js";
import { type GetConfigResult, getConfigValue } from "../../features/config/get.js";
import { listConfigKeys } from "../../features/config/list-keys.js";
import { showConfigPaths } from "../../features/config/path.js";
import { setConfigValue } from "../../features/config/set.js";
import { showConfig } from "../../features/config/show.js";
import { unsetConfigValue } from "../../features/config/unset.js";
import { resolveWriteTarget } from "../../features/config/write-target.js";
import { openEditor } from "../../features/edit/edit-session.js";
import { resolveEditor } from "../../features/edit/editor-resolver.js";
import { ExitCode, loadConfigWithOverrides, setExitCode } from "../helpers.js";

/**
 * Whether the section of `--section` exists; if not, says so. An unknown one printed nothing
 * and succeeded (#160).
 */
function checkSection(section: string | undefined): boolean {
  if (section === undefined) return true;
  const sections = getConfigSections();
  if (sections.includes(section)) return true;
  process.stderr.write(`Error: Unknown section: '${section}'. Sections: ${sections.join(", ")}\n`);
  setExitCode(ExitCode.ERROR);
  return false;
}

/**
 * Why `config get` found no value. A key that is not set is no error, and says nothing:
 * `ref config get <key> || ...`. An unknown or removed key exited without a word (#160).
 */
function reportMissingValue(result: GetConfigResult): void {
  if (result.reason === "unknown_key") {
    process.stderr.write(`Error: ${result.error}\nRun 'ref config keys' to list the keys.\n`);
  } else if (result.reason === "removed_key") {
    process.stderr.write(`Error: ${result.error}\n`);
  }
}

/**
 * Register 'config' command with all subcommands
 */
export function registerConfigCommand(program: Command): void {
  const configCmd = program.command("config").description("Manage configuration settings");

  // config show
  configCmd
    .command("show")
    .description("Display effective configuration")
    .option("-o, --output <format>", "Output format: text|json")
    .option("--section <name>", "Show only a specific section")
    .option("--sources", "Include source information for each value")
    .action(async (options) => {
      try {
        if (!checkSection(options.section)) return;
        const globalOpts = program.opts();
        const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
        const output = showConfig(config, {
          json: options.output === "json",
          section: options.section,
          sources: options.sources,
        });
        process.stdout.write(`${output}\n`);
        setExitCode(ExitCode.SUCCESS);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });

  // config get <key>
  configCmd
    .command("get <key>")
    .description("Get a specific configuration value")
    .option("--config-only", "Return only the config file value (ignore env vars)")
    .action(async (key: string, options) => {
      try {
        const globalOpts = program.opts();
        const config = await loadConfigWithOverrides({ ...globalOpts, ...options });
        const envOverrideValue = options.configOnly
          ? null
          : (getEnvOverrideInfo(key)?.value ?? null);
        const getOptions: Parameters<typeof getConfigValue>[2] = {
          configOnly: options.configOnly,
        };
        if (envOverrideValue !== null) {
          getOptions.envOverride = envOverrideValue;
        }
        const result = getConfigValue(config, key, getOptions);

        if (result.found) {
          const { formatValue } = await import("../../features/config/get.js");
          process.stdout.write(`${formatValue(result.value)}\n`);
          setExitCode(ExitCode.SUCCESS);
        } else {
          reportMissingValue(result);
          setExitCode(ExitCode.ERROR);
        }
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });

  // config set <key> <value>
  configCmd
    .command("set <key> <value>")
    .description("Set a configuration value")
    .option("--local", "Write to current directory config (create if not exists)")
    .option("--user", "Write to user config (ignore local config even if exists)")
    .action(async (key: string, value: string, options) => {
      try {
        // Determine config path using consistent write target resolution
        const configPath = resolveWriteTarget({
          configPath: program.opts().config,
          local: options.local,
          user: options.user,
          cwd: process.cwd(),
          userConfigPath: getDefaultUserConfigPath(),
        });

        // Parse value to appropriate type
        const parsedValue = parseValueForKey(key, value);

        // Check for environment override
        const envOverrideInfo = getEnvOverrideInfo(key);

        const setOptions = envOverrideInfo ? { envOverrideInfo } : {};
        const result = await setConfigValue(configPath, key, parsedValue, setOptions);

        if (!result.success) {
          process.stderr.write(`Error: ${result.error}\n`);
          setExitCode(ExitCode.ERROR);
          return;
        }

        if (result.warning) {
          process.stderr.write(`${result.warning}\n`);
        }

        setExitCode(ExitCode.SUCCESS);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });

  // config unset <key>
  configCmd
    .command("unset <key>")
    .description("Remove a configuration value (revert to default)")
    .option("--local", "Remove from current directory config")
    .option("--user", "Remove from user config (ignore local config even if exists)")
    .action(async (key: string, options) => {
      try {
        // Determine config path using consistent write target resolution
        const configPath = resolveWriteTarget({
          configPath: program.opts().config,
          local: options.local,
          user: options.user,
          cwd: process.cwd(),
          userConfigPath: getDefaultUserConfigPath(),
        });

        const result = await unsetConfigValue(configPath, key);

        if (!result.success) {
          process.stderr.write(`Error: ${result.error}\n`);
          setExitCode(ExitCode.ERROR);
          return;
        }

        setExitCode(ExitCode.SUCCESS);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });

  // config keys
  configCmd
    .command("keys")
    .description("List all available configuration keys")
    .option("--section <name>", "List keys only in a specific section")
    .action(async (options) => {
      try {
        if (!checkSection(options.section)) return;
        const output = listConfigKeys({ section: options.section });
        if (output) {
          process.stdout.write(`${output}\n`);
        }
        setExitCode(ExitCode.SUCCESS);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });

  // config path
  configCmd
    .command("path")
    .description("Show configuration file paths")
    .option("--user", "Show only user config path")
    .option("--local", "Show only local config path")
    .action(async (options) => {
      try {
        const output = showConfigPaths({
          user: options.user,
          local: options.local,
          configPath: program.opts().config,
        });
        process.stdout.write(`${output}\n`);
        setExitCode(ExitCode.SUCCESS);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });

  // config edit
  configCmd
    .command("edit")
    .description("Open configuration file in editor")
    .option("--local", "Edit current directory config")
    .action(async (options) => {
      try {
        // Check if TTY
        if (!process.stdin.isTTY) {
          process.stderr.write("Error: config edit requires a terminal (TTY)\n");
          setExitCode(ExitCode.ERROR);
          return;
        }

        const target = getConfigEditTarget({
          configPath: program.opts().config,
          local: options.local,
        });

        // Create file with template if not exists
        if (!target.exists) {
          const template = createConfigTemplate();
          mkdirSync(dirname(target.path), { recursive: true });
          writeFileSync(target.path, template, "utf-8");
        }

        // Open editor
        const editor = resolveEditor();
        const exitCode = openEditor(editor, target.path);
        setExitCode(exitCode);
      } catch (error) {
        process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
        setExitCode(ExitCode.ERROR);
      }
    });
}

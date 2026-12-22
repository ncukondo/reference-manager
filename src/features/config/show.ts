/**
 * Config show subcommand - displays effective configuration
 */

import { getAllConfigKeys, parseConfigKey, toInternalPath } from "../../config/key-parser.js";
import type { Config } from "../../config/schema.js";

/**
 * Options for showConfig
 */
export interface ShowConfigOptions {
  /** Output in JSON format instead of TOML */
  json?: boolean;
  /** Show only a specific section */
  section?: string;
  /** Include source information for each value */
  sources?: boolean;
}

/**
 * Convert Config object to snake_case keys for TOML/JSON output: every key that `config keys`
 * lists, also those not set, and the custom converters. A list of its own left some out (#160).
 */
function toSnakeCaseConfig(config: Config): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of getAllConfigKeys()) {
    setPath(result, parseConfigKey(key), getPath(config, toInternalPath(key)));
  }
  const converters = config.fulltext?.converters ?? {};
  for (const [name, converter] of Object.entries(converters)) {
    for (const [field, value] of Object.entries(converter)) {
      setPath(result, ["fulltext", "converters", name, camelToSnake(field)], value);
    }
  }
  return result;
}

function getPath(obj: unknown, path: string[]): unknown {
  let current = obj;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function setPath(obj: Record<string, unknown>, path: string[], value: unknown): void {
  let current = obj;
  for (const segment of path.slice(0, -1)) {
    current[segment] ??= {};
    current = current[segment] as Record<string, unknown>;
  }
  current[path.at(-1) as string] = value;
}

function camelToSnake(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * Filter config to a specific section
 */
function filterSection(config: Record<string, unknown>, section: string): Record<string, unknown> {
  const sectionValue = config[section];
  if (sectionValue === undefined) {
    return {};
  }
  return { [section]: sectionValue };
}

/**
 * Serialize config to TOML format
 */
function serializeToTOML(config: Record<string, unknown>, withSources: boolean): string {
  const lines: string[] = [];

  if (withSources) {
    lines.push("# Effective configuration");
    lines.push("# Source priority: CLI > current dir > env > user > default");
    lines.push("");
  }

  // Handle top-level scalar values first
  for (const [key, value] of Object.entries(config)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      lines.push(formatTOMLValue(key, value));
    }
  }

  // Add blank line before sections if we had top-level values
  const hasTopLevel = Object.values(config).some(
    (v) => typeof v !== "object" || v === null || Array.isArray(v)
  );
  if (hasTopLevel) {
    lines.push("");
  }

  // Handle sections
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      serializeSection(lines, key, value as Record<string, unknown>);
    }
  }

  return lines.join("\n");
}

/**
 * Serialize a TOML section
 */
function serializeSection(lines: string[], prefix: string, obj: Record<string, unknown>): void {
  const scalarEntries: [string, unknown][] = [];
  const objectEntries: [string, Record<string, unknown>][] = [];

  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      objectEntries.push([key, value as Record<string, unknown>]);
    } else {
      scalarEntries.push([key, value]);
    }
  }

  // Only output section header if there are scalar values
  if (scalarEntries.length > 0) {
    lines.push(`[${prefix}]`);
    for (const [key, value] of scalarEntries) {
      lines.push(formatTOMLValue(key, value));
    }
    lines.push("");
  }

  // Handle nested sections
  for (const [key, value] of objectEntries) {
    serializeSection(lines, `${prefix}.${key}`, value);
  }
}

/**
 * Format a TOML key-value pair
 */
function formatTOMLValue(key: string, value: unknown): string {
  if (typeof value === "string") {
    return `${key} = "${value}"`;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return `${key} = ${value}`;
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => (typeof v === "string" ? `"${v}"` : String(v)));
    return `${key} = [ ${items.join(", ")} ]`;
  }
  if (value === undefined || value === null) {
    return `# ${key} = (not set)`;
  }
  return `${key} = ${JSON.stringify(value)}`;
}

/**
 * Show configuration in the specified format
 */
export function showConfig(config: Config, options: ShowConfigOptions): string {
  let snakeCaseConfig = toSnakeCaseConfig(config);

  if (options.section) {
    snakeCaseConfig = filterSection(snakeCaseConfig, options.section);
  }

  if (options.json) {
    return JSON.stringify(snakeCaseConfig, null, 2);
  }

  return serializeToTOML(snakeCaseConfig, options.sources ?? false);
}

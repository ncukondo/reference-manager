/**
 * Config key parser - handles dot-notation config keys and validates against schema
 */

/**
 * Type of a configuration value
 */
export type ConfigValueType = "string" | "integer" | "boolean" | "enum" | "string[]";

/**
 * Information about a configuration key
 */
export interface ConfigKeyInfo {
  /** The full key path in snake_case */
  key: string;
  /** The value type */
  type: ConfigValueType;
  /** Description of the key */
  description: string;
  /** For enum types, the allowed values */
  enumValues?: string[];
  /** Whether the value is optional (can be unset) */
  optional?: boolean;
  /** A secret, such as an API key: `config show` hides it, `config get` gives it when asked by name */
  secret?: boolean;
}

/**
 * Registry of all valid configuration keys
 */
const CONFIG_KEY_REGISTRY: ConfigKeyInfo[] = [
  // Top-level keys
  { key: "library", type: "string", description: "Path to library file" },
  {
    key: "log_level",
    type: "enum",
    description: "Log level",
    enumValues: ["silent", "info", "debug"],
  },
  {
    key: "email",
    type: "string",
    description: "Your contact address for Crossref and Open Library; fallback for other services",
    optional: true,
  },

  // backup section
  { key: "backup.max_generations", type: "integer", description: "Maximum backup generations" },
  { key: "backup.max_age_days", type: "integer", description: "Maximum backup age in days" },
  { key: "backup.directory", type: "string", description: "Backup directory path" },

  // citation section
  { key: "citation.default_style", type: "string", description: "Default citation style" },
  { key: "citation.csl_directory", type: "string[]", description: "CSL style file directories" },
  { key: "citation.default_locale", type: "string", description: "Default locale for citations" },
  {
    key: "citation.default_format",
    type: "enum",
    description: "Default format",
    enumValues: ["text", "html", "rtf"],
  },
  {
    key: "citation.default_key_format",
    type: "enum",
    description: "Default citation key format",
    enumValues: ["pandoc", "latex"],
  },

  // pubmed section
  { key: "pubmed.email", type: "string", description: "Email for PubMed API", optional: true },
  {
    key: "pubmed.api_key",
    type: "string",
    description: "API key for PubMed",
    optional: true,
    secret: true,
  },

  // fulltext section
  {
    key: "fulltext.prefer_sources",
    type: "string[]",
    description: "Fulltext source priority order",
  },
  {
    key: "fulltext.preferred_type",
    type: "enum",
    description: "Preferred fulltext type for open/get",
    enumValues: ["pdf", "markdown"],
    optional: true,
  },
  {
    key: "fulltext.auto_fetch_on_add",
    type: "boolean",
    description: "Auto-fetch fulltext when adding references",
  },
  {
    key: "fulltext.pdf_converter",
    type: "string",
    description: "PDF converter: auto, marker, docling, mineru, pymupdf, or custom name",
  },
  {
    key: "fulltext.pdf_converter_priority",
    type: "string[]",
    description: "PDF converter auto-detection priority order",
  },
  {
    key: "fulltext.pdf_converter_timeout",
    type: "integer",
    description: "PDF converter timeout in seconds",
  },
  {
    key: "fulltext.sources.unpaywall_email",
    type: "string",
    description: "Email for Unpaywall API",
    optional: true,
  },
  {
    key: "fulltext.sources.core_api_key",
    type: "string",
    description: "API key for CORE",
    optional: true,
    secret: true,
  },
  {
    key: "fulltext.sources.ncbi_email",
    type: "string",
    description: "Email for NCBI E-utilities",
    optional: true,
  },
  {
    key: "fulltext.sources.ncbi_tool",
    type: "string",
    description: "Tool name for NCBI E-utilities",
    optional: true,
  },

  // attachments section
  { key: "attachments.directory", type: "string", description: "Attachments storage directory" },

  // url section
  {
    key: "url.archive_format",
    type: "enum",
    description: "Default archive format for URL import",
    enumValues: ["mhtml", "html"],
  },
  { key: "url.browser_path", type: "string", description: "Browser executable path" },
  { key: "url.timeout", type: "integer", description: "Navigation timeout (seconds)" },

  // cli section
  {
    key: "cli.default_limit",
    type: "integer",
    description: "Default result limit (0 = unlimited)",
  },
  {
    key: "cli.default_sort",
    type: "enum",
    description: "Default sort field",
    enumValues: ["created", "updated", "published", "author", "title"],
  },
  {
    key: "cli.default_order",
    type: "enum",
    description: "Default sort order",
    enumValues: ["asc", "desc"],
  },

  // cli.tui section
  {
    key: "cli.tui.limit",
    type: "integer",
    description: "Result limit in TUI mode",
  },
  {
    key: "cli.tui.debounce_ms",
    type: "integer",
    description: "Search debounce delay (ms)",
  },
  {
    key: "cli.tui.clipboard_auto_copy",
    type: "boolean",
    description: "Auto-copy TUI output to clipboard",
  },

  // cli.edit section
  {
    key: "cli.edit.default_format",
    type: "enum",
    description: "Default edit format",
    enumValues: ["yaml", "json"],
  },
];

/**
 * Sections of removed features (ADR-018). They may still be in a config file, where they are
 * ignored like any unknown section.
 */
const REMOVED_SECTIONS = new Set(["mcp", "server", "watch"]);

/**
 * Dynamic key patterns for record-type config entries (e.g. custom converters).
 * The `*` segment matches any converter name.
 */
const DYNAMIC_KEY_PATTERNS: ConfigKeyInfo[] = [
  {
    key: "fulltext.converters.*.command",
    type: "string",
    description: "Shell command template for the converter",
  },
  {
    key: "fulltext.converters.*.output_mode",
    type: "enum",
    description: "Output mode",
    enumValues: ["file", "stdout"],
    optional: true,
  },
  {
    key: "fulltext.converters.*.check_command",
    type: "string",
    description: "Command to check converter availability",
    optional: true,
  },
  {
    key: "fulltext.converters.*.timeout",
    type: "integer",
    description: "Converter timeout in seconds",
    optional: true,
  },
  {
    key: "fulltext.converters.*.progress",
    type: "enum",
    description: "Progress display mode",
    enumValues: ["inherit", "quiet"],
    optional: true,
  },
  {
    key: "fulltext.converters.*.command_windows",
    type: "string",
    description: "Windows-specific command template",
    optional: true,
  },
  {
    key: "fulltext.converters.*.check_command_windows",
    type: "string",
    description: "Windows-specific availability check command",
    optional: true,
  },
];

const DYNAMIC_PATTERN_MAP = new Map<string, ConfigKeyInfo>(
  DYNAMIC_KEY_PATTERNS.map((info) => [info.key, info])
);

// Create lookup map for fast access
const KEY_MAP = new Map<string, ConfigKeyInfo>(CONFIG_KEY_REGISTRY.map((info) => [info.key, info]));

// Cache for all keys
let allKeysCache: string[] | null = null;

/**
 * Parse a dot-notation config key into path segments.
 */
export function parseConfigKey(key: string): string[] {
  return key.split(".");
}

/**
 * Convert a concrete key to its dynamic pattern form.
 * e.g. "fulltext.converters.my-tool.command" -> "fulltext.converters.*.command"
 */
function toDynamicPattern(key: string): string | null {
  const segments = key.split(".");
  if (segments.length >= 4 && segments[0] === "fulltext" && segments[1] === "converters") {
    return `${segments[0]}.${segments[1]}.*.${segments.slice(3).join(".")}`;
  }
  return null;
}

/**
 * Check if a key is a valid configuration key.
 * Only leaf keys (not sections) are valid.
 * Supports both static keys and dynamic patterns (e.g. fulltext.converters.*.command).
 */
export function isValidConfigKey(key: string): boolean {
  if (!key) {
    return false;
  }
  if (KEY_MAP.has(key)) {
    return true;
  }
  const pattern = toDynamicPattern(key);
  return pattern !== null && DYNAMIC_PATTERN_MAP.has(pattern);
}

/**
 * Check if a key belonged to a feature that was removed. The section itself counts too, so that
 * `config unset` can delete all of it.
 */
export function isRemovedConfigKey(key: string): boolean {
  const [section, ...rest] = parseConfigKey(key);
  return section !== undefined && REMOVED_SECTIONS.has(section) && !rest.includes("");
}

/**
 * Get information about a configuration key.
 * Returns null if the key is not valid.
 * Supports both static keys and dynamic patterns (e.g. fulltext.converters.*.command).
 */
export function getConfigKeyInfo(key: string): ConfigKeyInfo | null {
  const info = KEY_MAP.get(key);
  if (info) {
    return info;
  }
  const pattern = toDynamicPattern(key);
  if (pattern) {
    return DYNAMIC_PATTERN_MAP.get(pattern) ?? null;
  }
  return null;
}

/**
 * Get all valid configuration keys, optionally filtered by section.
 */
export function getAllConfigKeys(section?: string): string[] {
  if (!allKeysCache) {
    allKeysCache = CONFIG_KEY_REGISTRY.map((info) => info.key).sort();
  }

  if (!section) {
    return allKeysCache;
  }

  const prefix = `${section}.`;
  return allKeysCache.filter((key) => key.startsWith(prefix));
}

/**
 * The static keys in the order of the registry: by section, the main ones first. `config show` uses
 * it; `getAllConfigKeys()` sorts them.
 */
export function getConfigKeysInOrder(): string[] {
  return CONFIG_KEY_REGISTRY.map((info) => info.key);
}

/** Whether the value of the key is a secret, such as an API key. */
export function isSecretConfigKey(key: string): boolean {
  return getConfigKeyInfo(key)?.secret === true;
}

/**
 * The sections of the settings, such as "citation": those that `config show --section` and
 * `config keys --section` accept.
 */
export function getConfigSections(): string[] {
  const sections = getAllConfigKeys()
    .filter((key) => key.includes("."))
    .map((key) => parseConfigKey(key)[0] as string);
  return [...new Set(sections)].sort();
}

/**
 * Convert a snake_case key to the internal camelCase path for accessing config values.
 * e.g., "cli.tui.debounce_ms" -> ["cli", "tui", "debounceMs"]
 */
export function toInternalPath(key: string): string[] {
  const segments = parseConfigKey(key);
  return segments.map((segment, index) => {
    // First segment (section name) stays as-is
    if (index === 0) {
      // Special case: log_level -> logLevel at top level
      if (segment === "log_level") {
        return "logLevel";
      }
      return segment;
    }
    // Convert snake_case to camelCase
    return snakeToCamel(segment);
  });
}

/**
 * Convert snake_case to camelCase
 */
function snakeToCamel(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

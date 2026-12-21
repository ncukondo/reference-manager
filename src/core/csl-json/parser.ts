import { readFile } from "node:fs/promises";
import { computeHash } from "../../utils/hash";
import { ensureCustomMetadata } from "../identifier/uuid";
import type { CslLibrary } from "./types";
import { type ValidateCslJsonOptions, validateCslJson } from "./validator";

/**
 * Convert keyword field from semicolon-separated string to array
 * @param keyword - Semicolon-separated string or undefined
 * @returns Array of keywords or undefined
 */
export function parseKeyword(keyword: unknown): string[] | undefined {
  if (typeof keyword !== "string") {
    return undefined;
  }

  if (keyword.trim() === "") {
    return undefined;
  }

  const keywords = keyword
    .split(";")
    .map((k) => k.trim())
    .filter((k) => k !== "");

  return keywords.length > 0 ? keywords : undefined;
}

/**
 * Parse a CSL-JSON file and ensure all entries have valid UUIDs and timestamps
 * @param filePath - Path to the CSL-JSON file
 * @returns Array of CSL-JSON items with guaranteed UUIDs and timestamps
 * @throws Error if file cannot be read or JSON is invalid
 */
export async function parseCslJson(filePath: string): Promise<CslLibrary> {
  return parseLibraryFile(await readFile(filePath), filePath).items;
}

/** The content of a library file. */
export interface ParsedLibrary {
  items: CslLibrary;
  /** Hash of exactly the bytes that were parsed */
  hash: string;
  /** Uuids that are not in the file but were made up now, each with the id of its reference */
  generatedUuids: Map<string, string>;
}

/** Like parseCslJson(), for content that was already read. */
export function parseLibraryFile(content: Buffer, filePath: string): ParsedLibrary {
  const generatedUuids = new Map<string, string>();
  const items = parseCslJsonContent(content.toString("utf-8"), filePath, generatedUuids);
  return { items, hash: computeHash(content), generatedUuids };
}

/** Whether the content of a library file could be loaded. */
export function isReadableCslJson(content: string): boolean {
  try {
    parseCslJsonContent(content, "");
    return true;
  } catch {
    return false;
  }
}

function parseCslJsonContent(
  content: string,
  filePath: string,
  generatedUuids = new Map<string, string>()
): CslLibrary {
  // Parse JSON
  let rawData: unknown;
  try {
    rawData = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `Failed to parse JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  rawData = withKeywordArrays(rawData);

  // Validate strictly. An invalid item is reported, never skipped or repaired: the next save
  // rewrites the whole file, so anything dropped here would be lost for good.
  const library = validateCslJson(rawData, {
    heading: `Invalid CSL-JSON structure in ${filePath}`,
    footer: "Correct the file in a text editor, then run the command again.",
  });

  // Ensure all entries have valid UUIDs and timestamps
  const processedLibrary: CslLibrary = library.map((item) => {
    const updatedCustom = ensureCustomMetadata(item.custom);
    const { uuid } = updatedCustom;
    if (uuid && uuid !== item.custom?.uuid) generatedUuids.set(uuid, item.id);

    return {
      ...item,
      custom: updatedCustom,
    };
  });

  return processedLibrary;
}

/** Convert keyword fields from string to array before validation */
function withKeywordArrays(rawData: unknown): unknown {
  if (!Array.isArray(rawData)) return rawData;
  return rawData.map((item: unknown) => {
    if (item && typeof item === "object" && "keyword" in item) {
      const itemWithKeyword = item as Record<string, unknown>;
      return {
        ...itemWithKeyword,
        keyword: parseKeyword(itemWithKeyword.keyword),
      };
    }
    return item;
  });
}

/**
 * Check content about to be written to a library file the way reading the file checks it.
 * Checking the items in memory is not enough: a value such as a Date passes there, but is
 * written as a text that reading rejects (#142).
 * @throws CslValidationError if the content could not be read back
 */
export function assertReadableCslJson(content: string, options: ValidateCslJsonOptions): void {
  validateCslJson(withKeywordArrays(JSON.parse(content)), options);
}

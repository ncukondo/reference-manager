import { isBuiltinStyle, resolveStyle } from "../../config/csl-styles.js";
import { AmbiguousReferenceError } from "../../core/ambiguous-reference-error.js";
import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryAccess } from "../../core/library-interface.js";
import {
  formatBibliography,
  formatBibliographyCSL,
  formatInText,
  formatInTextCSL,
} from "../format/index.js";

/**
 * Options for citeReferences operation
 */
export interface CiteOperationOptions {
  /** Reference IDs or UUIDs to cite */
  identifiers: string[];
  /** Identifier type: 'id' (default), 'uuid', 'doi', 'pmid', or 'isbn' */
  idType?: IdentifierType;
  /** CSL style name or path to CSL file */
  style?: string;
  /** Path to custom CSL file */
  cslFile?: string;
  /** Default style from config (used when style is not specified) */
  defaultStyle?: string;
  /** Directory or directories to search for custom CSL files */
  cslDirectory?: string | string[];
  /** Locale for citation formatting (default: "en-US") */
  locale?: string;
  /** Output format (default: "text") */
  format?: "text" | "html" | "rtf";
  /** If true, generate in-text citation instead of bibliography */
  inText?: boolean;
}

/**
 * Result for a single citation
 */
export type CiteItemResult =
  | { success: true; identifier: string; citation: string }
  | { success: false; identifier: string; error: string };

/**
 * Result of citeReferences operation
 */
export interface CiteResult {
  /** Results for each identifier */
  results: CiteItemResult[];
}

interface FormatOptions {
  style?: string | undefined;
  styleXml?: string | undefined;
  locale?: string | undefined;
  format?: "text" | "html" | "rtf" | undefined;
}

/**
 * Check if fallback formatter should be used.
 */
function shouldUseFallback(style: string | undefined, hasCustomXml: boolean): boolean {
  if (hasCustomXml) {
    return false;
  }
  if (style && !isBuiltinStyle(style)) {
    return true;
  }
  return false;
}

/**
 * Format a single item as citation.
 */
function formatCitation(item: CslItem, inText: boolean, options: FormatOptions): string {
  const useFallback = shouldUseFallback(options.style, !!options.styleXml);
  const style = options.style ?? "apa";
  const locale = options.locale ?? "en-US";
  const format = options.format ?? "text";
  const styleXml = options.styleXml;

  if (useFallback) {
    return inText ? formatInText([item]) : formatBibliography([item]);
  }

  const formatOptions = { style, locale, format, ...(styleXml && { styleXml }) };
  return inText
    ? formatInTextCSL([item], formatOptions)
    : formatBibliographyCSL([item], formatOptions);
}

/**
 * Generate citation for a single identifier.
 */
async function generateCitationForIdentifier(
  library: LibraryAccess,
  identifier: string,
  idType: IdentifierType,
  inText: boolean,
  options: FormatOptions
): Promise<CiteItemResult> {
  let item: CslItem | undefined;
  try {
    item = await library.find(identifier, { idType });
  } catch (error) {
    // Only this one cannot be cited
    if (!(error instanceof AmbiguousReferenceError)) throw error;
    return { success: false, identifier, error: error.message };
  }

  if (!item) {
    const lookupType = idType === "uuid" ? "UUID" : idType.toUpperCase();
    return {
      success: false,
      identifier,
      error: `Reference with ${lookupType} '${identifier}' not found`,
    };
  }

  const citation = formatCitation(item, inText, options);

  return {
    success: true,
    identifier,
    citation,
  };
}

/**
 * Generate citations for references.
 *
 * @param library - The library to cite from
 * @param options - Citation options including identifiers and style settings
 * @returns Results array with citation or error for each identifier
 */
export async function citeReferences(
  library: LibraryAccess,
  options: CiteOperationOptions
): Promise<CiteResult> {
  const {
    identifiers,
    idType = "id",
    inText = false,
    style,
    cslFile,
    defaultStyle,
    cslDirectory,
    locale,
    format,
  } = options;
  const results: CiteItemResult[] = [];

  // Resolve style using the full resolution chain:
  // 1. cslFile (exact path)
  // 2. style (if built-in)
  // 3. Search in cslDirectory
  // 4. defaultStyle (if built-in or found in cslDirectory)
  // 5. Fallback to 'apa'
  const resolution = resolveStyle({
    ...(cslFile !== undefined && { cslFile }),
    ...(style !== undefined && { style }),
    ...(defaultStyle !== undefined && { defaultStyle }),
    ...(cslDirectory !== undefined && { cslDirectory }),
  });

  for (const identifier of identifiers) {
    const result = await generateCitationForIdentifier(library, identifier, idType, inText, {
      style: resolution.styleName,
      styleXml: resolution.styleXml,
      locale,
      format,
    });
    results.push(result);
  }

  return { results };
}

/**
 * The header line of `list` and `search` that tells which part of the results is shown
 * (spec/features/pagination.md).
 */
import type { ItemFormat } from "../features/format/index.js";

interface Page {
  total: number;
  offset: number;
}

/**
 * The header for a page of results, or undefined when all of them are shown.
 *
 * @param page - Total and offset of the result
 * @param shown - How many results are shown
 */
export function formatPaginationHeader(page: Page, shown: number): string | undefined {
  if (shown === 0 || shown >= page.total) return undefined;
  return `# Showing ${page.offset + 1}-${page.offset + shown} of ${page.total} references`;
}

/**
 * Where the header goes. Pretty output is read by people, and shows it as its first line. The
 * other formats are read by programs: ids, keys and BibTeX get it on stderr, so that a pipe gets
 * only data (#177), and JSON has the numbers in its own fields.
 */
export function paginationHeaderStream(format: ItemFormat): "stdout" | "stderr" | "none" {
  if (format === "pretty") return "stdout";
  if (format === "json") return "none";
  return "stderr";
}

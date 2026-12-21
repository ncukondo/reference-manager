import { AsyncLocalStorage } from "node:async_hooks";

/** HTTP response header that carries warnings, so that response bodies stay unchanged. */
export const WARNINGS_HEADER = "X-Reference-Manager-Warnings";

/** Warnings of the operation (HTTP request, MCP tool call) that is currently running. */
const collector = new AsyncLocalStorage<Set<string>>();

/**
 * Tell the user about a problem that does not stop the operation.
 *
 * Written to stderr, and handed to the operation that caused it if one is being collected: the
 * stderr of a background server or an MCP server is not where the user looks.
 *
 * @param options.log - false to skip stderr, for a problem already logged there
 */
export function reportWarning(message: string, options: { log?: boolean } = {}): void {
  collector.getStore()?.add(message);
  if (options.log !== false) {
    process.stderr.write(`Warning: ${message}\n`);
  }
}

/**
 * Run an operation and return the warnings reported during it, each once.
 * Overlapping operations do not see each other's warnings.
 */
export async function collectWarnings<T>(
  operation: () => Promise<T>
): Promise<{ result: T; warnings: string[] }> {
  const warnings = new Set<string>();
  const result = await collector.run(warnings, operation);
  return { result, warnings: [...warnings] };
}

/** Header values are limited to Latin-1, so encode. */
export function formatWarningsHeader(warnings: string[]): string {
  return encodeURIComponent(JSON.stringify(warnings));
}

export function readWarningsHeader(headers: Headers | undefined): string[] {
  const value = headers?.get(WARNINGS_HEADER);
  if (!value) return [];
  try {
    const warnings: unknown = JSON.parse(decodeURIComponent(value));
    return Array.isArray(warnings) ? warnings.filter((w) => typeof w === "string") : [];
  } catch {
    return [];
  }
}

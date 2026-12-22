/**
 * What the requests to external services share: their time limit and the wording of their failures.
 *
 * Kept apart from the fetcher, which loads citation-js: `ref check` sends requests without it.
 */

/** Timeout for API requests (10 seconds) */
export const REQUEST_TIMEOUT_MS = 10000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

/** A failed request, naming the service and what was asked */
export function requestError(service: string, subject: string, error: unknown): string {
  return isTimeout(error)
    ? `${service} did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds for ${subject}`
    : `${service} request failed for ${subject}: ${errorMessage(error)}`;
}

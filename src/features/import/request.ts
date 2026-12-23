/**
 * What the requests to external services share: their time limit and the wording of their failures.
 *
 * Kept apart from the fetcher, which loads citation-js: `ref check` sends requests without it.
 */

import { type RateLimiterConfig, getRateLimiter } from "./rate-limiter.js";
import type { RequestRun, RequestService } from "./request-run.js";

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

/**
 * Send a request to a service in its turn, with the time limit, which covers reading the answer.
 * @param run - The run that it belongs to, which repeats it if it is refused; without one it is sent once
 */
export async function sendRequest(
  service: RequestService,
  url: string,
  init: Omit<RequestInit, "signal"> = {},
  { limits = {}, run }: { limits?: RateLimiterConfig; run?: RequestRun | undefined } = {}
): Promise<Response> {
  const limiter = getRateLimiter(service, limits);
  const send = (stop?: AbortSignal) => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    return fetch(url, { ...init, signal: stop ? AbortSignal.any([stop, timeout]) : timeout });
  };
  if (run) return run.send(service, limiter, send);
  await limiter.acquire();
  return send();
}

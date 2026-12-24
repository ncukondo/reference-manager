/**
 * Rate limiter module for API calls
 *
 * Uses factory + lazy initialization singleton pattern:
 * - RateLimiter class: Delay-based rate limiting with configurable requests/second
 * - getRateLimiter(api, config): Returns singleton per API type
 * - resetRateLimiters(): Clears singletons for test isolation
 */

/**
 * API types supported by the rate limiter
 */
export type ApiType = "pubmed" | "crossref" | "doiorg" | "jalc" | "isbn" | "arxiv";

/**
 * Configuration for rate limiter
 */
export interface RateLimiterConfig {
  pubmedApiKey?: string;
  /** Whether the Crossref requests carry a contact address (polite pool) */
  crossrefContact?: boolean;
}

/**
 * Rate limiter interface
 */
export interface RateLimiter {
  readonly requestsPerSecond: number;
  readonly intervalMs: number;
  readonly lastRequestTime: number;
  /** Until when no request may be sent, as `Date.now()`; in the past if there is no pause */
  readonly pausedUntil: number;
  /**
   * Wait for the turn to send a request.
   * @throws the reason of `signal`, as soon as it is aborted; the others keep their turns
   */
  acquire(signal?: AbortSignal): Promise<void>;
  /** Hold back all requests until then, also those that wait already. It never shortens a pause. */
  pauseUntil(time: number): void;
}

/**
 * How much of the published limits of PubMed and Crossref is used. At the very limit, some requests
 * are refused, as they do not arrive at the intervals at which they are sent (#210).
 */
const SHARE_OF_LIMIT = 0.9;

/**
 * Rate limit settings per API type: for PubMed and Crossref the published limits
 */
const RATE_LIMITS = {
  pubmed: {
    withoutApiKey: 3, // 3 req/sec
    withApiKey: 10, // 10 req/sec
  },
  // DOI lookups. ref add sends them one at a time, within both pools' concurrency limits (1 and 3);
  // ref check runs several checks at once and can exceed them (see spec/features/add.md).
  // See: https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/
  crossref: {
    publicPool: 5, // 5 req/sec without a contact address
    politePool: 10, // 10 req/sec with one (mailto)
  },
  // doi.org's registration agency lookup (/doiRA), asked only when a DOI lookup failed, and the records
  // of other agencies than Crossref and JaLC, asked by ref check. doi.org publishes no limit: the same
  // as Crossref's public pool.
  doiorg: 5,
  // JaLC REST API, asked for DOIs registered with JaLC, by ref check and as the fallback of ref add.
  // It publishes no limit: 1 req/sec.
  jalc: 1,
  isbn: 10, // 10 req/sec (conservative for Google Books API daily limit)
  arxiv: 1, // 1 req/sec (arXiv API is strict about rate limiting)
} as const;

/**
 * Internal rate limiter implementation
 */
class RateLimiterImpl implements RateLimiter {
  readonly requestsPerSecond: number;
  readonly intervalMs: number;
  private _lastRequestTime = 0;
  private _pausedUntil = 0;
  private _pending: Promise<void> = Promise.resolve();

  constructor(
    requestsPerSecond: number,
    private readonly onPaused: (until: number) => void
  ) {
    this.requestsPerSecond = requestsPerSecond;
    this.intervalMs = 1000 / requestsPerSecond;
  }

  get lastRequestTime(): number {
    return this._lastRequestTime;
  }

  get pausedUntil(): number {
    return this._pausedUntil;
  }

  pauseUntil(time: number): void {
    this._pausedUntil = Math.max(this._pausedUntil, time);
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    // Chain onto pending promise to ensure sequential processing
    const turn = this._pending.then(() => this._acquireInternal(signal));
    // One that gives up must not make those after it fail
    this._pending = turn.catch(() => {});
    return turn;
  }

  private async _acquireInternal(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this._pausedUntil > Date.now()) this.onPaused(this._pausedUntil);
    // Again after each wait: a pause can have begun meanwhile
    for (let wait = this._waitTime(); wait > 0; wait = this._waitTime()) {
      await delay(wait, signal);
    }
    this._lastRequestTime = Date.now();
  }

  private _waitTime(): number {
    const next = this._lastRequestTime > 0 ? this._lastRequestTime + this.intervalMs : 0;
    return Math.ceil(Math.max(next, this._pausedUntil) - Date.now());
  }
}

/** @throws the reason of `signal`, as soon as it is aborted */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Singleton storage for rate limiters by API type
 */
const limiters = new Map<ApiType, RateLimiter>();

/**
 * Create a new rate limiter instance
 */
export function createRateLimiter(options: {
  requestsPerSecond: number;
  /** Called when a request has to wait for the end of a pause, given as `Date.now()` */
  onPaused?: (until: number) => void;
}): RateLimiter {
  return new RateLimiterImpl(options.requestsPerSecond, options.onPaused ?? (() => {}));
}

type PauseListener = (api: ApiType, until: number) => void;
let pauseListener: PauseListener | undefined;

/**
 * Tell when a request has to wait for a service that refused others before, while `run` runs. For
 * requests of which nothing else shows that they wait, as those of `ref check --fix`.
 */
export async function tellingPauses<T>(listener: PauseListener, run: () => Promise<T>): Promise<T> {
  pauseListener = listener;
  try {
    return await run();
  } finally {
    pauseListener = undefined;
  }
}

/**
 * Get singleton rate limiter for the specified API type
 *
 * Note: Configuration is only used on first call. Subsequent calls
 * return the existing singleton regardless of config changes.
 */
export function getRateLimiter(api: ApiType, config: RateLimiterConfig): RateLimiter {
  const existing = limiters.get(api);
  if (existing) {
    return existing;
  }

  const requestsPerSecond = getRequestsPerSecond(api, config);
  const limiter = createRateLimiter({
    requestsPerSecond,
    onPaused: (until) => pauseListener?.(api, until),
  });
  limiters.set(api, limiter);

  return limiter;
}

/**
 * Determine requests per second based on API type and configuration
 */
function getRequestsPerSecond(api: ApiType, config: RateLimiterConfig): number {
  switch (api) {
    case "pubmed": {
      const { withApiKey, withoutApiKey } = RATE_LIMITS.pubmed;
      return SHARE_OF_LIMIT * (config.pubmedApiKey ? withApiKey : withoutApiKey);
    }
    case "crossref": {
      const { politePool, publicPool } = RATE_LIMITS.crossref;
      return SHARE_OF_LIMIT * (config.crossrefContact ? politePool : publicPool);
    }
    case "doiorg":
      return RATE_LIMITS.doiorg;
    case "jalc":
      return RATE_LIMITS.jalc;
    case "isbn":
      return RATE_LIMITS.isbn;
    case "arxiv":
      return RATE_LIMITS.arxiv;
  }
}

/**
 * Reset all rate limiter singletons (for test isolation)
 */
export function resetRateLimiters(): void {
  limiters.clear();
}

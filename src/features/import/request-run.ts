/**
 * The requests of one run of `ref check` over many references (#210): one that a service refuses for
 * now is sent again, a service that refuses everything is given up, and all of them can be stopped.
 *
 * A single request, as of `ref add`, goes without a run: it fails at once, and the user can repeat it.
 */
import type { RateLimiter } from "./rate-limiter.js";

/** Those that `ref check` asks, as their rate limiters are named */
export type RequestService = "crossref" | "doiorg" | "pubmed";

const SERVICE_NAMES: Record<RequestService, string> = {
  crossref: "Crossref",
  doiorg: "doi.org",
  pubmed: "PubMed",
};

/** Too many requests, and unavailable for now */
const REFUSED_STATUSES = new Set([429, 503]);

const MAX_RETRIES = 3;
/** Before the first retry, if the service does not say how long to wait. It doubles each time. */
const FIRST_WAIT_MS = 1000;
/** The waits are longer by up to this share, so that several computers do not retry in step */
const JITTER = 0.25;
/** A service that asks for more is not waited for */
const MAX_WAIT_MS = 60_000;

/** A service is given up after this many refusals in succession, ... */
const GIVE_UP_AFTER_REFUSALS = 5;
/** ... if it has refused everything for this long, or asks for a wait above the maximum */
const GIVE_UP_AFTER_MS = 120_000;

/** A service that all its requests wait for */
export interface ServiceWait {
  /** Its name, for people */
  service: string;
  /** As `Date.now()` */
  until: number;
}

export interface RequestRunOptions {
  /** No request is sent after it is aborted, and those on their way are given up */
  signal?: AbortSignal | undefined;
  onWait?: ((wait: ServiceWait) => void) | undefined;
}

interface ServiceState {
  /** When the pause began that the requests wait for, or waited for last */
  pausedAt: number;
  /** The first refusal since the service last answered */
  refusingSince?: number | undefined;
  /** How often it has refused since it last answered */
  refusals: number;
  isGivenUp: boolean;
}

/**
 * How long a `Retry-After` header asks to wait: seconds, or an HTTP date.
 * @returns undefined if it names no time to come
 */
export function readRetryAfter(value: string | null | undefined, now: number): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const wait = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  return wait > 0 ? wait : undefined;
}

export class RequestRun {
  private readonly states = new Map<RequestService, ServiceState>();

  constructor(private readonly options: RequestRunOptions = {}) {}

  /**
   * Send a request in its turn, and again if it is refused. While it waits, so do all others to the
   * service.
   * @param send - Sends the request, which must end when the signal is aborted
   * @returns The answer; of a request that was refused to the last, the refusal
   * @throws what `send` throws, the reason of the signal of the run, or an error if the service was
   *   given up
   */
  async send(
    service: RequestService,
    limiter: RateLimiter,
    send: (signal?: AbortSignal) => Promise<Response>
  ): Promise<Response> {
    const { signal } = this.options;
    const state = this.stateOf(service);
    for (let retries = 0; ; retries++) {
      assertNotGivenUp(service, state);
      await limiter.acquire(signal);
      signal?.throwIfAborted();
      // It can have been given up during the wait
      assertNotGivenUp(service, state);

      const sentAt = Date.now();
      const response = await send(signal);
      if (!REFUSED_STATUSES.has(response.status)) {
        // Another failure of the service, such as 500, is no sign that it accepts requests again
        if (response.status < 500) {
          state.refusals = 0;
          state.refusingSince = undefined;
        }
        return response;
      }

      const asked = readRetryAfter(response.headers?.get("retry-after"), Date.now());
      const isTooLong = asked !== undefined && asked > MAX_WAIT_MS;
      countRefusal(state, isTooLong);
      if (isTooLong || retries >= MAX_RETRIES || state.isGivenUp) return response;
      await response.body?.cancel().catch(() => {});
      this.pause(service, limiter, { asked, retries, sentAt });
    }
  }

  private pause(
    service: RequestService,
    limiter: RateLimiter,
    refusal: { asked: number | undefined; retries: number; sentAt: number }
  ): void {
    const { asked, retries, sentAt } = refusal;
    const state = this.stateOf(service);
    const now = Date.now();
    // A request from before the pause tells nothing new: its wait counts from when the pause began
    const isNew = sentAt >= state.pausedAt;
    if (isNew) state.pausedAt = now;
    const until =
      asked !== undefined
        ? now + asked
        : state.pausedAt + FIRST_WAIT_MS * 2 ** retries * (1 + JITTER * Math.random());
    limiter.pauseUntil(until);
    if (limiter.pausedUntil > now) {
      this.options.onWait?.({ service: SERVICE_NAMES[service], until: limiter.pausedUntil });
    }
  }

  private stateOf(service: RequestService): ServiceState {
    let state = this.states.get(service);
    if (!state) {
      state = { pausedAt: 0, refusals: 0, isGivenUp: false };
      this.states.set(service, state);
    }
    return state;
  }
}

function countRefusal(state: ServiceState, isTooLong: boolean): void {
  state.refusals++;
  state.refusingSince ??= Date.now();
  const refusedFor = Date.now() - state.refusingSince;
  if (state.refusals >= GIVE_UP_AFTER_REFUSALS && (isTooLong || refusedFor >= GIVE_UP_AFTER_MS)) {
    state.isGivenUp = true;
  }
}

function assertNotGivenUp(service: RequestService, { isGivenUp }: ServiceState): void {
  if (!isGivenUp) return;
  throw new Error(`not sent, as ${SERVICE_NAMES[service]} kept refusing the requests before it`);
}

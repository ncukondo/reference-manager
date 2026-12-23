import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ApiType,
  type RateLimiterConfig,
  createRateLimiter,
  getRateLimiter,
  resetRateLimiters,
  tellingPauses,
} from "./rate-limiter.js";

describe("RateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetRateLimiters();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetRateLimiters();
  });

  describe("createRateLimiter", () => {
    it("should create a rate limiter with specified requests per second", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });

      expect(limiter).toBeDefined();
      expect(limiter.requestsPerSecond).toBe(10);
    });

    it("should allow first request immediately", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });

      const start = Date.now();
      await limiter.acquire();
      const elapsed = Date.now() - start;

      expect(elapsed).toBe(0);
    });

    it("should delay subsequent requests to respect rate limit", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 }); // 100ms interval

      // First request - immediate
      await limiter.acquire();

      // Second request - should wait 100ms
      const acquirePromise = limiter.acquire();
      vi.advanceTimersByTime(100);
      await acquirePromise;

      expect(limiter.lastRequestTime).toBeGreaterThan(0);
    });

    it("should calculate correct interval for different rates", () => {
      const limiter3 = createRateLimiter({ requestsPerSecond: 3 }); // 334ms interval
      const limiter10 = createRateLimiter({ requestsPerSecond: 10 }); // 100ms interval
      const limiter50 = createRateLimiter({ requestsPerSecond: 50 }); // 20ms interval

      expect(limiter3.intervalMs).toBeCloseTo(333.33, 1);
      expect(limiter10.intervalMs).toBe(100);
      expect(limiter50.intervalMs).toBe(20);
    });

    it("should track last request time", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });

      const before = Date.now();
      await limiter.acquire();
      const after = Date.now();

      expect(limiter.lastRequestTime).toBeGreaterThanOrEqual(before);
      expect(limiter.lastRequestTime).toBeLessThanOrEqual(after);
    });
  });

  describe("getRateLimiter (singleton factory)", () => {
    it("should return singleton for same API type", () => {
      const config: RateLimiterConfig = {};

      const limiter1 = getRateLimiter("pubmed", config);
      const limiter2 = getRateLimiter("pubmed", config);

      expect(limiter1).toBe(limiter2);
    });

    it("should return different instances for different API types", () => {
      const config: RateLimiterConfig = {};

      const pubmedLimiter = getRateLimiter("pubmed", config);
      const crossrefLimiter = getRateLimiter("crossref", config);

      expect(pubmedLimiter).not.toBe(crossrefLimiter);
    });

    // 10% below the published limits: at the limit, some requests are refused (#210)
    it("should use 2.7 req/sec for PubMed without API key", () => {
      const config: RateLimiterConfig = {};

      const limiter = getRateLimiter("pubmed", config);

      expect(limiter.requestsPerSecond).toBeCloseTo(2.7);
      expect(limiter.intervalMs).toBeCloseTo(370.37, 1);
    });

    it("should use 9 req/sec for PubMed with API key", () => {
      const config: RateLimiterConfig = { pubmedApiKey: "test-api-key" };

      const limiter = getRateLimiter("pubmed", config);

      expect(limiter.requestsPerSecond).toBe(9);
      expect(limiter.intervalMs).toBeCloseTo(111.11, 1);
    });

    // Crossref's public pool allows 5 DOI lookups per second; a contact address puts the requests
    // in the polite pool, which allows 10 (#162)
    it("should use 4.5 req/sec for Crossref without a contact address", () => {
      const config: RateLimiterConfig = {};

      const limiter = getRateLimiter("crossref", config);

      expect(limiter.requestsPerSecond).toBe(4.5);
      expect(limiter.intervalMs).toBeCloseTo(222.22, 1);
    });

    it("should use 9 req/sec for Crossref with a contact address", () => {
      const limiter = getRateLimiter("crossref", { crossrefContact: true });

      expect(limiter.requestsPerSecond).toBe(9);
      expect(limiter.intervalMs).toBeCloseTo(111.11, 1);
    });

    it("should use 1 req/sec for arXiv", () => {
      const config: RateLimiterConfig = {};

      const limiter = getRateLimiter("arxiv", config);

      expect(limiter.requestsPerSecond).toBe(1);
      expect(limiter.intervalMs).toBe(1000);
    });

    it("should preserve existing singleton even with different config", () => {
      // First call without API key
      const limiter1 = getRateLimiter("pubmed", {});
      expect(limiter1.requestsPerSecond).toBeCloseTo(2.7);

      // Second call with API key - should return same instance
      const limiter2 = getRateLimiter("pubmed", { pubmedApiKey: "key" });
      expect(limiter2).toBe(limiter1);
      expect(limiter2.requestsPerSecond).toBeCloseTo(2.7); // Still 2.7, not 9
    });
  });

  describe("resetRateLimiters", () => {
    it("should clear all singletons", () => {
      const config: RateLimiterConfig = {};

      const limiter1 = getRateLimiter("pubmed", config);
      resetRateLimiters();
      const limiter2 = getRateLimiter("pubmed", config);

      expect(limiter1).not.toBe(limiter2);
    });

    it("should allow new configuration after reset", () => {
      // First: no API key
      const limiter1 = getRateLimiter("pubmed", {});
      expect(limiter1.requestsPerSecond).toBeCloseTo(2.7);

      // Reset
      resetRateLimiters();

      // Second: with API key
      const limiter2 = getRateLimiter("pubmed", { pubmedApiKey: "key" });
      expect(limiter2.requestsPerSecond).toBe(9);
    });
  });

  describe("concurrent access", () => {
    it("should queue multiple concurrent requests", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 }); // 100ms interval
      const times: number[] = [];

      // Start 3 concurrent acquire calls
      const p1 = limiter.acquire().then(() => times.push(Date.now()));
      const p2 = limiter.acquire().then(() => times.push(Date.now()));
      const p3 = limiter.acquire().then(() => times.push(Date.now()));

      // Use async timer advancement to handle Promise chains properly
      await vi.advanceTimersByTimeAsync(0); // First request
      await vi.advanceTimersByTimeAsync(100); // Second request
      await vi.advanceTimersByTimeAsync(100); // Third request

      await Promise.all([p1, p2, p3]);

      expect(times).toHaveLength(3);
      // Requests should be spaced by at least the interval
      expect(times[1] - times[0]).toBeGreaterThanOrEqual(100);
      expect(times[2] - times[1]).toBeGreaterThanOrEqual(100);
    });
  });

  describe("pauses (#210)", () => {
    /** The times at which requests are let through, from now on */
    function sendRequests(limiter: ReturnType<typeof createRateLimiter>, count: number) {
      const start = Date.now();
      const times: number[] = [];
      for (let i = 0; i < count; i++) {
        limiter.acquire().then(() => times.push(Date.now() - start));
      }
      return times;
    }

    it("holds back all requests, then spaces them as before", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });
      limiter.pauseUntil(Date.now() + 5000);
      const times = sendRequests(limiter, 3);
      await vi.advanceTimersByTimeAsync(4999);
      expect(times).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(times).toEqual([5000, 5100, 5200]);
    });

    it("holds back requests that wait for their turn already", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });
      const times = sendRequests(limiter, 3);
      await vi.advanceTimersByTimeAsync(50);
      limiter.pauseUntil(Date.now() + 1000);
      await vi.advanceTimersByTimeAsync(2000);
      expect(times).toEqual([0, 1050, 1150]);
    });

    it("does not add up pauses, nor shorten one", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });
      const start = Date.now();
      for (const ms of [2000, 3000, 1000]) limiter.pauseUntil(start + ms);
      expect(limiter.pausedUntil).toBe(start + 3000);
      const times = sendRequests(limiter, 1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(times).toEqual([3000]);
    });

    it("are told while a listener is set, for the requests that wait for them", async () => {
      const limiter = getRateLimiter("crossref", {});
      const told: unknown[] = [];
      const until = Date.now() + 5000;
      const running = tellingPauses(
        (...args) => told.push(args),
        async () => {
          await limiter.acquire();
          limiter.pauseUntil(until);
          await limiter.acquire();
        }
      );
      await vi.advanceTimersByTimeAsync(6000);
      await running;
      limiter.pauseUntil(Date.now() + 5000);
      limiter.acquire();
      await vi.advanceTimersByTimeAsync(6000);
      expect(told).toEqual([["crossref", until]]);
    });

    it("gives up a turn when its signal is aborted, and keeps the others", async () => {
      const limiter = createRateLimiter({ requestsPerSecond: 10 });
      limiter.pauseUntil(Date.now() + 60000);
      const controller = new AbortController();
      const given = [limiter.acquire(controller.signal), limiter.acquire(controller.signal)];
      const outcome = Promise.allSettled(given);
      const times = sendRequests(limiter, 1);
      await vi.advanceTimersByTimeAsync(10);

      controller.abort(new Error("stopped"));

      expect((await outcome).map((o) => o.status === "rejected" && o.reason.message)).toEqual([
        "stopped",
        "stopped",
      ]);
      await vi.advanceTimersByTimeAsync(60000);
      expect(times).toEqual([60000]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("rate limit values", () => {
    const testCases: Array<{
      api: ApiType;
      config: RateLimiterConfig;
      expectedRate: number;
      description: string;
    }> = [
      {
        api: "pubmed",
        config: {},
        expectedRate: 2.7,
        description: "PubMed without API key",
      },
      {
        api: "pubmed",
        config: { pubmedApiKey: "key" },
        expectedRate: 9,
        description: "PubMed with API key",
      },
      {
        api: "crossref",
        config: {},
        expectedRate: 4.5,
        description: "Crossref without a contact address",
      },
      {
        api: "crossref",
        config: { crossrefContact: true },
        expectedRate: 9,
        description: "Crossref with a contact address",
      },
      {
        api: "doiorg",
        config: {},
        expectedRate: 5,
        description: "doi.org's registration agency lookup",
      },
      {
        api: "jalc",
        config: {},
        expectedRate: 1,
        description: "the JaLC REST API",
      },
    ];

    for (const { api, config, expectedRate, description } of testCases) {
      it(`should use ${expectedRate} req/sec for ${description}`, () => {
        resetRateLimiters();
        const limiter = getRateLimiter(api, config);
        expect(limiter.requestsPerSecond).toBeCloseTo(expectedRate);
      });
    }
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRateLimiter, resetRateLimiters } from "./rate-limiter.js";
import { RequestRun, type RequestRunOptions, readRetryAfter } from "./request-run.js";
import { sendRequest } from "./request.js";

const NOW = Date.parse("2026-01-01T00:00:00Z");

const refusal = (status = 429, retryAfter?: string) =>
  new Response("busy", {
    status,
    headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter },
  });
const answer = (status = 200) => new Response("{}", { status });

describe("RequestRun (#210)", () => {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  /** What was sent, in seconds since the start */
  let sent: { url: string; at: number }[];

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.stubGlobal("fetch", fetchMock);
    resetRateLimiters();
    sent = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetRateLimiters();
  });

  const since = () => (Date.now() - NOW) / 1000;

  function serve(respond: (url: string, count: number) => Response | Promise<Response>) {
    fetchMock.mockImplementation(async (url) => {
      sent.push({ url, at: since() });
      return respond(url, sent.length);
    });
  }

  const createRun = (options?: RequestRunOptions) => new RequestRun(options);
  const send = (
    run: RequestRun | undefined,
    url = "a",
    service: "crossref" | "pubmed" = "crossref"
  ) =>
    sendRequest(service, url, {}, { run }).then(
      ({ status }) => ({ status, at: since() }),
      (error: Error) => ({ error: error.message, at: since() })
    );
  const timesOf = (url: string) => sent.filter((s) => s.url === url).map((s) => s.at);

  async function settle<T>(promise: Promise<T>, ms = 600_000): Promise<T> {
    await vi.advanceTimersByTimeAsync(ms);
    return promise;
  }

  describe("without Retry-After", () => {
    it.each([429, 503])(
      "retries %i after 1, 2 and 4 seconds, then gives the refusal",
      async (status) => {
        serve(() => refusal(status));
        const result = await settle(send(createRun()));
        expect(timesOf("a")).toEqual([0, 1, 3, 7]);
        expect(result).toEqual({ status, at: 7 });
      }
    );

    it("adds some jitter", async () => {
      vi.mocked(Math.random).mockReturnValue(0.999);
      serve(() => refusal());
      await settle(send(createRun()));
      const [first, second] = timesOf("a");
      expect(second - first).toBeGreaterThan(1.2);
      expect(second - first).toBeLessThanOrEqual(1.25);
    });

    it("ends the retries with the first answer", async () => {
      serve((_, count) => (count < 3 ? refusal() : answer()));
      expect(await settle(send(createRun()))).toEqual({ status: 200, at: 3 });
      expect(sent).toHaveLength(3);
    });
  });

  it.each([400, 404, 500, 502, 504])("does not retry %i", async (status) => {
    serve(() => answer(status));
    expect(await settle(send(createRun()))).toEqual({ status, at: 0 });
    expect(sent).toHaveLength(1);
  });

  it("does not retry a timeout", async () => {
    serve(() => Promise.reject(new DOMException("too late", "TimeoutError")));
    expect(await settle(send(createRun()))).toEqual({ error: "too late", at: 0 });
    expect(sent).toHaveLength(1);
  });

  it("sends a request without a run once, as for `ref add`", async () => {
    serve(() => refusal(429, "1"));
    expect(await settle(send(undefined))).toEqual({ status: 429, at: 0 });
    expect(sent).toHaveLength(1);
  });

  describe("Retry-After", () => {
    it.each([
      ["seconds", "20"],
      ["an HTTP date", new Date(NOW + 20_000).toUTCString()],
    ])("waits as it says: %s", async (_, header) => {
      serve((_url, count) => (count === 1 ? refusal(429, header) : answer()));
      expect(await settle(send(createRun()))).toEqual({ status: 200, at: 20 });
    });

    it("waits 60 seconds, but does not wait for more", async () => {
      serve((url, count) => (count === 1 ? refusal(429, url) : answer()));
      expect(await settle(send(createRun(), "60"))).toEqual({ status: 200, at: 60 });
      sent = [];
      expect(await settle(send(createRun(), "61"))).toMatchObject({ status: 429 });
      expect(sent).toHaveLength(1);
    });

    it.each([
      ["12", 12_000],
      [" 12 ", 12_000],
      ["Thu, 01 Jan 2026 00:01:00 GMT", 60_000],
      ["Wed, 31 Dec 2025 23:59:00 GMT", undefined],
      ["0", undefined],
      ["-5", undefined],
      ["soon", undefined],
      ["", undefined],
      [null, undefined],
    ])("reads %j", (header, expected) => {
      expect(readRetryAfter(header, NOW)).toBe(expected);
    });
  });

  describe("requests to the same service", () => {
    it("wait together, and go on at the rate of the limiter", async () => {
      serve((url, count) => (url === "a" && count === 1 ? refusal(429, "10") : answer()));
      const run = createRun();
      const first = send(run, "a");
      await vi.advanceTimersByTimeAsync(100);
      const others = ["b", "c"].map((url) => send(run, url));
      const elsewhere = send(run, "p", "pubmed");
      await settle(Promise.all([first, elsewhere, ...others]));

      expect(timesOf("p")).toEqual([0.1]);
      const times = sent.filter(({ url }) => url !== "p").map(({ at }) => at);
      expect(times).toHaveLength(4);
      expect(times[1]).toBe(10);
      expect(times[2] - times[1]).toBeGreaterThanOrEqual(0.222);
      expect(times[3] - times[2]).toBeGreaterThanOrEqual(0.222);
    });

    it.each([
      ["20", 60, 20],
      [undefined, 7, 4],
    ])("wait also after the last refusal of one (Retry-After: %s)", async (header, end, wait) => {
      serve((url) => (url === "a" ? refusal(429, header) : answer()));
      const run = createRun();
      const first = send(run, "a");
      await vi.advanceTimersByTimeAsync(end * 1000 + 100);
      expect(await first).toEqual({ status: 429, at: end });
      expect(await settle(send(run, "b"))).toEqual({ status: 200, at: end + wait });
    });

    it("do not add up their waits when several on their way come back refused", async () => {
      // Each answer takes a second, so that all five are on their way at once
      serve(async (_, count) => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return count <= 5 ? refusal() : answer();
      });
      const run = createRun();
      const all = Promise.all(["a", "b", "c", "d", "e"].map((url) => send(run, url)));
      await settle(all);

      const last = sent[4]?.at ?? 0;
      expect(last).toBeLessThan(1);
      const retries = sent.slice(5).map(({ at }) => at);
      expect(retries).toHaveLength(5);
      // Refused from 1 s on, so the one pause of 1 s ends at 2 s
      expect(retries[0]).toBe(2);
      expect(retries[4]).toBeLessThan(3.2);
    });
  });

  describe("a service that refuses everything", () => {
    /** Five at a time, as `ref check` does. @returns How many got which result */
    async function sendMany(run: RequestRun, count: number) {
      const results: Awaited<ReturnType<typeof send>>[] = [];
      for (let i = 0; i < count; i += 5) {
        const urls = Array.from({ length: 5 }, (_, j) => String(i + j));
        results.push(...(await Promise.all(urls.map((url) => send(run, url)))));
      }
      return results;
    }

    it.each([undefined, "5", "60"])(
      "is given up after some minutes (Retry-After: %s)",
      async (header) => {
        serve(() => refusal(503, header));
        const results = await settle(sendMany(createRun(), 3000), 3_600_000);
        const end = Math.max(...results.map(({ at }) => at));
        expect(end).toBeGreaterThanOrEqual(120);
        expect(end).toBeLessThan(300);
        expect(sent.length).toBeLessThan(500);
        expect(results.at(-1)).toMatchObject({
          error: "not sent, as Crossref kept refusing the requests before it",
        });
      }
    );

    it("is given up at once if it asks for more than a minute", async () => {
      serve(() => refusal(429, "3600"));
      const results = await settle(sendMany(createRun(), 3000));
      expect(sent).toHaveLength(5);
      expect(results.at(-1)?.at).toBeLessThan(2);
    });

    it("is not given up if it answers now and then", async () => {
      serve((_, count) => (count % 5 === 0 ? answer() : refusal(429, "3600")));
      const results = await settle(sendMany(createRun(), 50));
      expect(sent).toHaveLength(50);
      expect(results.filter((r) => "error" in r)).toEqual([]);
    });

    it("is not given up for refusals long ago, if it was not asked meanwhile", async () => {
      serve(() => refusal());
      const run = createRun();
      await settle(send(run, "a"));
      sent = [];
      serve((_, count) => (count === 1 ? refusal() : answer()));
      expect(await settle(send(run, "b"))).toMatchObject({ status: 200 });
      expect(sent).toHaveLength(2);
    });

    it("does not keep the requests from another service", async () => {
      serve((url) => (url === "p" ? answer() : refusal(429, "3600")));
      const run = createRun();
      await settle(sendMany(run, 10));
      expect(await settle(send(run, "p", "pubmed"))).toMatchObject({ status: 200 });
    });

    it("is asked again in another run", async () => {
      serve(() => refusal(429, "3600"));
      await settle(sendMany(createRun(), 10));
      sent = [];
      serve(() => answer());
      expect(await settle(send(createRun()))).toMatchObject({ status: 200 });
    });
  });

  it("tells what is waited for", async () => {
    serve((_, count) => (count === 1 ? refusal(429, "12") : answer()));
    const onWait = vi.fn();
    await settle(send(createRun({ onWait }), "a", "pubmed"));
    expect(onWait.mock.calls).toEqual([[{ service: "PubMed", until: NOW + 12_000 }]]);
  });

  describe("stopped", () => {
    it("ends the waits at once and sends nothing more", async () => {
      serve(() => refusal(429, "50"));
      const stop = new AbortController();
      const run = createRun({ signal: stop.signal });
      const waiting = Promise.all([send(run, "a"), send(run, "b")]);
      await vi.advanceTimersByTimeAsync(3000);

      stop.abort(new Error("stopped"));

      expect(await waiting).toEqual([
        { error: "stopped", at: 3 },
        { error: "stopped", at: 3 },
      ]);
      expect(vi.getTimerCount()).toBe(0);
      const before = sent.length;
      expect(await settle(send(run, "c"))).toMatchObject({ error: "stopped" });
      expect(sent).toHaveLength(before);
    });

    it("gives up requests on their way", async () => {
      fetchMock.mockImplementation(
        (_, { signal }) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason));
          })
      );
      const stop = new AbortController();
      const waiting = send(createRun({ signal: stop.signal }));
      await vi.advanceTimersByTimeAsync(100);
      stop.abort(new Error("stopped"));
      expect(await waiting).toMatchObject({ error: "stopped" });
      expect(getRateLimiter("crossref", {}).pausedUntil).toBe(0);
    });
  });
});

/**
 * DOI records that are not Crossref's (#118): normalization before validation, readable validation
 * errors, and the fallback chosen by the DOI's registration agency. Nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CITATION_JS_ITEM,
  CROSSREF_API_URL,
  DOI_RA_URL,
  JALC_API_RESPONSE,
  JALC_API_URL,
  JALC_DOI,
  JALC_TITLE,
  doiRaNotFound,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const mockCiteAsync = vi.fn();
vi.mock("@citation-js/core", () => ({
  Cite: { async: (input: string) => mockCiteAsync(input) },
  util: { setUserAgent: vi.fn() },
  logger: { _log: [] },
}));

import { formatAddOutput } from "../../cli/commands/add.js";
import { fetchDoi, fetchDoiRa, fetchPmids } from "./fetcher.js";
import { getRateLimiter, resetRateLimiters } from "./rate-limiter.js";

/** citation-js answers with this record (content negotiation at doi.org succeeded) */
function citationJsReturns(item: unknown): void {
  mockCiteAsync.mockResolvedValueOnce({ data: [item], get: () => [item] });
}

/** citation-js fails, as when doi.org answers 500 */
function citationJsFails(message = "Server responded with status code 500"): void {
  mockCiteAsync.mockRejectedValueOnce(new Error(message));
}

function requestedUrls(): string[] {
  return mockFetch.mock.calls.map(([url]) => String(url));
}

function requestHeaders(prefix: string): Record<string, string> {
  const call = mockFetch.mock.calls.find(([url]) => String(url).startsWith(prefix));
  return (call?.[1] as { headers?: Record<string, string> } | undefined)?.headers ?? {};
}

beforeEach(() => {
  resetRateLimiters();
  mockCiteAsync.mockReset();
  mockFetch.mockReset();
  mockFetch.mockImplementation(routeFetch({}));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("normalization of DOI records", () => {
  it("adds a JaLC DOI from doi.org's record, which has no type", async () => {
    citationJsReturns(CITATION_JS_ITEM);

    const result = await fetchDoi(JALC_DOI);

    expect(result.success).toBe(true);
    expect(result.item).toMatchObject({
      type: "article-journal",
      DOI: JALC_DOI,
      title: JALC_TITLE,
      author: [{ family: "加藤", given: "浩晃" }],
      "container-title": "医学教育",
      publisher: "日本医学教育学会",
      volume: "57",
      issue: "4",
      page: "318-319",
      // doi.org's JaLC records write the ISSN without its hyphen
      ISSN: "0386-9644",
      language: "ja",
      issued: { "date-parts": [[2026, 8, 25]] },
    });
    expect(result.item).not.toHaveProperty("number");
    // The record was valid once normalized: no fallback
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["a journal", { "container-title": "J" }, "article-journal"],
    ["a volume", { volume: "3" }, "article-journal"],
    ["pages", { page: "1-2" }, "article-journal"],
    ["only a number", { number: "2" }, "document"],
    ["only an issue", { issue: "2" }, "document"],
    ["an ISBN", { ISBN: "9784000000000" }, "book"],
    ["nothing else", {}, "document"],
  ])("gives a record with %s and no type the type %s", async (_label, fields, type) => {
    citationJsReturns({ id: "x", DOI: "10.1000/xyz", title: "T", ...fields });

    const result = await fetchDoi("10.1000/xyz");

    expect(result.item?.type).toBe(type);
  });

  it("keeps the type and the number of a record that has them", async () => {
    citationJsReturns({ id: "x", type: "report", title: "T", number: "12" });

    const result = await fetchDoi("10.1000/xyz");

    expect(result.item?.type).toBe("report");
    expect(result.item?.number).toBe("12");
    expect(result.item).not.toHaveProperty("issue");
  });

  it("keeps the issue of an article that has both issue and number", async () => {
    citationJsReturns({ id: "x", type: "article-journal", title: "T", issue: "3", number: "9" });

    const result = await fetchDoi("10.1000/xyz");

    expect(result.item?.issue).toBe("3");
    expect(result.item?.number).toBe("9");
  });

  it("takes the first ISSN of a list", async () => {
    citationJsReturns({ ...CITATION_JS_ITEM, ISSN: ["03869644", "21850453"] });

    const result = await fetchDoi(JALC_DOI);

    expect(result.item?.ISSN).toBe("0386-9644");
  });

  it("keeps the number of a record without type that has only a number", async () => {
    citationJsReturns({ id: "x", DOI: "10.1000/xyz", title: "T", number: "TR-7" });

    const result = await fetchDoi("10.1000/xyz");

    expect(result.item?.number).toBe("TR-7");
    expect(result.item).not.toHaveProperty("issue");
  });

  it.each([
    ["journal-article", {}, "article-journal"],
    ["monograph", {}, "book"],
    ["edited-book", {}, "book"],
    ["book-part", {}, "chapter"],
    ["reference-entry", {}, "entry"],
    ["proceedings-article", {}, "paper-conference"],
    ["dissertation", {}, "thesis"],
    ["posted-content", { subtype: "preprint" }, "article"],
    ["posted-content", {}, "manuscript"],
    ["peer-review", {}, "review"],
    ["other", {}, "document"],
    ["report", {}, "report"],
  ])("names Crossref's type %s %o as CSL's %s on both paths", async (type, extra, expected) => {
    const message = { DOI: "10.1000/xyz", title: ["T"], type, ...extra };
    citationJsReturns({ ...message, id: "x", title: "T" });
    const fromDoiOrg = await fetchDoi("10.1000/xyz");

    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "Crossref")),
        [CROSSREF_API_URL]: jsonResponse({ message }),
      })
    );
    const fromCrossref = await fetchDoi("10.1000/xyz");

    expect(fromDoiOrg.item?.type).toBe(expected);
    expect(fromCrossref.item?.type).toBe(expected);
  });

  it("joins a subtitle to the title, the same on both paths", async () => {
    const message = { DOI: "10.1000/xyz", type: "journal-article", title: ["T"], subtitle: ["S"] };
    citationJsReturns({ ...message, id: "x", title: "T", subtitle: ["S"] });
    const fromDoiOrg = await fetchDoi("10.1000/xyz");

    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "Crossref")),
        [CROSSREF_API_URL]: jsonResponse({ message }),
      })
    );
    const fromCrossref = await fetchDoi("10.1000/xyz");

    expect(fromDoiOrg.item?.title).toBe("T: S");
    expect(fromCrossref.item?.title).toBe("T: S");
    expect(fromCrossref.item).not.toHaveProperty("subtitle");
  });

  it("gives a JaLC DOI the same title, journal and ISSN from doi.org and from JaLC", async () => {
    citationJsReturns(CITATION_JS_ITEM);
    const fromDoiOrg = await fetchDoi(JALC_DOI);

    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );
    const fromJalc = await fetchDoi(JALC_DOI);

    for (const key of ["type", "title", "author", "container-title", "ISSN", "issue", "page"]) {
      expect(fromJalc.item?.[key], key).toEqual(fromDoiOrg.item?.[key]);
    }
  });

  it("normalizes the Crossref REST API's record the same way", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "Crossref")),
        [CROSSREF_API_URL]: jsonResponse({
          message: {
            DOI: "10.1000/xyz",
            title: ["T"],
            "container-title": ["J"],
            number: "4",
            ISSN: ["1234-5678", "8765-4321"],
            ISBN: ["9784000000000", "4000000000"],
          },
        }),
      })
    );

    const result = await fetchDoi("10.1000/xyz");

    expect(result.success).toBe(true);
    expect(result.item).toMatchObject({
      id: "10.1000/xyz",
      type: "article-journal",
      title: "T",
      "container-title": "J",
      issue: "4",
      ISSN: "1234-5678",
      ISBN: "9784000000000",
    });
  });
});

describe("validation errors of DOI records", () => {
  it("name the field and the problem instead of dumping the schema", async () => {
    citationJsReturns({ id: "x", type: "article-journal", title: 42 });
    mockFetch.mockImplementation(
      routeFetch({ [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "DataCite")) })
    );

    const result = await fetchDoi("10.1000/xyz");

    expect(result.success).toBe(false);
    expect(result.reason).toBe("validation_error");
    const [heading, ...problems] = (result.error ?? "").split("\n");
    expect(heading).toBe("The record of DOI 10.1000/xyz from doi.org is not valid CSL-JSON:");
    expect(problems).toEqual(["  - [10.1000/xyz] title: expected string, received number"]);
  });

  it("are shown whole by ref add's text output", async () => {
    citationJsReturns({ id: "x", type: "article-journal", title: 42 });
    mockFetch.mockImplementation(
      routeFetch({ [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "DataCite")) })
    );
    const result = await fetchDoi("10.1000/xyz");

    const output = formatAddOutput(
      {
        added: [],
        failed: [{ source: "10.1000/xyz", error: result.error ?? "", reason: "validation_error" }],
        skipped: [],
      },
      false
    );

    expect(output).toContain(
      "10.1000/xyz: The record of DOI 10.1000/xyz from doi.org is not valid CSL-JSON:"
    );
    expect(output).toMatch(/title: expected string/);
    expect(output).not.toMatch(/: \[$/m);
  });
});

describe("fallback by registration agency", () => {
  it("asks the JaLC API for a JaLC DOI when doi.org fails", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.success).toBe(true);
    expect(result.item).toMatchObject({
      id: JALC_DOI,
      type: "article-journal",
      DOI: JALC_DOI,
      URL: `https://doi.org/${JALC_DOI}`,
      title: JALC_TITLE,
      author: [{ family: "加藤", given: "浩晃" }],
      "container-title": "医学教育",
      publisher: "日本医学教育学会",
      volume: "57",
      issue: "4",
      page: "318-319",
      ISSN: "0386-9644",
      language: "ja",
      issued: { "date-parts": [[2026, 8, 25]] },
    });
    expect(requestedUrls()).toEqual([
      `${DOI_RA_URL}10.11307/mededjapan.57.4_318`,
      `${JALC_API_URL}10.11307/mededjapan.57.4_318`,
    ]);
  });

  it("asks the JaLC API when doi.org's record is invalid even once normalized", async () => {
    citationJsReturns({ ...CITATION_JS_ITEM, title: 42 });
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.success).toBe(true);
    expect(result.item?.title).toBe(JALC_TITLE);
  });

  it("reports doi.org's validation error when the fallback finds nothing better", async () => {
    citationJsReturns({ ...CITATION_JS_ITEM, title: 42 });
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse({ status: "NG" }, 404),
      })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.success).toBe(false);
    expect(result.reason).toBe("validation_error");
    expect(result.error).toMatch(/title: expected string/);
  });

  it("maps the JaLC record's content type, and takes the title and names in its language", async () => {
    citationJsFails();
    const data = {
      ...JALC_API_RESPONSE.data,
      content_type: "BK",
      content_language: "en",
      title_list: [
        { lang: "ja", title: "日本語の題名" },
        { lang: "en", title: "English title" },
      ],
      creator_list: [
        {
          sequence: "1",
          type: "person",
          names: [
            { lang: "ja", last_name: "山田", first_name: "花子" },
            { lang: "en", last_name: "Yamada", first_name: "Hanako" },
          ],
        },
      ],
    };
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse({ ...JALC_API_RESPONSE, data }),
      })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.item).toMatchObject({
      type: "book",
      title: "English title",
      author: [{ family: "Yamada", given: "Hanako" }],
      language: "en",
    });
  });

  it("reports a JaLC DOI the JaLC API does not know as not found", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse({ status: "NG" }, 404),
      })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.success).toBe(false);
    expect(result.reason).toBe("not_found");
    expect(result.error).toContain("JaLC API responded with status 404");
  });

  it("does not ask Crossref for a JaLC DOI", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );

    await fetchDoi(JALC_DOI);

    expect(requestedUrls().some((url) => url.startsWith(CROSSREF_API_URL))).toBe(false);
  });

  it("asks the Crossref REST API for a Crossref DOI", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "Crossref")),
        [CROSSREF_API_URL]: jsonResponse({
          message: { DOI: "10.1000/xyz", type: "journal-article", title: ["T"] },
        }),
      })
    );

    const result = await fetchDoi("10.1000/xyz");

    expect(result.success).toBe(true);
    // Crossref's own type names are turned into CSL's, as citation-js does for doi.org
    expect(result.item?.type).toBe("article-journal");
    expect(requestedUrls()).toEqual([
      `${DOI_RA_URL}10.1000/xyz`,
      `${CROSSREF_API_URL}10.1000%2Fxyz`,
    ]);
  });

  it("stops at doi.org when the DOI is not registered", async () => {
    citationJsFails("Server responded with status code 404");
    mockFetch.mockImplementation(
      routeFetch({ [DOI_RA_URL]: jsonResponse(doiRaNotFound("10.9999/missing")) })
    );

    const result = await fetchDoi("10.9999/missing");

    expect(result.success).toBe(false);
    expect(result.reason).toBe("not_found");
    expect(result.error).toBe(
      "DOI 10.9999/missing is not registered (doi.org: DOI does not exist)"
    );
    expect(requestedUrls()).toEqual([`${DOI_RA_URL}10.9999/missing`]);
  });

  it("asks no other service for a DOI of an agency without a fallback", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({ [DOI_RA_URL]: jsonResponse(doiRaResponse("10.5281/zenodo.1", "DataCite")) })
    );

    const result = await fetchDoi("10.5281/zenodo.1");

    expect(result.success).toBe(false);
    expect(result.reason).toBe("fetch_error");
    expect(result.error).toBe(
      "doi.org failed for DataCite DOI 10.5281/zenodo.1: Server responded with status code 500"
    );
    expect(requestedUrls()).toEqual([`${DOI_RA_URL}10.5281/zenodo.1`]);
  });

  it("falls back to Crossref, as before, when doi.org cannot tell the agency", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: new Error("doi.org is down"),
        [CROSSREF_API_URL]: jsonResponse({
          message: { DOI: "10.1000/xyz", type: "journal-article", title: ["T"] },
        }),
      })
    );

    const result = await fetchDoi("10.1000/xyz");

    expect(result.success).toBe(true);
    expect(requestedUrls()).toHaveLength(2);
  });

  it("waits for each service's limiter, and sends no contact address to doi.org or JaLC", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );

    await fetchDoi(JALC_DOI, { email: "user@example.com" });

    expect(getRateLimiter("doiorg", {}).requestsPerSecond).toBe(5);
    expect(getRateLimiter("doiorg", {}).lastRequestTime).toBeGreaterThan(0);
    expect(getRateLimiter("jalc", {}).requestsPerSecond).toBe(1);
    expect(getRateLimiter("jalc", {}).lastRequestTime).toBeGreaterThan(0);
    expect(requestHeaders(DOI_RA_URL)["User-Agent"]).not.toContain("mailto");
    expect(requestHeaders(JALC_API_URL)["User-Agent"]).not.toContain("mailto");
    expect(requestHeaders(JALC_API_URL)["User-Agent"]).toMatch(/^reference-manager\//);
  });
});

describe("doi.org's registration agency statuses", () => {
  it.each(["DOI does not exist", "Invalid DOI"])(
    "reports a DOI doi.org answers %s for as not registered, asking nothing else",
    async (status) => {
      citationJsFails("Server responded with status code 404");
      mockFetch.mockImplementation(
        routeFetch({ [DOI_RA_URL]: jsonResponse([{ DOI: "10.9999/x", status }]) })
      );

      const result = await fetchDoi("10.9999/x");

      expect(result.reason).toBe("not_found");
      expect(result.error).toBe(`DOI 10.9999/x is not registered (doi.org: ${status})`);
      expect(requestedUrls()).toHaveLength(1);
    }
  );

  it("does not take a placeholder for the name of an agency (#192)", async () => {
    for (const ra of ["Unknown", "unknown", "N/A", "-"]) {
      mockFetch.mockImplementation(
        routeFetch({ [DOI_RA_URL]: jsonResponse([{ DOI: "10.1000/xyz", RA: ra }]) })
      );
      expect(await fetchDoiRa("10.1000/xyz")).toEqual({ noAnswer: `"${ra}"` });
    }
  });

  it("asks Crossref when doi.org answers Unknown, and says so if Crossref fails", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse([{ DOI: "10.1000/xyz", status: "Unknown" }]),
        [CROSSREF_API_URL]: jsonResponse({}, 404),
      })
    );

    const result = await fetchDoi("10.1000/xyz");

    expect(requestedUrls()).toEqual([
      `${DOI_RA_URL}10.1000/xyz`,
      `${CROSSREF_API_URL}10.1000%2Fxyz`,
    ]);
    expect(result.reason).toBe("not_found");
    expect(result.error).toBe(
      'Crossref API responded with status 404 for DOI 10.1000/xyz; doi.org could not tell its registration agency ("Unknown")'
    );
  });
});

describe("timeouts", () => {
  const timeout = () =>
    new DOMException("The operation was aborted due to timeout", "TimeoutError");

  it("words a timeout of PubMed as the others (#192)", async () => {
    mockFetch.mockRejectedValueOnce(timeout());
    expect(await fetchPmids(["1", "2"], {})).toMatchObject([
      { error: "PubMed did not answer within 10 seconds for PMID 1", reason: "fetch_error" },
      { error: "PubMed did not answer within 10 seconds for PMID 2", reason: "fetch_error" },
    ]);
  });

  it("gives every fallback request a time limit", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );

    await fetchDoi(JALC_DOI);

    for (const [, init] of mockFetch.mock.calls) {
      expect((init as { signal?: unknown }).signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("names the JaLC REST API and the DOI", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: timeout(),
      })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.reason).toBe("fetch_error");
    expect(result.error).toBe(`JaLC REST API did not answer within 10 seconds for DOI ${JALC_DOI}`);
  });

  it("names the Crossref REST API and the DOI", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse("10.1000/xyz", "Crossref")),
        [CROSSREF_API_URL]: timeout(),
      })
    );

    const result = await fetchDoi("10.1000/xyz");

    expect(result.error).toBe(
      "Crossref REST API did not answer within 10 seconds for DOI 10.1000/xyz"
    );
  });

  it("says that doi.org did not answer when Crossref then fails", async () => {
    citationJsFails();
    mockFetch.mockImplementation(
      routeFetch({ [DOI_RA_URL]: timeout(), [CROSSREF_API_URL]: jsonResponse({}, 404) })
    );

    const result = await fetchDoi(JALC_DOI);

    expect(result.error).toBe(
      `Crossref API responded with status 404 for DOI ${JALC_DOI}; doi.org could not tell its registration agency (no answer within 10 seconds)`
    );
  });
});

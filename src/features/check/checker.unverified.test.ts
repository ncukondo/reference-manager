/**
 * What `ref check` says about a reference that a source could not check (#192), with the real clients
 * and `fetch` replaced: nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CROSSREF_API_URL,
  DOI_ORG_URL,
  DOI_RA_URL,
  JALC_API_URL,
  JALC_DOI,
  type MockResponse,
  doiRaNotFound,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { type CheckConfig, checkReference } from "./checker.js";

vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({ acquire: () => Promise.resolve() }),
}));

const PMID = "12345678";
const ESUMMARY_URL = "https://eutils.ncbi.nlm.nih.gov/";
const PMC_URL = "https://pmc.ncbi.nlm.nih.gov/";
const BOTH = ["metadata", "updates"];

type Answer = MockResponse | Error;
/** The answers of two services by name, the status and what is unverified */
type Case = [string, string | undefined, string, object[]];

const esummary = (record: object) => jsonResponse({ result: { uids: [PMID], [PMID]: record } });
const down = { ...jsonResponse({}, 503), statusText: "Service Unavailable" };
const limited = { ...jsonResponse({}, 429), statusText: "Too Many Requests" };
const brokenJson: MockResponse = {
  ok: true,
  status: 200,
  json: async () => JSON.parse("<html>"),
};
const offline = new Error("getaddrinfo ENOTFOUND");
const timedOut = new DOMException("The operation was aborted due to timeout", "TimeoutError");

const crossref: Record<string, Answer> = {
  clean: jsonResponse({ message: { title: ["Title"], type: "journal-article" } }),
  retracted: jsonResponse({
    message: {
      title: ["Title"],
      type: "journal-article",
      "updated-by": [{ type: "retraction", DOI: "10.1234/notice" }],
    },
  }),
  notHeld: jsonResponse({}, 404),
  emptyRecord: jsonResponse({ message: {} }),
  down,
  limited,
  brokenJson,
  offline,
  timedOut,
};
const agency: Record<string, Answer> = {
  jalc: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
  datacite: jsonResponse(doiRaResponse(JALC_DOI, "DataCite")),
  crossref: jsonResponse(doiRaResponse(JALC_DOI, "Crossref")),
  notRegistered: jsonResponse(doiRaNotFound(JALC_DOI)),
  unknown: jsonResponse([{ DOI: JALC_DOI, status: "Unknown" }]),
  unknownRa: jsonResponse(doiRaResponse(JALC_DOI, "Unknown")),
  down,
  limited,
  brokenJson,
  offline,
  timedOut,
};
const pubmed: Record<string, Answer> = {
  clean: esummary({ pubtype: ["Journal Article"] }),
  retracted: esummary({ pubtype: ["Retracted Publication"] }),
  notHeld: esummary({ error: "cannot get document summary" }),
  emptyRecord: esummary({}),
  noPubtype: esummary({ title: "Title" }),
  down,
  limited,
  brokenJson,
  offline,
};
const citation: Record<string, Answer> = {
  clean: jsonResponse({ id: `pmid:${PMID}`, type: "article-journal", title: "Title" }),
  differs: jsonResponse({ id: `pmid:${PMID}`, type: "article-journal", title: "Other thing" }),
  notHeld: jsonResponse([]),
  down,
};

/** The records of the agencies, with which the metadata agrees (#194) */
const records = {
  [JALC_API_URL]: jsonResponse({ data: { title_list: [{ title: "Title" }] } }),
  [DOI_ORG_URL]: jsonResponse({ title: "Title" }),
};
const onlyUpdates = { parts: ["updates"], reason: "other_agency" };

const fetchMock = vi.fn();

function answer(routes: Record<string, Answer | undefined>): void {
  const given = Object.entries(routes).filter((route): route is [string, Answer] => !!route[1]);
  fetchMock.mockImplementation(routeFetch(Object.fromEntries(given)));
}

function requestsTo(prefix: string): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).startsWith(prefix)).length;
}

const item = (ids: Partial<CslItem>): CslItem =>
  ({
    id: "ref",
    type: "article-journal",
    title: "Title",
    custom: { uuid: "u" },
    ...ids,
  }) as CslItem;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a reference with a DOI only", () => {
  const cases: Case[] = [
    // Crossref, doi.org's agency, status, unverified
    ["clean", undefined, "ok", []],
    ["retracted", undefined, "warning", []],
    ["notHeld", "jalc", "unverified", [{ ...onlyUpdates, agency: "JaLC" }]],
    ["notHeld", "datacite", "unverified", [{ ...onlyUpdates, agency: "DataCite" }]],
    ["notHeld", "notRegistered", "unverified", [{ reason: "not_found" }]],
    ["notHeld", "crossref", "unverified", [{ reason: "service_failed", service: "crossref" }]],
    ["notHeld", "unknown", "unverified", [{ reason: "service_failed", service: "doi.org" }]],
    ...["unknownRa", "down", "limited", "brokenJson", "offline", "timedOut"].map(
      (ra): Case => [
        "notHeld",
        ra,
        "unverified",
        [{ reason: "service_failed", service: "doi.org" }],
      ]
    ),
    ...["emptyRecord", "limited", "brokenJson"].map(
      (answer): Case => [
        answer,
        undefined,
        "unverified",
        [{ reason: "service_failed", service: "crossref" }],
      ]
    ),
    ["down", undefined, "unverified", [{ reason: "service_failed", service: "crossref" }]],
    ["offline", undefined, "unverified", [{ reason: "service_failed", service: "crossref" }]],
    ["timedOut", undefined, "unverified", [{ reason: "service_failed", service: "crossref" }]],
  ];

  it.each(cases)("Crossref %s, agency %s: %s", async (fromCrossref, ra, status, unverified) => {
    answer({
      [CROSSREF_API_URL]: crossref[fromCrossref],
      [DOI_RA_URL]: ra && agency[ra],
      ...records,
    } as never);

    const result = await checkReference(item({ DOI: JALC_DOI }));

    expect(result.status).toBe(status);
    expect(result.unverified ?? []).toMatchObject(
      unverified.map((entry) => ({ source: "crossref", parts: BOTH, ...entry }))
    );
    expect(result.unverified ?? []).toHaveLength(unverified.length);
    // Only a source that answered was checked
    const isOfAgency = ra === "jalc" || ra === "datacite";
    expect(result.checkedSources).toEqual(
      isOfAgency ? ["agency"] : unverified.length === 0 ? ["crossref"] : []
    );
    expect(requestsTo(DOI_RA_URL)).toBe(ra ? 1 : 0);
    // One more for the record of the agency
    expect(fetchMock).toHaveBeenCalledTimes(1 + (ra ? 1 : 0) + (isOfAgency ? 1 : 0));
  });

  it("names the agency, or the service and why it failed", async () => {
    const messageFor = async (routes: Record<string, Answer | undefined>, config?: CheckConfig) => {
      answer(routes);
      const { unverified } = await checkReference(item({ DOI: JALC_DOI }), config);
      return unverified?.map(({ message }) => message);
    };

    const jalc = { [CROSSREF_API_URL]: crossref.notHeld, [DOI_RA_URL]: agency.jalc, ...records };
    expect(await messageFor(jalc)).toEqual([
      "Not covered by Crossref: updates such as retractions. The DOI is registered with another agency, JaLC. The metadata is the same as in its record",
    ]);
    expect(await messageFor(jalc, { metadata: false })).toEqual([
      "Not covered by Crossref: updates such as retractions. The DOI is registered with another agency, JaLC",
    ]);
    expect(await messageFor({ [CROSSREF_API_URL]: crossref.down })).toEqual([
      "Not checked with Crossref: metadata and updates such as retractions. Crossref API returned 503 Service Unavailable",
    ]);
    expect(await messageFor({ ...jalc, [DOI_RA_URL]: agency.down })).toEqual([
      `Not checked with Crossref: metadata and updates such as retractions. Crossref does not hold DOI ${JALC_DOI}, and doi.org could not tell its registration agency (status 503)`,
    ]);
    expect(await messageFor({ ...jalc, [DOI_RA_URL]: agency.notRegistered })).toEqual([
      `Not checked with Crossref: metadata and updates such as retractions. DOI ${JALC_DOI} is not registered (doi.org: DOI does not exist)`,
    ]);
  });

  it("gives the unverified parts without metadata for --no-metadata", async () => {
    answer({ [CROSSREF_API_URL]: crossref.down });
    const result = await checkReference(item({ DOI: JALC_DOI }), { metadata: false });
    expect(result.unverified).toMatchObject([{ parts: ["updates"] }]);
  });
});

describe("a reference with a PMID only", () => {
  const cases: Case[] = [
    // esummary, citation record, status, unverified
    ["clean", "clean", "ok", []],
    ["retracted", "clean", "warning", []],
    ["clean", "down", "unverified", [{ reason: "service_failed", parts: ["metadata"] }]],
    ["clean", "notHeld", "unverified", [{ reason: "not_found", parts: ["metadata"] }]],
    ["retracted", "down", "warning", [{ reason: "service_failed", parts: ["metadata"] }]],
    ["down", "clean", "unverified", [{ reason: "service_failed", parts: ["updates"] }]],
    ["down", "differs", "warning", [{ reason: "service_failed", parts: ["updates"] }]],
    [
      "down",
      "down",
      "unverified",
      [
        { reason: "service_failed", parts: ["updates"] },
        { reason: "service_failed", parts: ["metadata"] },
      ],
    ],
    ...["emptyRecord", "noPubtype", "limited", "brokenJson", "offline"].map(
      (answer): Case => [
        answer,
        "clean",
        "unverified",
        [{ reason: "service_failed", parts: ["updates"] }],
      ]
    ),
    // Nothing to compare with: not asked
    ["notHeld", undefined, "unverified", [{ reason: "not_found", parts: BOTH }]],
  ];

  it.each(cases)("PubMed %s, record %s: %s", async (summary, record, status, unverified) => {
    answer({ [ESUMMARY_URL]: pubmed[summary], [PMC_URL]: record && citation[record] } as never);

    const result = await checkReference(item({ PMID }));

    expect(result.status).toBe(status);
    expect(result.unverified ?? []).toMatchObject(
      unverified.map((entry) => ({ source: "pubmed", ...entry }))
    );
    expect(result.unverified ?? []).toHaveLength(unverified.length);
  });

  it("does not ask for the record after a timeout", async () => {
    answer({ [ESUMMARY_URL]: timedOut });
    const result = await checkReference(item({ PMID }));
    expect(result.unverified).toMatchObject([
      {
        reason: "service_failed",
        parts: BOTH,
        error: `PubMed did not answer within 10 seconds for PMID ${PMID}`,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("words a timeout of the record in the same way", async () => {
    answer({ [ESUMMARY_URL]: pubmed.clean, [PMC_URL]: timedOut });
    const result = await checkReference(item({ PMID }));
    expect(result.unverified?.map(({ message }) => message)).toEqual([
      `Not checked with PubMed: metadata. PubMed did not answer within 10 seconds for PMID ${PMID}`,
    ]);
  });

  it("names a malformed PMID as the problem, and asks nothing", async () => {
    const result = await checkReference(item({ PMID: "PMC123" }));
    expect(result.status).toBe("unverified");
    expect(result.unverified).toEqual([
      {
        source: "pubmed",
        parts: BOTH,
        reason: "invalid_identifier",
        message:
          'Not checked with PubMed: metadata and updates such as retractions. "PMC123" is not a PMID (a number such as 12345678)',
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not ask for the record with --no-metadata", async () => {
    answer({ [ESUMMARY_URL]: pubmed.clean });
    const result = await checkReference(item({ PMID }), { metadata: false });
    expect(result.status).toBe("ok");
    expect(result).not.toHaveProperty("unverified");
  });
});

describe("a reference with a DOI and a PMID", () => {
  const cases: [string, string, string, string[], string[]][] = [
    // Crossref, PubMed, status, findings, reasons
    ["clean", "clean", "ok", [], []],
    ["down", "clean", "unverified", [], ["service_failed"]],
    ["down", "retracted", "warning", ["retracted"], ["service_failed"]],
    ["down", "down", "unverified", [], ["service_failed", "service_failed"]],
    ["notHeld", "clean", "unverified", [], ["other_agency"]],
    ["notHeld", "retracted", "warning", ["retracted"], ["other_agency"]],
    ["notHeld", "down", "unverified", [], ["other_agency", "service_failed"]],
    ["clean", "down", "unverified", [], ["service_failed"]],
    ["clean", "notHeld", "unverified", [], ["not_found"]],
    ["retracted", "down", "warning", ["retracted"], ["service_failed"]],
  ];

  it.each(cases)("Crossref %s, PubMed %s: %s", async (c, p, status, findings, reasons) => {
    answer({
      [CROSSREF_API_URL]: crossref[c],
      [DOI_RA_URL]: agency.jalc,
      [ESUMMARY_URL]: pubmed[p],
      ...records,
    });

    const result = await checkReference(item({ DOI: JALC_DOI, PMID }));

    expect(result.status).toBe(status);
    expect(result.findings.map(({ type }) => type)).toEqual(findings);
    expect((result.unverified ?? []).map(({ reason }) => reason)).toEqual(reasons);
  });

  it("leaves the metadata to Crossref: a PubMed failure concerns the updates only", async () => {
    answer({ [CROSSREF_API_URL]: crossref.clean, [ESUMMARY_URL]: pubmed.down });
    const result = await checkReference(item({ DOI: JALC_DOI, PMID }));
    expect(result.unverified).toMatchObject([{ source: "pubmed", parts: ["updates"] }]);
    expect(result.checkedSources).toEqual(["crossref"]);
  });
});

it.each([
  ["no fields to compare", { DOI: JALC_DOI }, ["metadata"], "unverified"],
  [
    "updates that are a text",
    { title: ["Title"], type: "journal-article", "updated-by": "x" },
    ["updates"],
    "unverified",
  ],
  [
    "relations that are a text beside a retraction",
    {
      title: ["Title"],
      type: "journal-article",
      relation: "x",
      "updated-by": [{ type: "retraction" }],
    },
    ["updates"],
    "warning",
  ],
])("is not ok for a Crossref record with %s", async (_name, message, parts, status) => {
  answer({ [CROSSREF_API_URL]: jsonResponse({ message }) });
  const result = await checkReference(item({ DOI: JALC_DOI }));
  expect(result.status).toBe(status);
  expect(result.unverified).toMatchObject([
    { reason: "service_failed", service: "crossref", parts },
  ]);
  expect(result.checkedSources).toEqual(["crossref"]);
});

it("keeps a retraction when the comparison of the metadata throws", async () => {
  const broken = {
    title: [{ not: "text" }],
    "updated-by": [{ type: "retraction", DOI: "10.1/n" }],
  };
  answer({ [CROSSREF_API_URL]: jsonResponse({ message: broken }) });

  const result = await checkReference(item({ DOI: "10.1234/x" }));

  expect(result.status).toBe("warning");
  expect(result.findings).toMatchObject([{ type: "retracted" }]);
  expect(result.unverified).toMatchObject([{ reason: "check_failed", parts: ["metadata"] }]);
});

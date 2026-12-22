/**
 * What `ref check` keeps of the previous result when a source does not answer (#192), with the real
 * checker and `fetch` replaced: nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import {
  CROSSREF_API_URL,
  DOI_RA_URL,
  type MockResponse,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { type CheckOperationOptions, checkReferences } from "./check.js";

vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({ acquire: () => Promise.resolve() }),
}));

const DOI = "10.1234/a";
const PMID = "12345678";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const YESTERDAY = daysAgo(1);

const down = { ...jsonResponse({}, 503), statusText: "Service Unavailable" };
const record = (fields: object = {}) =>
  jsonResponse({ message: { DOI, title: ["Title"], type: "journal-article", ...fields } });
const crossref = {
  clean: record(),
  retracted: record({ "updated-by": [{ type: "retraction", DOI: "10.1234/notice" }] }),
  outdated: record({ volume: "2" }),
  notHeld: jsonResponse({}, 404),
  down,
};
const esummary = (pubtype: string[]) =>
  jsonResponse({ result: { [PMID]: { uid: PMID, pubtype } } });
const pubmed = { clean: esummary([]), retracted: esummary(["Retracted Publication"]), down };

type Check = NonNullable<NonNullable<CslItem["custom"]>["check"]>;
type Finding = Check["findings"][number];

const byCrossref: Finding = {
  type: "retracted",
  message: "This article was retracted",
  details: { retraction_doi: "10.1234/notice" },
  sources: { crossref: DOI },
};
const byPubmed: Finding = {
  type: "retracted",
  message: "Retracted in PubMed",
  sources: { pubmed: PMID },
};
/** As version 0.39.0 saved it */
const legacy: Finding = { type: "retracted", message: "This article was retracted" };
const outdated: Finding = {
  type: "metadata_outdated",
  message: "Remote metadata has been updated since import",
  details: { updated_fields: ["volume"] },
  sources: { crossref: DOI },
};

const previous = (...findings: Finding[]): Check => ({
  checked_at: YESTERDAY,
  status: findings[0]?.type ?? "ok",
  findings,
});

let library: InMemoryLibrary;
const fetchMock = vi.fn();

function reference(ids: Partial<CslItem>, check?: Check): void {
  const custom = { uuid: uuidOf("1"), ...(check && { check }) };
  library = new InMemoryLibrary([
    { id: "ref", type: "article-journal", title: "Title", ...ids, custom } as CslItem,
  ]);
}

async function check(
  answers: { crossref?: MockResponse; pubmed?: MockResponse },
  options: CheckOperationOptions = { skipDays: 0 }
) {
  fetchMock.mockImplementation(
    routeFetch({
      ...(answers.crossref && { [CROSSREF_API_URL]: answers.crossref }),
      ...(answers.pubmed && { "https://eutils.ncbi.nlm.nih.gov/": answers.pubmed }),
      [DOI_RA_URL]: jsonResponse(doiRaResponse(DOI, "JaLC")),
    })
  );
  const { results } = await checkReferences(library, { all: true, ...options });
  return results[0];
}

const saved = () => library.items[0]?.custom?.check;
const savedTypes = () => saved()?.findings.map(({ type }) => type);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a failure after an earlier ok", () => {
  it("saves a retraction in PubMed although Crossref failed, and asks again", async () => {
    reference({ DOI, PMID }, previous());

    const result = await check({ crossref: down, pubmed: pubmed.retracted });

    expect(result?.status).toBe("warning");
    expect(saved()).toMatchObject({
      status: "retracted",
      findings: [{ type: "retracted", sources: { pubmed: PMID } }],
      unverified: [{ reason: "service_failed", source: "crossref" }],
    });
    expect(saved()?.checked_at).not.toBe(YESTERDAY);

    // With the default --days
    const next = await check({ crossref: crossref.clean, pubmed: pubmed.retracted }, {});
    expect(next?.status).toBe("warning");
    expect(saved()).toMatchObject({ status: "retracted" });
    expect(saved()).not.toHaveProperty("unverified");
    expect((await check({}, {}))?.status).toBe("skipped");
  });

  it("does not leave ok, and asks again with the default --days until it is answered", async () => {
    reference({ DOI }, previous());

    expect((await check({ crossref: down }))?.status).toBe("unverified");
    expect(saved()).toMatchObject({
      status: "unverified",
      findings: [],
      unverified: [{ error: expect.stringContaining("503") }],
    });

    expect((await check({ crossref: down }, {}))?.status).toBe("unverified");
    expect((await check({ crossref: crossref.clean }, {}))?.status).toBe("ok");
    expect(saved()).toEqual({ checked_at: expect.any(String), status: "ok", findings: [] });
    expect((await check({}, {}))?.status).toBe("skipped");
  });

  it("saves nothing with --no-save", async () => {
    reference({ DOI }, previous());
    await check({ crossref: down }, { skipDays: 0, save: false });
    expect(saved()).toEqual(previous());
  });
});

describe("an earlier finding", () => {
  it("stays when its source fails, and says since when", async () => {
    reference({ DOI }, previous(byCrossref));

    const result = await check({ crossref: down });

    expect(result).toMatchObject({
      status: "warning",
      findings: [{ details: { retractionDoi: "10.1234/notice" }, keptFrom: YESTERDAY }],
      unverified: [{ reason: "service_failed" }],
    });
    expect(saved()).toMatchObject({
      status: "retracted",
      findings: [{ ...byCrossref, kept_from: YESTERDAY }],
      unverified: [{ reason: "service_failed" }],
    });

    // Again and again, with the date of the check that found it
    await check({ crossref: down }, {});
    expect(saved()?.findings).toEqual([{ ...byCrossref, kept_from: YESTERDAY }]);
  });

  it("goes when its source answers without it", async () => {
    reference({ DOI }, previous(byCrossref));
    await check({ crossref: down });
    expect((await check({ crossref: crossref.clean }, {}))?.status).toBe("ok");
    expect(saved()).toEqual({ checked_at: expect.any(String), status: "ok", findings: [] });
  });

  it("is replaced, not doubled, when its source finds it again", async () => {
    reference({ DOI }, previous(byCrossref));
    await check({ crossref: down });
    await check({ crossref: crossref.retracted }, {});
    expect(savedTypes()).toEqual(["retracted"]);
    expect(saved()?.findings[0]).not.toHaveProperty("kept_from");
  });

  it("is not hidden by a lesser one of another source", async () => {
    reference({ DOI, PMID }, previous(byPubmed));

    const result = await check({ crossref: crossref.outdated, pubmed: down });

    expect(result?.findings.map(({ type }) => type)).toEqual(["metadata_outdated", "retracted"]);
    expect(savedTypes()).toEqual(["metadata_outdated", "retracted"]);
    expect(saved()?.status).toBe("retracted");
  });

  it("of two sources stays for the one that did not answer", async () => {
    reference({ DOI, PMID });
    await check({ crossref: crossref.retracted, pubmed: pubmed.retracted });
    expect(saved()?.findings).toMatchObject([{ sources: { crossref: DOI, pubmed: PMID } }]);

    await check({ crossref: crossref.clean, pubmed: down });
    expect(saved()?.findings).toMatchObject([{ sources: { pubmed: PMID } }]);
    expect(saved()?.findings[0]?.sources).not.toHaveProperty("crossref");

    await check({ crossref: down, pubmed: pubmed.clean }, {});
    expect(savedTypes()).toEqual([]);
    expect(saved()?.status).toBe("unverified");
  });

  it("stays when Crossref no longer holds the DOI, and --days applies", async () => {
    reference({ DOI }, previous(byCrossref));
    await check({ crossref: crossref.notHeld });
    expect(saved()).toMatchObject({
      status: "retracted",
      unverified: [{ reason: "other_agency" }],
    });
    expect((await check({}, {}))?.status).toBe("skipped");
  });

  it("goes when the DOI is another one: it was about another work", async () => {
    reference({ DOI: "10.1234/b" }, previous(byCrossref));
    await check({ crossref: down });
    expect(saved()).toMatchObject({ status: "unverified", findings: [] });
  });

  it("stays when the DOI differs only in case, or was removed", async () => {
    reference({ DOI: DOI.toUpperCase() }, previous(byCrossref));
    await check({ crossref: down });
    expect(savedTypes()).toEqual(["retracted"]);

    reference({ PMID }, previous(byCrossref));
    await check({ pubmed: pubmed.clean }, { skipDays: 0, metadata: false });
    expect(savedTypes()).toEqual(["retracted"]);
  });

  it("of the metadata stays with --no-metadata, and goes with the next comparison", async () => {
    reference({ DOI }, previous(outdated));
    await check({ crossref: crossref.clean }, { skipDays: 0, metadata: false });
    expect(saved()).toMatchObject({
      status: "metadata_outdated",
      findings: [{ kept_from: YESTERDAY }],
    });
    await check({ crossref: crossref.clean });
    expect(saved()?.status).toBe("ok");
  });

  it("is taken from the library as it is when the result is saved", async () => {
    reference({ DOI }, previous());
    fetchMock.mockImplementation(async () => {
      // Another command saves a retraction while Crossref is asked
      library.changeExternally((draft) => {
        const custom = { check: previous(byCrossref) };
        draft.update(library.items[0] as CslItem, { custom } as Partial<CslItem>);
      });
      return down;
    });
    await checkReferences(library, { all: true, skipDays: 0 });
    expect(savedTypes()).toEqual(["retracted"]);
  });
});

describe("a finding of 0.39.0 or before, without its source", () => {
  it("stays while a source fails, whichever it is", async () => {
    for (const answers of [
      { crossref: down, pubmed: pubmed.clean },
      { crossref: crossref.clean, pubmed: down },
      { crossref: down, pubmed: down },
    ]) {
      reference({ DOI, PMID }, previous(legacy));
      await check(answers);
      expect(saved()).toMatchObject({
        status: "retracted",
        findings: [{ type: "retracted", kept_from: YESTERDAY }],
      });
    }
  });

  it("goes when all sources that know the reference have answered", async () => {
    reference({ DOI, PMID }, previous(legacy));
    await check({ crossref: crossref.clean, pubmed: pubmed.clean });
    expect(saved()?.status).toBe("ok");

    reference({ DOI, PMID }, previous(legacy));
    await check({ crossref: crossref.notHeld, pubmed: pubmed.clean });
    expect(saved()).toMatchObject({ status: "unverified", findings: [] });
  });

  it("stays when no source knows the reference", async () => {
    reference({ DOI }, previous(legacy));
    await check({ crossref: crossref.notHeld });
    expect(savedTypes()).toEqual(["retracted"]);
  });
});

it("copes with a hand-edited check", async () => {
  const odd = {
    ...previous({
      ...outdated,
      details: { field_diffs: "x", updated_fields: 1 },
      sources: "crossref",
    }),
    unverified: ["x", null, { reason: "service_failed" }],
  };
  reference({ DOI }, odd as Check);
  const result = await check({ crossref: down }, {});
  expect(result?.findings).toMatchObject([{ type: "metadata_outdated", details: {} }]);
  expect(result?.findings[0]?.details).toEqual({});
});

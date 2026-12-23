/**
 * What `ref check` says about each update type of Crossref (#199), with the real client and `fetch`
 * replaced: nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CROSSREF_API_URL, jsonResponse, routeFetch } from "../../../test-fixtures/jalc-doi.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { checkReference } from "./checker.js";

vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({ acquire: () => Promise.resolve() }),
}));

const PMID = "12345678";
const NOTICE = "10.1234/notice";
const updated = { "date-parts": [[2024, 6, 1]] };
const fetchMock = vi.fn();

async function check(fields: object, pubtype?: string[]) {
  const message = { DOI: "10.1234/x", title: ["Title"], type: "journal-article", ...fields };
  fetchMock.mockImplementation(
    routeFetch({
      [CROSSREF_API_URL]: jsonResponse({ message }),
      "https://eutils.ncbi.nlm.nih.gov/": jsonResponse({ result: { [PMID]: { pubtype } } }),
    })
  );
  const item = { id: "ref", type: "article-journal", title: "Title", DOI: "10.1234/x" };
  return checkReference({ ...item, ...(pubtype && { PMID }) } as CslItem);
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const retraction = { retractionDoi: NOTICE, retractionDate: "2024-06-01" };

describe("updates of the reference that are findings", () => {
  it.each([
    ["retraction", "retracted", "This article was retracted on 2024-06-01", retraction],
    ["withdrawal", "withdrawn", "This article was withdrawn on 2024-06-01", retraction],
    ["removal", "removed", "This article was removed by its publisher on 2024-06-01", retraction],
    [
      "partial_retraction",
      "partially_retracted",
      "Part of this article was retracted on 2024-06-01",
      retraction,
    ],
    ["expression_of_concern", "concern", "Expression of concern issued on 2024-06-01", retraction],
    [
      "new_version",
      "version_changed",
      `New version available: ${NOTICE}`,
      { newDoi: NOTICE, updateType: "new_version" },
    ],
    [
      "new_edition",
      "version_changed",
      `New edition available: ${NOTICE}`,
      { newDoi: NOTICE, updateType: "new_edition" },
    ],
  ])("%s is a finding %s", async (type, finding, message, details) => {
    const result = await check({ "updated-by": [{ type, DOI: NOTICE, updated }] });
    expect(result).toMatchObject({ status: "warning", checkedSources: ["crossref"] });
    expect(result.findings).toEqual([
      { type: finding, message, details, sources: { crossref: "10.1234/x" } },
    ]);
    expect(result).not.toHaveProperty("notices");
  });

  it("need neither a DOI nor a date", async () => {
    const types = ["withdrawal", "new_version"];
    const { findings } = await check({ "updated-by": types.map((type) => ({ type })) });
    expect(findings.map(({ message }) => message)).toEqual([
      "This article was withdrawn",
      "New version available",
    ]);
  });
});

describe("updates of the reference that are notices", () => {
  it.each([
    ["addendum", "Addendum published on 2024-06-01"],
    ["clarification", "Clarification published on 2024-06-01"],
    ["correction", "Correction published on 2024-06-01"],
    ["corrigendum", "Corrigendum published on 2024-06-01"],
    ["erratum", "Erratum published on 2024-06-01"],
    ["something_new", 'Update of the type "something_new" published on 2024-06-01'],
    ["constructor", 'Update of the type "constructor" published on 2024-06-01'],
  ])("%s leaves the reference ok", async (type, message) => {
    const result = await check({ "updated-by": [{ type, DOI: NOTICE, updated }] });
    expect(result).toMatchObject({ status: "ok", findings: [] });
    expect(result.notices).toEqual([{ type, message, doi: NOTICE, date: "2024-06-01" }]);
  });

  it("do not hide a finding", async () => {
    const types = ["correction", "withdrawal"];
    const result = await check({ "updated-by": types.map((type) => ({ type })) });
    expect(result.status).toBe("warning");
    expect(result.findings).toMatchObject([{ type: "withdrawn" }]);
    expect(result.notices).toEqual([{ type: "correction", message: "Correction published" }]);
  });
});

it.each(["retraction", "withdrawal", "new_version", "correction"])(
  "says nothing of a reference that is itself the notice of a %s",
  async (type) => {
    const result = await check({ "update-to": [{ type, DOI: "10.1234/other", updated }] });
    expect(result).toMatchObject({ status: "ok", findings: [] });
    expect(result).not.toHaveProperty("notices");
  }
);

describe("an update under the reference's own DOI", () => {
  const own = (type: string) => ({ "update-to": [{ type, DOI: "10.1234/X", updated }] });

  it.each([
    ["retraction", "retracted"],
    ["withdrawal", "withdrawn"],
    ["partial_retraction", "partially_retracted"],
  ])("is found: %s", async (type, finding) => {
    const { status, findings } = await check(own(type));
    expect(status).toBe("warning");
    expect(findings).toMatchObject([{ type: finding }]);
  });

  it.each([
    ["correction", "Correction published on 2024-06-01"],
    ["new_version", "New version published under the same DOI on 2024-06-01"],
    ["new_edition", "New edition published under the same DOI on 2024-06-01"],
  ])("is a notice, as there is no other work to go to: %s", async (type, message) => {
    const { status, notices } = await check(own(type));
    expect(status).toBe("ok");
    expect(notices).toMatchObject([{ type, message }]);
  });
});

it("does not make up a day for a date without one", async () => {
  const update = { type: "retraction", updated: { "date-parts": [[2024]] } };
  const { findings } = await check({ "updated-by": [update] });
  expect(findings[0]?.message).toBe("This article was retracted in 2024");
});

it("says nothing of the notice of a retraction or concern in PubMed", async () => {
  const types = ["Retraction of Publication", "Retraction Notice", "Expression of Concern"];
  expect(await check({}, types)).toMatchObject({ status: "ok", findings: [] });
});

describe("a preprint", () => {
  const PUBLISHED = "10.5678/published";
  const relation = { "is-preprint-of": [{ "id-type": "doi", id: PUBLISHED }] };
  const finding = {
    type: "version_changed",
    message: `Published version available: ${PUBLISHED}`,
    details: { newDoi: PUBLISHED },
    sources: { crossref: "10.1234/x" },
  };

  it("has a finding for the published version that its record names", async () => {
    expect((await check({ relation })).findings).toEqual([finding]);
  });

  it("has one finding if an update names the published version, too", async () => {
    const update = { type: "new_version", DOI: PUBLISHED.toUpperCase() };
    expect((await check({ relation, "updated-by": [update] })).findings).toEqual([finding]);
  });

  it("has findings for the published and for a new version", async () => {
    const { findings } = await check({
      relation,
      "updated-by": [{ type: "new_version", DOI: "10.1234/x.v2" }],
    });
    expect(findings.map(({ details }) => details?.newDoi)).toEqual([PUBLISHED, "10.1234/x.v2"]);
  });
});

it("keeps apart what Crossref and PubMed say if it is not the same", async () => {
  const fields = { "updated-by": [{ type: "partial_retraction", DOI: NOTICE }] };
  const { findings } = await check(fields, ["Retracted Publication"]);
  expect(findings).toMatchObject([
    { type: "partially_retracted", sources: { crossref: "10.1234/x" } },
    { type: "retracted", sources: { pubmed: PMID } },
  ]);
});

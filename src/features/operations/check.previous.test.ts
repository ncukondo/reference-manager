/**
 * What `ref check` keeps of the previous result when a source does not answer (#192), with the real
 * checker and `fetch` replaced: nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import {
  CROSSREF_API_URL,
  DOI_RA_URL,
  JALC_API_URL,
  type MockResponse,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { type CheckOperationOptions, checkReferences } from "./check.js";

vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({
    acquire: () => Promise.resolve(),
    pausedUntil: 0,
    pauseUntil: () => {},
  }),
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
      [JALC_API_URL]: jsonResponse({ data: { title_list: [{ title: "Title" }] } }),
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
    expect(saved()).toEqual({
      checked_at: expect.any(String),
      identifiers: { DOI },
      status: "ok",
      findings: [],
    });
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
    expect(saved()).toEqual({
      checked_at: expect.any(String),
      identifiers: { DOI },
      status: "ok",
      findings: [],
    });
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

  it("stays when the DOI differs only in case", async () => {
    reference({ DOI: DOI.toUpperCase() }, previous(byCrossref));
    await check({ crossref: down });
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

  it("of a difference only in notation goes with the next comparison (#209)", async () => {
    const message = {
      DOI,
      title: ["TITLE."],
      "container-title": ["Medical Teacher"],
      volume: "13",
    };
    const record = jsonResponse({ status: "ok", message });
    const ids = { DOI, "container-title": "Med. Teach.", volume: "13" };
    reference(ids, { ...previous(outdated), checked_at: new Date().toISOString() });

    // Checked recently: not before --days
    expect((await check({ crossref: record }, {}))?.status).toBe("skipped");
    expect(savedTypes()).toEqual(["metadata_outdated"]);

    const result = await check({ crossref: record });
    expect(result?.status).toBe("ok");
    expect(result?.notationDiffs?.map(({ field }) => field)).toEqual(["title", "container-title"]);
    expect(saved()).toMatchObject({ status: "ok", findings: [] });
    expect(JSON.stringify(saved())).not.toMatch(/notation|Medical Teacher/);
    const { summary } = await checkReferences(library, { all: true, skipDays: 0 });
    expect(summary).toMatchObject({ ok: 1, warnings: 0, notationDifferences: 2 });
  });

  it("whose identifier was removed goes when the other source answers, and stays when it fails", async () => {
    for (const [ids, finding, clean, failed] of [
      [{ DOI }, byPubmed, { crossref: crossref.clean }, { crossref: down }],
      [{ DOI }, byPubmed, { crossref: crossref.clean }, { crossref: crossref.notHeld }],
      [{ PMID }, byCrossref, { pubmed: pubmed.clean }, { pubmed: down }],
    ] as const) {
      const options = { skipDays: 0, metadata: false };
      reference(ids, previous(finding));
      await check(failed, options);
      expect(savedTypes()).toEqual(["retracted"]);
      expect((await check(clean, options))?.status).toBe("ok");
      expect(savedTypes()).toEqual([]);
    }
  });

  it("is one with the same finding of the other source, and keeps both sources", async () => {
    reference({ DOI, PMID });
    await check({ crossref: crossref.retracted, pubmed: pubmed.retracted });
    const text = saved()?.findings[0]?.message;

    // Each source in turn has it while the other fails: always one finding, with Crossref's text
    for (const answers of [
      { crossref: crossref.retracted, pubmed: down },
      { crossref: down, pubmed: pubmed.retracted },
    ]) {
      const result = await check(answers);
      expect(result?.findings).toMatchObject([
        { message: text, details: { retractionDoi: "10.1234/notice" } },
      ]);
      expect(saved()?.findings).toMatchObject([
        { message: text, sources: { crossref: DOI, pubmed: PMID } },
      ]);
    }

    // Crossref takes it back: what is left is PubMed's, in its words
    await check({ crossref: crossref.clean, pubmed: down });
    expect(saved()?.findings).toEqual([
      {
        type: "retracted",
        message: "This article is marked as retracted in PubMed",
        sources: { pubmed: PMID },
        kept_from: expect.any(String),
      },
    ]);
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

it("keeps two retraction notices of Crossref apart when PubMed's finding is kept", async () => {
  const notice = (n: number) => ({ type: "retraction", DOI: `10.1234/notice${n}` });
  const twoNotices = record({ "updated-by": [notice(1), notice(2)] });
  reference({ DOI, PMID }, previous(byPubmed));

  await check({ crossref: twoNotices, pubmed: down });

  expect(saved()?.findings).toMatchObject([
    { details: { retraction_doi: "10.1234/notice1" }, sources: { crossref: DOI, pubmed: PMID } },
    { details: { retraction_doi: "10.1234/notice2" }, sources: { crossref: DOI } },
  ]);
});

describe("a change of the reference while it is checked", () => {
  /** Check with a change by another command while Crossref is asked */
  async function checkDuring(answer: MockResponse, custom: object, ids: Partial<CslItem> = {}) {
    fetchMock.mockImplementation(async () => {
      library.changeExternally((draft) => {
        draft.update(library.items[0] as CslItem, { ...ids, custom } as Partial<CslItem>);
      });
      return answer;
    });
    return checkReferences(library, { all: true, skipDays: 0 });
  }

  it("of the DOI or PMID: the result is not saved, and says why", async () => {
    for (const ids of [{ DOI: "10.1234/b" }, { PMID }]) {
      reference({ DOI }, previous());
      const theirs = { ...previous(byCrossref), checked_at: daysAgo(0) };
      const { notSaved } = await checkDuring(crossref.clean, { check: theirs }, ids);
      expect(notSaved).toEqual([{ id: "ref", reason: "Its DOI or PMID was changed meanwhile" }]);
      expect(saved()).toEqual(theirs);
    }
  });

  it("by another check: its retraction is not replaced by an answer without it", async () => {
    for (const checked_at of [daysAgo(0), daysAgo(0.5)]) {
      reference({ DOI }, previous());
      const theirs = { ...previous(byCrossref), checked_at };
      const { results, notSaved } = await checkDuring(crossref.clean, { check: theirs });
      // The output of this check does not have it, so it says that the library does
      expect(results).toMatchObject([{ status: "ok", findings: [] }]);
      expect(notSaved).toEqual([
        {
          id: "ref",
          kept: ["retracted"],
          reason:
            "Another check saved a finding meanwhile (retracted), which stays in the library. Check again with `--days 0`",
        },
      ]);
      expect(saved()).toMatchObject({
        status: "retracted",
        findings: [{ ...byCrossref, kept_from: checked_at }],
      });
    }
  });

  it("by another check with the same finding, or none: nothing to say", async () => {
    for (const theirs of [previous(byCrossref), previous()]) {
      reference({ DOI }, previous());
      const check = { ...theirs, checked_at: daysAgo(0) };
      const { notSaved } = await checkDuring(crossref.retracted, { check });
      expect(notSaved).toBeUndefined();
      expect(savedTypes()).toEqual(["retracted"]);
    }
  });

  it("of another field: the result is saved as usual", async () => {
    reference({ DOI }, previous(byCrossref));
    await checkDuring(crossref.clean, { tags: ["new"] });
    expect(library.items[0]?.custom).toMatchObject({ tags: ["new"], check: { status: "ok" } });
  });
});

describe("--days", () => {
  it("does not skip a reference whose DOI or PMID was changed, added or removed", async () => {
    for (const ids of [{ DOI: "10.1234/b" }, { DOI, PMID }, { PMID }]) {
      reference({ DOI });
      await check({ crossref: crossref.clean });
      expect((await check({}, {}))?.status).toBe("skipped");
      reference(ids, saved());
      const answers = { crossref: crossref.clean, pubmed: pubmed.clean };
      expect((await check(answers, { metadata: false }))?.status).toBe("ok");
    }
  });

  it("skips one whose saved check does not say what it was about", async () => {
    reference({ DOI }, previous());
    expect((await check({}, {}))?.status).toBe("skipped");
  });

  it("asks again about metadata that could not be compared, also after --no-metadata", async () => {
    reference({ DOI });
    await check({ crossref: down });
    const result = await check({ crossref: crossref.clean }, { skipDays: 0, metadata: false });
    expect(result).toMatchObject({
      status: "unverified",
      unverified: [{ parts: ["metadata"], reason: "service_failed" }],
    });
    expect((await check({ crossref: crossref.clean }, {}))?.status).toBe("ok");
    expect(saved()).not.toHaveProperty("unverified");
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

  it("becomes one with the same finding of a source, and stands for the one that failed", async () => {
    reference({ DOI, PMID }, previous(legacy));
    const result = await check({ crossref: down, pubmed: pubmed.retracted });
    expect(result?.findings).toHaveLength(1);
    expect(saved()?.findings).toMatchObject([
      { message: legacy.message, sources: { crossref: DOI, pubmed: PMID } },
    ]);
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

describe("the update types of Crossref (#199)", () => {
  const updatedBy = (...types: string[]) =>
    record({ "updated-by": types.map((type) => ({ type, DOI: `10.1234/${type}` })) });
  const correction = {
    type: "correction",
    message: "Correction published",
    doi: "10.1234/correction",
  };

  it("saves a withdrawal, keeps it when Crossref fails, and drops it when Crossref answers", async () => {
    reference({ DOI });
    await check({ crossref: updatedBy("correction", "withdrawal") });
    const withdrawn = {
      type: "withdrawn",
      message: "This article was withdrawn",
      details: { retraction_doi: "10.1234/withdrawal" },
      sources: { crossref: DOI },
    };
    expect(saved()).toEqual({
      checked_at: expect.any(String),
      identifiers: { DOI },
      status: "withdrawn",
      findings: [withdrawn],
      notices: [correction],
    });

    const kept = await check({ crossref: down });
    expect(kept).toMatchObject({
      status: "warning",
      findings: [{ type: "withdrawn", keptFrom: expect.any(String) }],
      notices: [correction],
    });
    expect(saved()).toMatchObject({ status: "withdrawn", notices: [correction] });

    expect((await check({ crossref: crossref.clean }))?.status).toBe("ok");
    expect(saved()).not.toHaveProperty("notices");
    expect(savedTypes()).toEqual([]);
  });

  it("saves the kind of a new version, and reads it again", async () => {
    reference({ DOI });
    await check({ crossref: updatedBy("new_edition") });
    expect(saved()?.findings[0]?.details).toEqual({
      new_doi: "10.1234/new_edition",
      update_type: "new_edition",
    });
    const kept = await check({ crossref: down });
    expect(kept?.findings[0]?.details).toEqual({
      newDoi: "10.1234/new_edition",
      updateType: "new_edition",
    });
  });

  it("saves ok with notices, and --days applies", async () => {
    reference({ DOI });
    await check({ crossref: updatedBy("correction") });
    expect(saved()).toMatchObject({ status: "ok", findings: [], notices: [correction] });
    expect((await check({}, {}))?.status).toBe("skipped");
  });

  it("adds what can be read to the notices of the previous check if the rest cannot", async () => {
    reference({ DOI });
    await check({ crossref: updatedBy("correction") });
    const erratum = { type: "erratum", DOI: "10.1234/erratum" };
    const again = { type: "correction", DOI: "10.1234/CORRECTION" };
    const result = await check({ crossref: record({ "updated-by": [erratum, again, null] }) });
    expect(result?.status).toBe("unverified");
    expect(result?.notices?.map(({ type }) => type)).toEqual(["erratum", "correction"]);
  });

  it("drops the notices of another DOI", async () => {
    reference({ DOI });
    await check({ crossref: updatedBy("correction") });
    reference({ DOI: "10.1234/b" }, saved());
    expect(await check({ crossref: down })).not.toHaveProperty("notices");
  });

  it("reads notices of another form in a file edited by hand as none", async () => {
    for (const notices of ["text", [null, { type: "correction" }, { message: 1, type: "x" }]]) {
      reference({ DOI }, { ...previous(), identifiers: { DOI }, notices } as Check);
      expect(await check({ crossref: down })).not.toHaveProperty("notices");
    }
  });

  it("clears the retraction that 0.39.0 saved for the notice of a retraction", async () => {
    reference({ DOI }, previous(legacy));
    const notice = record({ "update-to": [{ type: "retraction", DOI: "10.1234/retracted" }] });
    expect((await check({ crossref: notice }))?.status).toBe("ok");
    expect(saved()).toMatchObject({ status: "ok", findings: [] });
  });

  it("keeps the retraction of PubMed beside a withdrawal in Crossref", async () => {
    reference({ DOI, PMID }, previous(byPubmed));
    await check({ crossref: updatedBy("withdrawal"), pubmed: down });
    expect(savedTypes()).toEqual(["withdrawn", "retracted"]);
    expect(saved()?.status).toBe("retracted");
  });
});

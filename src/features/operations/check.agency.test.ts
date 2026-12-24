/**
 * `ref check` of a DOI of an agency other than Crossref (#194): what it says, saves, keeps and fixes, with
 * the real checker and `fetch` replaced. Nothing reaches the network, and all records are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary, uuidOf } from "../../../test-fixtures/in-memory-library.js";
import {
  CROSSREF_API_URL,
  DOI_ORG_URL,
  DOI_RA_URL,
  JALC_API_URL,
  type MockResponse,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import { formatCheckJsonOutput, formatCheckTextOutput } from "../../cli/commands/check.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { applyFixAction } from "../check/fix-actions.js";
import type { CheckFinding, CheckResult } from "../check/types.js";
import { type CheckOperationOptions, checkReferences } from "./check.js";

vi.mock("../import/rate-limiter.js", () => ({
  getRateLimiter: () => ({
    acquire: () => Promise.resolve(),
    pausedUntil: 0,
    pauseUntil: () => {},
  }),
}));

const DOI = "10.99999/example";
const JA = "架空の教育に関する研究";
const EN = "A study of imaginary education";
const YESTERDAY = new Date(Date.now() - 86_400_000).toISOString();

const jalc = (data: object) => jsonResponse({ data });
const JALC_DATA = {
  content_language: "ja",
  title_list: [{ title: JA }, { title: EN }],
  creator_list: [
    {
      names: [
        { last_name: "見本", first_name: "太郎" },
        { last_name: "Mihon", first_name: "Taro" },
      ],
    },
  ],
  volume: "12",
  first_page: "45",
};
const { title_list: _titles, ...WITHOUT_TITLES } = JALC_DATA;
const ONLY_JA = { ...WITHOUT_TITLES, title_list: [{ title: JA }] };
const FIELDS = {
  title: EN,
  author: [{ family: "Mihon", given: "Taro" }],
  volume: "12",
  page: "45",
};

const down = jsonResponse({}, 500);
const notHeld = jsonResponse({}, 404);

type Check = NonNullable<NonNullable<CslItem["custom"]>["check"]>;
type Answers = {
  crossref?: MockResponse;
  ra?: string;
  jalc?: MockResponse | Error;
  doiOrg?: MockResponse | Error;
};

let library: InMemoryLibrary;
const fetchMock = vi.fn();

function reference(fields: Partial<CslItem> = {}, check?: Check): void {
  const custom = { uuid: uuidOf("1"), ...(check && { check }) };
  library = new InMemoryLibrary([
    { id: "ref", type: "article-journal", DOI, ...FIELDS, ...fields, custom } as CslItem,
  ]);
}

function answer({ crossref = notHeld, ra = "JaLC", jalc: record, doiOrg }: Answers): void {
  fetchMock.mockImplementation(
    routeFetch({
      [CROSSREF_API_URL]: crossref,
      [DOI_RA_URL]: jsonResponse(doiRaResponse(DOI, ra)),
      ...(record && { [JALC_API_URL]: record }),
      ...(doiOrg && { [DOI_ORG_URL]: doiOrg }),
    })
  );
}

async function run(answers: Answers, options: CheckOperationOptions = {}) {
  answer(answers);
  return checkReferences(library, { all: true, skipDays: 0, ...options });
}
const check = async (answers: Answers, options?: CheckOperationOptions) =>
  (await run(answers, options)).results[0] as CheckResult;

const stored = () => library.items[0] as CslItem;
const saved = () => stored().custom?.check as Check;
const asked = (prefix: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url).startsWith(prefix)).length;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  reference();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("without a difference", () => {
  it("stays unverified for the updates only, and says that the metadata is the same", async () => {
    const result = await run({ jalc: jalc(JALC_DATA) });

    expect(result.results[0]).toMatchObject({
      status: "unverified",
      findings: [],
      unverified: [
        { source: "crossref", parts: ["updates"], reason: "other_agency", agency: "JaLC" },
      ],
      checkedSources: ["agency"],
    });
    expect(result.results[0]).not.toHaveProperty("notCompared");
    expect(formatCheckTextOutput(result)).toContain(
      "[UNVERIFIED] ref\n  Not covered by Crossref: updates such as retractions. The DOI is registered with another agency, JaLC. The metadata is the same as in its record\n"
    );
    expect(saved()).toMatchObject({ status: "unverified", unverified: [{ parts: ["updates"] }] });
    // --days applies
    expect((await check({}, { skipDays: 7 })).status).toBe("skipped");
  });

  it("names the fields that were not compared, in the text, the JSON output and the library", async () => {
    const result = await run({ jalc: jalc(ONLY_JA) });

    const notCompared = [{ field: "title", reason: "only_in_japanese" }];
    expect(result.results[0]).toMatchObject({ status: "unverified", findings: [], notCompared });
    expect(formatCheckJsonOutput(result).results[0]).toMatchObject({ notCompared });
    expect(saved()).toMatchObject({ not_compared: notCompared });
    const text = formatCheckTextOutput(result);
    expect(text).toContain("  Not compared: title (the record has it only in Japanese)\n");
    expect(text).toContain("The metadata that could be compared is the same as in its record");
  });

  it("leaves the metadata unverified if no field could be compared", async () => {
    const result = await check({ jalc: jalc({ title_list: [{ title: JA }] }) });
    expect(result).toMatchObject({
      status: "unverified",
      unverified: [{ parts: ["metadata", "updates"], reason: "other_agency" }],
      notCompared: [{ field: "title" }],
      checkedSources: [],
    });
    expect(result.unverified).toHaveLength(1);
    expect(result.unverified?.[0]?.message).toContain("no metadata that could be compared");
  });

  it("asks doi.org for the record of any other agency, without a contact address", async () => {
    const record = { title: EN, author: [{ family: "Mihon", given: "Taro" }], type: "article" };
    const config = { email: "user@example.com" };
    const result = await check({ ra: "DataCite", doiOrg: jsonResponse(record) }, { config });

    expect(result).toMatchObject({ status: "unverified", checkedSources: ["agency"] });
    expect(result.unverified).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
    expect(url).toBe(`https://doi.org/${DOI}`);
    expect(init.headers.Accept).toBe("application/vnd.citationstyles.csl+json");
    expect(JSON.stringify(init.headers)).not.toContain("example.com");
    expect(asked(JALC_API_URL)).toBe(0);
  });

  it("asks no agency with --no-metadata", async () => {
    const result = await check({}, { metadata: false });
    expect(result.unverified).toMatchObject([{ parts: ["updates"], reason: "other_agency" }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("with a difference", () => {
  it.each([
    ["another volume", { volume: "13" }, "metadata_outdated", ["volume"]],
    ["another title", { title: "Cooking with samples" }, "metadata_mismatch", ["title"]],
    ["another Japanese title", { title: "別の話" }, "metadata_mismatch", ["title"]],
  ])("%s is a finding of the agency", async (_name, fields, type, updatedFields) => {
    reference(fields);
    const result = await run({ jalc: jalc(JALC_DATA) });

    expect(result.results[0]).toMatchObject({
      status: "warning",
      findings: [{ type, details: { agency: "JaLC", updatedFields }, sources: { agency: DOI } }],
      unverified: [{ parts: ["updates"], reason: "other_agency" }],
    });
    expect(formatCheckTextOutput(result)).toMatch(
      /Local metadata .*differs from the record of JaLC/
    );
    expect(saved()).toMatchObject({
      status: type,
      findings: [{ details: { agency: "JaLC", agency_fields: updatedFields } }],
    });
    // 0.41.0 would write them in the main language of the record
    expect(saved().findings[0]?.details).not.toHaveProperty("updated_fields");
  });
});

describe("a failure of the agency's service", () => {
  const timedOut = new DOMException("timeout", "TimeoutError");
  const html: MockResponse = { ok: true, status: 200, json: async () => JSON.parse("<html>") };

  it.each([
    ["JaLC", "jalc", { jalc: down }, "JaLC API responded with status 500"],
    ["JaLC", "jalc", { jalc: timedOut }, "JaLC REST API did not answer within 10 seconds"],
    ["JaLC", "jalc", { jalc: jsonResponse({ data: null }) }, "No data returned from JaLC API"],
    ["JaLC", "jalc", { jalc: jalc({}) }, "without readable metadata"],
    ["JaLC", "jalc", { jalc: jsonResponse({}, 429) }, "JaLC API responded with status 429"],
    ["JaLC", "jalc", { jalc: new Error("offline") }, "JaLC REST API request failed"],
    ["DataCite", "doi.org", { doiOrg: jsonResponse({}, 429) }, "doi.org responded with status 429"],
    ["DataCite", "doi.org", { doiOrg: down }, "doi.org responded with status 500"],
    ["DataCite", "doi.org", { doiOrg: jsonResponse([]) }, "doi.org returned no readable record"],
    ["DataCite", "doi.org", { doiOrg: jsonResponse({ DOI }) }, "without readable metadata"],
  ] as [string, string, Answers, string][])(
    "%s: is never a finding, and is asked again (%#)",
    async (ra, service, answers, error) => {
      const result = await check({ ra, ...answers });
      expect(result).toMatchObject({
        status: "unverified",
        findings: [],
        unverified: [
          { source: "crossref", parts: ["updates"], reason: "other_agency", agency: ra },
          { source: "agency", parts: ["metadata"], reason: "service_failed", service, agency: ra },
        ],
        checkedSources: [],
      });
      expect(result.unverified?.[1]?.message).toContain(error);

      // Also after a check without the metadata, whatever --days says
      await check({ ra }, { metadata: false });
      expect(saved().unverified).toMatchObject([
        { reason: "other_agency" },
        { source: "agency", reason: "service_failed", service, agency: ra },
      ]);
      expect((await check({ ra, ...answers }, { skipDays: 7 })).status).toBe("unverified");
    }
  );

  it.each([
    ["JaLC", "jalc", { jalc: notHeld }, "JaLC API responded with status 404"],
    ["JaLC", "jalc", { jalc: jsonResponse({}, 406) }, "JaLC API responded with status 406"],
    ["JaLC", "jalc", { jalc: html }, "JaLC API returned no readable record"],
    ["mEDRA", "doi.org", { doiOrg: notHeld }, "doi.org responded with status 404"],
    ["mEDRA", "doi.org", { doiOrg: jsonResponse({}, 406) }, "doi.org responded with status 406"],
    ["mEDRA", "doi.org", { doiOrg: html }, "doi.org returned no readable record"],
  ] as [string, string, Answers, string][])(
    "%s has no record to give: --days applies (%#)",
    async (ra, service, answers, error) => {
      const entry = {
        source: "agency",
        parts: ["metadata"],
        reason: "no_record",
        service,
        agency: ra,
      };
      const result = await check({ ra, ...answers });
      expect(result).toMatchObject({ status: "unverified", findings: [], checkedSources: [] });
      expect(result.unverified).toMatchObject([
        { source: "crossref", parts: ["updates"], reason: "other_agency" },
        entry,
      ]);
      expect(result.unverified?.[1]?.message).toContain(error);
      expect(result.unverified?.[1]?.message).not.toContain("Unexpected token");
      expect(saved().unverified).toMatchObject([{}, entry]);
      expect((await check({}, { skipDays: 7 })).status).toBe("skipped");
      expect((await check({ ra, ...answers })).status).toBe("unverified");
    }
  );
});

describe("a finding of an earlier check", () => {
  const outdated = async () => {
    reference({ volume: "13" });
    await check({ jalc: jalc(JALC_DATA) });
  };
  const types = () => saved().findings.map(({ type }) => type);

  it("stays while the agency does not answer, or is not asked", async () => {
    await outdated();
    const kept = await check({ jalc: down });
    expect(kept).toMatchObject({
      status: "warning",
      findings: [
        { details: { agency: "JaLC", updatedFields: ["volume"] }, sources: { agency: DOI } },
      ],
    });
    expect(kept.findings[0]?.keptFrom).toBeDefined();
    await check({}, { metadata: false });
    await check({ crossref: down });
    expect(types()).toEqual(["metadata_outdated"]);
  });

  it("goes with the next comparison, also if some fields cannot be compared", async () => {
    await outdated();
    await check({ jalc: jalc({ ...ONLY_JA, volume: "13" }) });
    expect(saved()).toMatchObject({ status: "unverified", findings: [] });
  });

  it("stays if nothing could be compared", async () => {
    await outdated();
    await check({ jalc: jalc({ title_list: [{ title: JA }] }) });
    await check({ jalc: notHeld });
    expect(types()).toEqual(["metadata_outdated"]);
  });

  it("goes if the reference has another DOI now, or Crossref holds the DOI and agrees", async () => {
    await outdated();
    reference({ DOI: "10.99999/other", volume: "13" }, saved());
    await check({ jalc: down });
    expect(types()).toEqual([]);

    await outdated();
    const message = { DOI, title: [EN], volume: "13", type: "journal-article" };
    expect((await check({ crossref: jsonResponse({ message }) })).status).toBe("ok");
    expect(types()).toEqual([]);
  });

  it("does not take a comparison of the metadata for an answer about retractions", async () => {
    const retracted = { type: "retracted", message: "Retracted", sources: { crossref: DOI } };
    const legacy = { type: "retracted", message: "Retracted" };
    for (const finding of [retracted, legacy]) {
      reference({}, { checked_at: YESTERDAY, status: "retracted", findings: [finding] });
      await check({ jalc: jalc(JALC_DATA) });
      expect(types()).toEqual(["retracted"]);
    }
  });

  it("saved by an earlier version, of Crossref or unknown, goes with the comparison", async () => {
    for (const sources of [{ sources: { crossref: DOI } }, {}]) {
      const finding = {
        type: "metadata_outdated",
        message: "Updated",
        details: { updated_fields: ["title"] },
        ...sources,
      };
      reference({}, { checked_at: YESTERDAY, status: finding.type, findings: [finding] });
      await check({ jalc: down });
      expect(types()).toEqual(["metadata_outdated"]);
      await check({ jalc: jalc(JALC_DATA) });
      expect(types()).toEqual([]);
    }
  });
});

describe("--fix", () => {
  const fix = (result: CheckResult) =>
    applyFixAction(
      library,
      stored(),
      result.findings[0] as CheckFinding,
      "update_all_fields",
      undefined,
      {},
      result.notationDiffs,
      "JaLC"
    );

  it("writes what it showed, in the language of the reference", async () => {
    reference({ title: "A study of imaginary educations", volume: "Vol. 12", page: undefined });
    const result = await check({ jalc: jalc(JALC_DATA) });
    expect(result.findings[0]?.details?.fieldDiffs).toEqual([
      { field: "title", local: "A study of imaginary educations", remote: EN },
      { field: "page", local: null, remote: "45" },
    ]);

    expect(await fix(result)).toMatchObject({
      applied: true,
      message: "Updated fields: title, page, volume",
    });
    expect(stored()).toMatchObject(FIELDS);
  });

  it("does not touch a field that was not compared", async () => {
    reference({ volume: "13" });
    const result = await check({ jalc: jalc(ONLY_JA) });
    expect(await fix(result)).toMatchObject({ applied: true, message: "Updated fields: volume" });
    expect(stored()).toMatchObject(FIELDS);
  });

  it("changes a Japanese title only to a Japanese one", async () => {
    reference({ title: "架空の教育に関する調査", author: [{ family: "見本", given: "太郎" }] });
    await fix(await check({ jalc: jalc(JALC_DATA) }));
    expect(stored()).toMatchObject({ title: JA, author: [{ family: "見本", given: "太郎" }] });
  });

  it("writes nothing if the record has changed since it was shown", async () => {
    reference({ volume: "13" });
    const result = await check({ jalc: jalc(JALC_DATA) });
    answer({ jalc: jalc({ ...JALC_DATA, volume: "14" }) });
    expect(await fix(result)).toMatchObject({
      applied: false,
      message: expect.stringContaining("do not differ any more as shown"),
    });
    expect(stored().volume).toBe("13");
  });

  it("takes a finding of an earlier version only for fields that can be compared", async () => {
    const details = { updatedFields: ["title", "volume"] };
    const legacy: CheckFinding = { type: "metadata_outdated", message: "Updated", details };
    reference({ volume: "13" });
    const result = await check({ jalc: down });
    answer({ jalc: jalc(ONLY_JA) });
    expect(await fix({ ...result, findings: [legacy] })).toMatchObject({
      message: "Updated fields: volume",
    });
    expect(stored().title).toBe(EN);
    expect(await fix({ ...result, findings: [legacy] })).toMatchObject({
      applied: false,
      message: "No fields to update",
    });
  });

  it("says why the record could not be had", async () => {
    reference({ volume: "13" });
    const result = await check({ jalc: jalc(JALC_DATA) });
    answer({ jalc: down });
    expect(await fix(result)).toMatchObject({
      applied: false,
      message: `Failed to fetch metadata for DOI ${DOI}: JaLC API responded with status 500 for DOI ${DOI}`,
    });
  });
});

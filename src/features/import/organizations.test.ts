/**
 * Organizations in fetched records, which Crossref gives as `name` (#205). citation-js converts the
 * record as it does doi.org's; only its request is replaced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryLibrary } from "../../../test-fixtures/in-memory-library.js";
import {
  CROSSREF_API_URL,
  DOI_RA_URL,
  JALC_API_RESPONSE,
  JALC_API_URL,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { checkReference } from "../check/checker.js";
import { applyFixAction } from "../check/fix-actions.js";
import { fetchDoi, fetchPmids } from "./fetcher.js";
import { readOrganizations } from "./organizations.js";

const doiOrg = vi.hoisted((): { record: unknown } => ({ record: undefined }));
vi.mock("@citation-js/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@citation-js/core")>();
  class Cite extends actual.Cite {
    static async(): Promise<InstanceType<typeof actual.Cite>> {
      if (!doiOrg.record) throw new Error("Server responded with status code 500");
      return new actual.Cite([doiOrg.record]);
    }
  }
  return { ...actual, Cite };
});
vi.mock("./rate-limiter.js", () => ({
  getRateLimiter: () => ({ acquire: () => Promise.resolve() }),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const DOI = "10.1000/xyz";
const WHO = "World Health Organization";
const who = { name: WHO, sequence: "additional", affiliation: [] };
const smith = { family: "Smith", given: "John", sequence: "first", affiliation: [] };

/** The Crossref REST API and doi.org's agency lookup answer for this work */
function crossrefHas(message: Record<string, unknown>): void {
  mockFetch.mockImplementation(
    routeFetch({
      [DOI_RA_URL]: jsonResponse(doiRaResponse(DOI, "Crossref")),
      [CROSSREF_API_URL]: jsonResponse({ message }),
    })
  );
}

/** Fetch the DOI from doi.org, and from the Crossref REST API when doi.org fails */
async function fetchBothWays(fields: Record<string, unknown>): Promise<CslItem[]> {
  const record = { DOI, type: "journal-article", title: ["T"], ...fields };
  doiOrg.record = record;
  const fromDoiOrg = await fetchDoi(DOI);
  doiOrg.record = undefined;
  crossrefHas(record);
  const fromCrossref = await fetchDoi(DOI);
  return [fromDoiOrg, fromCrossref].map((result) => {
    if (!result.success) throw new Error(result.error);
    return result.item;
  });
}

beforeEach(() => {
  doiOrg.record = undefined;
  mockFetch.mockReset();
  mockFetch.mockImplementation(routeFetch({}));
});

describe("organizations of a DOI", () => {
  it.each([
    ["alone", [who], [{ literal: WHO }]],
    [
      "among persons, in its place",
      [smith, who, { family: "Doe" }],
      [{ family: "Smith", given: "John" }, { literal: WHO }, { family: "Doe" }],
    ],
    [
      "as a person if the entry has a family name",
      [{ ...smith, name: WHO }],
      [{ family: "Smith", given: "John" }],
    ],
    ["with a literal as it is", [{ literal: "WHO", name: WHO }], [{ literal: "WHO" }]],
  ])("are kept as literals: %s", async (_label, author, expected) => {
    for (const item of await fetchBothWays({ author, editor: author })) {
      expect(item.author).toEqual(expected);
      expect(item.editor).toEqual(expected);
    }
  });

  it("are kept in the other name fields", async () => {
    for (const item of await fetchBothWays({ translator: [who], chair: [who] })) {
      expect(item.translator).toEqual([{ literal: WHO }]);
      expect(item.chair).toEqual([{ literal: WHO }]);
    }
  });
});

describe("entries without a usable name", () => {
  it.each([
    ["an empty name", { name: "" }],
    ["a blank name", { name: " \n" }],
    ["a name that is not a string", { name: 1 }],
    ["no name", { sequence: "additional", affiliation: [] }],
  ])("are dropped, and the other authors kept: %s", async (_label, entry) => {
    for (const item of await fetchBothWays({ author: [smith, entry, who], editor: [entry] })) {
      expect(item.author).toEqual([{ family: "Smith", given: "John" }, { literal: WHO }]);
      expect(item).not.toHaveProperty("editor");
    }
  });
});

describe("readOrganizations", () => {
  it("trims a name, and joins its lines", () => {
    const author = [{ name: " World Health\r\n  Organization\n" }];
    expect(readOrganizations({ author })).toEqual({ author: [{ literal: WHO }] });
  });

  it("changes nothing but name fields", () => {
    const record = { funder: [who], institution: [who], title: ["T"], author: "WHO" };
    expect(readOrganizations(record)).toEqual(record);
    expect(readOrganizations("text")).toBe("text");
  });

  it("leaves entries that are not names to the validation", () => {
    const author = [null, "WHO", { family: 1 }];
    expect(readOrganizations({ author })).toEqual({ author });
  });
});

describe("organizations of other sources", () => {
  it("are kept from PubMed", async () => {
    const author = [{ family: "Smith", given: "John" }, { name: WHO }, { literal: "A Group" }];
    mockFetch.mockResolvedValue(jsonResponse([{ id: "pmid:1", type: "article-journal", author }]));
    const [result] = await fetchPmids(["1"], {});
    expect(result?.success && result.item.author).toEqual([
      { family: "Smith", given: "John" },
      { literal: WHO },
      { literal: "A Group" },
    ]);
  });

  it("are kept from JaLC, also with only one part of the name", async () => {
    const creator = (names: Record<string, string>) => ({ names: [{ lang: "ja", ...names }] });
    const data = {
      ...JALC_API_RESPONSE.data,
      creator_list: [creator({ last_name: "架空学会" }), creator({ first_name: "架空委員会" })],
    };
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse({ ...JALC_API_RESPONSE, data }),
      })
    );
    const result = await fetchDoi(DOI);
    expect(result.success && result.item.author).toEqual([
      { family: "架空学会" },
      { literal: "架空委員会" },
    ]);
  });
});

describe("ref check and its --fix", () => {
  it.each([
    ["only organizations", [who]],
    ["organizations and persons", [smith, who]],
    ["a person with a name", [{ ...smith, name: WHO }]],
    ["a name with white space", [{ name: ` ${WHO}\n` }]],
    ["an entry without a usable name", [smith, { name: "" }]],
  ])("find no difference in a reference as it was fetched: %s", async (_label, author) => {
    const [item] = await fetchBothWays({ author });
    const result = await checkReference(item as CslItem);
    expect(result.checkedSources).toEqual(["crossref"]);
    expect(result.findings).toEqual([]);
  });

  it("find no difference between an author without a name and no author", async () => {
    const [item] = await fetchBothWays({ author: [{ name: "" }] });
    const result = await checkReference({ ...(item as CslItem), author: [{}] });
    expect(result.findings).toEqual([]);
  });

  it.each([
    ["all authors", undefined, [who]],
    ["the only author, stored without a name", [{}], [who]],
    [
      "one of the authors, stored without a name",
      [{ family: "Smith", given: "John" }, {}],
      [smith, who],
    ],
    ["one of the authors", [{ family: "Smith", given: "John" }], [smith, who]],
  ])("add organizations that were lost before: %s", async (_label, author, remote) => {
    const [item] = await fetchBothWays({ author: remote });
    const library = new InMemoryLibrary([{ ...(item as CslItem), author }]);
    const stored = async () => (await library.getAll())[0] as CslItem;
    const [finding] = (await checkReference(await stored())).findings;
    expect(finding?.details?.updatedFields).toEqual(["author"]);
    if (!finding) return;

    const result = await applyFixAction(library, await stored(), finding, "update_all_fields");

    expect(result.applied).toBe(true);
    expect((await stored()).author).toEqual(item?.author);
    expect((await checkReference(await stored())).findings).toEqual([]);
  });
});

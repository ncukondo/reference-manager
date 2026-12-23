/**
 * A DOI registered with JaLC is saved as fetched (#118): the real fetcher, importer and library file,
 * with citation-js and fetch replaced so that nothing reaches the network.
 */
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CITATION_JS_ITEM,
  DOI_RA_URL,
  JALC_API_RESPONSE,
  JALC_API_URL,
  JALC_DOI,
  JALC_TITLE,
  doiRaResponse,
  jsonResponse,
  routeFetch,
} from "../../../test-fixtures/jalc-doi.js";
import { Library } from "../../core/library.js";
import { resetRateLimiters } from "../import/rate-limiter.js";
import { addReferences } from "./add.js";

const mockCiteAsync = vi.hoisted(() => vi.fn());
vi.mock("@citation-js/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@citation-js/core")>();
  // Only the DOI lookup is replaced: the parsers keep citation-js
  class Cite extends actual.Cite {
    static async(input: string): Promise<unknown> {
      return mockCiteAsync(input);
    }
  }
  return { ...actual, Cite };
});

vi.mock("../import/cache.js", () => ({
  getPmidFromCache: vi.fn(() => null),
  getDoiFromCache: vi.fn(() => null),
  getIsbnFromCache: vi.fn(() => null),
  getArxivFromCache: vi.fn(() => null),
  cachePmidResult: vi.fn(),
  cacheDoiResult: vi.fn(),
  cacheIsbnResult: vi.fn(),
  cacheArxivResult: vi.fn(),
  resetCache: vi.fn(),
}));

const mockFetch = vi.fn(routeFetch({}));
vi.stubGlobal("fetch", mockFetch);

describe("ref add with a JaLC DOI", () => {
  let testDir: string;
  let libraryPath: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), "add-jalc-doi-"));
    libraryPath = path.join(testDir, "library.json");
    await fs.writeFile(libraryPath, "[]", "utf-8");
    resetRateLimiters();
    mockCiteAsync.mockReset();
    mockFetch.mockReset();
    mockFetch.mockImplementation(routeFetch({}));
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  async function savedItems(): Promise<Record<string, unknown>[]> {
    return JSON.parse(await fs.readFile(libraryPath, "utf-8"));
  }

  const expected = {
    type: "article-journal",
    DOI: JALC_DOI,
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
  };

  it("saves doi.org's record with its Japanese title and names", async () => {
    mockCiteAsync.mockResolvedValueOnce({
      data: [CITATION_JS_ITEM],
      get: () => [CITATION_JS_ITEM],
    });
    const library = await Library.load(libraryPath);

    const result = await addReferences([JALC_DOI], library, {});

    expect(result.failed).toEqual([]);
    expect(result.added).toHaveLength(1);
    expect(result.added[0]?.title).toBe(JALC_TITLE);
    const [saved] = await savedItems();
    expect(saved).toMatchObject(expected);
    expect(saved).not.toHaveProperty("number");
    const [reloaded] = await (await Library.load(libraryPath)).getAll();
    expect(reloaded).toMatchObject(expected);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("saves the JaLC API's record when doi.org fails", async () => {
    mockCiteAsync.mockRejectedValueOnce(new Error("Server responded with status code 500"));
    mockFetch.mockImplementation(
      routeFetch({
        [DOI_RA_URL]: jsonResponse(doiRaResponse(JALC_DOI, "JaLC")),
        [JALC_API_URL]: jsonResponse(JALC_API_RESPONSE),
      })
    );
    const library = await Library.load(libraryPath);

    const result = await addReferences([JALC_DOI], library, {});

    expect(result.failed).toEqual([]);
    const [saved] = await savedItems();
    // The same record as from doi.org
    expect(saved).toMatchObject(expected);
  });
});

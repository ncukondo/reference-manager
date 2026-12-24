/**
 * Responses for a DOI registered with JaLC (Japan Link Center, J-STAGE), for tests that must not reach
 * the network (#118).
 *
 * - `DOI_ORG_CSL`: what doi.org answered to content negotiation, as recorded in issue #118
 * - `CITATION_JS_ITEM`: what citation-js (`Cite.async` + plugin-doi) makes of it, obtained by running
 *   citation-js offline on `DOI_ORG_CSL`: `id` filled in, `ISSN` collapsed to its first element,
 *   `type` still missing
 * - `JALC_API_RESPONSE` (jalc-doi.json): the same article as the JaLC REST API (`/dois/<DOI>`) describes
 *   a record. The shape follows the API's documentation; the English entries are placeholders
 */

import jalcApiResponse from "./jalc-doi.json" with { type: "json" };

export const JALC_DOI = "10.11307/mededjapan.57.4_318";

export const JALC_TITLE =
  "NEJM/JAMA 出典付きAIの到来と外来診療のパラダイム変化 : OpenEvidenceが何を変えるか";

export const DOI_ORG_CSL = {
  DOI: JALC_DOI,
  URL: `https://doi.org/${JALC_DOI}`,
  language: "ja",
  title: JALC_TITLE,
  author: [{ given: "浩晃", family: "加藤" }],
  publisher: "日本医学教育学会",
  issued: { "date-parts": [[2026, 8, 25]] },
  volume: "57",
  number: "4",
  page: "318-319",
  ISSN: ["03869644", "21850453"],
  "container-title": "医学教育",
};

export const CITATION_JS_ITEM = {
  DOI: JALC_DOI,
  URL: `https://doi.org/${JALC_DOI}`,
  language: "ja",
  title: JALC_TITLE,
  author: [{ given: "浩晃", family: "加藤" }],
  publisher: "日本医学教育学会",
  issued: { "date-parts": [[2026, 8, 25]] },
  volume: "57",
  number: "4",
  page: "318-319",
  ISSN: "03869644",
  "container-title": "医学教育",
  id: "temp_id_8145518879289715",
};

/** doi.org `/doiRA/<DOI>` for a DOI held by the given agency */
export function doiRaResponse(doi: string, ra: string): unknown {
  return [{ DOI: doi, RA: ra }];
}

/** doi.org `/doiRA/<DOI>` for a DOI that is not registered */
export function doiRaNotFound(doi: string): unknown {
  return [{ DOI: doi, status: "DOI does not exist" }];
}

/** Also read by test-fixtures/jalc-doi-network.mjs, which answers the built CLI's requests */
export const JALC_API_RESPONSE = jalcApiResponse;

export interface MockResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

/** A response of `fetch` with the given status and JSON body */
export function jsonResponse(body: unknown, status = 200): MockResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * A `fetch` that answers by URL prefix, and fails the test for any other URL: nothing reaches the
 * network.
 */
export function routeFetch(
  routes: Record<string, MockResponse | Error>
): (url: string | URL) => Promise<MockResponse> {
  return async (url) => {
    const target = String(url);
    for (const [prefix, response] of Object.entries(routes)) {
      if (target.startsWith(prefix)) {
        if (response instanceof Error) throw response;
        return response;
      }
    }
    throw new Error(`Unexpected request in test: ${target}`);
  };
}

export const DOI_RA_URL = "https://doi.org/doiRA/";
/** Content negotiation. It is also the beginning of `DOI_RA_URL`, which must come before it in `routeFetch` */
export const DOI_ORG_URL = "https://doi.org/10.";
export const CROSSREF_API_URL = "https://api.crossref.org/works/";
export const JALC_API_URL = "https://api.japanlinkcenter.org/dois/";

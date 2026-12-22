/**
 * Responses for a DOI registered with JaLC (Japan Link Center, J-STAGE), for tests that must not reach
 * the network (#118).
 *
 * - `DOI_ORG_CSL`: what doi.org answered to content negotiation, as recorded in issue #118
 * - `CITATION_JS_ITEM`: what citation-js (`Cite.async` + plugin-doi) makes of it, obtained by running
 *   citation-js offline on `DOI_ORG_CSL`: `id` filled in, `ISSN` collapsed to its first element,
 *   `type` still missing
 * - `JALC_API_RESPONSE`: the same article as the JaLC REST API (`/dois/<DOI>`) describes a record. The
 *   shape follows the API's documentation; the English entries are placeholders
 */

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

export const JALC_API_RESPONSE = {
  status: "OK",
  apiType: "doi",
  apiVersion: "1.0.0",
  message: { total: 1, rows: 1, totalPages: 1, page: 1 },
  data: {
    siteId: "SI/JST.JSTAGE",
    content_type: "JA",
    doi: JALC_DOI,
    url: "https://www.jstage.jst.go.jp/article/mededjapan/57/4/57_318/_article/-char/ja/",
    ra: "JaLC",
    prefix: "10.11307",
    site_name: "J-STAGE",
    publisher_list: [
      { publisher_name: "日本医学教育学会", lang: "ja" },
      { publisher_name: "(publisher in English)", lang: "en" },
    ],
    title_list: [
      {
        lang: "ja",
        title: "NEJM/JAMA 出典付きAIの到来と外来診療のパラダイム変化",
        subtitle: "OpenEvidenceが何を変えるか",
      },
      { lang: "en", title: "(title in English)" },
    ],
    creator_list: [
      {
        sequence: "1",
        type: "person",
        names: [
          { lang: "ja", last_name: "加藤", first_name: "浩晃" },
          { lang: "en", last_name: "(family)", first_name: "(given)" },
        ],
        affiliation_list: [{ affiliation_name: "(affiliation)", lang: "ja" }],
      },
    ],
    publication_date: { publication_year: "2026", publication_month: "08", publication_day: "25" },
    content_language: "ja",
    journal_id_list: [
      { journal_id: "0386-9644", type: "ISSN", issn_type: "print" },
      { journal_id: "2185-0453", type: "ISSN", issn_type: "online" },
      { journal_id: "mededjapan", type: "JID" },
    ],
    journal_title_name_list: [
      { journal_title_name: "医学教育", type: "full", lang: "ja" },
      { journal_title_name: "(journal in English)", type: "full", lang: "en" },
      { journal_title_name: "mededjapan", type: "abbreviation", lang: "ja" },
    ],
    volume: "57",
    issue: "4",
    first_page: "318",
    last_page: "319",
    date: "2026-08-25",
  },
};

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
export const CROSSREF_API_URL = "https://api.crossref.org/works/";
export const JALC_API_URL = "https://api.japanlinkcenter.org/dois/";

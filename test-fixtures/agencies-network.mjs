/**
 * Preloaded with NODE_OPTIONS=--import=<this file> by src/cli/check-agencies.e2e.test.ts (#194).
 *
 * Nothing reaches the network: no-network.mjs refuses every connection. `fetch` answers for two made-up
 * DOIs that Crossref does not hold, 10.99999/jalc of JaLC and 10.99999/datacite of DataCite, with the
 * record of the JaLC REST API and of doi.org's content negotiation. Any other request fails.
 */
import "./no-network.mjs";

const JALC_RECORD = {
  content_type: "JA",
  content_language: "ja",
  title_list: [{ title: "架空の教育に関する研究" }, { title: "A study of imaginary education" }],
  creator_list: [{ names: [{ lang: "ja", last_name: "見本", first_name: "太郎" }] }],
  journal_title_name_list: [{ journal_title_name: "架空教育", type: "full", lang: "ja" }],
  publication_date: { publication_year: "2020" },
  volume: "12",
  first_page: "45",
  last_page: "50",
};
const DATACITE_RECORD = {
  DOI: "10.99999/DATACITE",
  type: "software",
  title: "Example tool",
  author: [{ family: "Example Group" }],
  issued: { "date-parts": [[2026, 1, 2]] },
};

const ANSWERS = {
  "https://doi.org/doiRA/10.99999/jalc": [{ DOI: "10.99999/jalc", RA: "JaLC" }],
  "https://doi.org/doiRA/10.99999/datacite": [{ DOI: "10.99999/datacite", RA: "DataCite" }],
  "https://api.japanlinkcenter.org/dois/10.99999/jalc": { status: "OK", data: JALC_RECORD },
  "https://doi.org/10.99999/datacite": DATACITE_RECORD,
};

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.crossref.org/works/")) return new Response("", { status: 404 });
  const answer = ANSWERS[url];
  if (!answer) throw new Error(`no network (test-fixtures/agencies-network.mjs): ${url}`);
  const accept = new Headers(init?.headers).get("accept");
  if (answer === DATACITE_RECORD && accept !== "application/vnd.citationstyles.csl+json") {
    return new Response("<html>", { headers: { "content-type": "text/html" } });
  }
  return Response.json(answer);
};

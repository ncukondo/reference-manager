/**
 * Preloaded with NODE_OPTIONS=--import=<this file> by test-fixtures/test-jalc-doi.sh (#118).
 *
 * Nothing reaches the network: no-network.mjs refuses every connection, so doi.org's content negotiation
 * (citation-js) fails. `fetch` then answers the DOI fallback from fixtures:
 * - doi.org /doiRA/<DOI>: JaLC for 10.11307/..., DataCite for 10.5281/..., not registered otherwise
 * - JaLC REST API /dois/<DOI>: the record of jalc-doi.json
 * Any other request fails, naming its URL.
 */
import "./no-network.mjs";
import { readFileSync } from "node:fs";

const jalcRecord = JSON.parse(readFileSync(new URL("./jalc-doi.json", import.meta.url), "utf-8"));
const AGENCIES = { 10.11307: "JaLC", 10.5281: "DataCite" };
const DOI_RA = "https://doi.org/doiRA/";
const JALC = "https://api.japanlinkcenter.org/dois/";

globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(DOI_RA)) {
    const doi = decodeURIComponent(url.slice(DOI_RA.length));
    const ra = AGENCIES[doi.split("/")[0]];
    return Response.json(
      ra ? [{ DOI: doi, RA: ra }] : [{ DOI: doi, status: "DOI does not exist" }]
    );
  }
  if (url.startsWith(JALC)) {
    const doi = decodeURIComponent(url.slice(JALC.length));
    return doi === jalcRecord.data.doi
      ? Response.json(jalcRecord)
      : Response.json({ status: "NG" }, { status: 404 });
  }
  throw new Error(`no network in test-jalc-doi.sh (test-fixtures/jalc-doi-network.mjs): ${url}`);
};

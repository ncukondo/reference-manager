/**
 * Preloaded with NODE_OPTIONS=--import=<this file> by src/cli/organizations.e2e.test.ts (#205).
 *
 * Nothing reaches the network: no-network.mjs refuses every connection. One Crossref work, with an
 * organization and a person as authors and an organization as editor, is given for DOI 10.1000/xyz:
 * - by doi.org's content negotiation, which citation-js asks through `https.request` (node-fetch)
 * - by the Crossref REST API, which `ref check` asks through `fetch`
 * Any other request fails.
 */
import "./no-network.mjs";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";

const DOI = "10.1000/xyz";
const WORK = {
  DOI,
  type: "journal-article",
  title: "Example guideline",
  "container-title": "Example Journal",
  author: [
    { name: "World Health Organization", sequence: "first", affiliation: [] },
    { family: "Smith", given: "John", sequence: "additional", affiliation: [] },
  ],
  editor: [{ name: "Example Society" }],
  issued: { "date-parts": [[2024]] },
};

const request = https.request;
https.request = (options, ...others) => {
  const { hostname, path } = options;
  if (hostname !== "doi.org" || path !== `/${DOI}`) return request(options, ...others);
  const response = Object.assign(new PassThrough(), {
    statusCode: 200,
    statusMessage: "OK",
    headers: { "content-type": "application/vnd.citationstyles.csl+json" },
  });
  const sent = new EventEmitter();
  sent.write = () => true;
  sent.abort = () => {};
  sent.destroy = () => {};
  sent.end = () => {
    process.nextTick(() => {
      sent.emit("response", response);
      response.end(JSON.stringify(WORK));
    });
  };
  return sent;
};
syncBuiltinESMExports();

globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(`https://api.crossref.org/works/${encodeURIComponent(DOI)}`)) {
    const { title, "container-title": journal } = WORK;
    return Response.json({ message: { ...WORK, title: [title], "container-title": [journal] } });
  }
  throw new Error(`no network (test-fixtures/organizations-network.mjs): ${url}`);
};

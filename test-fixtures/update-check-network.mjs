/**
 * Preloaded with NODE_OPTIONS=--import=<this file> by src/cli/update-check-signals.e2e.test.ts (#136).
 *
 * Nothing reaches the network: no-network.mjs refuses every connection, and `fetch` answers here:
 * - GitHub, about the latest release, only once the file TEST_RELEASE exists
 * - Crossref with a record of another title, so that `ref check --fix` has something to ask about
 */
import "./no-network.mjs";
import fs from "node:fs";
import { setTimeout } from "node:timers/promises";

const { fetch } = globalThis;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("data:")) return fetch(url, init); // the WebAssembly of yoga-layout
  const { hostname, pathname } = new URL(url);
  if (hostname === "api.github.com") {
    while (!fs.existsSync(process.env.TEST_RELEASE)) await setTimeout(20);
    return Response.json({ tag_name: "v999.0.0", html_url: "https://example.com/" });
  }
  if (hostname === "api.crossref.org") {
    const DOI = decodeURIComponent(pathname.split("/").at(-1));
    return Response.json({ message: { DOI, title: ["Something else"], type: "journal-article" } });
  }
  throw new Error(`No answer for ${url} in test-fixtures/update-check-network.mjs`);
};

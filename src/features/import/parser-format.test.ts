import { afterEach, describe, expect, it, vi } from "vitest";

// citation-js fetches with sync-fetch, which it loads with require(): replaced before it is loaded
const syncFetch = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const fromTest = createRequire(import.meta.url);
  const fromCore = createRequire(fromTest.resolve("@citation-js/core"));
  const fake = Object.assign(
    vi.fn(() => {
      throw new Error("no network in tests");
    }),
    { Headers: class {} }
  );
  const path = fromCore.resolve("sync-fetch");
  fromCore.cache[path] = { id: path, filename: path, loaded: true, exports: fake } as never;
  return fake;
});

import { Cite } from "@citation-js/core";
// Loaded by the importer in the CLI: with it, citation-js fetches a string that looks like a DOI
import "@citation-js/plugin-doi";
import { importFromContent } from "./importer.js";
import { parseBibtex, parseNbib, parseRis } from "./parser.js";

describe("content of another format", () => {
  afterEach(() => {
    syncFetch.mockClear();
  });

  it("should be fetched if citation-js guesses the format (check of this test)", () => {
    expect(() => new Cite("10.1000/xyz123")).toThrow();
    expect(syncFetch).toHaveBeenCalled();
  });

  it.each([
    "10.1000/xyz123",
    "https://doi.org/10.1000/xyz123",
    "10.1000/a 10.1000/b",
    "https://example.com/refs.json",
    "9784000000000",
    '[{"id": "a", "type": "book", "title": "T"}]',
  ])("should be neither read nor fetched: %s", async (content) => {
    for (const parse of [parseBibtex, parseRis, parseNbib]) {
      expect(parse(content)).toMatchObject({ success: false, items: [] });
    }
    const { results } = await importFromContent(content, "bibtex", {});
    expect(results).toMatchObject([{ success: false, reason: "parse_error" }]);
    expect(syncFetch).not.toHaveBeenCalled();
  });

  it("should be ignored outside the entries of a BibTeX file", () => {
    const { items } = parseBibtex("https://doi.org/10.1000/x\n@article(a, title = {T})");
    expect(items).toMatchObject([{ id: "a", title: "T" }]);
    expect(syncFetch).not.toHaveBeenCalled();
  });
});

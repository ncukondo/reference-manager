/**
 * Every output that writes a CSL-JSON item gives `keyword` in the CSL-JSON string form, as the
 * library file and `export` do (#153). Pandoc and other tools reject the in-memory array.
 */

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { CslItem } from "../core/csl-json/types.js";
import { generateOutput } from "../features/interactive/action-menu.js";
import {
  formatAddJsonOutput,
  formatDeprecateJsonOutput,
  formatRemoveJsonOutput,
  formatUpdateJsonOutput,
} from "../features/operations/json-output.js";
import { formatCheckJsonOutput } from "./commands/check.js";
import { formatListOutput } from "./commands/list.js";
import { formatSearchOutput } from "./commands/search.js";
import { formatShowOutput } from "./commands/show.js";

const ITEM: CslItem = {
  id: "kw-2024",
  type: "article-journal",
  title: "Keywords",
  keyword: ["alpha", "Diabetes Mellitus, Type 2"],
  custom: { uuid: "u-1", created_at: "2024-01-01", timestamp: "2024-01-01" },
};
const KEYWORD = "alpha; Diabetes Mellitus, Type 2";
const page = { items: [ITEM], total: 1, limit: 0, offset: 0, nextOffset: null };

describe("keyword in JSON output (#153)", () => {
  it("list -o json", () => {
    const output = JSON.parse(formatListOutput(page, { json: true }));
    expect(output.items[0].keyword).toBe(KEYWORD);
  });

  it("search -o json", () => {
    const output = JSON.parse(formatSearchOutput(page, { query: "", json: true }));
    expect(output.items[0].keyword).toBe(KEYWORD);
  });

  it("show -o json and -o yaml", () => {
    expect(JSON.parse(formatShowOutput(ITEM, { json: true })).raw.keyword).toBe(KEYWORD);
    expect(parseYaml(formatShowOutput(ITEM, { output: "yaml" })).raw.keyword).toBe(KEYWORD);
  });

  it("add -o json --full", () => {
    const result = {
      added: [{ source: "x.json", id: ITEM.id, uuid: "u-1", title: "Keywords" }],
      skipped: [],
      failed: [],
    };
    const output = formatAddJsonOutput(result, { full: true, items: new Map([[ITEM.id, ITEM]]) });
    expect(output.added[0]?.item?.keyword).toBe(KEYWORD);
  });

  it("remove -o json --full", () => {
    const output = formatRemoveJsonOutput({ removed: true, removedItem: ITEM }, ITEM.id, {
      full: true,
    });
    expect(output.item?.keyword).toBe(KEYWORD);
  });

  it("update -o json --full", () => {
    const output = formatUpdateJsonOutput(
      { updated: true, item: ITEM, oldItem: { ...ITEM, keyword: ["alpha"] } },
      ITEM.id,
      { full: true, before: { ...ITEM, keyword: ["alpha"] } }
    );
    expect(output.before?.keyword).toBe("alpha");
    expect(output.after?.keyword).toBe(KEYWORD);
  });

  it("deprecate -o json --full", () => {
    const target: CslItem = { ...ITEM, id: "new-2025", keyword: [] };
    const output = formatDeprecateJsonOutput(
      { applied: true, item: ITEM, target },
      ITEM.id,
      target.id,
      {
        full: true,
      }
    );
    expect(output.item?.keyword).toBe(KEYWORD);
  });

  it("check -o json --full", () => {
    const result = {
      results: [
        {
          id: ITEM.id,
          uuid: "u-1",
          status: "ok" as const,
          findings: [],
          checkedAt: "2024-01-01",
          checkedSources: [],
        },
      ],
      summary: { total: 1, ok: 1, warnings: 0, skipped: 0 },
    };
    const output = formatCheckJsonOutput(result, { full: true, items: new Map([[ITEM.id, ITEM]]) });
    expect(output.results[0]?.item?.keyword).toBe(KEYWORD);
  });

  it("interactive export as CSL-JSON and YAML", () => {
    expect(JSON.parse(generateOutput("output-csl-json", [ITEM]))[0].keyword).toBe(KEYWORD);
    expect(parseYaml(generateOutput("output-yaml", [ITEM]))[0].keyword).toBe(KEYWORD);
  });
});

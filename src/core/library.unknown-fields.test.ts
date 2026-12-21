/**
 * Loading and saving must not lose keys the schema does not know, at any depth (#128).
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Library } from "./library";

const RICH_ITEM = {
  id: "rich",
  type: "article-journal",
  title: "Rich",
  author: [
    {
      family: "Mao",
      given: "Zedong",
      "static-ordering": true,
      "x-ids": { orcid: "0000-0001", other: [1, null] },
    },
    { literal: "WHO", "x-ror": "01f80g185" },
  ],
  editor: [{ family: "Beethoven", "comma-suffix": true, "parse-names": false }],
  issued: { "date-parts": [[2020, 1]], circa: true, "x-source": "crossref" },
  accessed: { raw: "2021-01-01", "x-tz": null },
  // Name and date variables that the schema does not list
  translator: [{ family: "Doe", "static-ordering": true }],
  submitted: { "date-parts": [[2019]], "x-note": "n" },
  custom: {
    uuid: "550e8400-e29b-41d4-a716-446655440001",
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
    "x-tool": { nested: { deep: true } },
    attachments: {
      directory: "rich-dir",
      "x-synced-at": "2024-02-01",
      files: [{ filename: "fulltext.pdf", role: "fulltext", "x-sha256": "abc" }],
    },
    check: {
      checked_at: "2024-03-01T00:00:00.000Z",
      status: "retracted",
      "x-checker": "v2",
      findings: [
        {
          type: "retracted",
          message: "Retracted",
          details: { retraction_doi: "10.1/x", "x-extra": { a: 1 } },
          "x-severity": "high",
        },
      ],
    },
  },
};

const OTHER_ITEM = {
  id: "other",
  type: "book",
  title: "Other",
  custom: {
    uuid: "550e8400-e29b-41d4-a716-446655440002",
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
  },
};

describe("Library: unknown fields", () => {
  let dir: string;
  let file: string;

  const readItems = async () => JSON.parse(await readFile(file, "utf-8"));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "refmgr-unknown-fields-"));
    file = join(dir, "library.json");
    await writeFile(file, JSON.stringify([RICH_ITEM, OTHER_ITEM]));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes back exactly what it read", async () => {
    const library = await Library.load(file);
    await library.save();

    expect(await readItems()).toEqual([RICH_ITEM, OTHER_ITEM]);
  });

  it("keeps them when another reference is updated", async () => {
    const library = await Library.load(file);
    await library.update("other", { title: "Changed" });
    await library.save();

    const [rich, other] = await readItems();
    expect(rich).toEqual(RICH_ITEM);
    expect(other.title).toBe("Changed");
  });

  it("keeps them when an unrelated field of the same reference is updated", async () => {
    const library = await Library.load(file);
    await library.update("rich", { title: "Changed", custom: { tags: ["t"] } });
    await library.save();

    const [rich] = await readItems();
    expect(rich).toEqual({
      ...RICH_ITEM,
      title: "Changed",
      custom: { ...RICH_ITEM.custom, tags: ["t"], timestamp: rich.custom.timestamp },
    });
  });

  it("keeps them when the file is reloaded after an external change", async () => {
    await writeFile(file, JSON.stringify([OTHER_ITEM]));
    const library = await Library.load(file);
    await writeFile(file, JSON.stringify([RICH_ITEM, OTHER_ITEM]));
    expect(await library.reload()).toBe(true);
    await library.save();

    expect(await readItems()).toEqual([RICH_ITEM, OTHER_ITEM]);
  });
});

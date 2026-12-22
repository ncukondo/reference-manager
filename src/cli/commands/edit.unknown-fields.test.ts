/**
 * `ref edit` through the real serializers and a scripted editor: what the user did not touch must
 * come back unchanged, including keys the editor format cannot show (#128).
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Library } from "../../core/library.js";
import type { ExecutionContext } from "../execution-context.js";
import { executeEditCommand } from "./edit.js";

const ITEM = {
  id: "rich",
  type: "article-journal",
  title: "Old title",
  author: [{ family: "Mao", given: "Zedong", "static-ordering": true, "x-ids": { a: [1] } }],
  // Shown as "2020-03" and "2021" in the editor
  issued: { "date-parts": [[2020, 3]], season: "spring", circa: true, "x-source": "crossref" },
  accessed: { "date-parts": [[2021], [2022]], "x-tz": null },
  custom: {
    uuid: "550e8400-e29b-41d4-a716-446655440001",
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
    tags: ["t"],
    "x-tool": { deep: true },
    attachments: {
      directory: "d",
      "x-synced-at": "2024-02-01",
      files: [{ filename: "fulltext.pdf", role: "fulltext", "x-sha256": "abc" }],
    },
    check: {
      checked_at: "2024-03-01",
      status: "ok",
      "x-checker": "v2",
      findings: [{ type: "t", message: "m", "x-severity": "high" }],
    },
  },
};

describe.each(["yaml", "json"] as const)("edit (%s): unknown fields", (format) => {
  let dir: string;
  let file: string;

  /** Run `edit` with an editor that replaces text in the temporary file. */
  async function edit(from: string, to: string) {
    const script = join(dir, "editor.cjs");
    await writeFile(
      script,
      `const fs = require("node:fs");
       const f = process.argv[2];
       fs.writeFileSync(f, fs.readFileSync(f, "utf-8").replace(${JSON.stringify(from)}, ${JSON.stringify(to)}));`
    );
    const library = await Library.load(file);
    const result = await executeEditCommand(
      { identifiers: ["rich"], format, editor: `node "${script}"` },
      { library } as unknown as ExecutionContext
    );
    const [saved] = JSON.parse(await readFile(file, "utf-8"));
    return { result, saved };
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "refmgr-edit-unknown-"));
    file = join(dir, "library.json");
    await writeFile(file, JSON.stringify([ITEM]));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps everything else when only the title is edited", async () => {
    const { result, saved } = await edit("Old title", "New title");

    expect(result.updatedCount).toBe(1);
    expect(saved).toEqual({
      ...ITEM,
      title: "New title",
      custom: { ...ITEM.custom, timestamp: saved.custom.timestamp },
    });
  });

  it("reports no change when nothing is edited", async () => {
    const { result, saved } = await edit("not in the file", "");

    expect(result.results[0]?.state).toBe("unchanged");
    expect(saved).toEqual(ITEM);
  });

  // A date that holds more than YYYY-MM-DD is shown as its object (#157)
  it("replaces only the date that is edited, with the parts that were left", async () => {
    const { saved } =
      format === "yaml"
        ? await edit("season: spring", "season: summer")
        : await edit('"season": "spring"', '"season": "summer"');

    expect(saved.issued).toEqual({ ...ITEM.issued, season: "summer" });
    expect(saved.accessed).toEqual(ITEM.accessed);
  });
});

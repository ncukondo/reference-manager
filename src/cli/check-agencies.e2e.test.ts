/**
 * `ref check` compares the metadata of DOIs of JaLC and DataCite (#194). The built CLI runs with
 * test-fixtures/agencies-network.mjs, so that nothing reaches the network.
 */
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI_PATH = path.resolve("bin/cli.js");
const PRELOAD = pathToFileURL(path.resolve("test-fixtures/agencies-network.mjs")).href;

const JALC = {
  id: "jalc",
  type: "article-journal",
  DOI: "10.99999/jalc",
  title: "A study of imaginary education",
  author: [{ family: "Mihon", given: "Taro" }],
  "container-title": "Imaginary Education",
  volume: "12",
  page: "45-50",
  issued: { "date-parts": [[2020, 4]] },
};
const DATACITE = {
  id: "datacite",
  type: "software",
  DOI: "10.99999/datacite",
  title: "Example tool",
  author: [{ literal: "Example Group" }],
  issued: { "date-parts": [[2021]] },
};

describe("ref check of DOIs of other agencies", () => {
  let testDir: string;
  let library: string;
  let config: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), "check-agencies-e2e-"));
    library = path.join(testDir, "library.json");
    config = path.join(testDir, "config.toml");
    await fs.writeFile(config, "", "utf-8");
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  async function check(references: object[], ...args: string[]) {
    await fs.writeFile(library, JSON.stringify(references), "utf-8");
    const { stdout, stderr } = await promisify(execFile)(
      "node",
      [CLI_PATH, "--config", config, "--library", library, "check", "--all", ...args],
      {
        cwd: testDir,
        env: { ...process.env, NODE_ENV: "test", NODE_OPTIONS: `--import=${PRELOAD}` },
      }
    );
    const saved = JSON.parse(await fs.readFile(library, "utf-8"));
    return { stdout, stderr, saved };
  }

  it("should find no difference, and leave the updates unverified", async () => {
    const { stderr, saved } = await check([JALC, DATACITE]);

    expect(stderr).toContain("[UNVERIFIED] jalc");
    expect(stderr).toContain(
      "Not compared: author, container-title (the record has them only in Japanese)"
    );
    expect(stderr).toContain("agency, DataCite. The metadata is the same as in its record");
    expect(stderr).toContain("Summary: 2 checked, 2 unverified");
    expect(saved.map((item: typeof JALC) => item.title)).toEqual([JALC.title, DATACITE.title]);
    expect(saved[0].custom.check).toMatchObject({
      status: "unverified",
      not_compared: [
        { field: "author", reason: "only_in_japanese" },
        { field: "container-title", reason: "only_in_japanese" },
      ],
      unverified: [{ parts: ["updates"], reason: "other_agency", agency: "JaLC" }],
    });
  });

  it("should find a wrong volume and a wrong title", async () => {
    const { stdout } = await check(
      [
        { ...JALC, volume: "13" },
        { ...DATACITE, title: "Cooking with samples" },
      ],
      "-o",
      "json"
    );

    const { results, summary } = JSON.parse(stdout);
    expect(summary).toMatchObject({ total: 2, warnings: 2 });
    expect(results[0].findings).toMatchObject([
      {
        type: "metadata_outdated",
        details: { agency: "JaLC", fieldDiffs: [{ field: "volume", local: "13", remote: "12" }] },
        sources: { agency: JALC.DOI },
      },
    ]);
    expect(results[1].findings).toMatchObject([
      { type: "metadata_mismatch", details: { agency: "DataCite", updatedFields: ["title"] } },
    ]);
  });
});

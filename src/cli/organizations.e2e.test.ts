/**
 * `ref add <DOI>` keeps organizations as authors and editors, and `ref check` agrees (#205). The
 * built CLI runs with test-fixtures/organizations-network.mjs, so that nothing reaches the network.
 */
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI_PATH = path.resolve("bin/cli.js");
const PRELOAD = pathToFileURL(path.resolve("test-fixtures/organizations-network.mjs")).href;

describe("organizations of a DOI", () => {
  let testDir: string;
  let library: string;
  let config: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), "organizations-e2e-"));
    library = path.join(testDir, "library.json");
    config = path.join(testDir, "config.toml");
    await fs.writeFile(library, "[]", "utf-8");
    await fs.writeFile(config, "", "utf-8");
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  async function ref(...args: string[]): Promise<string> {
    const { stdout } = await promisify(execFile)(
      "node",
      [CLI_PATH, "--config", config, "--library", library, ...args],
      {
        cwd: testDir,
        env: { ...process.env, NODE_ENV: "test", NODE_OPTIONS: `--import=${PRELOAD}` },
      }
    );
    return stdout;
  }

  it("should be stored as literals, and ref check should find no difference", async () => {
    await ref("add", "10.1000/xyz");

    const [item] = JSON.parse(await fs.readFile(library, "utf-8"));
    expect(item.id).toBe("world_health_organization-2024");
    expect(item.author).toEqual([
      { literal: "World Health Organization" },
      { family: "Smith", given: "John" },
    ]);
    expect(item.editor).toEqual([{ literal: "Example Society" }]);

    const { results } = JSON.parse(await ref("check", "--all", "--no-save", "-o", "json"));
    expect(results).toEqual([
      expect.objectContaining({ status: "ok", findings: [], checkedSources: ["crossref"] }),
    ]);
  });
});

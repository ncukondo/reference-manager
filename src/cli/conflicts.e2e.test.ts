/**
 * Conflict copies made by a sync client, with two computers simulated in temporary folders
 * (ADR-019, step 1). No cloud drive is used: a sync client's conflict is a renamed file.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolateFrom, nodeCli, startProcess } from "../../test-fixtures/cli-process.js";

let directory: string;
let config: string;
let pcA: { library: string; backups: string };
let pcB: { library: string; backups: string };

const UUID_A = "0a1b2c3d-1111-4222-8333-444455556666";
const UUID_B = "0a1b2c3d-1111-4222-8333-777788889999";
const reference = (id: string, uuid: string) => ({
  id,
  type: "book",
  title: `Title ${id}`,
  custom: { uuid, created_at: "2026-01-01T00:00:00.000Z", timestamp: "2026-01-01T00:00:00.000Z" },
});

async function ref(pc: { library: string; backups: string }, ...args: string[]) {
  const options = ["--config", config, "--library", pc.library, "--backup-dir", pc.backups];
  const { closed } = startProcess(nodeCli, [...args, ...options], {
    env: isolateFrom(directory),
  });
  return closed;
}

const NOTICE = "beside the library may be a sync conflict copy";

/** The warnings of `ref`, without those of Node (Node 22.13 warns about `punycode`, for example) */
const warnings = (stderr: string) =>
  stderr
    .split("\n")
    .filter((line) => line.startsWith("Warning: "))
    .map((line) => `${line}\n`)
    .join("");

beforeAll(async () => {
  directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "conflicts-e2e-")));
  config = path.join(directory, "config.toml");
  fs.writeFileSync(config, "");
  const cloud = path.join(directory, "OneDrive", "refs");
  fs.mkdirSync(cloud, { recursive: true });
  fs.mkdirSync(path.join(directory, "pcB"));
  pcA = { library: path.join(cloud, "library.json"), backups: path.join(directory, "cacheA") };
  pcB = {
    library: path.join(directory, "pcB", "library.json"),
    backups: path.join(directory, "cacheB"),
  };

  const initial = `${JSON.stringify([reference("a", UUID_A), reference("b", UUID_B)], null, 2)}\n`;
  fs.writeFileSync(pcA.library, initial);
  // Synced to the other computer
  fs.copyFileSync(pcA.library, pcB.library);
  // Both change the library before the sync passes the change on
  expect((await ref(pcA, "update", "a", "--set", "title=From A")).code).toBe(0);
  expect((await ref(pcB, "update", "b", "--set", "title=From B")).code).toBe(0);
}, 60_000);

afterAll(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("conflict copies", () => {
  it("are named on stderr by every command, with stdout unchanged; known states are not", async () => {
    const before = await ref(pcA, "list", "-o", "json");
    const folder = path.dirname(pcA.library);
    // The sync client keeps B's version as a copy, and an earlier state comes back as another
    fs.copyFileSync(pcB.library, path.join(folder, "library-PCB.json"));
    const backups = fs.readdirSync(path.join(pcA.backups, fs.readdirSync(pcA.backups)[0] ?? ""));
    expect(backups.filter((name) => name.endsWith(".json.gz"))).toHaveLength(1);
    fs.writeFileSync(
      path.join(folder, "library (1).json"),
      `${JSON.stringify([reference("a", UUID_A), reference("b", UUID_B)], null, 2)}\n`
    );

    const after = await ref(pcA, "list", "-o", "json");

    expect(after.code).toBe(0);
    expect(after.stdout).toBe(before.stdout);
    expect(warnings(after.stderr)).toBe(
      "Warning: library-PCB.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.\n"
    );
  });

  it("are listed by ref conflicts", async () => {
    const result = await ref(pcA, "conflicts", "-o", "json");

    expect(result.code).toBe(0);
    const { copies } = JSON.parse(result.stdout);
    expect(
      copies.map((copy: { name: string; verdict: string }) => [copy.name, copy.verdict])
    ).toEqual(
      expect.arrayContaining([
        ["library-PCB.json", "has-changes"],
        ["library (1).json", "known-state"],
      ])
    );
    expect(warnings(result.stderr)).toBe("");
  });

  it("in a known state are set aside without arguments", async () => {
    const result = await ref(pcA, "conflicts", "set-aside");

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Set aside library \(1\)\.json: .*\.gz\n$/);
    expect(fs.existsSync(path.join(path.dirname(pcA.library), "library (1).json"))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(pcA.library), "library-PCB.json"))).toBe(true);
  });

  it("can be ignored until they change", async () => {
    expect((await ref(pcA, "conflicts", "ignore", "library-PCB.json")).code).toBe(0);
    expect((await ref(pcA, "show", "a")).stderr).not.toContain(NOTICE);

    expect((await ref(pcA, "conflicts", "ignore", "--undo", "library-PCB.json")).code).toBe(0);
    expect((await ref(pcA, "show", "a")).stderr).toContain(NOTICE);
  });

  it("with changes are set aside only with --force", async () => {
    const copy = path.join(path.dirname(pcA.library), "library-PCB.json");

    const refused = await ref(pcA, "conflicts", "set-aside", "library-PCB.json");
    expect(refused.code).toBe(1);
    expect(fs.existsSync(copy)).toBe(true);

    const forced = await ref(pcA, "conflicts", "set-aside", "--force", copy);
    expect(forced.code).toBe(0);
    expect(fs.existsSync(copy)).toBe(false);
    const stored = forced.stdout.replace(/^Set aside library-PCB\.json: /, "").trim();
    expect(stored.startsWith(pcA.backups)).toBe(true);
    expect(fs.existsSync(stored)).toBe(true);

    expect((await ref(pcA, "show", "a")).stderr).not.toContain(NOTICE);
  });
});

describe("conflict copies of a library without uuids", () => {
  it("are found although each computer gave the references its own uuids", async () => {
    const cloud = path.join(directory, "OneDrive", "no-uuids");
    fs.mkdirSync(cloud, { recursive: true });
    fs.mkdirSync(path.join(directory, "pcB-no-uuids"));
    const a = {
      library: path.join(cloud, "library.json"),
      backups: path.join(directory, "cacheA2"),
    };
    const b = {
      library: path.join(directory, "pcB-no-uuids", "library.json"),
      backups: path.join(directory, "cacheB2"),
    };
    // As exported by another program, or written by an older version
    const plain = (id: string) => ({ id, type: "book", title: `Title ${id}` });
    fs.writeFileSync(
      a.library,
      `${JSON.stringify([plain("Smith2020"), plain("Doe2021")], null, 2)}\n`
    );
    fs.copyFileSync(a.library, b.library);
    // Each write saves new uuids for all references, different on each computer
    expect((await ref(a, "update", "Smith2020", "--set", "title=From A")).code).toBe(0);
    expect((await ref(b, "update", "Doe2021", "--set", "title=From B")).code).toBe(0);
    const uuidsOf = (file: string) =>
      JSON.parse(fs.readFileSync(file, "utf-8")).map(
        (item: { custom: { uuid: string } }) => item.custom.uuid
      );
    expect(uuidsOf(a.library)).not.toEqual(expect.arrayContaining(uuidsOf(b.library)));
    fs.copyFileSync(b.library, path.join(cloud, "library-PCB.json"));

    const result = await ref(a, "list");

    expect(warnings(result.stderr)).toBe(
      "Warning: library-PCB.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.\n"
    );
  });
});

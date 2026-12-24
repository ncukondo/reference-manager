/**
 * Conflict copies made by a sync client, with two computers simulated in temporary folders
 * (ADR-019). No cloud drive is used: a sync client's conflict is a renamed file.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolateFrom, nodeCli, startProcess } from "../../test-fixtures/cli-process.js";
import { uuidOf } from "../../test-fixtures/in-memory-library.js";
import { Library } from "../core/library.js";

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

describe("ref conflicts merge", () => {
  type Pc = { library: string; backups: string };
  let count = 0;
  /** Two computers with the same library, synced */
  function createPcs(items: unknown[]): { a: Pc; b: Pc; copy: string } {
    const folder = path.join(directory, `merge-${++count}`);
    const [cloud, other] = [path.join(folder, "OneDrive"), path.join(folder, "pcB")];
    fs.mkdirSync(cloud, { recursive: true });
    fs.mkdirSync(other);
    const a = { library: path.join(cloud, "library.json"), backups: path.join(folder, "cacheA") };
    const b = { library: path.join(other, "library.json"), backups: path.join(folder, "cacheB") };
    for (const { library } of [a, b]) fs.writeFileSync(library, JSON.stringify(items));
    return { a, b, copy: path.join(cloud, "library-PCB.json") };
  }
  const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf-8"));
  const run = async (pc: Pc, ...args: string[]) => {
    const result = await ref(pc, ...args);
    expect(result, args.join(" ")).toMatchObject({ code: 0 });
    return result;
  };

  it("brings the changes of both computers together, and does not name the copy again", async () => {
    const { a, b, copy } = createPcs([
      reference("a", UUID_A),
      reference("b", UUID_B),
      reference("c", "0a1b2c3d-1111-4222-8333-aaaabbbbcccc"),
    ]);
    // Both change the same reference, in different fields, and this computer writes on afterwards
    await run(b, "update", "a", "--set", "note=From B", "--set", "custom.tags+=b");
    await run(a, "update", "a", "--set", "title=From A", "--set", "custom.tags+=a");
    await run(a, "update", "b", "--set", "volume=1");
    await run(b, "remove", "c", "--force");
    fs.renameSync(b.library, copy);
    const before = fs.readFileSync(a.library);

    const planned = await run(a, "conflicts", "merge", "--dry-run", "-o", "json");
    expect(fs.readFileSync(a.library)).toEqual(before);
    expect(JSON.parse(planned.stdout).copies).toMatchObject([
      { name: "library-PCB.json", status: "planned", conflicts: [], removed: [{ id: "c" }] },
    ]);

    const merged = await run(a, "conflicts", "merge", "--yes");
    expect(merged.stdout).toContain("Merged library-PCB.json into the library");
    expect(read(a.library)).toMatchObject([
      { title: "From A", note: "From B", custom: { tags: ["a", "b"] } },
      { id: "b", volume: "1" },
    ]);
    expect(read(a.library)).toHaveLength(2);

    // Moved out of the synced folder, into this computer's backups
    expect(fs.existsSync(copy)).toBe(false);
    const [, stored = ""] = /^Set aside library-PCB\.json: (.*)$/m.exec(merged.stdout) ?? [];
    expect(stored.startsWith(a.backups)).toBe(true);
    expect(warnings((await run(a, "list")).stderr)).toBe("");
    expect((await run(a, "conflicts", "merge", "--yes")).stdout).toContain("No conflict copy");
  }, 120_000);

  it("leaves the copy with --keep, and does not name it again", async () => {
    const { a, b, copy } = createPcs([reference("a", UUID_A), reference("b", UUID_B)]);
    await run(a, "update", "a", "--set", "title=From A");
    await run(b, "update", "b", "--set", "note=From B");
    fs.renameSync(b.library, copy);
    const merged = await run(a, "conflicts", "merge", "--yes", "--keep", "-o", "json");
    expect(JSON.parse(merged.stdout).copies[0]).not.toHaveProperty("setAside");
    expect(fs.existsSync(copy)).toBe(true);
    expect(warnings((await run(a, "list")).stderr)).toBe("");
    await run(a, "conflicts", "set-aside", "library-PCB.json");
    expect(fs.existsSync(copy)).toBe(false);
  }, 120_000);

  it("keeps all changes if the copy is this computer's own version", async () => {
    const { a, b } = createPcs(
      ["1", "2", "3", "4"].map((n) => reference(`r${n}`, `0a1b2c3d-1111-4222-8333-00000000000${n}`))
    );
    // This computer works offline; the other one syncs first
    await run(a, "update", "r1", "--set", "title=R1 from A");
    await run(a, "update", "r2", "--set", "note=R2 from A");
    const added = path.join(path.dirname(a.library), "new.bib");
    fs.writeFileSync(added, "@book{New1, title = {Added on A}, author = {Doe, Jane}, year = 2020}");
    await run(a, "add", added);
    await run(a, "update", "r3", "--set", "volume=3");
    await run(b, "update", "r4", "--set", "title=R4 from B");
    // The client renames the version that lost, and puts the other one in its place
    fs.renameSync(a.library, path.join(path.dirname(a.library), "library-PCA.json"));
    fs.copyFileSync(b.library, a.library);
    await run(a, "update", "r4", "--set", "note=Written on A since");

    const merged = await run(a, "conflicts", "merge", "--yes", "-o", "json");

    expect(JSON.parse(merged.stdout).copies).toMatchObject([{ status: "merged", conflicts: [] }]);
    expect(read(a.library)).toMatchObject([
      { title: "R1 from A" },
      { title: "Title r2", note: "R2 from A" },
      { volume: "3" },
      { title: "R4 from B", note: "Written on A since" },
      { title: "Added on A" },
    ]);
  }, 120_000);

  it("brings back changes from a version that this computer has had, if it is named", async () => {
    const { a, b } = createPcs([reference("a", UUID_A), reference("b", UUID_B)]);
    // A change here, and another write, so that the version with the change becomes a backup
    await run(a, "update", "a", "--set", "title=From A");
    const version = fs.readFileSync(a.library);
    await run(a, "update", "b", "--set", "volume=1");
    // The sync client puts a version without the change in the place of the library
    await run(b, "update", "b", "--set", "custom.tags+=theirs");
    fs.copyFileSync(b.library, a.library);
    // From the version history
    const name = "library (1).json";
    fs.writeFileSync(path.join(path.dirname(a.library), name), version);

    const listed = await run(a, "conflicts");
    expect(listed.stdout).toMatch(/library \(1\)\.json +known state/);
    expect(listed.stdout).not.toContain("nothing in it is missing");
    expect(listed.stdout).toContain("ref conflicts merge --dry-run <file>");
    expect(warnings((await run(a, "list")).stderr)).toBe("");
    expect((await run(a, "conflicts", "merge", "--yes")).stdout).toContain("No conflict copy");
    expect(read(a.library)[0].title).toBe("Title a");

    const planned = await ref(a, "conflicts", "merge", name);
    expect(planned.code).toBe(2);
    expect(planned.stdout).toContain(
      "No common ancestor is used: the library has had this content"
    );
    expect(planned.stdout).toContain('library: "Title a"');
    expect(planned.stdout).toContain('copy:    "From A"');

    await run(a, "conflicts", "merge", name, "--prefer", "copy", "--yes");
    expect(read(a.library)).toMatchObject([{ title: "From A" }, { custom: { tags: ["theirs"] } }]);
    expect(fs.existsSync(path.join(path.dirname(a.library), name))).toBe(false);
  }, 120_000);

  it("stops before it removes most of the library, and with contradictory options", async () => {
    const all = Array.from({ length: 20 }, (_, i) =>
      reference(`r${i}`, `0a1b2c3d-1111-4222-8333-0000000000${10 + i}`)
    );
    const { a, copy } = createPcs(all);
    await run(a, "update", "r0", "--set", "title=From A");
    fs.writeFileSync(copy, JSON.stringify(all.slice(0, 5)));

    const stopped = await ref(a, "conflicts", "merge");
    expect(stopped.code).toBe(2);
    expect(stopped.stderr).toContain("would remove 15 reference(s) from the library");
    expect(read(a.library)).toHaveLength(20);
    const both = await ref(a, "conflicts", "merge", "--base", "x.json.gz", "--no-base");
    expect(both).toMatchObject({ code: 1 });
    expect(both.stderr).toContain("cannot be used together");

    await run(a, "conflicts", "merge", "--yes", "--allow-removals");
    expect(read(a.library)).toHaveLength(5);
  }, 120_000);

  it("exits with 2 for a conflict, and takes the side given with --prefer", async () => {
    const { a, b, copy } = createPcs([reference("a", UUID_A)]);
    await run(a, "update", "a", "--set", "title=From A");
    await run(b, "update", "a", "--set", "title=From B");
    fs.renameSync(b.library, copy);

    const open = await ref(a, "conflicts", "merge", "-o", "json");
    expect(open.code).toBe(2);
    expect(JSON.parse(open.stdout).copies[0].conflicts).toMatchObject([
      { field: "title", base: "Title a", library: "From A", copy: "From B", later: "copy" },
    ]);
    expect((await ref(a, "conflicts", "merge", "--dry-run")).code).toBe(2);
    expect(read(a.library)[0].title).toBe("From A");

    expect((await ref(a, "conflicts", "merge", "--prefer", "newer")).code).toBe(1);
    await run(a, "conflicts", "merge", "--yes", "--prefer", "copy");
    expect(read(a.library)[0].title).toBe("From B");
  }, 120_000);

  it("merges a library without uuids, to which each computer gave its own", async () => {
    const plain = (id: string) => ({ id, type: "book", title: `Title ${id}` });
    const { a, b, copy } = createPcs([plain("a"), plain("b")]);
    await run(a, "update", "a", "--set", "title=From A");
    await run(b, "update", "b", "--set", "title=From B");
    fs.renameSync(b.library, copy);
    const uuids = read(a.library).map((item: { custom: { uuid: string } }) => item.custom.uuid);

    await run(a, "conflicts", "merge", "--yes");

    const merged = read(a.library);
    expect(merged.map(({ title }: { title: string }) => title)).toEqual(["From A", "From B"]);
    expect(merged.map((item: { custom: { uuid: string } }) => item.custom.uuid)).toEqual(uuids);
  });

  it("merges a copy into a library that has no uuids yet", async () => {
    const plain = (id: string) => ({ id, type: "book", title: `Title ${id}` });
    const { a, b, copy } = createPcs([plain("a"), plain("b")]);
    await run(b, "update", "b", "--set", "title=From B");
    fs.renameSync(b.library, copy);

    // No backup here: two-way
    expect((await ref(a, "conflicts", "merge")).code).toBe(2);
    await run(a, "conflicts", "merge", "--yes", "--prefer", "copy");

    expect(read(a.library).map(({ title }: { title: string }) => title)).toEqual([
      "Title a",
      "From B",
    ]);
  });

  it("loses no write of other processes that run at the same time, 20 of 20 times", async () => {
    const items = ["a", "b", "c"].map((id) => reference(id, uuidOf(id)));
    for (let round = 0; round < 20; round++) {
      const { a, copy } = createPcs(items);
      const backup = { directory: a.backups, maxGenerations: 50, maxAgeDays: 365 };
      const library = await Library.load(a.library, { backup });
      await library.write((draft) => draft.update("a", { title: "From A" }));
      const time = "2027-01-01T00:00:00.000Z";
      const changed = {
        ...items[1],
        title: "From B",
        custom: { ...items[1]?.custom, timestamp: time },
      };
      fs.writeFileSync(copy, JSON.stringify([items[0], changed, items[2]]));

      // The updates come at another moment of the merge each time
      const [merge, ...updates] = await Promise.all([
        ref(a, "conflicts", "merge", "--yes"),
        setTimeout(round * 5).then(() => ref(a, "update", "b", "--set", "note=Meanwhile")),
        setTimeout(round * 10).then(() => ref(a, "update", "c", "--set", "volume=9")),
      ]);

      for (const { code, stderr } of updates) expect(code, stderr).toBe(0);
      const isMerged = merge.code === 0;
      if (!isMerged) {
        expect([merge.code, merge.stderr]).toEqual([1, expect.stringContaining("after the merge")]);
      }
      expect(read(a.library)).toMatchObject([
        { title: "From A" },
        { title: isMerged ? "From B" : "Title b", note: "Meanwhile" },
        { volume: "9" },
      ]);
      // Set aside only if it is in the library
      expect(fs.existsSync(copy)).toBe(!isMerged);
    }
  }, 300_000);
});

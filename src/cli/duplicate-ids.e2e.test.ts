/** References with the same id or uuid, as in a hand-edited or merged library (#156). */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolateFrom, nodeCli, startProcess } from "../../test-fixtures/cli-process.js";
import type { CslItem } from "../core/csl-json/types.js";

const U = [1, 2, 3, 4, 5].map(
  (n) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`
);

const reference = (id: string, title: string, uuid: string): CslItem => ({
  id,
  type: "book",
  title,
  custom: { uuid, created_at: "2024-01-01T00:00:00Z", timestamp: "2024-01-01T00:00:00Z" },
});

const LIBRARY = [
  reference("same", "First", U[0] as string),
  reference("same", "Second", U[1] as string),
  reference("copy-a", "Copy A", U[2] as string),
  reference("copy-b", "Copy B", U[2] as string),
  reference("twin", "Twin one", U[3] as string),
  reference("twin", "Twin two", U[3] as string),
  reference("solo", "Solo", U[4] as string),
];

describe("references with the same id or uuid", () => {
  let root: string;
  let library: string;
  let config: string;

  const run = (...args: string[]) =>
    startProcess(nodeCli, ["--config", config, "--library", library, ...args], {
      env: isolateFrom(root),
    }).closed;
  const content = () => fs.readFileSync(library, "utf-8");

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "duplicate-ids-e2e-"));
    library = path.join(root, "library.json");
    config = path.join(root, "config.toml");
    fs.writeFileSync(
      config,
      `[backup]\ndirectory = ${JSON.stringify(path.join(root, "backups"))}\n`
    );
    fs.writeFileSync(library, JSON.stringify(LIBRARY, null, 2));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("every command refuses an id that two references have, and names both", async () => {
    const before = content();
    for (const args of [
      ["show", "same"],
      ["cite", "same"],
      ["export", "same"],
      ["url", "same"],
      ["deprecate", "same", "--to", "solo"],
      ["deprecate", "solo", "--to", "same"],
      ["attach", "list", "same"],
      ["attach", "get", "same", "--role", "fulltext"],
      ["fulltext", "get", "same"],
    ]) {
      const { code, stdout, stderr } = await run(...args);
      expect(stdout).toBe("");
      expect(stderr).toContain('2 references have the id "same"');
      expect(stderr).toContain(`"First" (uuid ${U[0]}), "Second" (uuid ${U[1]})`);
      expect(stderr).toContain(`--uuid ${U[0]}`);
      expect({ args, code }).toEqual({ args, code: 1 });
    }
    expect(content()).toBe(before);
  });

  it("chooses one of them by its uuid", async () => {
    const shown = await run("show", "--uuid", U[1] as string, "-o", "json");
    expect(JSON.parse(shown.stdout).title).toBe("Second");
    expect(shown.code).toBe(0);
  });

  it("chooses one by its uuid in the subcommands of attach and fulltext, as for a unique id", async () => {
    const file = path.join(root, "notes.txt");
    fs.writeFileSync(file, "notes");
    const uuid = U[1] as string;

    const added = await run("attach", "add", "--uuid", uuid, file, "--role", "notes");
    expect(added.stderr).not.toContain("not found");
    expect(added.code).toBe(0);
    const listed = await run("attach", "list", "--uuid", uuid);
    expect(listed.stdout).toContain("notes.txt");
    expect(listed.code).toBe(0);
    const titlesWithFiles = (JSON.parse(content()) as CslItem[])
      .filter((item) => item.custom?.attachments)
      .map((item) => item.title);
    expect(titlesWithFiles).toEqual(["Second"]);

    for (const args of [
      ["fulltext", "get"],
      ["attach", "get"],
    ]) {
      const unique = await run(...args, "solo");
      const byUuid = await run(...args, "--uuid", uuid);
      expect(byUuid.stderr).not.toContain("not found");
      expect({ args, code: byUuid.code }).toEqual({ args, code: unique.code });
    }
  });

  it("cites the others and fails only for that id, as for one that is not found", async () => {
    const { code, stdout, stderr } = await run("cite", "solo", "same");
    expect(stdout).toContain("Solo");
    expect(stderr).toContain('2 references have the id "same"');
    // Something was cited
    expect(code).toBe(0);
  });

  it("update changes nothing for that id, and a new id by uuid tells them apart", async () => {
    const before = content();
    const refused = await run("update", "same", "--set", "title=Changed");
    expect(refused.stderr).toContain('2 references have the id "same"');
    expect(refused.code).toBe(1);
    expect(content()).toBe(before);

    const renamed = await run("update", "--uuid", U[1] as string, "--set", "id=same-2");
    expect(renamed.code).toBe(0);
    expect(JSON.parse((await run("show", "same", "-o", "json")).stdout).title).toBe("First");
    expect(JSON.parse((await run("show", "same-2", "-o", "json")).stdout).title).toBe("Second");
  });

  it("remove changes nothing for references with the same id and uuid, and says how to correct the file", async () => {
    const before = content();
    for (const args of [
      ["remove", "twin", "--force"],
      ["remove", "--uuid", U[3] as string, "--force"],
    ]) {
      const { code, stderr } = await run(...args);
      expect(stderr).toContain("text editor");
      expect(stderr).toContain('"uuid" line');
      expect(code).toBe(1);
    }
    expect(content()).toBe(before);
  });

  it("check names every id and uuid that several references have", async () => {
    // No DOI or PMID: nothing is looked up
    const text = await run("check", "solo", "--no-metadata");
    expect(text.stderr).toContain("Not unique, so commands refuse them: 2 ids, 2 uuids");
    expect(text.stderr).toContain(`ref update --uuid ${U[1]} --set id=<new-id>`);
    expect(text.stderr).toContain(`2 references have the uuid "${U[2]}"`);
    expect(text.code).toBe(0);

    const json = JSON.parse((await run("check", "solo", "--no-metadata", "-o", "json")).stdout);
    expect(
      json.repeated.map(({ key, value }: { key: string; value: string }) => [key, value])
    ).toEqual([
      ["id", "same"],
      ["id", "twin"],
      ["uuid", U[2]],
      ["uuid", U[3]],
    ]);
    expect(json.repeated[0].references).toEqual([
      expect.objectContaining({ id: "same", title: "First", uuid: U[0] }),
      expect.objectContaining({ id: "same", title: "Second", uuid: U[1] }),
    ]);
    expect(text.stderr).not.toContain("nothing was done");
  });

  it("add skips an item that duplicates an earlier one of the same input", async () => {
    const input = path.join(root, "input.json");
    const item = (id: string, DOI: string) => ({ id, type: "article-journal", title: id, DOI });
    fs.writeFileSync(
      input,
      JSON.stringify([item("new-a", "10.1234/ONCE"), item("new-b", "10.1234/once")])
    );

    const { code, stdout } = await run("add", input, "-o", "json");

    const result = JSON.parse(stdout);
    expect(result.added.map(({ id }: { id: string }) => id)).toEqual(["new-a"]);
    expect(result.skipped).toMatchObject([
      { existingId: "new-a", duplicateType: "doi", inSameInput: true },
    ]);
    expect(code).toBe(0);
  });

  it("add says in text that the duplicate was added from the same input", async () => {
    const input = path.join(root, "input-text.json");
    const item = (id: string) => ({ id, type: "article-journal", title: id, DOI: "10.1234/text" });
    fs.writeFileSync(input, JSON.stringify([item("text-a"), item("text-b")]));

    const { code, stderr, stdout } = await run("add", input);

    expect(`${stdout}${stderr}`).toContain("matches 'text-a', added from the same input");
    expect(code).toBe(0);
  });
});

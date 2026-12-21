/**
 * Unknown nested keys through the HTTP routes (#128).
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../../config/schema.js";
import { Library } from "../../core/library.js";
import { createAddRoute } from "./add.js";
import { createReferencesRoute } from "./references.js";

const STORED = {
  id: "stored",
  type: "article-journal",
  title: "Stored",
  author: [{ family: "Mao", "static-ordering": true }],
  issued: { "date-parts": [[2020]], "x-source": "crossref" },
  custom: {
    uuid: "550e8400-e29b-41d4-a716-446655440001",
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
    attachments: { directory: "d", "x-a": 1, files: [{ filename: "a", role: "r", "x-f": 1 }] },
    check: {
      checked_at: "2024-03-01",
      status: "ok",
      "x-c": 1,
      findings: [{ type: "t", message: "m", "x-d": 1 }],
    },
  },
};

describe("HTTP routes: unknown fields", () => {
  let dir: string;
  let file: string;
  let library: Library;
  let references: ReturnType<typeof createReferencesRoute>;

  const readItems = async () => JSON.parse(await readFile(file, "utf-8"));
  const send = (method: string, path: string, body: unknown) =>
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "refmgr-http-unknown-"));
    file = join(dir, "library.json");
    await writeFile(file, JSON.stringify([STORED]));
    library = await Library.load(file);
    references = createReferencesRoute(library);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("GET returns them", async () => {
    const res = await references.fetch(new Request("http://localhost/id/stored"));
    expect(await res.json()).toEqual(STORED);
  });

  it("PUT of an unrelated field keeps them", async () => {
    const res = await references.fetch(send("PUT", "/id/stored", { updates: { title: "New" } }));
    expect(res.status).toBe(200);

    const [saved] = await readItems();
    expect(saved).toEqual({
      ...STORED,
      title: "New",
      custom: { ...STORED.custom, timestamp: saved.custom.timestamp },
    });
  });

  it("POST keeps them after a reload from disk", async () => {
    const { id: _id, custom: _custom, ...item } = STORED;
    const res = await references.fetch(send("POST", "/", { ...item, id: "posted" }));
    expect(res.status).toBe(201);

    const reloaded = await Library.load(file);
    expect(await reloaded.find("posted")).toMatchObject(item);
  });

  it("add route keeps those of an imported CSL-JSON file and still rejects invalid known keys", async () => {
    const input = join(dir, "input.json");
    const valid = { ...STORED, id: "imported", title: "Imported", custom: undefined };
    const invalid = { id: "bad", type: "book", author: [{ family: 1, "x-a": 1 }] };
    await writeFile(input, JSON.stringify([valid, invalid]));

    const config = { pubmed: {}, url: {}, attachments: { directory: dir } } as unknown as Config;
    const res = await createAddRoute(library, config).fetch(send("POST", "/", { inputs: [input] }));

    const result = await res.json();
    expect(result.added).toHaveLength(1);
    expect(result.failed).toHaveLength(1);
    const [, saved] = await readItems();
    expect(saved.author).toEqual(STORED.author);
    expect(saved.issued).toEqual(STORED.issued);
  });
});

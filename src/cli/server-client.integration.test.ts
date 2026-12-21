import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../core/csl-json/types.js";
import { Library } from "../core/library.js";
import { deprecateReference } from "../features/operations/deprecate.js";
import { createReferencesRoute } from "../server/routes/references.js";
import { ServerClient } from "./server-client.js";

/** ServerClient talking to the real routes, without a network. */
describe("ServerClient against the references routes", () => {
  let dir: string;
  let libraryPath: string;
  let client: ServerClient;

  const readItems = async (): Promise<CslItem[]> =>
    JSON.parse(await readFile(libraryPath, "utf-8"));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "server-client-test-"));
    libraryPath = join(dir, "library.json");
    const items = [
      { id: "a", type: "book", title: "A", volume: "1", custom: { tags: ["t"], note: "n" } },
      { id: "b", type: "book", title: "B" },
    ];
    await writeFile(libraryPath, JSON.stringify(items), "utf-8");
    const route = createReferencesRoute(await Library.load(libraryPath));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      route.fetch(new Request(url.replace("/api/references", ""), init))
    );
    client = new ServerClient("http://localhost");
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  it.each(["id", "uuid"] as const)("should remove undefined fields, by %s", async (idType) => {
    const item = await client.find("a");
    const key = idType === "id" ? "a" : (item?.custom?.uuid as string);

    const result = await client.update(
      key,
      { title: "New", volume: undefined, custom: { tags: undefined } },
      { idType }
    );

    expect(result.updated).toBe(true);
    const [saved] = await readItems();
    expect(saved?.title).toBe("New");
    expect(saved).not.toHaveProperty("volume");
    expect(saved?.custom).not.toHaveProperty("tags");
    expect(saved?.custom?.note).toBe("n");
  });

  it("should clear a superseded mark", async () => {
    await deprecateReference(client, { identifier: "a", target: "b" });
    expect((await readItems())[0]?.custom).toHaveProperty("superseded_by");

    const result = await deprecateReference(client, { identifier: "a", unset: true });

    expect(result.applied).toBe(true);
    expect((await readItems())[0]?.custom).not.toHaveProperty("superseded_by");
  });

  it("should still refuse null for a managed field", async () => {
    await deprecateReference(client, { identifier: "a", target: "b" });

    await expect(
      client.update("a", { custom: { superseded_by: null } } as unknown as Partial<CslItem>)
    ).rejects.toThrow('"custom.superseded_by"');
    expect((await readItems())[0]?.custom).toHaveProperty("superseded_by");
  });

  it("should let detaching the last file remove the attachments", async () => {
    await client.update("a", { custom: { attachments: { directory: "d", files: [] } } });
    expect((await readItems())[0]?.custom).toHaveProperty("attachments");

    await client.update("a", { custom: { attachments: undefined } });

    expect((await readItems())[0]?.custom).not.toHaveProperty("attachments");
  });

  it.each([
    ["the required field type", { fields: ["type"], custom: [] }, '"type"'],
    ["the required field id", { fields: ["id"], custom: [] }, '"id"'],
    ["custom.uuid", { fields: [], custom: ["uuid"] }, '"custom.uuid"'],
    ["custom.created_at", { fields: [], custom: ["created_at"] }, '"custom.created_at"'],
  ])("should answer 400 to a remove list with %s", async (_name, remove, message) => {
    const before = await readFile(libraryPath, "utf-8");

    const response = await fetch("http://localhost/api/references/id/a", {
      method: "PUT",
      body: JSON.stringify({ updates: { title: "New" }, remove }),
    });

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(message);
    expect(await readFile(libraryPath, "utf-8")).toBe(before);
  });

  it("should answer 400 to a malformed remove list", async () => {
    const response = await fetch("http://localhost/api/references/id/a", {
      method: "PUT",
      body: JSON.stringify({ updates: {}, remove: ["volume"] }),
    });

    expect(response.status).toBe(400);
  });
});

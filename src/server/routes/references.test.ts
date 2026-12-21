import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { Library } from "../../core/library.js";
import { createReferencesRoute } from "./references.js";

describe("References Route", () => {
  let testLibraryPath: string;
  let library: Library;
  let route: ReturnType<typeof createReferencesRoute>;

  beforeEach(async () => {
    // Create test library
    const tmpDir = os.tmpdir();
    testLibraryPath = path.join(tmpDir, `test-library-${Date.now()}-${crypto.randomUUID()}.json`);

    // Initialize with empty library file
    await fs.writeFile(testLibraryPath, "[]", "utf-8");
    library = await Library.load(testLibraryPath);

    // Create route with library
    route = createReferencesRoute(library);
  });

  afterEach(async () => {
    // Clean up test library
    try {
      await fs.unlink(testLibraryPath);
    } catch {
      // Ignore if file doesn't exist
    }
  });

  describe("GET /", () => {
    it("should return empty array for empty library", async () => {
      const req = new Request("http://localhost/");
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual([]);
    });

    it("should return all references", async () => {
      // Add test references
      const ref1Item = {
        type: "article-journal" as const,
        title: "Test Article 1",
        author: [{ family: "Doe", given: "John" }],
      };
      const ref2Item = {
        type: "book" as const,
        title: "Test Book",
        author: [{ family: "Smith", given: "Jane" }],
      };

      await library.add(ref1Item);
      await library.add(ref2Item);

      const req = new Request("http://localhost/");
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as CslItem[];
      expect(data).toHaveLength(2);
      expect(data[0].title).toBe("Test Article 1");
      expect(data[1].title).toBe("Test Book");
    });
  });

  describe("GET /uuid/:uuid", () => {
    it("should return reference by UUID", async () => {
      const refItem = {
        type: "article-journal" as const,
        title: "Test Article",
        author: [{ family: "Doe", given: "John" }],
      };

      await library.add(refItem);

      // Get the UUID from the added reference
      const addedItem = (await library.getAll())[0];
      const uuid = addedItem.custom?.uuid;

      const req = new Request(`http://localhost/uuid/${uuid}`);
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as CslItem;
      expect(data.title).toBe("Test Article");
      expect(data.custom?.uuid).toBe(uuid);
    });

    it("should return 404 for non-existent UUID", async () => {
      const req = new Request("http://localhost/uuid/00000000-0000-0000-0000-000000000000");
      const res = await route.fetch(req);

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data).toHaveProperty("error");
    });
  });

  describe("GET /id/:id", () => {
    it("should return reference by citation ID", async () => {
      const refItem = {
        type: "article-journal" as const,
        title: "Test Article",
        author: [{ family: "Doe", given: "John" }],
      };

      await library.add(refItem);

      // Get the ID from the added reference
      const addedItem = (await library.getAll())[0];
      const id = addedItem.id;

      const req = new Request(`http://localhost/id/${id}`);
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as CslItem;
      expect(data.title).toBe("Test Article");
      expect(data.id).toBe(id);
    });

    it("should return 404 for non-existent ID", async () => {
      const req = new Request("http://localhost/id/non-existent-id");
      const res = await route.fetch(req);

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data).toHaveProperty("error");
    });
  });

  describe("POST /", () => {
    it("should create new reference", async () => {
      const newRef = {
        type: "article-journal" as const,
        title: "New Article",
        author: [{ family: "Johnson", given: "Bob" }],
      };

      const req = new Request("http://localhost/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newRef),
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(201);
      const data = (await res.json()) as CslItem;
      expect(data.title).toBe("New Article");
      expect(data.custom?.uuid).toBeDefined();

      // Verify it was added to library
      const all = await library.getAll();
      expect(all).toHaveLength(1);
    });

    it("should return 400 for invalid data", async () => {
      // Send malformed JSON
      const req = new Request("http://localhost/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{ invalid json }",
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data).toHaveProperty("error");
    });

    it("should persist the created reference to disk", async () => {
      const newRef = {
        type: "article-journal" as const,
        title: "Persisted Article",
        author: [{ family: "Johnson", given: "Bob" }],
      };

      const req = new Request("http://localhost/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newRef),
      });
      const res = await route.fetch(req);
      expect(res.status).toBe(201);

      // Verify persistence by reading the file directly
      const fileContents = await fs.readFile(testLibraryPath, "utf-8");
      const persisted = JSON.parse(fileContents) as CslItem[];
      expect(persisted).toHaveLength(1);
      expect(persisted[0].title).toBe("Persisted Article");
    });

    it("should return 5xx when saving fails (not 400)", async () => {
      // Simulate a disk-side failure (ENOSPC, EACCES, etc.) by making write()
      // reject after the body has been successfully parsed and validated.
      const originalWrite = library.write.bind(library);
      library.write = async () => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), {
          code: "ENOSPC",
        });
      };

      try {
        const newRef = {
          type: "article-journal" as const,
          title: "Save Should Fail",
        };

        const req = new Request("http://localhost/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(newRef),
        });
        const res = await route.fetch(req);

        expect(res.status).toBeGreaterThanOrEqual(500);
        expect(res.status).toBeLessThan(600);
        const data = (await res.json()) as { error?: string };
        expect(data).toHaveProperty("error");
        // Must NOT misreport a save failure as "Invalid request body"
        expect(data.error).not.toBe("Invalid request body");
      } finally {
        library.write = originalWrite;
      }
    });
  });

  describe("null values and invalid items (#121)", () => {
    const send = (method: string, url: string, body: unknown) =>
      route.fetch(
        new Request(`http://localhost${url}`, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      );
    const readFileItems = async () => JSON.parse(await fs.readFile(testLibraryPath, "utf-8"));

    it.each(["id", "uuid"] as const)("PUT /%s should remove a field given as null", async (by) => {
      const item = await library.add({ id: "a-2026", type: "book", title: "A", page: "1-2" });
      await library.save();
      const key = by === "id" ? item.id : item.custom?.uuid;

      const res = await send("PUT", `/${by}/${key}`, { updates: { page: null } });

      expect(res.status).toBe(200);
      expect((await readFileItems())[0]).not.toHaveProperty("page");
      expect(await (await Library.load(testLibraryPath)).getAll()).toHaveLength(1);
    });

    it.each(["id", "uuid"] as const)(
      "PUT /%s should return 400 for an invalid value and keep serving",
      async (by) => {
        const item = await library.add({ id: "a-2026", type: "book", title: "A" });
        await library.save();
        const before = await readFileItems();
        const key = by === "id" ? item.id : item.custom?.uuid;

        const res = await send("PUT", `/${by}/${key}`, { updates: { volume: 12 } });

        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toContain("[a-2026] volume");
        expect(await readFileItems()).toEqual(before);

        const next = await send("PUT", `/${by}/${key}`, { updates: { volume: "12" } });
        expect(next.status).toBe(200);
        expect((await readFileItems())[0].volume).toBe("12");
      }
    );

    it.each([
      ["a string", "abc"],
      ["an array", ["x"]],
      ["a number", 5],
      ["null", null],
    ])("PUT should reject custom given as %s even with a remove list", async (_name, custom) => {
      await library.add({ id: "a-2026", type: "book", custom: { tags: ["t"], note: "n" } });
      await library.save();
      const before = await readFileItems();

      for (const fields of [[], ["custom"]]) {
        const res = await send("PUT", "/id/a-2026", {
          updates: { custom },
          remove: { fields, custom: ["tags"] },
        });

        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toContain("custom");
      }
      expect(await readFileItems()).toEqual(before);
      expect(library.isDirty()).toBe(false);
    });

    it("POST / should return 400 for an invalid item and keep serving", async () => {
      const res = await send("POST", "/", { type: "book", title: "A", page: null });

      expect(res.status).toBe(400);
      expect(((await res.json()) as { details: string }).details).toContain("page");
      expect(await readFileItems()).toEqual([]);

      expect((await send("POST", "/", { type: "book", title: "A" })).status).toBe(201);
    });
  });

  describe("PUT /uuid/:uuid", () => {
    it("should update existing reference by UUID", async () => {
      const refItem = {
        type: "article-journal" as const,
        title: "Original Title",
        author: [{ family: "Doe", given: "John" }],
      };

      await library.add(refItem);
      await library.save();

      // Get the UUID from the added reference
      const addedItem = (await library.getAll())[0];
      const uuid = addedItem.custom?.uuid;

      const updates = {
        type: "article-journal",
        title: "Updated Title",
        author: [{ family: "Doe", given: "John" }],
        custom: { uuid },
      };

      const req = new Request(`http://localhost/uuid/${uuid}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as { updated: boolean; item?: CslItem };
      expect(data.updated).toBe(true);
      expect(data.item?.title).toBe("Updated Title");

      // Verify it was updated in library
      const found = await library.find(uuid ?? "", { idType: "uuid" });
      expect(found?.title).toBe("Updated Title");
    });

    it("should return 404 for non-existent UUID", async () => {
      const updates = {
        type: "article-journal",
        title: "Updated Title",
      };

      const req = new Request("http://localhost/uuid/00000000-0000-0000-0000-000000000000", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(404);
    });
  });

  describe("PUT /id/:id", () => {
    it("should update existing reference by citation ID", async () => {
      const refItem = {
        type: "article-journal" as const,
        title: "Original Title",
        author: [{ family: "Doe", given: "John" }],
      };

      await library.add(refItem);
      await library.save();

      // Get the ID from the added reference
      const addedItem = (await library.getAll())[0];
      const id = addedItem.id;

      const updates = {
        title: "Updated Title",
      };

      const req = new Request(`http://localhost/id/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as { updated: boolean; item?: CslItem };
      expect(data.updated).toBe(true);
      expect(data.item?.title).toBe("Updated Title");

      // Verify it was updated in library
      const found = await library.find(id);
      expect(found?.title).toBe("Updated Title");
    });

    it("should return 404 for non-existent ID", async () => {
      const updates = {
        title: "Updated Title",
      };

      const req = new Request("http://localhost/id/non-existent-id", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(404);
    });
  });

  describe("DELETE /uuid/:uuid", () => {
    it("should delete reference by UUID", async () => {
      const refItem = {
        type: "article-journal" as const,
        title: "To Delete",
        author: [{ family: "Doe", given: "John" }],
      };

      await library.add(refItem);
      await library.save();

      // Get the UUID from the added reference
      const addedItem = (await library.getAll())[0];
      const uuid = addedItem.custom?.uuid;

      const req = new Request(`http://localhost/uuid/${uuid}`, {
        method: "DELETE",
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as { removed: boolean; removedItem?: CslItem };
      expect(data.removed).toBe(true);
      expect(data.removedItem).toBeDefined();
      expect(data.removedItem?.title).toBe("To Delete");

      // Verify it was removed from library
      const found = await library.find(uuid, { idType: "uuid" });
      expect(found).toBeUndefined();
    });

    it("should return 404 for non-existent UUID", async () => {
      const req = new Request("http://localhost/uuid/00000000-0000-0000-0000-000000000000", {
        method: "DELETE",
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(404);
    });
  });

  it("DELETE should answer 409 and remove nothing if two references have the id", async () => {
    const twins = [1, 2].map((n) => ({ id: "a", type: "book", title: `Title ${n}` }));
    await fs.writeFile(testLibraryPath, JSON.stringify(twins), "utf-8");
    library = await Library.load(testLibraryPath);
    route = createReferencesRoute(library);

    const res = await route.fetch(new Request("http://localhost/id/a", { method: "DELETE" }));

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Nothing was removed");
    expect(await library.getAll()).toHaveLength(2);
  });

  describe("DELETE with attachments", () => {
    let attachmentsDirectory: string;

    beforeEach(async () => {
      attachmentsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "route-attachments-"));
      const config = {
        library: testLibraryPath,
        attachments: { directory: attachmentsDirectory },
        backup: { directory: path.join(attachmentsDirectory, "backups") },
      } as Config;
      route = createReferencesRoute(library, config);
    });

    afterEach(async () => {
      await fs.rm(attachmentsDirectory, { recursive: true, force: true });
    });

    it.each(["id", "uuid"] as const)("by %s should keep the files and report them", async (by) => {
      const folder = path.join(attachmentsDirectory, "a-aaaaaaaa");
      await fs.mkdir(folder);
      await fs.writeFile(path.join(folder, "supplement-data.csv"), "csv");
      const files = [{ filename: "supplement-data.csv", role: "supplement" }];
      const item = await library.add({
        id: "a",
        type: "book",
        custom: { attachments: { directory: "a-aaaaaaaa", files } },
      } as CslItem);
      await library.save();
      const key = by === "id" ? item.id : item.custom?.uuid;

      const res = await route.fetch(
        new Request(`http://localhost/${by}/${key}?deleteAttachments=true`, { method: "DELETE" })
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        removed: true,
        attachments: {
          directory: folder.replace(/\\/g, "/"),
          deleted: [],
          kept: [{ filename: "supplement-data.csv" }],
        },
      });
      expect(await fs.readdir(folder)).toEqual(["supplement-data.csv"]);
    });
  });

  describe("DELETE /id/:id", () => {
    it("should delete reference by citation ID", async () => {
      const refItem = {
        type: "article-journal" as const,
        title: "To Delete",
        author: [{ family: "Doe", given: "John" }],
      };

      await library.add(refItem);
      await library.save();

      // Get the ID from the added reference
      const addedItem = (await library.getAll())[0];
      const id = addedItem.id;

      const req = new Request(`http://localhost/id/${id}`, {
        method: "DELETE",
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(200);
      const data = (await res.json()) as { removed: boolean; removedItem?: CslItem };
      expect(data.removed).toBe(true);
      expect(data.removedItem).toBeDefined();
      expect(data.removedItem?.title).toBe("To Delete");

      // Verify it was removed from library
      const found = await library.find(id);
      expect(found).toBeUndefined();
    });

    it("should return 404 for non-existent ID", async () => {
      const req = new Request("http://localhost/id/non-existent-id", {
        method: "DELETE",
      });
      const res = await route.fetch(req);

      expect(res.status).toBe(404);
    });
  });
});

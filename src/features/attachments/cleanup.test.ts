/**
 * Runs on real files: what matters is what is left on disk.
 * Everything lives in a temp directory; `outside` stands for the user's other files.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { cleanUpAttachments } from "./cleanup.js";

const FOLDER = "a-aaaaaaaa";

describe("cleanUpAttachments", () => {
  let tempDir: string;
  let base: string;
  let outside: string;

  beforeEach(async () => {
    tempDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "attachment-cleanup-")));
    base = path.join(tempDir, "attachments");
    outside = path.join(tempDir, "outside");
    await fs.mkdir(base);
    await fs.mkdir(outside);
  });

  afterEach(async () => {
    await fs.chmod(path.join(base, FOLDER), 0o755).catch(() => {});
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const write = async (...segments: string[]): Promise<string> => {
    const file = path.join(...segments);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "content");
    return file;
  };

  const exists = (file: string) =>
    fs.lstat(file).then(
      () => true,
      () => false
    );

  const createItem = (
    id: string,
    attachments?: { directory: string; files: string[] }
  ): CslItem => ({
    id,
    type: "book",
    custom: {
      uuid: `${id.charAt(0).repeat(8)}-0000-4000-8000-000000000000`,
      created_at: "2024-01-01T00:00:00.000Z",
      timestamp: "2024-01-01T00:00:00.000Z",
      ...(attachments && {
        attachments: {
          directory: attachments.directory,
          files: attachments.files.map((filename) => ({ filename, role: "supplement" })),
        },
      }),
    },
  });

  const cleanUp = (item: CslItem, others: CslItem[] = [], deleteFiles = true) =>
    cleanUpAttachments(item, {
      attachmentsDirectory: base,
      deleteFiles,
      getOtherItems: async () => others,
    });

  const inOutput = (p: string) => p.replace(/\\/g, "/");

  describe("deleting", () => {
    it("deletes files of every role and the folder", async () => {
      await write(base, FOLDER, "fulltext.pdf");
      await write(base, FOLDER, "supplement-data.csv");
      const item = createItem("a", {
        directory: FOLDER,
        files: ["fulltext.pdf", "supplement-data.csv"],
      });

      const result = await cleanUp(item);

      expect(result).toEqual({
        directory: inOutput(path.join(base, FOLDER)),
        deleted: ["fulltext.pdf", "supplement-data.csv"],
        kept: [],
      });
      expect(await fs.readdir(base)).toEqual([]);
    });

    it("works in a nested folder, as created for an id with a slash", async () => {
      await write(base, "10.1000", FOLDER, "fulltext.pdf");
      const item = createItem("a", { directory: `10.1000/${FOLDER}`, files: ["fulltext.pdf"] });

      expect((await cleanUp(item))?.deleted).toEqual(["fulltext.pdf"]);
      expect(await exists(path.join(base, "10.1000", FOLDER))).toBe(false);
    });

    it("works when attachments.directory itself is a symbolic link", async () => {
      const real = path.join(tempDir, "real-attachments");
      await fs.rename(base, real);
      await fs.symlink(real, base);
      await write(base, FOLDER, "fulltext.pdf");

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }));

      expect(result?.deleted).toEqual(["fulltext.pdf"]);
      expect(await fs.readdir(real)).toEqual([]);
    });

    it("keeps files that are not recorded, and reports them", async () => {
      await write(base, FOLDER, "fulltext.pdf");
      await write(base, FOLDER, "my-notes.txt");
      await write(base, FOLDER, "sub", "x.txt");

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }));

      expect(result?.deleted).toEqual(["fulltext.pdf"]);
      expect(result?.kept).toEqual([
        { filename: "my-notes.txt", reason: "not recorded as an attachment" },
        { filename: "sub/", reason: "not recorded as an attachment" },
      ]);
      expect(await exists(path.join(base, FOLDER, "my-notes.txt"))).toBe(true);
      expect(await exists(path.join(base, FOLDER, "sub", "x.txt"))).toBe(true);
    });

    it("reports files in the default folder of a reference without attachment metadata", async () => {
      const file = await write(base, FOLDER, "unsynced.pdf");

      const result = await cleanUp(createItem("a"));

      expect(result).toEqual({
        directory: inOutput(path.join(base, FOLDER)),
        deleted: [],
        kept: [{ filename: "unsynced.pdf", reason: "not recorded as an attachment" }],
      });
      expect(await exists(file)).toBe(true);
    });

    it("does not claim to have deleted a file that was already gone", async () => {
      await write(base, FOLDER, "fulltext.pdf");
      const item = createItem("a", { directory: FOLDER, files: ["fulltext.pdf", "gone.csv"] });

      expect(await cleanUp(item)).toMatchObject({ deleted: ["fulltext.pdf"], kept: [] });
      expect(await cleanUp(item)).toBeUndefined();
    });

    it("deletes a recorded symbolic link but not its target", async () => {
      const target = await write(outside, "paper.pdf");
      await fs.mkdir(path.join(base, FOLDER));
      await fs.symlink(target, path.join(base, FOLDER, "fulltext.pdf"));

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }));

      expect(result?.deleted).toEqual(["fulltext.pdf"]);
      expect(await exists(target)).toBe(true);
    });

    it("keeps a folder that a recorded file name points to", async () => {
      await write(base, FOLDER, "sub", "x.txt");

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["sub"] }));

      expect(result).toMatchObject({
        deleted: [],
        kept: [{ filename: "sub/", reason: "a folder" }],
      });
      expect(await exists(path.join(base, FOLDER, "sub", "x.txt"))).toBe(true);
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "reports files it could not delete, with the reason",
      async () => {
        await write(base, FOLDER, "fulltext.pdf");
        await fs.chmod(path.join(base, FOLDER), 0o555);

        const result = await cleanUp(
          createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] })
        );

        expect(result?.directory).toBe(inOutput(path.join(base, FOLDER)));
        expect(result?.deleted).toEqual([]);
        expect(result?.kept).toEqual([
          { filename: "fulltext.pdf", reason: expect.stringContaining("EACCES") },
        ]);
      }
    );
  });

  describe("a recorded folder that is not safely inside attachments.directory", () => {
    it.each([
      ["parent", ".."],
      ["escaping", "../outside"],
      ["escaping through a folder", `${FOLDER}/../../outside`],
      ["dot", "."],
      ["empty", ""],
      ["other folder through ..", `${FOLDER}/../b-bbbbbbbb`],
      ["Windows separators", "..\\outside"],
    ])("deletes nothing for %s", async (_name, directory) => {
      const files = [
        await write(outside, "x.pdf"),
        await write(tempDir, "x.pdf"),
        await write(base, "x.pdf"),
        await write(base, FOLDER, "x.pdf"),
        await write(base, "b-bbbbbbbb", "x.pdf"),
      ];

      const result = await cleanUp(createItem("a", { directory, files: ["x.pdf"] }));

      for (const file of files) expect(await exists(file)).toBe(true);
      expect(result?.deleted ?? []).toEqual([]);
      if (!directory.includes("\\")) {
        expect(result?.kept).toEqual([
          { filename: "x.pdf", reason: expect.stringContaining("attachments directory") },
        ]);
      }
    });

    it("deletes nothing for an absolute path", async () => {
      const file = await write(outside, "x.pdf");

      await cleanUp(createItem("a", { directory: outside, files: ["x.pdf"] }));

      expect(await exists(file)).toBe(true);
    });

    it("deletes nothing when the folder is a symbolic link", async () => {
      const file = await write(outside, "x.pdf");
      await fs.symlink(outside, path.join(base, FOLDER));

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["x.pdf"] }));

      expect(await exists(file)).toBe(true);
      expect(result).toMatchObject({
        deleted: [],
        kept: [{ filename: "x.pdf", reason: expect.stringContaining("symbolic link") }],
      });
    });

    it("deletes nothing when a parent of the folder is a symbolic link", async () => {
      const file = await write(outside, FOLDER, "x.pdf");
      await fs.symlink(outside, path.join(base, "link"));

      await cleanUp(createItem("a", { directory: `link/${FOLDER}`, files: ["x.pdf"] }));

      expect(await exists(file)).toBe(true);
    });
  });

  describe("a recorded file name that is not a plain name", () => {
    it.each([
      ["parent", "../x.pdf"],
      ["escaping", "../../outside/x.pdf"],
      ["another reference", "../b-bbbbbbbb/x.pdf"],
      ["a subfolder", "sub/x.pdf"],
      ["dot", "."],
      ["dot dot", ".."],
      ["empty", ""],
      ["NUL", "x\0.pdf"],
    ])("deletes only the other files for %s", async (_name, filename) => {
      const files = [
        await write(outside, "x.pdf"),
        await write(base, "x.pdf"),
        await write(base, "b-bbbbbbbb", "x.pdf"),
        await write(base, FOLDER, "sub", "x.pdf"),
      ];
      await write(base, FOLDER, "fulltext.pdf");

      const result = await cleanUp(
        createItem("a", { directory: FOLDER, files: [filename, "fulltext.pdf"] })
      );

      expect(result?.deleted).toEqual(["fulltext.pdf"]);
      for (const file of files) expect(await exists(file)).toBe(true);
      if (filename.endsWith("/x.pdf")) {
        expect(result?.kept).toContainEqual({
          filename,
          reason: "not a plain file name",
        });
      }
    });

    it("deletes nothing for an absolute path", async () => {
      const file = await write(outside, "x.pdf");
      await fs.mkdir(path.join(base, FOLDER));

      await cleanUp(createItem("a", { directory: FOLDER, files: [file] }));

      expect(await exists(file)).toBe(true);
    });
  });

  describe("a folder that another reference uses", () => {
    const sharing = (directory: string, files = ["fulltext.pdf"]) =>
      createItem("b", { directory, files });

    it.each([
      ["the same name", sharing(FOLDER)],
      ["no files", sharing(FOLDER, [])],
      ["another spelling", sharing(`./${FOLDER}/`)],
      ["different case", sharing(FOLDER.toUpperCase())],
      ["a file name with a path", sharing("b-bbbbbbbb", [`../${FOLDER}/fulltext.pdf`])],
    ])("deletes nothing: %s", async (_name, other) => {
      const file = await write(base, FOLDER, "fulltext.pdf");

      const result = await cleanUp(
        createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }),
        [createItem("c"), other]
      );

      expect(await exists(file)).toBe(true);
      expect(result).toMatchObject({
        deleted: [],
        kept: [{ filename: "fulltext.pdf", reason: "the folder is also used by [b]" }],
      });
    });

    it("notices one that reaches the folder through a symbolic link", async () => {
      const file = await write(base, FOLDER, "fulltext.pdf");
      await fs.symlink(path.join(base, FOLDER), path.join(base, "link"));

      await cleanUp(createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }), [
        sharing("link"),
      ]);

      expect(await exists(file)).toBe(true);
    });

    it("notices one without metadata whose default folder it is", async () => {
      const file = await write(base, "b-bbbbbbbb", "x.pdf");

      await cleanUp(createItem("a", { directory: "b-bbbbbbbb", files: ["x.pdf"] }), [
        createItem("b"),
      ]);

      expect(await exists(file)).toBe(true);
    });

    it("leaves a folder nested in the removed one alone", async () => {
      const nested = await write(base, FOLDER, "b-bbbbbbbb", "x.pdf");
      await write(base, FOLDER, "fulltext.pdf");

      const result = await cleanUp(
        createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }),
        [sharing(`${FOLDER}/b-bbbbbbbb`, ["x.pdf"])]
      );

      expect(result?.deleted).toEqual(["fulltext.pdf"]);
      expect(await exists(nested)).toBe(true);
    });

    it("deletes nothing when the other references cannot be read", async () => {
      const file = await write(base, FOLDER, "fulltext.pdf");

      const result = await cleanUpAttachments(
        createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }),
        {
          attachmentsDirectory: base,
          deleteFiles: true,
          getOtherItems: () => Promise.reject(new Error("server gone")),
        }
      );

      expect(await exists(file)).toBe(true);
      expect(result?.kept).toEqual([
        { filename: "fulltext.pdf", reason: expect.stringContaining("server gone") },
      ]);
    });
  });

  describe("keeping", () => {
    it("deletes nothing and reports the folder and its files", async () => {
      await write(base, FOLDER, "fulltext.pdf");
      await write(base, FOLDER, "extra.txt");

      const result = await cleanUp(
        createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }),
        [],
        false
      );

      expect(result).toEqual({
        directory: inOutput(path.join(base, FOLDER)),
        deleted: [],
        kept: [
          { filename: "extra.txt", reason: "not recorded as an attachment" },
          { filename: "fulltext.pdf" },
        ],
      });
      expect((await fs.readdir(path.join(base, FOLDER))).sort()).toEqual([
        "extra.txt",
        "fulltext.pdf",
      ]);
    });

    it.each([
      ["no folder", createItem("a")],
      [
        "a recorded folder that does not exist",
        createItem("a", { directory: FOLDER, files: ["x"] }),
      ],
      ["no uuid", { id: "a", type: "book" } as CslItem],
    ])("reports nothing for %s", async (_name, item) => {
      expect(await cleanUp(item, [], false)).toBeUndefined();
    });
  });
});

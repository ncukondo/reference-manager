/**
 * Runs on real files: what matters is what is left on disk.
 * Everything lives in a temp directory; `outside` stands for the user's other files.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CslItem } from "../../core/csl-json/types.js";
import { InterruptedError } from "../../core/interrupted-error.js";
import { type AttachmentLocations, cleanUpAttachments } from "./cleanup.js";
import { isWorkingName } from "./file-steps.js";

const FOLDER = "a-aaaaaaaa";

/** Runs after each file that is set aside, to change something in between */
const afterRename = vi.hoisted(() => ({
  current: undefined as ((from: string, to: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const rename = async (from: string, to: string) => {
    await original.rename(from, to);
    await afterRename.current?.(from, to);
  };
  return { ...original, rename };
});

// A folder that does not answer gets 0.3 s here instead of 5 s
vi.mock("./file-steps.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./file-steps.js")>();
  class TimeLimit extends original.TimeLimit {
    constructor(folder: string) {
      super(folder, 300);
    }
  }
  return { ...original, TimeLimit };
});

describe("cleanUpAttachments", () => {
  let tempDir: string;
  let base: string;
  let outside: string;
  let locations: AttachmentLocations;

  beforeEach(async () => {
    tempDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "attachment-cleanup-")));
    base = path.join(tempDir, "attachments");
    outside = path.join(tempDir, "outside");
    await fs.mkdir(base);
    await fs.mkdir(outside);
    locations = {
      attachmentsDirectory: base,
      libraryPath: path.join(tempDir, "library", "library.json"),
      backupDirectory: path.join(tempDir, "backups"),
    };
  });

  afterEach(async () => {
    afterRename.current = undefined;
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
      locations,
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
        unverified: [],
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
        unverified: [],
      });
      expect(await exists(file)).toBe(true);
    });

    it("reports a recorded file that is not there instead of claiming to have deleted it", async () => {
      await write(base, FOLDER, "fulltext.pdf");
      const item = createItem("a", { directory: FOLDER, files: ["fulltext.pdf", "gone.csv"] });

      expect(await cleanUp(item)).toMatchObject({
        deleted: ["fulltext.pdf"],
        kept: [],
        unverified: [{ filename: "gone.csv", reason: "not found" }],
      });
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
        kept: [{ filename: "sub/", reason: "a folder, not a file" }],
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
          { filename: "fulltext.pdf", reason: "could not be deleted: permission denied" },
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
          locations,
          deleteFiles: true,
          getOtherItems: () => Promise.reject(new Error("server gone")),
        }
      );

      expect(await exists(file)).toBe(true);
      expect(result?.kept).toEqual([
        {
          filename: "fulltext.pdf",
          reason: "could not check whether other references use the folder: server gone",
        },
      ]);
    });
    it("says that an interruption after the save stopped the check, not the save", async () => {
      const file = await write(base, FOLDER, "fulltext.pdf");

      const result = await cleanUpAttachments(
        createItem("a", { directory: FOLDER, files: ["fulltext.pdf"] }),
        {
          locations,
          deleteFiles: true,
          getOtherItems: () => Promise.reject(new InterruptedError("SIGINT")),
        }
      );

      expect(await exists(file)).toBe(true);
      expect(result?.kept).toEqual([
        {
          filename: "fulltext.pdf",
          reason: "could not check whether other references use the folder: interrupted by SIGINT",
        },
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
        unverified: [],
      });
      expect((await fs.readdir(path.join(base, FOLDER))).sort()).toEqual([
        "extra.txt",
        "fulltext.pdf",
      ]);
    });

    it.each([
      ["no folder", createItem("a")],
      ["a recorded folder without files", createItem("a", { directory: FOLDER, files: [] })],
      ["no uuid", { id: "a", type: "book" } as CslItem],
    ])("reports nothing for %s", async (_name, item) => {
      expect(await cleanUp(item, [], false)).toBeUndefined();
    });
  });

  describe("files that cannot be confirmed", () => {
    const item = () => createItem("a", { directory: FOLDER, files: ["fulltext.pdf", "data.csv"] });

    it.each([true, false])(
      "tells when attachments.directory cannot be reached (deleteFiles: %s)",
      async (deleteFiles) => {
        await fs.rename(base, path.join(tempDir, "unplugged"));

        const reason = "the attachments directory cannot be reached";
        expect(await cleanUp(item(), [], deleteFiles)).toEqual({
          directory: inOutput(path.join(base, FOLDER)),
          deleted: [],
          kept: [],
          unverified: [
            { filename: "fulltext.pdf", reason },
            { filename: "data.csv", reason },
          ],
        });
      }
    );

    it.each([true, false])(
      "tells when the folder is missing (deleteFiles: %s)",
      async (deleteFiles) => {
        expect(await cleanUp(item(), [], deleteFiles)).toMatchObject({
          kept: [],
          unverified: [
            { filename: "fulltext.pdf", reason: "not found" },
            { filename: "data.csv", reason: "not found" },
          ],
        });
      }
    );

    it("tells which file is missing when keeping the others", async () => {
      await write(base, FOLDER, "fulltext.pdf");

      expect(await cleanUp(item(), [], false)).toMatchObject({
        kept: [{ filename: "fulltext.pdf" }],
        unverified: [{ filename: "data.csv", reason: "not found" }],
      });
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "tells when the folder cannot be checked",
      async () => {
        await write(base, FOLDER, "fulltext.pdf");
        await fs.chmod(base, 0o000);
        try {
          const result = await cleanUp(item());
          expect(result).toMatchObject({ deleted: [], kept: [] });
          expect(result?.unverified[0]).toEqual({
            filename: "fulltext.pdf",
            reason: "could not be checked: permission denied",
          });
        } finally {
          await fs.chmod(base, 0o755);
        }
      }
    );
  });

  describe("attachments.directory is a symbolic link", () => {
    let store: string;

    beforeEach(async () => {
      store = path.join(tempDir, "elsewhere", "store");
      await fs.mkdir(path.dirname(store));
      await fs.rename(base, store);
      await fs.symlink(store, base);
    });

    it.each([
      ["a folder with ..", `../attachments/${FOLDER}`, "x.pdf"],
      ["a file name with ..", "b-1", `../../attachments/${FOLDER}/x.pdf`],
      ["the plain name", FOLDER, "x.pdf"],
    ])("notices another user recorded as %s", async (_name, directory, filename) => {
      const file = await write(store, FOLDER, "x.pdf");
      const other = createItem("b", { directory, files: [filename] });

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["x.pdf"] }), [
        other,
      ]);

      expect(await exists(file)).toBe(true);
      expect(result?.kept).toEqual([
        { filename: "x.pdf", reason: "the folder is also used by [b]" },
      ]);
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "deletes nothing when it cannot be determined where another reference has its files",
    async () => {
      const file = await write(base, FOLDER, "x.pdf");
      const closed = path.join(base, "closed");
      await fs.mkdir(closed, { mode: 0o000 });
      const other = createItem("b", { directory: "closed/b-1", files: ["x.pdf"] });

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["x.pdf"] }), [
        other,
      ]);
      await fs.chmod(closed, 0o755);

      expect(await exists(file)).toBe(true);
      expect(result?.kept[0]?.reason).toBe(
        "could not check whether [b] uses the folder: permission denied"
      );
    }
  );

  describe("changes while the files are being deleted", () => {
    const swapFolder = async () => {
      await fs.rename(path.join(base, FOLDER), path.join(tempDir, "moved"));
      await fs.symlink(outside, path.join(base, FOLDER));
    };
    const item = () => createItem("a", { directory: FOLDER, files: ["1.pdf", "2.pdf"] });

    beforeEach(async () => {
      for (const name of ["1.pdf", "2.pdf"]) {
        await write(base, FOLDER, name);
        await write(outside, name);
      }
    });

    it("deletes nothing if the folder is replaced while the references are read", async () => {
      const result = await cleanUpAttachments(item(), {
        locations,
        deleteFiles: true,
        getOtherItems: async () => {
          await swapFolder();
          return [];
        },
      });

      expect((await fs.readdir(outside)).sort()).toEqual(["1.pdf", "2.pdf"]);
      expect(result?.deleted).toEqual([]);
    });

    it("stops if the folder is replaced between two files", async () => {
      afterRename.current = async () => {
        afterRename.current = undefined;
        await swapFolder();
      };

      const result = await cleanUp(item());

      expect((await fs.readdir(outside)).sort()).toEqual(["1.pdf", "2.pdf"]);
      expect(result?.deleted).toEqual([]);
      // The first was set aside in the folder that was moved, and cannot be put back
      const [aside] = (await fs.readdir(path.join(tempDir, "moved"))).filter(isWorkingName);
      expect(aside).toBeDefined();
      expect(result?.kept).toEqual([
        {
          filename: "1.pdf",
          reason: `the folder was replaced during the deletion; the file was renamed ${aside}`,
        },
        { filename: "2.pdf", reason: "the folder was replaced during the deletion" },
      ]);
    });

    it("puts a file that was set aside back if the folder is still there", async () => {
      const moved = path.join(tempDir, "moved");
      afterRename.current = async () => {
        afterRename.current = undefined;
        // A link in its place, to the same folder
        await fs.rename(path.join(base, FOLDER), moved);
        await fs.symlink(moved, path.join(base, FOLDER));
      };

      const result = await cleanUp(item());

      expect((await fs.readdir(moved)).sort()).toEqual(["1.pdf", "2.pdf"]);
      expect(result?.deleted).toEqual([]);
      expect(result?.kept).toEqual([
        { filename: "1.pdf", reason: "the folder was replaced during the deletion" },
        { filename: "2.pdf", reason: "the folder was replaced during the deletion" },
      ]);
    });
  });

  it("treats a link that differs from its target only in case as a link", async (context) => {
    const file = await write(base, "a-1", "x.pdf");
    if (await exists(path.join(base, "A-1"))) return context.skip(); // file system ignores case
    await fs.symlink("a-1", path.join(base, "A-1"));

    const result = await cleanUp(createItem("a", { directory: "A-1", files: ["x.pdf"] }));

    expect(await exists(file)).toBe(true);
    expect(result?.kept[0]?.reason).toContain("symbolic link");
  });

  describe("the library's own files", () => {
    it("deletes nothing in the folder of the library file", async () => {
      locations.libraryPath = await write(base, FOLDER, "library.json");
      const temporary = await write(base, FOLDER, "library.json.123");

      const result = await cleanUp(
        createItem("a", { directory: FOLDER, files: ["library.json", "library.json.123"] })
      );

      expect(await exists(locations.libraryPath)).toBe(true);
      expect(await exists(temporary)).toBe(true);
      expect(result?.kept[0]).toEqual({
        filename: "library.json",
        reason: "the folder holds the library file",
      });
    });

    it("follows a library path that is a symbolic link", async () => {
      const real = await write(base, FOLDER, "library.json");
      await fs.symlink(real, path.join(tempDir, "link.json"));
      locations.libraryPath = path.join(tempDir, "link.json");

      await cleanUp(createItem("a", { directory: FOLDER, files: ["library.json"] }));

      expect(await exists(real)).toBe(true);
    });

    it.each([[["backups"]], [["backups", "library-123"]]])(
      "deletes nothing in the backup directory (%j)",
      async (segments) => {
        locations.backupDirectory = path.join(base, "backups");
        const file = await write(base, ...segments, "1.json.gz");

        const result = await cleanUp(
          createItem("a", { directory: segments.join("/"), files: ["1.json.gz"] })
        );

        expect(await exists(file)).toBe(true);
        expect(result?.kept[0]?.reason).toBe("the folder holds the library backups");
      }
    );
  });

  it("says who uses a folder nested in the removed one", async () => {
    await write(base, FOLDER, "b-1", "x.pdf");
    await write(base, FOLDER, "x.pdf");

    const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["x.pdf"] }), [
      createItem("b", { directory: `${FOLDER}/b-1`, files: ["x.pdf"] }),
    ]);

    expect(result?.kept).toEqual([{ filename: "b-1/", reason: "used by [b]" }]);
  });

  it.each([
    ["it is the folder", `${FOLDER}/b`, true],
    ["the folder is behind it", `${FOLDER}/b/sub`, true],
    ["another link leads to it", "link/b", true],
    ["its target is not connected", `${FOLDER}/b`, false],
  ])(
    "keeps a link recorded as a file that another reference needs: %s",
    async (_name, directory, isConnected) => {
      await write(base, FOLDER, "x.pdf");
      if (isConnected) await write(outside, "sub", "x.pdf");
      const target = isConnected ? outside : path.join(tempDir, "unplugged");
      await fs.symlink(target, path.join(base, FOLDER, "b"));
      await fs.symlink(path.join(base, FOLDER), path.join(base, "link"));

      const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["x.pdf", "b"] }), [
        createItem("b", { directory, files: ["x.pdf"] }),
      ]);

      expect(await exists(path.join(base, FOLDER, "b"))).toBe(true);
      expect(result?.deleted).toEqual(["x.pdf"]);
      expect(result?.kept).toEqual([{ filename: "b", reason: "used by [b]" }]);
    }
  );

  it.each([
    ["no files", { directory: FOLDER }],
    ["files that are not objects", { directory: FOLDER, files: [null, 1] }],
    ["a folder that is not a string", { directory: 1, files: [] }],
  ])("does not throw for malformed metadata: %s", async (_name, attachments) => {
    const file = await write(base, FOLDER, "x.pdf");
    const item = { id: "a", type: "book", custom: { uuid: "u", attachments } };

    await cleanUp(item as unknown as CslItem);

    expect(await exists(file)).toBe(true);
  });

  it("explains malformed metadata instead of showing an internal error", async () => {
    const attachments = { directory: 1, files: [{ filename: "x.pdf" }] };
    const malformed = (id: string) =>
      ({ id, type: "book", custom: { uuid: id, attachments } }) as unknown as CslItem;
    await write(base, FOLDER, "x.pdf");

    expect((await cleanUp(malformed("a")))?.unverified).toEqual([
      { filename: "x.pdf", reason: "could not be checked: unexpected data" },
    ]);
    const result = await cleanUp(createItem("a", { directory: FOLDER, files: ["x.pdf"] }), [
      malformed("b"),
    ]);
    expect(result?.kept).toEqual([
      {
        filename: "x.pdf",
        reason: "could not check whether [b] uses the folder: unexpected data",
      },
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "explains a folder that cannot be examined instead of showing an internal error",
    async () => {
      const name = "a\\b"; // One folder here, two levels on Windows
      await write(base, name, "x.pdf");

      const result = await cleanUp(createItem("a", { directory: name, files: ["x.pdf"] }));

      expect(result?.kept).toEqual([
        { filename: "x.pdf", reason: "the folder could not be checked: not found" },
      ]);
    }
  );

  it.each([
    ["is not a list", async () => ({ error: "x" }), "unexpected data"],
    ["has empty entries", async () => [null], "unexpected data"],
    ["is cut off", async () => JSON.parse("[{"), "unexpected data"],
  ])("explains it when the answer about other references %s", async (_name, answer, reason) => {
    const file = await write(base, FOLDER, "x.pdf");

    const result = await cleanUpAttachments(
      createItem("a", { directory: FOLDER, files: ["x.pdf"] }),
      { locations, deleteFiles: true, getOtherItems: answer as never }
    );

    expect(await exists(file)).toBe(true);
    expect(result?.kept[0]?.reason).toBe(
      `could not check whether other references use the folder: ${reason}`
    );
  });
  // ADR-018, section 4: the files are set aside under the lock, if the library is unchanged
  describe("under the lock of the library", () => {
    const item = () => createItem("a", { directory: FOLDER, files: ["1.pdf", "2.pdf"] });
    const user = () => createItem("b", { directory: FOLDER, files: ["1.pdf"] });

    beforeEach(async () => {
      for (const name of ["1.pdf", "2.pdf"]) await write(base, FOLDER, name);
    });

    it("sets the files aside under the lock, and deletes them after it", async () => {
      const underLock: string[][] = [];
      const result = await cleanUpAttachments(item(), {
        locations,
        deleteFiles: true,
        getOtherItems: async () => [],
        underLockIfUnchanged: async (setAside) => {
          await setAside();
          underLock.push(await fs.readdir(path.join(base, FOLDER)));
          return true;
        },
      });

      expect(underLock).toHaveLength(1);
      expect(underLock[0]).toHaveLength(2);
      expect(underLock[0]?.every((name) => /^\.refmgr-.*\.deleted$/.test(name))).toBe(true);
      expect(result?.deleted).toEqual(["1.pdf", "2.pdf"]);
      expect(await exists(path.join(base, FOLDER))).toBe(false);
    });

    it("checks again if the library changed, and keeps a file another reference started to use", async () => {
      let reads = 0;
      const result = await cleanUpAttachments(item(), {
        locations,
        deleteFiles: true,
        getOtherItems: async () => (++reads === 1 ? [] : [user()]),
        underLockIfUnchanged: async (setAside) => {
          if (reads === 1) return false;
          await setAside();
          return true;
        },
      });

      expect(reads).toBe(2);
      expect(await fs.readdir(path.join(base, FOLDER))).toEqual(["1.pdf", "2.pdf"]);
      expect(result?.deleted).toEqual([]);
      expect(result?.kept.map(({ reason }) => reason)).toEqual([
        "the folder is also used by [b]",
        "the folder is also used by [b]",
      ]);
    });

    it("keeps and reports the files if the library changes after 3 more checks too", async () => {
      const getOtherItems = vi.fn(async () => []);
      const result = await cleanUpAttachments(item(), {
        locations,
        deleteFiles: true,
        getOtherItems,
        underLockIfUnchanged: async () => false,
      });

      expect(getOtherItems).toHaveBeenCalledTimes(4);
      expect(await fs.readdir(path.join(base, FOLDER))).toEqual(["1.pdf", "2.pdf"]);
      const reason = "the library was changed again and again during the deletion";
      expect(result?.kept).toEqual([
        { filename: "1.pdf", reason },
        { filename: "2.pdf", reason },
      ]);
    });

    it("touches no more files if the folder does not answer, and names those set aside", async () => {
      let answer: () => void = () => {};
      let renames = 0;
      // The second rename does not answer
      afterRename.current = async () => {
        if (++renames === 2) {
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
        }
      };
      const result = await cleanUp(item());
      answer();

      expect(result?.deleted).toEqual([]);
      const names = (await fs.readdir(path.join(base, FOLDER))).sort();
      expect(names).toHaveLength(2);
      expect(names.every(isWorkingName)).toBe(true);
      const unverified = result?.unverified ?? [];
      expect(unverified.map(({ filename }) => filename)).toEqual(["1.pdf", "2.pdf"]);
      const folder = path.join(base, FOLDER);
      const [first, second] = unverified.map(({ reason }) => reason);
      expect(first).toMatch(/^renamed (\S+), and not deleted: .*did not answer within 0\.3 s/);
      expect(second).toMatch(/^maybe renamed (\S+), and not deleted: .*did not answer/);
      const named = [first, second].map((reason) => reason?.match(/renamed (\S+),/)?.[1]);
      expect(named.map((name) => path.basename(name ?? "")).sort()).toEqual(names);
      expect(named.every((name) => name?.startsWith(folder))).toBe(true);
    });
  });
});

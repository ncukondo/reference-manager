/**
 * `ref edit` through the real serializers and a scripted editor (#157): values are checked before
 * saving, so that the user can edit again, and a field is removed by deleting its line or leaving its
 * value empty.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../features/edit/validation-prompt.js", () => ({ runValidationPrompt: vi.fn() }));

import { Library } from "../../core/library.js";
import type { EditValidationResult } from "../../features/edit/edit-validator.js";
import { runValidationPrompt } from "../../features/edit/validation-prompt.js";
import type { ExecutionContext } from "../execution-context.js";
import { ExitCode } from "../helpers.js";
import { executeEditCommand, getEditExitCode } from "./edit.js";

const ITEM = {
  id: "ref",
  type: "article-journal",
  title: "Old title",
  volume: "30",
  issued: { "date-parts": [[2024, 3, 15]] },
  "x-empty": null,
  custom: {
    uuid: "550e8400-e29b-41d4-a716-446655440001",
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
    tags: ["t"],
    rating: 5,
  },
};

const prompt = vi.mocked(runValidationPrompt);

/** Changes the edited items, the way a user would in the text. */
type Change = (item: Record<string, unknown>) => void;

describe.each(["yaml", "json"] as const)("edit (%s): checks and removals (#157)", (format) => {
  let dir: string;
  let file: string;

  /**
   * Run `edit` with an editor that applies a change per call: the text is parsed, changed and written
   * in the same format. YAML is changed as text, so that a deleted line is really deleted.
   */
  async function edit(...changes: Array<Change | [string, string]>) {
    const script = join(dir, "editor.cjs");
    const calls = join(dir, "calls");
    await writeFile(calls, "0");
    const steps = changes.map((change) =>
      Array.isArray(change) ? { text: change } : { code: change.toString() }
    );
    await writeFile(
      script,
      `const fs = require("node:fs");
       const f = process.argv[2];
       const n = Number(fs.readFileSync(${JSON.stringify(calls)}, "utf-8"));
       fs.writeFileSync(${JSON.stringify(calls)}, String(n + 1));
       fs.writeFileSync(${JSON.stringify(join(dir, "seen"))} + n, fs.readFileSync(f, "utf-8"));
       const step = ${JSON.stringify(steps)}[n];
       if (!step) process.exit(0);
       if (step.text) {
         const text = fs.readFileSync(f, "utf-8");
         if (!text.includes(step.text[0])) throw new Error("not in the text: " + step.text[0]);
         fs.writeFileSync(f, text.replace(step.text[0], step.text[1]));
       } else {
         const items = JSON.parse(fs.readFileSync(f, "utf-8"));
         (${"eval"})(step.code)(items[0]);
         fs.writeFileSync(f, JSON.stringify(items, null, 2));
       }`
    );
    const library = await Library.load(file);
    const result = await executeEditCommand(
      { identifiers: ["ref"], format, editor: `node "${script}"` },
      { library } as unknown as ExecutionContext
    );
    const [saved] = JSON.parse(await readFile(file, "utf-8"));
    return { result, saved };
  }

  /** The same change in either format: YAML as text, JSON on the parsed item. */
  const change = (yaml: [string, string], json: Change) => (format === "yaml" ? yaml : json);

  beforeEach(async () => {
    vi.clearAllMocks();
    prompt.mockResolvedValue("abort");
    dir = await mkdtemp(join(tmpdir(), "refmgr-edit-checks-"));
    file = join(dir, "library.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const store = (item: Record<string, unknown> = ITEM) => writeFile(file, JSON.stringify([item]));

  describe("removing fields", () => {
    it("removes a field whose line was deleted", async () => {
      await store();
      const { result, saved } = await edit(
        change(['  volume: "30"\n', ""], (item) => {
          item.volume = undefined;
        })
      );

      expect(result.updatedCount).toBe(1);
      expect(saved).not.toHaveProperty("volume");
      expect(saved.title).toBe("Old title");
    });

    it("removes a field whose value was left empty", async () => {
      await store();
      const { saved } = await edit(
        change(['  volume: "30"', "  volume:"], (item) => {
          item.volume = null;
        })
      );

      expect(saved).not.toHaveProperty("volume");
    });

    it("removes an unknown field that holds null when its line is deleted", async () => {
      await store();
      const { saved } = await edit(
        change(["  x-empty: null\n", ""], (item) => {
          item["x-empty"] = undefined;
        })
      );

      expect(saved).not.toHaveProperty("x-empty");
      expect(saved.volume).toBe("30");
    });

    it("removes a key under custom and keeps the others", async () => {
      await store();
      const { saved } = await edit(
        change(["    tags:\n      - t\n", ""], (item) => {
          (item.custom as Record<string, unknown>).tags = undefined;
        })
      );

      expect(saved.custom).not.toHaveProperty("tags");
      expect(saved.custom).toMatchObject({ rating: 5, uuid: ITEM.custom.uuid });
    });

    it("removes the day of a date", async () => {
      await store();
      const { saved } = await edit(
        change(["2024-03-15", "2024-03"], (item) => {
          item.issued = "2024-03";
        })
      );

      expect(saved.issued).toEqual({ "date-parts": [[2024, 3]] });
    });

    it("shows a date with more than one date as its object, whose parts can be removed", async () => {
      await store({ ...ITEM, issued: { "date-parts": [[2020, 3]], season: "spring" } });
      const { saved } = await edit(
        change(["    season: spring\n", ""], (item) => {
          (item.issued as Record<string, unknown>).season = undefined;
        })
      );

      expect(saved.issued).toEqual({ "date-parts": [[2020, 3]] });
    });

    it("keeps everything when nothing was changed", async () => {
      const item = { ...ITEM, issued: { "date-parts": [[2020], [2021]], season: "spring" } };
      await store(item);
      const { result, saved } = await edit();

      expect(result.updatedCount).toBe(0);
      expect(saved).toEqual(item);
    });
  });

  describe("checks before saving", () => {
    it.each<[string, [string, string], Change, string, string]>([
      [
        "an unknown type",
        ["type: article-journal", "type: nonsense"],
        (item) => {
          item.type = "nonsense";
        },
        "type",
        '"nonsense" is not a CSL type',
      ],
      [
        "an empty id",
        ["- id: ref", '- id: ""'],
        (item) => {
          item.id = "";
        },
        "id",
        "must not be empty",
      ],
      [
        "an impossible date",
        ["2024-03-15", "2021-13-45"],
        (item) => {
          item.issued = "2021-13-45";
        },
        "issued",
        "month 13 is not between 1 and 12",
      ],
      [
        "a deleted type",
        ["  type: article-journal\n", ""],
        (item) => {
          item.type = undefined;
        },
        "type",
        "required",
      ],
    ])("refuses %s and offers to edit again", async (_name, yaml, json, field, message) => {
      await store();
      const { result, saved } = await edit(change(yaml, json));

      expect(prompt).toHaveBeenCalledTimes(1);
      const validation = prompt.mock.calls[0]?.[0] as EditValidationResult;
      expect(validation.errors.get(0)).toContainEqual({
        field,
        message: expect.stringContaining(message),
      });
      expect(result.aborted).toBe(true);
      // The user cancelled, as with `remove` (cli.md, exit codes)
      expect(getEditExitCode(result)).toBe(ExitCode.CANCELLED);
      expect(saved).toEqual(ITEM);
    });

    it("shows the error in the text and saves what the user corrected", async () => {
      await store();
      prompt.mockResolvedValueOnce("re-edit");
      const { result, saved } = await edit(
        change(["type: article-journal", "type: nonsense"], (item) => {
          item.type = "nonsense";
        }),
        change(["type: nonsense", "type: book"], (item) => {
          item.type = "book";
        })
      );

      const second = await readFile(join(dir, "seen1"), "utf-8");
      expect(second).toContain("nonsense");
      expect(second).toContain("is not a CSL type");
      expect(result.updatedCount).toBe(1);
      expect(saved.type).toBe("book");
    });

    it("does not check again a stored value that the user left alone", async () => {
      const item = {
        ...ITEM,
        type: "journal-article",
        accessed: { "date-parts": [[2021, 13]] },
      };
      await store(item);
      const { result, saved } = await edit(
        change(["Old title", "New title"], (edited) => {
          edited.title = "New title";
        })
      );

      expect(prompt).not.toHaveBeenCalled();
      expect(result.updatedCount).toBe(1);
      expect(saved).toMatchObject({ title: "New title", type: "journal-article" });
      expect(saved.accessed).toEqual({ "date-parts": [[2021, 13]] });
    });
  });
});

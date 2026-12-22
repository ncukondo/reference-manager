/**
 * `ref edit` through the real serializers and a scripted editor: `keyword` is shown as a list, and
 * the CSL-JSON string form typed in its place is read the same way as everywhere else (#153).
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Library } from "../../core/library.js";
import type { ExecutionContext } from "../execution-context.js";
import { executeEditCommand } from "./edit.js";

const ITEM = {
  id: "kw",
  type: "article-journal",
  title: "Keywords",
  keyword: "alpha; beta",
  custom: {
    uuid: "550e8400-e29b-41d4-a716-446655440002",
    created_at: "2024-01-01T00:00:00.000Z",
    timestamp: "2024-01-01T00:00:00.000Z",
  },
};

/** The keyword list as each format shows it, and the string form to type in its place */
const LIST = {
  yaml: {
    shown: /keyword:\n(?:\s+- .*\n)+/,
    typed: 'keyword: "gamma; Diabetes Mellitus, Type 2"\n',
  },
  json: { shown: /"keyword": \[[^\]]*\]/, typed: '"keyword": "gamma; Diabetes Mellitus, Type 2"' },
};

describe.each(["yaml", "json"] as const)("edit (%s): keyword", (format) => {
  let dir: string;
  let file: string;

  /** Run `edit` with an editor that records the text, then replaces the keyword list. */
  async function edit(replace: boolean) {
    const script = join(dir, "editor.cjs");
    const { shown, typed } = LIST[format];
    await writeFile(
      script,
      `const fs = require("node:fs");
       const f = process.argv[2];
       const text = fs.readFileSync(f, "utf-8");
       fs.writeFileSync(${JSON.stringify(join(dir, "shown.txt"))}, text);
       if (${replace}) fs.writeFileSync(f, text.replace(${shown}, ${JSON.stringify(typed)}));`
    );
    const library = await Library.load(file);
    const result = await executeEditCommand(
      { identifiers: ["kw"], format, editor: `node "${script}"` },
      { library } as unknown as ExecutionContext
    );
    const [saved] = JSON.parse(await readFile(file, "utf-8"));
    const shownText = await readFile(join(dir, "shown.txt"), "utf-8");
    return { result, saved, shownText };
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "refmgr-edit-keyword-"));
    file = join(dir, "library.json");
    await writeFile(file, JSON.stringify([ITEM]));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("shows keywords as a list and keeps them when nothing is edited", async () => {
    const { result, saved, shownText } = await edit(false);

    expect(shownText).toMatch(LIST[format].shown);
    expect(result.updatedCount).toBe(0);
    expect(saved.keyword).toBe("alpha; beta");
  });

  it("reads the CSL-JSON string form typed in place of the list", async () => {
    const { result, saved } = await edit(true);

    expect(result.updatedCount).toBe(1);
    expect(saved.keyword).toBe("gamma; Diabetes Mellitus, Type 2");
  });
});

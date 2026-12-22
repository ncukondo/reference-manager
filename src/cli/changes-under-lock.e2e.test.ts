/**
 * Changes are computed from the library as it is when they are written: acceptance tests of
 * ADR-018, step 4, with real processes.
 *
 * With Node, and with the Bun binary if REFERENCE_MANAGER_TEST_BUN is set (see cli-process.ts).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUN,
  type RunningProcess,
  type Runtime,
  buildBinary,
  isolateFrom,
  killProcess,
  nodeCli,
  startProcess,
} from "../../test-fixtures/cli-process.js";
import type { CslItem } from "../core/csl-json/types.js";
import { Library } from "../core/library.js";
import type { CheckResult } from "../features/check/types.js";
import { checkReferences } from "../features/operations/check.js";

/** Runs `ref attach add` while the check of the first reference waits for the network. */
let duringCheck: (() => Promise<void>) | undefined;

vi.mock("../features/check/checker.js", () => ({
  checkReference: async (item: CslItem): Promise<CheckResult> => {
    const run = duringCheck;
    duringCheck = undefined;
    await run?.();
    return {
      id: item.id,
      uuid: item.custom?.uuid ?? "",
      status: "ok",
      findings: [],
      checkedAt: new Date().toISOString(),
      checkedSources: ["crossref"],
    };
  },
}));

const ROUNDS = 20;
const UUID = "11111111-1111-4111-8111-111111111111";

let buildDirectory: string;
let binary: Runtime;

let directory: string;
let library: string;
let config: string;
let running: RunningProcess[];

beforeAll(() => {
  if (!BUN) return;
  buildDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "changes-under-lock-build-"));
  binary = buildBinary("src/cli/entry-bun.ts", buildDirectory, "ref");
}, 120000);

afterAll(() => {
  if (buildDirectory) {
    fs.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "changes-under-lock-"));
  fs.mkdirSync(path.join(directory, "library"));
  library = path.join(directory, "library", "library.json");
  config = path.join(directory, "config.toml");
  const toToml = (name: string) => JSON.stringify(path.join(directory, name));
  fs.writeFileSync(
    config,
    `[backup]\ndirectory = ${toToml("backups")}\n[attachments]\ndirectory = ${toToml("attachments")}\n`
  );
  running = [];
});

afterEach(async () => {
  await Promise.all(running.map(killProcess));
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const book = (fields: Partial<CslItem> = {}): CslItem => ({
  id: "ref-0",
  type: "book",
  title: "Old 0",
  DOI: "10.1/a",
  custom: { uuid: UUID },
  ...fields,
});
const writeLibrary = (items: CslItem[]) => fs.writeFileSync(library, JSON.stringify(items));
const readReference = (): CslItem => JSON.parse(fs.readFileSync(library, "utf-8"))[0];
const env = () => ({ ...isolateFrom(directory), REF_SKIP_TTY_CHECK: "1" });
const refArgs = (args: string[]) => [
  "--config",
  config,
  "--library",
  library,
  "--no-update-check",
  ...args,
];

function startRef(cli: Runtime, args: string[]) {
  const started = startProcess(cli, refArgs(args), { env: env() });
  running.push(started);
  return started;
}

/** A file to attach, with its own name */
function sourceFile(name: string): string {
  const file = path.join(directory, `${name}.txt`);
  fs.writeFileSync(file, name);
  return file;
}

const attachAdd = (cli: Runtime, label: string) =>
  startRef(cli, [
    "attach",
    "add",
    "ref-0",
    sourceFile(label),
    "--role",
    "supplement",
    "--label",
    label,
  ]);

function describeSimultaneous(getCli: (i: number) => Runtime) {
  it(`records 3 simultaneous \`attach add\` and 3 \`tags+=\` on one reference, ${ROUNDS} of ${ROUNDS}`, async () => {
    const failed: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      writeLibrary([book()]);
      // Files of the last round that are not recorded now would be refused without --force
      fs.rmSync(path.join(directory, "attachments"), { recursive: true, force: true });
      const results = await Promise.all([
        ...[0, 1, 2].map((i) => attachAdd(getCli(i), `s${i}`).closed),
        ...[0, 1, 2].map(
          (i) => startRef(getCli(i + 1), ["update", "ref-0", "--set", `custom.tags+=t${i}`]).closed
        ),
      ]);

      expect(results.filter(({ code }) => code !== 0)).toEqual([]);
      const { custom } = readReference();
      const files = custom?.attachments?.files.map(({ filename }) => filename).sort();
      const tags = [...(custom?.tags ?? [])].sort();
      if (files?.length !== 3 || tags.length !== 3) {
        failed.push(`round ${round}: ${JSON.stringify({ files, tags })}`);
      }
    }
    expect(failed).toEqual([]);
  }, 240000);
}

function describeRuntime(getCli: () => Runtime) {
  describeSimultaneous(getCli);

  it("keeps an `attach add` that runs during `check --all`", async () => {
    writeLibrary([book(), book({ id: "ref-1", DOI: "10.1/b", custom: { uuid: undefined } })]);
    const opened = await Library.load(library);
    duringCheck = async () => {
      const { code, stderr } = await attachAdd(getCli(), "during").closed;
      expect({ code, stderr }).toMatchObject({ code: 0 });
    };

    const { results } = await checkReferences(opened, { all: true, skipDays: 0 });

    expect(results.map(({ status }) => status)).toEqual(["ok", "ok"]);
    const { custom } = readReference();
    expect(custom?.attachments?.files.map(({ filename }) => filename)).toEqual([
      "supplement-during.txt",
    ]);
    expect(custom?.check?.status).toBe("ok");
  });

  it("reports a conflict of `edit` and keeps the edited text", async () => {
    writeLibrary([book()]);
    const editor = path.join(directory, "editor.mjs");
    // Another `ref` changes the title while the editor is open; then the user changes it too
    fs.writeFileSync(
      editor,
      `import { execFileSync } from "node:child_process";
      import * as fs from "node:fs";
      const [file, ...command] = JSON.parse(process.env.EDITOR_TEST_REF);
      execFileSync(file, [...command, ...JSON.parse(process.env.EDITOR_TEST_ARGS)]);
      const text = process.argv.at(-1);
      fs.writeFileSync(text, fs.readFileSync(text, "utf-8").replace("Old 0", "Ours"));`
    );
    const started = startProcess(
      getCli(),
      refArgs(["edit", "ref-0", "--editor", `"${process.execPath}" "${editor}"`]),
      {
        env: {
          ...env(),
          EDITOR_TEST_REF: JSON.stringify(getCli()),
          EDITOR_TEST_ARGS: JSON.stringify(refArgs(["update", "ref-0", "--set", "title=Theirs"])),
        },
      }
    );
    running.push(started);

    const { code, stderr } = await started.closed;

    expect(code).toBe(1);
    expect(stderr).toContain("ref-0 (Not saved: title was changed by another command meanwhile)");
    const kept = stderr.match(/The edited text is kept in (.+)/)?.[1]?.trim() as string;
    expect(fs.readFileSync(kept, "utf-8")).toContain("Ours");
    expect(readReference().title).toBe("Theirs");
  });
}

describe("changes under the lock with Node", () => {
  describeRuntime(() => nodeCli);
});

describe.skipIf(!BUN)("changes under the lock with the Bun binary", () => {
  describeRuntime(() => binary);
});

describe.skipIf(!BUN)("changes under the lock with Node and the Bun binary together", () => {
  describeSimultaneous((i) => (i % 2 ? nodeCli : binary));
});

/**
 * Attachment files with real processes: acceptance tests of ADR-018, step 5.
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
import { addAttachment } from "../features/operations/attachments/add.js";

/** Renames to a name that ends with this do not answer until `answer()` */
const hanging = vi.hoisted(() => ({ suffix: undefined as string | undefined, answer: () => {} }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof original.rename = (from, to) => {
    if (hanging.suffix && String(to).endsWith(hanging.suffix)) {
      return new Promise<void>((resolve) => {
        hanging.answer = resolve;
      });
    }
    return original.rename(from, to);
  };
  return { ...original, rename };
});

const ROUNDS = 50;
const SYNC_ROUNDS = 20;
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const FOLDER = "a-11111111";

let buildDirectory: string;
let binary: Runtime;

let directory: string;
let library: string;
let attachments: string;
let config: string;
let running: RunningProcess[];

beforeAll(() => {
  if (!BUN) return;
  buildDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "attachment-files-build-"));
  binary = buildBinary("src/cli/entry-bun.ts", buildDirectory, "ref");
}, 120000);

afterAll(() => {
  if (buildDirectory) {
    fs.rmSync(buildDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "attachment-files-"));
  fs.mkdirSync(path.join(directory, "library"));
  library = path.join(directory, "library", "library.json");
  attachments = path.join(directory, "attachments");
  config = path.join(directory, "config.toml");
  const toToml = (name: string) => JSON.stringify(path.join(directory, name));
  fs.writeFileSync(
    config,
    `[backup]\ndirectory = ${toToml("backups")}\n[attachments]\ndirectory = ${toToml("attachments")}\n`
  );
  running = [];
});

afterEach(async () => {
  hanging.suffix = undefined;
  hanging.answer();
  await Promise.all(running.map(killProcess));
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const fulltext = { filename: "fulltext.pdf", role: "fulltext" };
const reference = (id: string, uuid: string, files = [fulltext]): CslItem => ({
  id,
  type: "book",
  title: id,
  custom: { uuid, attachments: { directory: FOLDER, files } },
});
const writeLibrary = (items: CslItem[]) => fs.writeFileSync(library, JSON.stringify(items));
const readLibrary = (): CslItem[] => JSON.parse(fs.readFileSync(library, "utf-8"));
const attachedFile = () => path.join(attachments, FOLDER, "fulltext.pdf");

function startRef(cli: Runtime, args: string[]) {
  const started = startProcess(
    cli,
    ["--config", config, "--library", library, "--no-update-check", ...args],
    { env: { ...isolateFrom(directory), REF_SKIP_TTY_CHECK: "1" } }
  );
  running.push(started);
  return started;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the library no longer has the reference, or the process has ended */
async function untilRemoved(id: string, remover: RunningProcess): Promise<void> {
  let isDone = false;
  remover.closed.then(() => {
    isDone = true;
  });
  while (!isDone && hasReference(id)) await sleep(2);
}

const SYNC = ["attach", "sync", "a", "--yes", "--fix"];

/** `detach --remove-files` of fulltext.pdf and `sync --yes --fix`, in two processes */
async function detachWithProcess(cli: Runtime) {
  const detaching = startRef(cli, ["attach", "detach", "a", "fulltext.pdf", "--remove-files"]);
  await sleep(Math.random() * 700);
  const syncing = startRef(cli, SYNC);
  const [detached, synced] = await Promise.all([detaching.closed, syncing.closed]);
  return { detached: detached.code, synced };
}

/**
 * The steps of `detach --remove-files`, while `sync --yes --fix` sees fulltext.pdf as a new file
 * and waits for the lock: the file is set aside under the lock, and deleted after it.
 */
async function detachInProcessDuringSync(cli: Runtime) {
  const opened = await Library.load(library);
  // The save of the list
  await opened.write((draft) => {
    const [item] = draft.getAll();
    const files = item?.custom?.attachments?.files ?? [];
    const kept = files.filter((f) => f.filename !== fulltext.filename);
    const custom = { ...item?.custom, attachments: { directory: FOLDER, files: kept } };
    if (item) draft.update(item, { custom } as Partial<CslItem>);
  });
  let syncing: RunningProcess | undefined;
  const aside = path.join(
    attachments,
    FOLDER,
    ".refmgr-00000000-0000-4000-8000-000000000000.deleted"
  );
  await opened.write(() => undefined, {
    beforeSave: async () => {
      syncing = startRef(cli, SYNC);
      // Until sync has looked at the folder and waits for the lock
      await sleep(1000 + Math.random() * 1000);
      fs.renameSync(attachedFile(), aside);
    },
  });
  fs.unlinkSync(aside);
  const synced = await (syncing as RunningProcess).closed;
  return { detached: 0, synced };
}

/** Windows refuses to read a file while another process renames it */
function hasReference(id: string): boolean {
  try {
    return readLibrary().some((item) => item.id === id);
  } catch {
    return true;
  }
}

function describeRuntime(getCli: () => Runtime) {
  it(`deletes no file in use when another reference starts to use the folder during \`remove\`, ${ROUNDS} of ${ROUNDS}`, async () => {
    const failed: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      writeLibrary([reference("a", UUID_A)]);
      fs.mkdirSync(path.dirname(attachedFile()), { recursive: true });
      fs.writeFileSync(attachedFile(), "pdf");

      const remover = startRef(getCli(), ["remove", "a", "--force"]);
      // Mostly into the time between the removal and the deletion of the files
      if (round % 5 === 0) await sleep(Math.random() * 1000);
      else await untilRemoved("a", remover);
      await sleep(Math.random() * 30);
      // Another process, with the lock of the library: B starts to use the file, if it is there
      let wasThere = false;
      await (await Library.load(library)).write((draft) => {
        wasThere = fs.existsSync(attachedFile());
        draft.add(reference("b", UUID_B));
      });
      const { code, stderr } = await remover.closed;

      const isThere = fs.existsSync(attachedFile());
      if (code !== 0 || (wasThere && !isThere)) {
        failed.push(`round ${round}: ${JSON.stringify({ code, stderr, wasThere, isThere })}`);
      }
      expect(readLibrary().map(({ id }) => id)).toEqual(["b"]);
      fs.rmSync(attachments, { recursive: true, force: true });
    }
    expect(failed).toEqual([]);
  }, 300000);

  it(`records no file that \`detach --remove-files\` deletes during \`sync --yes --fix\`, ${SYNC_ROUNDS} of ${SYNC_ROUNDS}`, async () => {
    const supplement = { filename: "supplement-x.pdf", role: "supplement", label: "x" };
    const failed: string[] = [];
    for (let round = 0; round < SYNC_ROUNDS; round++) {
      writeLibrary([reference("a", UUID_A, [fulltext, supplement])]);
      fs.mkdirSync(path.dirname(attachedFile()), { recursive: true });
      fs.writeFileSync(attachedFile(), "pdf");
      fs.writeFileSync(path.join(attachments, FOLDER, supplement.filename), "supplement");

      const syncing =
        round % 2 === 0 ? detachWithProcess(getCli()) : detachInProcessDuringSync(getCli());
      const { detached, synced } = await syncing;

      const files = readLibrary()[0]?.custom?.attachments?.files ?? [];
      const missing = files.filter(
        (f) => !fs.existsSync(path.join(attachments, FOLDER, f.filename))
      );
      const isSyncRefused = synced.code !== 0 && /changed meanwhile/.test(synced.stderr);
      if (detached !== 0 || (synced.code !== 0 && !isSyncRefused) || missing.length > 0) {
        failed.push(`round ${round}: ${JSON.stringify({ detached, synced, files })}`);
      }
      fs.rmSync(attachments, { recursive: true, force: true });
    }
    expect(failed).toEqual([]);
  }, 300000);

  it("lets others write while an attachment folder does not answer", async () => {
    writeLibrary([reference("a", UUID_A, []), { id: "other", type: "book", title: "Old" }]);
    const source = path.join(directory, "source.md");
    fs.writeFileSync(source, "notes");
    hanging.suffix = "notes.md";
    const opened = await Library.load(library);

    const started = performance.now();
    const adding = addAttachment(opened, {
      identifier: "a",
      filePath: source,
      role: "notes",
      attachmentsDirectory: attachments,
    });
    // The rename of the file under the lock does not answer
    while (!fs.existsSync(path.join(attachments, FOLDER))) await sleep(10);
    await sleep(200);
    const other = startRef(getCli(), ["update", "other", "--set", "title=New"]);
    const { code, stderr } = await other.closed;
    const result = await adding;

    expect({ code, stderr }).toMatchObject({ code: 0 });
    expect(performance.now() - started).toBeLessThan(20000);
    expect(result.success).toBe(false);
    expect(result.error).toContain("did not answer within 5 s. The result is unknown");
    expect(readLibrary().find(({ id }) => id === "other")?.title).toBe("New");
    // Nothing was recorded for the file whose rename did not answer
    expect(readLibrary().find(({ id }) => id === "a")?.custom?.attachments?.files).toEqual([]);
  }, 60000);

  it("leaves the attached file unchanged with `--move --force` on the file itself", async () => {
    writeLibrary([reference("a", UUID_A)]);
    fs.mkdirSync(path.dirname(attachedFile()), { recursive: true });
    fs.writeFileSync(attachedFile(), "pdf");

    const { code, stderr } = await startRef(getCli(), [
      "attach",
      "add",
      "a",
      attachedFile(),
      "--role",
      "fulltext",
      "--move",
      "--force",
    ]).closed;

    expect({ code, stderr }).toMatchObject({ code: 0 });
    expect(fs.readFileSync(attachedFile(), "utf-8")).toBe("pdf");
    expect(fs.readdirSync(path.dirname(attachedFile()))).toEqual(["fulltext.pdf"]);
    expect(readLibrary()[0]?.custom?.attachments?.files).toEqual([fulltext]);
  });
}

describe("attachment files with Node", () => {
  describeRuntime(() => nodeCli);
});

describe.skipIf(!BUN)("attachment files with the Bun binary", () => {
  describeRuntime(() => binary);
});

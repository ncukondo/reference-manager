/**
 * Random histories of a library that several computers keep in one synced folder, with new conflicts after
 * a merge, and what each merge lost (ADR-019, section 3).
 *
 * Every value knows which change made it, and which changes whoever made it had seen. So a merge has lost
 * something if the last change of a side, which the other side had not seen, is neither in the result nor
 * reported. This does not depend on which common ancestor the merge has chosen.
 */

import type { CslItem } from "../src/core/csl-json/types.js";
import type { ChooseBaseOptions } from "../src/features/conflict-copies/base.js";
import { findCurrentLine } from "../src/features/conflict-copies/current-line.js";
import { fieldsOf } from "../src/features/merge/fields.js";
import type { MergeOptions, MergeResult } from "../src/features/merge/index.js";
import { IdTakenTwiceError, hasDrops } from "../src/features/merge/index.js";
import { computeHash } from "../src/utils/hash.js";
import { isEqual } from "../src/utils/object.js";
import {
  Author,
  FIELDS,
  MINUTE,
  type Random,
  START,
  createRandom,
  findUnshown,
  hasUniqueIds,
  valuesOf,
} from "./merge-histories.js";

export interface SyncHistoryOptions {
  computers: number;
  /** The history ends after the merges of this many conflicts */
  conflicts: number;
  references: number;
  /** Copies are left for a while, so that a run has more of them */
  severalCopies?: boolean;
  /** Merges are often undone by restoring the backup, and made again */
  restores?: boolean;
}

/** One change of a value */
interface Change {
  id: string;
  /** undefined: removed */
  value: unknown;
  /** It was chosen in a conflict */
  isDecision?: true;
  /** The changes that whoever made this one had seen */
  seen: ReadonlySet<string>;
}

/** By what was changed: a field, or one tag or file; `REFERENCE` for the reference itself */
type Changes = Map<string, Change>;
const REFERENCE = "";
const LISTS = { "custom.tags": "tags", "custom.attachments": "files" } as const;

/** A state of the library, with the changes that made it, by uuid. A removed reference has only `REFERENCE` */
interface Version {
  items: CslItem[];
  origins: Map<string, Changes>;
}

const uuidOf = (item: CslItem) => item.custom?.uuid ?? "";
const fieldOf = (key: string) => key.split(" ")[0] as string;
const isElement = (key: string) => key.includes(" ");

/** What can be changed on its own in a reference */
function partsOf(item: CslItem | undefined): Map<string, unknown> {
  if (!item) return new Map();
  const fields = [...fieldsOf(item)].filter(([field]) => FIELDS.includes(field));
  const elements = Object.entries(LISTS).flatMap(([field, list]) =>
    valuesOf(item, list).map((name): [string, unknown] => [`${field} ${name}`, true])
  );
  return new Map([[REFERENCE, true], ...fields, ...elements]);
}

const hasSeen = (later: Change, earlier: Change) =>
  later.id === earlier.id || later.seen.has(earlier.id);

/** Whether both come from one value */
const haveCommon = (a: Change, b: Change) =>
  hasSeen(a, b) || hasSeen(b, a) || [...a.seen].some((id) => b.seen.has(id));

/** Those that no other one of them has seen, each once */
const latestOf = (changes: Change[]): Change[] =>
  [...new Map(changes.map((change) => [change.id, change])).values()].filter(
    (change, _i, all) => !all.some((other) => other !== change && hasSeen(other, change))
  );

/** A decision on several changes. Whoever decides the same on the same has made the same change */
function join(changes: Change[], value: unknown): Change {
  const latest = latestOf(changes);
  const same = latest.length === 1 && isEqual(latest[0]?.value, value) ? latest[0] : undefined;
  if (same) return same;
  const ids = [...new Set(changes.map(({ id }) => id))].sort();
  const seen = new Set([...ids, ...changes.flatMap((change) => [...change.seen])]);
  return { id: `(${ids.join("+")}=${JSON.stringify(value)})`, value, seen, isDecision: true };
}

/** What a merge did to a change of one side that the other side had not seen */
export interface Outcome {
  uuid: string;
  /** Absent for a whole reference */
  part?: string;
  /**
   * - `lost`: a value, tag, file or reference is gone, and the user is not told
   * - `decided`: one side removed a field and the other one changed it, and the user is not told
   * - `undecided-again`: the value that somebody had chosen in an earlier conflict has given way to another
   *   one, and the user is not told
   * - `returned`: something that was removed is back, and the user is not told
   * - `returned-reported`: the same, with its id and the reason in the output
   */
  type: "lost" | "decided" | "undecided-again" | "returned" | "returned-reported";
}

/** Compares the result of a merge with what each side had changed */
class Judge {
  readonly outcomes: Outcome[] = [];
  readonly origins: Version["origins"] = new Map();
  private readonly conflicts: Set<string>;
  private readonly listed: Set<string>;

  constructor(
    private readonly library: Version,
    private readonly copy: Version,
    result: MergeResult
  ) {
    this.conflicts = new Set(result.conflicts.map(({ uuid, field }) => `${uuid} ${field}`));
    this.listed = new Set([
      ...[...result.kept, ...result.onlyInLibrary].map(({ uuid }) => uuid),
      ...result.added.filter(({ wasInBackup }) => wasInBackup).map(({ uuid }) => uuid),
      ...result.keptElements.map(({ uuid, field, name }) => `${uuid} ${field} ${name}`),
      ...result.keptAttachments.map((file) => `${file.uuid} custom.attachments ${file.filename}`),
    ]);
    const merged = new Map(result.items.map((item) => [uuidOf(item), item]));
    for (const uuid of new Set([...library.origins.keys(), ...copy.origins.keys()])) {
      this.judgeReference(uuid, merged.get(uuid));
    }
  }

  private judgeReference(uuid: string, merged: CslItem | undefined): void {
    const sides = [this.library, this.copy].flatMap(({ origins }) => origins.get(uuid) ?? []);
    const own = sides.map((changes) => changes.get(REFERENCE) as Change);
    const alive = sides.filter((_, i) => own[i]?.value !== undefined);
    const removals = own.filter(({ value }) => value === undefined);
    const isRemoved =
      alive.length === 0 ||
      removals.some((removal) =>
        alive.every((changes) => [...changes.values()].every((change) => hasSeen(removal, change)))
      );
    if (!merged && !isRemoved) this.outcomes.push({ uuid, type: "lost" });
    if (merged && isRemoved) {
      this.outcomes.push({ uuid, type: this.listed.has(uuid) ? "returned-reported" : "returned" });
    }
    if (!merged) {
      const all = sides.flatMap((changes) => [...changes.values()]);
      this.origins.set(uuid, new Map([[REFERENCE, join(all, undefined)]]));
      return;
    }
    const parts = partsOf(merged);
    // That it stays is nobody's decision, so another merge may remove it
    const kept = alive.flatMap((side) => side.get(REFERENCE) ?? []);
    const changes: Changes = new Map([[REFERENCE, join(kept, true)]]);
    for (const key of new Set(alive.flatMap((side) => [...side.keys()]))) {
      if (key === REFERENCE) continue;
      const ofSides = alive.flatMap((side) => side.get(key) ?? []);
      this.judgePart(uuid, key, ofSides, parts.get(key));
      changes.set(key, join(ofSides, parts.get(key)));
    }
    this.origins.set(uuid, changes);
  }

  private judgePart(uuid: string, part: string, changes: Change[], value: unknown): void {
    if (this.conflicts.has(`${uuid} ${fieldOf(part)}`)) return;
    const latest = latestOf(changes);
    for (const change of latest) {
      if (isEqual(change.value, value)) continue;
      // What a side added and removed again does not concern the other one, which never had it
      if (change.value === undefined && !latest.every((other) => haveCommon(change, other)))
        continue;
      this.outcomes.push({
        uuid,
        part,
        type: this.classify(uuid, part, change, latest.length > 1),
      });
    }
  }

  private classify(uuid: string, part: string, change: Change, isConflict: boolean) {
    if (change.isDecision) return "undecided-again";
    if (change.value !== undefined) return "lost";
    if (isConflict && !isElement(part)) return "decided";
    return this.listed.has(`${uuid} ${part}`) ? "returned-reported" : "returned";
  }
}

interface Copy {
  version: Version;
  /** When it was last changed */
  time: number;
}

interface SyncBackup {
  items: CslItem[];
  time: number;
  hash: string;
}

const hashOf = (items: CslItem[]) => computeHash(JSON.stringify(items));

interface Computer {
  version: Version;
  changedAt: number;
  /** The revision of the synced file that the version comes from */
  revision: number;
  isChanged: boolean;
  /** Newest first */
  backups: SyncBackup[];
  /** Not merged here */
  copies: Copy[];
  /** Copies that have not arrived yet */
  incoming: Copy[];
}

/** A merge as the command makes it */
export type MergeCopy = (
  sides: { library: CslItem[]; copy: CslItem[] },
  history: Pick<ChooseBaseOptions, "copyTime" | "maxGenerations" | "libraryHash"> & {
    backups: SyncBackup[];
  },
  options: Pick<MergeOptions, "decide">
) => Promise<MergeResult>;

export interface MergeOutcome {
  outcomes: Outcome[];
  /** Where the result differs from a side and the plan does not say so */
  unshown: string[];
  /** Whether the plan names something that is dropped */
  drops: boolean;
  conflicts: number;
  kept: number;
}

class SyncSimulation {
  private readonly random: Random;
  private readonly author: Author;
  private readonly computers: Computer[];
  private server: { version: Version; revision: number };
  private now = START;
  private changes = 0;
  private conflicts = 0;

  constructor(
    seed: number,
    private readonly options: SyncHistoryOptions,
    private readonly merge: MergeCopy
  ) {
    this.random = createRandom(seed);
    this.author = new Author(this.random, options.references > 20 ? 6 : 5);
    let version: Version = { items: [], origins: new Map() };
    while (version.items.length < options.references) {
      version = this.change(version, this.author.createAddition()) ?? version;
    }
    this.server = { version, revision: 0 };
    this.computers = Array.from({ length: options.computers }, () => ({
      version,
      changedAt: this.now,
      revision: 0,
      isChanged: false,
      backups: [],
      copies: [],
      incoming: [],
    }));
  }

  private change(
    { items, origins }: Version,
    make: (items: CslItem[], time: string) => CslItem[]
  ): Version | undefined {
    const next = make(items, new Date(this.now).toISOString());
    if (!hasUniqueIds(next)) return undefined;
    const [before, after] = [items, next].map(
      (state) => new Map(state.map((item) => [uuidOf(item), item]))
    ) as [Map<string, CslItem>, Map<string, CslItem>];
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (uuid) => before.get(uuid) !== after.get(uuid)
    );
    if (changed.length === 0) return undefined;
    const all = new Map(origins);
    for (const uuid of changed) {
      all.set(uuid, this.trace(origins.get(uuid), before.get(uuid), after.get(uuid)));
    }
    return { items: next, origins: all };
  }

  private trace(
    old: Changes | undefined,
    before: CslItem | undefined,
    after: CslItem | undefined
  ): Changes {
    const write = (value: unknown, replaced: Change[]): Change => ({
      id: String(++this.changes),
      value,
      seen: new Set(replaced.flatMap(({ id, seen }) => [id, ...seen])),
    });
    if (!after) return new Map([[REFERENCE, write(undefined, [...(old?.values() ?? [])])]]);
    const [was, is] = [partsOf(before), partsOf(after)];
    const changes: Changes = new Map(old);
    for (const key of new Set([...was.keys(), ...is.keys()])) {
      if (isEqual(was.get(key), is.get(key))) continue;
      const replaced = old?.get(key);
      changes.set(key, write(is.get(key), replaced ? [replaced] : []));
    }
    return changes;
  }

  /** Each write replaces the file, and keeps what it replaced */
  private write(computer: Computer, version: Version): void {
    if (isEqual(version.items, computer.version.items)) {
      computer.version = version;
      return;
    }
    const hash = hashOf(computer.version.items).slice(0, 12);
    // As after a backup was restored: the newest one has this content already
    if (computer.backups[0]?.hash !== hash) {
      computer.backups.unshift({ items: computer.version.items, time: this.now, hash });
    }
    computer.version = version;
    computer.changedAt = this.now;
    computer.isChanged = true;
  }

  /** What a sync client does. A version that arrives leaves no backup */
  private sync(computer: Computer): void {
    computer.copies.push(...computer.incoming.splice(0));
    const { server } = this;
    if (computer.isChanged && computer.revision === server.revision) {
      this.server = { version: computer.version, revision: server.revision + 1 };
    } else if (computer.isChanged) {
      this.conflicts++;
      const copy = { version: computer.version, time: computer.changedAt };
      for (const other of this.computers) {
        (other === computer ? other.copies : other.incoming).push(copy);
      }
    }
    computer.version = this.server.version;
    computer.revision = this.server.revision;
    computer.isChanged = false;
  }

  /**
   * Merge, and often undo that as the command says: the library is restored from the backup and the copies are
   * put back, sometimes after another change, and changed again before the second merge
   */
  private async mergeOrRestore(computer: Computer): Promise<MergeOutcome[]> {
    const [before, copies] = [computer.version, [...computer.copies]];
    const first = await this.mergeCopies(computer);
    if (!this.options.restores || first.length === 0 || this.random.below(3) === 0) return first;
    const changeSometimes = () => {
      this.tick();
      if (this.random.below(2) === 0) return;
      const change = this.author.createChange(computer.version.items);
      const next = this.change(computer.version, change);
      if (next) this.write(computer, next);
    };
    changeSometimes();
    computer.version = before;
    computer.copies = copies;
    changeSometimes();
    const again = await this.mergeCopies(computer);
    if (computer.version === before) throw new Error("Nothing was merged again");
    return [...first, ...again];
  }

  /** One run of the command: the common ancestors are chosen before anything is written */
  private async mergeCopies(computer: Computer): Promise<MergeOutcome[]> {
    const backups = [...computer.backups];
    const libraryHash = hashOf(computer.version.items);
    const line = findCurrentLine(backups, libraryHash).backups;
    const known = new Set([libraryHash.slice(0, 12), ...line.map(({ hash }) => hash)]);
    const wasBackedUp = ({ version }: Copy) =>
      backups.some(({ hash }) => hash === hashOf(version.items).slice(0, 12));
    if (
      !this.options.restores &&
      computer.copies.some(
        (copy) => wasBackedUp(copy) && !known.has(hashOf(copy.version.items).slice(0, 12))
      )
    ) {
      throw new Error("A state that was not given up is no known state");
    }
    const merges: MergeOutcome[] = [];
    const prefer = this.random.pick(["library", "copy"] as const);
    for (const { version: copy, time } of computer.copies.splice(0)) {
      if (known.has(hashOf(copy.items).slice(0, 12))) continue;
      const library = computer.version;
      const sides = { library: library.items, copy: copy.items };
      const history = { backups, copyTime: time, maxGenerations: 50, libraryHash };
      const result = await this.merge(sides, history, { decide: () => prefer }).catch((error) => {
        // Both have given the same id to different references: the user has to change one first
        if (error instanceof IdTakenTwiceError) return undefined;
        throw error;
      });
      if (!result) continue;
      const { outcomes, origins } = new Judge(library, copy, result);
      this.tick();
      this.write(computer, { items: result.items, origins });
      merges.push({
        outcomes,
        unshown: findUnshown(sides, result),
        drops: hasDrops(result),
        conflicts: result.conflicts.length,
        kept: result.kept.length,
      });
    }
    return merges;
  }

  private tick(): void {
    this.now += (1 + this.random.below(this.random.below(4) === 0 ? 600 : 15)) * MINUTE;
  }

  private isDone(): boolean {
    return (
      this.conflicts >= this.options.conflicts &&
      this.computers.every(({ copies, incoming }) => copies.length + incoming.length === 0)
    );
  }

  /** A computer changes the library, syncs, or merges the copies that it has */
  private async step(computer: Computer): Promise<MergeOutcome[]> {
    const { below } = this.random;
    const action = below(10);
    const isLast = this.conflicts >= this.options.conflicts;
    if (action < 6 && !isLast) {
      const next = this.change(computer.version, this.author.createChange(computer.version.items));
      if (next) this.write(computer, next);
    } else if (action < 8) {
      this.sync(computer);
    } else if (!this.options.severalCopies || isLast || below(6) === 0) {
      // Often only one of the computers does it
      if (below(3) > 0) return this.mergeOrRestore(computer);
      computer.copies.length = 0;
    }
    return [];
  }

  async run(): Promise<MergeOutcome[]> {
    const merges: MergeOutcome[] = [];
    for (let steps = 0; steps < 400 && !this.isDone(); steps++) {
      this.tick();
      merges.push(...(await this.step(this.random.pick(this.computers))));
    }
    return merges;
  }
}

/** @returns What each merge of the history did */
export const simulateSync = (seed: number, options: SyncHistoryOptions, merge: MergeCopy) =>
  new SyncSimulation(seed, options, merge).run();

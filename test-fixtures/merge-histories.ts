/**
 * Random histories of a library on two computers, for the property test of the merge of a conflict copy
 * (ADR-019, section 3), and what a merge lost of them.
 */

import type { CslItem } from "../src/core/csl-json/types.js";
import { differingFields, fieldsOf } from "../src/features/merge/fields.js";
import type { MergeResult } from "../src/features/merge/index.js";
import { type BackupEntry, selectBackupsToDelete } from "../src/utils/backup.js";
import { computeHash } from "../src/utils/hash.js";
import { isEqual } from "../src/utils/object.js";
import { uuidOf } from "./in-memory-library.js";

/** mulberry32: the same numbers in each run */
export function createRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]) => list[below(list.length)] as T };
}
export type Random = ReturnType<typeof createRandom>;

export interface HistoryOptions {
  /**
   * Whose version the copy is: that of the other computer, or that of this one, which a sync client
   * renames where this computer lost the race
   */
  copy?: "other" | "own";
  /** Which states are among the backups of this computer. `since-split`: the other one wrote the earlier ones */
  backups?: "all" | "thinned" | "some-missing" | "split-missing" | "since-split";
  /** How far the clock of the other computer is ahead */
  clockAheadMs?: number;
  /** Both often make the same change */
  sameChanges?: boolean;
  /** Fields and lists are often given back an earlier value */
  undoes?: boolean;
  /** Both often run `ref check`, which records its result in every reference */
  checks?: boolean;
}

export interface History {
  split: CslItem[];
  library: CslItem[];
  copy: CslItem[];
  copyTime: number;
  /** The states that each side has had since the split */
  states: { library: CslItem[][]; copy: CslItem[][] };
  /** Newest first, with the content */
  backups: (BackupEntry & { items: CslItem[] })[];
  maxGenerations: number;
}

export const START = Date.parse("2026-01-01T00:00:00.000Z");
export const MINUTE = 60_000;
export const FIELDS = ["title", "note", "volume", "custom.rating", "custom.arxiv_id"];

export const valuesOf = (item: CslItem, field: "tags" | "files"): string[] =>
  field === "tags"
    ? (item.custom?.tags ?? [])
    : (item.custom?.attachments?.files ?? []).map(({ filename }) => filename);

/** Ids are unique in a library, as `ref` keeps them */
export const hasUniqueIds = (items: CslItem[]) =>
  new Set(items.map(({ id }) => id)).size === items.length;
export const byUuid = (items: CslItem[]) =>
  new Map(items.map((item) => [item.custom?.uuid ?? "", item]));

/** Whoever makes a change gives it the time of their clock */
type Change = (items: CslItem[], time: string) => CslItem[];

function setField(item: CslItem, field: string, value: unknown): void {
  const isCustom = field.startsWith("custom.");
  const owner = (isCustom ? item.custom : item) as Record<string, unknown>;
  const key = isCustom ? field.slice("custom.".length) : field;
  if (value === undefined) delete owner[key];
  else owner[key] = value;
}

/** Makes random changes. Every new value is another one, so that it tells which change it is from */
export class Author {
  private count = 0;
  constructor(
    private readonly random: Random,
    /** Short ids are few, so that both computers give the same */
    private readonly idLength = 5
  ) {}

  private fresh(prefix: string): string {
    return `${prefix}${this.count}`;
  }

  /** @param earlier - States whose values can be given back */
  createChange(items: CslItem[], earlier: CslItem[][] = []): Change {
    this.count++;
    const { below, pick } = this.random;
    const action = below(10);
    if (action < 1 || items.length === 0) return this.createAddition();
    const target = pick(items).custom?.uuid;
    if (action === 1) return (all) => all.filter((item) => item.custom?.uuid !== target);
    const edit =
      this.createUndo(items, target, earlier) ??
      (action < 7 ? this.createEdit() : action < 9 ? this.createTagEdit() : this.createFileEdit());
    return (all, time) =>
      all.map((item) => {
        if (item.custom?.uuid !== target) return item;
        const changed = structuredClone(item);
        changed.custom = { ...changed.custom, timestamp: time };
        edit(changed);
        // As `ref update` does not count what changes nothing
        return differingFields(item, changed).length > 0 ? changed : item;
      });
  }

  /** `ref check` for all references. Now and then it finds something, which a later check need not have */
  createCheck(): Change {
    this.count++;
    const found = this.random.below(8);
    const type = this.random.pick(["retracted", "withdrawn", "partially_retracted", "concern"]);
    const message = this.fresh("notice");
    return (items, time) =>
      items.map((item, i) => {
        const findings = i === found ? [{ type, message }] : [];
        const notices = i === found + 1 ? [{ type: "correction", message, doi: message }] : [];
        const check = {
          checked_at: time,
          status: findings[0]?.type ?? "ok",
          findings,
          ...(notices.length > 0 && { notices }),
        };
        return { ...item, custom: { ...item.custom, timestamp: time, check } } as CslItem;
      });
  }

  createAddition(): Change {
    this.count++;
    const created = this.create();
    return (items, time) => [
      ...items,
      { ...created, custom: { ...created.custom, created_at: time, timestamp: time } } as CslItem,
    ];
  }

  private create(): CslItem {
    return {
      id: `id${this.random.below(5)}-${this.count}`.slice(0, this.idLength),
      type: "book",
      title: this.fresh("title"),
      custom: { uuid: uuidOf(this.fresh("uuid")) },
    } as CslItem;
  }

  private createUndo(items: CslItem[], target: string | undefined, earlier: CslItem[][]) {
    const now = items.find((item) => item.custom?.uuid === target);
    if (!now || earlier.length === 0 || this.random.below(2) === 0) return undefined;
    const before = this.random.pick(earlier).find((item) => item.custom?.uuid === target);
    const fields = before ? differingFields(before, now) : [];
    if (fields.length === 0) return undefined;
    const field = this.random.pick(fields);
    const value = structuredClone(fieldsOf(before).get(field));
    return (item: CslItem) => setField(item, field, value);
  }

  private createEdit() {
    const field = this.random.pick(FIELDS);
    const value = this.random.below(5) === 0 ? undefined : this.fresh(field.replace("custom.", ""));
    return (item: CslItem) => setField(item, field, value);
  }

  private createTagEdit() {
    const isRemoval = this.random.below(3) === 0;
    const tag = this.fresh("tag");
    return (item: CslItem) => {
      const tags = item.custom?.tags ?? [];
      setField(item, "custom.tags", isRemoval && tags.length > 0 ? tags.slice(1) : [...tags, tag]);
    };
  }

  private createFileEdit() {
    const isRemoval = this.random.below(3) === 0;
    const filename = this.fresh("file");
    return (item: CslItem) => {
      const files = item.custom?.attachments?.files ?? [];
      const next =
        isRemoval && files.length > 0
          ? files.slice(1)
          : [...files, { filename, role: "supplement" }];
      const directory = `folder-${item.custom?.uuid}`;
      setField(item, "custom.attachments", { directory, files: next });
    };
  }
}

/** One line of versions: the library as one computer has it, or both before the split */
interface Line {
  items: CslItem[];
  earlier: CslItem[][];
}

class Simulation {
  private readonly random: Random;
  private readonly author: Author;
  private readonly maxGenerations: number;
  private readonly clockAhead: number;
  private now = START;
  private backups: History["backups"] = [];

  constructor(
    private readonly seed: number,
    private readonly options: HistoryOptions
  ) {
    this.random = createRandom(seed);
    this.author = new Author(this.random);
    this.maxGenerations = options.backups === "thinned" ? 10 : 50;
    this.clockAhead = options.clockAheadMs ?? 0;
  }

  /** Mostly a session of work, sometimes a pause of hours */
  private tick(): void {
    this.now += (1 + this.random.below(this.random.below(4) === 0 ? 600 : 15)) * MINUTE;
  }

  private createChange({ items, earlier }: Line): Change {
    if (this.options.checks && this.random.below(4) === 0) return this.author.createCheck();
    return this.author.createChange(items, this.options.undoes ? earlier : []);
  }

  /** @returns Whether the change could be made: an id can be taken already */
  private apply(line: Line, change: Change, clock: number): boolean {
    const next = change(line.items, new Date(this.now + clock).toISOString());
    if (!hasUniqueIds(next) || next.every((item, i) => item === line.items[i])) return false;
    line.earlier.push(line.items);
    line.items = next;
    return true;
  }

  private writeThere(line: Line, change: Change): void {
    this.apply(line, change, this.clockAhead);
  }

  private writeHere(line: Line, change: Change): void {
    const items = line.items;
    if (!this.apply(line, change, 0)) return;
    const hash = computeHash(JSON.stringify(items)).slice(0, 12);
    const time = this.now;
    this.backups.unshift({ items, time, hash, path: `${this.seed}-${time}-${hash}` });
    if (this.options.backups !== "thinned") return;
    const limits = { maxGenerations: this.maxGenerations, maxAgeDays: 90 };
    const old = new Set(selectBackupsToDelete(this.backups, limits, time));
    this.backups = this.backups.filter((backup) => !old.has(backup));
  }

  private createShared(): Line {
    const shared: Line = { items: [], earlier: [] };
    // An import, as most libraries start
    while (shared.items.length < 8) this.writeThere(shared, this.author.createAddition());
    for (let i = this.random.below(30); i > 0; i--) {
      this.tick();
      const change = this.createChange(shared);
      if (this.options.backups === "since-split") this.writeThere(shared, change);
      else this.writeHere(shared, change);
    }
    return shared;
  }

  /** Both computers go on. @returns When each changed its version last, by its own clock */
  private changeBoth(here: Line, there: Line) {
    let [hereTime, thereTime] = [this.now, this.now + this.clockAhead];
    for (let i = 2 + this.random.below(24); i > 0; i--) {
      this.tick();
      const isHere = this.random.below(2) === 0;
      const isSame = this.options.sameChanges === true && this.random.below(2) === 0;
      const change = this.createChange(isHere ? here : there);
      if (isHere || isSame) {
        this.writeHere(here, change);
        hereTime = this.now;
      }
      if (isSame) this.tick();
      if (!isHere || isSame) {
        this.writeThere(there, change);
        thereTime = this.now + this.clockAhead;
      }
    }
    return { hereTime, thereTime };
  }

  private losesBackups(split: CslItem[]): History["backups"] {
    const { backups } = this.options;
    if (backups === "split-missing") return this.backups.filter(({ items }) => items !== split);
    if (backups === "some-missing") return this.backups.filter(() => this.random.below(10) >= 3);
    return this.backups;
  }

  run(): History {
    const { items: split, earlier } = this.createShared();
    const here: Line = { items: split, earlier: [...earlier] };
    const there: Line = { items: split, earlier: [...earlier] };
    const { hereTime, thereTime } = this.changeBoth(here, there);
    const isOwn = this.options.copy === "own";
    // The library is then the other computer's version, and is changed on here
    for (let i = isOwn ? this.random.below(4) : 0; i > 0; i--) {
      this.tick();
      this.writeHere(there, this.createChange(there));
    }
    const [library, copy] = isOwn ? [there, here] : [here, there];
    const since = ({ items, earlier: states }: Line) => [...states.slice(earlier.length), items];
    return {
      split,
      library: library.items,
      copy: copy.items,
      states: { library: since(library), copy: since(copy) },
      copyTime: isOwn ? hereTime : thereTime,
      backups: this.losesBackups(split),
      maxGenerations: this.maxGenerations,
    };
  }
}

export const simulateHistory = (seed: number, options: HistoryOptions = {}): History =>
  new Simulation(seed, options).run();

/** One reference: at the split, as a side changed it, in the result, and in the base of the merge */
interface Versions {
  before: CslItem | undefined;
  after: CslItem;
  merged: CslItem;
  base: CslItem | undefined;
}

function findLostFields({ before, after, merged }: Versions): string[] {
  const [ofAfter, ofMerged] = [fieldsOf(after), fieldsOf(merged)];
  const changed = before ? differingFields(before, after) : [...ofAfter.keys()];
  return changed.filter(
    (field) => FIELDS.includes(field) && ofMerged.get(field) !== ofAfter.get(field)
  );
}

const LISTS = [
  ["tags", "custom.tags"],
  ["files", "custom.attachments"],
] as const;

function findLostElements(
  { before, after, merged, base }: Versions,
  kept: MergeResult["keptElements"]
): LostChange[] {
  return LISTS.flatMap(([list, field]) => {
    const [was, is, will] = [before, after, merged].map((item) =>
      item ? valuesOf(item, list) : []
    ) as [string[], string[], string[]];
    const { uuid = "" } = after.custom ?? {};
    if (is.some((value) => !was.includes(value) && !will.includes(value))) return [{ uuid, field }];
    const back = was.filter((value) => !is.includes(value) && will.includes(value));
    const known = base ? valuesOf(base, list) : [];
    const isListed = (name: string) =>
      kept.some((element) => element.uuid === uuid && element.name === name);
    return back
      .filter((name) => !isListed(name))
      .map((name) => ({ uuid, field, isBack: !known.includes(name) }));
  });
}

/** A change of one side since the split that is not in the result, and not reported as a conflict */
export interface LostChange {
  uuid: string;
  /** Absent if the whole reference is lost, or one that was removed is back */
  field?: string;
  /**
   * A value, tag, file or reference that the side removed since the split is back as it was, because the
   * common ancestor is an older state that lacks it: it then looks like an addition of the other side.
   * Not so if the other side has changed it: that is a conflict
   */
  isBack?: boolean;
  /**
   * The side gave the field back the value that the common ancestor has, which is older than the split, so
   * that it looks unchanged: the change of the other side is taken
   */
  isUndone?: boolean;
}

/** @param base - The common ancestor that the merge used */
export function findLostChanges(
  changed: CslItem[],
  split: CslItem[],
  base: CslItem[],
  result: MergeResult
): LostChange[] {
  const [before, after] = [byUuid(split), byUuid(changed)];
  const [merged, ofBase] = [byUuid(result.items), byUuid(base)];
  // Named in the output, with the reason
  const reported = new Set(
    [
      ...result.kept,
      ...result.onlyInLibrary,
      ...result.added.filter(({ wasInBackup }) => wasInBackup),
    ].map(({ uuid }) => uuid)
  );
  const lost: LostChange[] = [...before.keys()]
    .filter((uuid) => !after.has(uuid) && merged.has(uuid) && !reported.has(uuid))
    .map((uuid) => ({ uuid, isBack: !ofBase.has(uuid) }));
  const isNamed = (changes: { uuid: string; field: string }[], { uuid, field }: LostChange) =>
    changes.some((change) => change.uuid === uuid && change.field === field);
  for (const [uuid, item] of after) {
    const old = before.get(uuid);
    if (old && differingFields(old, item).length === 0) continue;
    const now = merged.get(uuid);
    if (!now) {
      lost.push({ uuid });
      continue;
    }
    const versions = { before: old, after: item, merged: now, base: ofBase.get(uuid) };
    const fields = findLostFields(versions).map((field) => {
      const isAsBefore = fieldsOf(now).get(field) === fieldsOf(old).get(field);
      const isBack =
        !fieldsOf(item).has(field) && !fieldsOf(versions.base).has(field) && isAsBefore;
      const isUndone = !isBack && !differingFields(item, versions.base ?? item).includes(field);
      return { uuid, field, isBack, isUndone: isUndone && versions.base !== undefined };
    });
    for (const change of [...fields, ...findLostElements(versions, result.keptElements)]) {
      if (isNamed(result.conflicts, change)) continue;
      lost.push(change);
    }
  }
  return lost;
}

/**
 * Whether the other side had made the same change itself, and then replaced or removed it: whoever did
 * that had it in front of them, so it is no change that got lost.
 */
export function wasReplacedKnowingly(
  { uuid, field }: LostChange,
  changed: CslItem[],
  statesOfOther: CslItem[][]
): boolean {
  const item = byUuid(changed).get(uuid);
  if (!item) return false;
  return statesOfOther.some((state) => {
    const other = byUuid(state).get(uuid);
    if (!other) return false;
    const differing = differingFields(item, other);
    return field ? !differing.includes(field) : differing.length === 0;
  });
}

/** The findings and notices of `ref check` */
const findingsOf = (item: CslItem) => {
  const { findings = [], notices } = item.custom?.check ?? {};
  return [...findings, ...((notices ?? []) as typeof findings)].map(({ message }) => message);
};

/** What a reference has: its fields, and each tag and file */
function valuesByPart(item: CslItem): Map<string, unknown> {
  const { custom, ...fields } = item;
  const { tags: _tags, attachments: _files, ...ofCustom } = custom ?? {};
  const skipped = ["uuid", "created_at", "timestamp"];
  return new Map<string, unknown>([
    ...Object.entries(fields),
    ...Object.entries(ofCustom)
      .filter(([key]) => !skipped.includes(key))
      .map(([key, value]): [string, unknown] => [`custom.${key}`, value]),
    ...valuesOf(item, "tags").map((tag): [string, unknown] => [`custom.tags ${tag}`, tag]),
    ...valuesOf(item, "files").map((name): [string, unknown] => [
      `custom.attachments ${name}`,
      name,
    ]),
  ]);
}

const describe = (value: unknown) =>
  typeof value === "object" && value !== null ? JSON.stringify(value) : value;

/** The values that a plan names, as `<side> <uuid> <part>=<value>`, and the references as `<side> <uuid>` */
function listShown(result: MergeResult): Set<string> {
  const nameOf = (value: unknown) =>
    typeof value === "object" && value !== null && "filename" in value
      ? value.filename
      : describe(value);
  const line = (
    side: string,
    { uuid, field, name }: { uuid: string; field: string; name?: string },
    value: unknown
  ) => `${side} ${uuid} ${field}${name === undefined ? "" : ` ${name}`}=${nameOf(value)}`;
  const both = ["library", "copy"] as const;
  return new Set([
    ...result.droppedValues.map((value) => line(value.droppedFrom, value, value.dropped)),
    ...result.filledValues.map((value) => line(value.missingFrom, value, undefined)),
    ...result.checks.flatMap(({ uuid, takenFrom, dropped, ...found }) => {
      const side = takenFrom === "library" ? "copy" : "library";
      return [
        `${side} ${uuid} custom.check=${describe(dropped)}`,
        ...[...found.droppedFindings, ...found.droppedNotices].map(
          ({ message }) => `${side} ${uuid} finding ${message}`
        ),
      ];
    }),
    ...result.conflicts
      .filter(({ resolution }) => !resolution)
      .flatMap((conflict) => both.map((side) => line(side, conflict, conflict[side]))),
    // Of the side that has it: a reference of the library gives way to one that both have
    ...result.renamed.flatMap(({ uuid, originalId }) =>
      both.map((side) => `${side} ${uuid} id=${originalId}`)
    ),
    ...[...result.added, ...result.removed].map(({ uuid }) => `library ${uuid}`),
    ...[...result.omitted, ...result.onlyInLibrary].map(({ uuid }) => `copy ${uuid}`),
    ...result.kept.map(({ uuid, removedFrom }) => `${removedFrom} ${uuid}`),
  ]);
}

/**
 * Where the result differs from a side and the plan does not say so. Compared with the two versions only:
 * it does not matter why the merge took what it took, or whether that was right.
 */
export function findUnshown(
  sides: { library: CslItem[]; copy: CslItem[] },
  result: MergeResult
): string[] {
  const shown = listShown(result);
  const merged = byUuid(result.items);
  const lines = (["library", "copy"] as const).flatMap((side) => {
    const own = byUuid(sides[side]);
    return [...new Set([...own.keys(), ...merged.keys()])].flatMap((uuid) => {
      const [has, gets] = [own.get(uuid), merged.get(uuid)];
      if (!has || !gets) return [`${side} ${uuid}`];
      const [before, after] = [valuesByPart(has), valuesByPart(gets)];
      const findings = findingsOf(gets);
      return [
        ...[...new Set([...before.keys(), ...after.keys()])]
          .filter((part) => !isEqual(before.get(part), after.get(part)))
          .map((part) => `${side} ${uuid} ${part}=${describe(before.get(part))}`),
        ...findingsOf(has)
          .filter((message) => !findings.includes(message))
          .map((message) => `${side} ${uuid} finding ${message}`),
      ];
    });
  });
  return lines.filter((line) => !shown.has(line));
}

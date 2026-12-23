/**
 * The common ancestor of the library and a conflict copy, among this computer's backups (ADR-019,
 * section 3).
 *
 * The backups are the states that the library had here, one after another. Both versions started from
 * one of them, the split. After it, the backups go on with only one of the two: with the library, or,
 * if a sync client renamed this computer's own version, with the copy. Which one is not known, so the
 * split is looked for from both, and the older result is taken.
 *
 * What a version did not change since the split is in it exactly as it was at the split: that tells
 * which backup it is.
 */

import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { parseLibraryFile } from "../../core/csl-json/parser";
import type { CslItem } from "../../core/csl-json/types";
import type { BackupEntry } from "../../utils/backup";
import { differingFields } from "../merge/fields";
import { matchReferences } from "../merge/match";
import type { LibraryVersion } from "../merge/types";
import { compareWithLibrary, getLibraryKeys } from "./similarity";

export interface MergeBase {
  path: string;
  /** When the backup was made; absent for a file that the user chose */
  time?: number;
  /** References that differ between it and the copy */
  differences: number;
  version: LibraryVersion;
  /**
   * References as newer backups have them that could be the split as well, by uuid (that of the library, if
   * it has the reference). Absent for a file that the user chose
   */
  laterStates?: Map<string, CslItem[]>;
}

/** This many backups are looked at first; older ones only if the oldest of these fits best */
const FIRST_BACKUPS = 10;

const isGzip = (content: Buffer) => content[0] === 0x1f && content[1] === 0x8b;

/**
 * Read a version of the library: a backup, compressed or not.
 * @throws if it cannot be read, or is not a library
 */
export async function readLibraryVersion(path: string): Promise<LibraryVersion> {
  const content = await readFile(path);
  return parseLibraryFile(isGzip(content) ? gunzipSync(content) : content, path);
}

const timestampOf = (item: CslItem) => Date.parse(item.custom?.timestamp ?? "");

/** That of a reference without a uuid may have been made up when the file was read */
const hasStoredTimestamp = (version: LibraryVersion, item: CslItem) =>
  !version.generatedUuids?.has(item.custom?.uuid ?? "");

/** The two versions, seen from one of them */
interface Sides {
  /** The version whose split is looked for */
  own: LibraryVersion;
  other: LibraryVersion;
}

const match = (backup: LibraryVersion, { own, other }: Sides) =>
  matchReferences({ base: backup, library: other, copy: own }).map(
    ({ uuid, base, library, copy }) => ({ uuid, base, own: copy, other: library })
  );

/** The version has the reference as it was added, or made from that: whoever has it got it from there */
const isAsAdded = (base: CslItem, own: CslItem) =>
  base.custom?.uuid === own.custom?.uuid && base.custom?.timestamp === base.custom?.created_at;

/**
 * How many references of the backup and the version differ, or are in only one of them. One that neither
 * of the two versions has does not count: it was removed before the split, or on both sides.
 */
function countDifferences(backup: LibraryVersion, sides: Sides): number {
  return match(backup, sides).filter(({ base, own, other }) => {
    if (!base) return own !== undefined;
    if (!own) return other !== undefined;
    if (differingFields(base, own).length > 0) return true;
    return hasStoredTimestamp(backup, base) && timestampOf(base) !== timestampOf(own);
  }).length;
}

/** The backup has a reference as it was changed after the version's: the version does not come from it */
function hasLaterChange(backup: LibraryVersion, sides: Sides): boolean {
  return match(backup, sides).some(
    ({ base, own }) =>
      base &&
      own &&
      hasStoredTimestamp(backup, base) &&
      timestampOf(base) > timestampOf(own) &&
      differingFields(base, own).length > 0
  );
}

/**
 * Whether something that was changed between two backups is not in the version as in the newer one: a
 * field, or a whole reference. It may have been changed there again; or the version never had the change.
 */
function lacksChanges(older: LibraryVersion, newer: LibraryVersion, sides: Sides): boolean {
  const before = new Map(match(older, sides).map((reference) => [reference.uuid, reference.base]));
  return match(newer, sides).some(({ uuid, base, own, other }) => {
    const old = before.get(uuid);
    // Removed between the two
    if (!base) return old !== undefined && own !== undefined;
    if (!own) return other !== undefined && (!old || differingFields(old, base).length > 0);
    const differing = differingFields(base, own);
    // Added between the two: the version may have it from a state that is missing
    if (!old) return differing.length > 0 && !isAsAdded(base, own);
    return differingFields(old, base).some((field) => differing.includes(field));
  });
}

/**
 * Whether the library had this content before the copy was last changed. The time of a backup is when
 * its content was replaced, so the first backup made after the copy can still hold the split.
 */
function existedBefore(version: LibraryVersion, time: number, readAt: number): boolean {
  return version.items.every((item) => {
    const changed = timestampOf(item);
    // One that is not in the file was made up now
    return !(changed > time && changed < readAt);
  });
}

export interface ChooseBaseOptions {
  library: LibraryVersion;
  copy: LibraryVersion;
  /** Newest first, as `listBackups()` gives them */
  backups: BackupEntry[];
  /** When the copy was last changed */
  copyTime: number;
  /** `backup.max_generations`: tells where backups may have been deleted */
  maxGenerations: number;
}

/** Parsed backups kept in memory: enough for the steps from one to the next, as a library can be large */
const MAX_PARSED = 4;

/** Reads backups; the last ones stay in memory */
class BackupReader {
  private readonly parsed = new Map<number, Promise<LibraryVersion>>();

  constructor(private readonly backups: BackupEntry[]) {}

  read(index: number): Promise<LibraryVersion> {
    const version = this.parsed.get(index) ?? readLibraryVersion(this.backups[index]?.path ?? "");
    this.parsed.delete(index);
    this.parsed.set(index, version);
    for (const oldest of this.parsed.keys()) {
      if (this.parsed.size <= MAX_PARSED) break;
      this.parsed.delete(oldest);
    }
    return version;
  }
}

class BaseSearch {
  private readonly counts = new Map<number, number | undefined>();

  constructor(
    private readonly options: ChooseBaseOptions,
    private readonly sides: Sides,
    private readonly reader: BackupReader,
    /** The newest backup to look at */
    private readonly newest = 0
  ) {}

  /** @returns The index of the backup */
  async find(): Promise<number | undefined> {
    const best = await this.findBest();
    const safe = best === undefined ? undefined : await this.skipLaterStates(best);
    return safe === undefined ? undefined : this.follow(safe);
  }

  /** The oldest with the fewest differences */
  private async findBest(): Promise<number | undefined> {
    const { backups, copyTime } = this.options;
    const firstBefore = backups.findIndex((backup) => backup.time <= copyTime);
    const start = Math.max(this.newest, (firstBefore < 0 ? backups.length : firstBefore) - 1);

    let best: number | undefined;
    let oldest: number | undefined;
    let lowest = Number.POSITIVE_INFINITY;
    for (let i = start; i < backups.length; i++) {
      // The older ones fit less and less once they do
      if (i - start >= FIRST_BACKUPS && best !== oldest) break;
      const differences = await this.count(i);
      if (differences === undefined) continue;
      oldest = i;
      if (differences <= lowest) {
        best = i;
        lowest = differences;
      }
    }
    return best;
  }

  /**
   * The state of the split may be missing among the backups, so that a later one fits best. That would
   * make changes of one side look as if the other one had undone them, while an older one only makes
   * changes appear on both sides. So go back to one that does not look later.
   *
   * Also among the newest backups a state can be missing: a version that came by sync, or one made in a
   * text editor, is replaced without a backup if the next one comes in the same way.
   */
  private async skipLaterStates(best: number): Promise<number | undefined> {
    for (let index = best; ; ) {
      const older = await this.findOlder(index);
      if (!(await this.looksLater(index, older))) return index;
      if (older === undefined) return undefined;
      index = older;
    }
  }

  /**
   * Several states fit as well if the backups changed only references that this version changed too.
   * Go on to a newer one as long as the version has all that was changed in between: then nothing can
   * look undone, and what it had at the split does not look like its own changes.
   */
  private async follow(safe: number): Promise<number> {
    let index = safe;
    while (index > this.newest && (await this.count(index - 1)) !== undefined) {
      if (await this.isUnseen(index, index - 1)) break;
      index--;
    }
    return index;
  }

  private async looksLater(index: number, older: number | undefined): Promise<boolean> {
    if (hasLaterChange(await this.reader.read(index), this.sides)) return true;
    if (older !== undefined) return this.isUnseen(older, index);
    // Of those beyond the limit, the oldest are deleted
    return this.options.backups.length >= this.options.maxGenerations;
  }

  /** Whether the version lacks something that was changed between two backups */
  private async isUnseen(older: number, newer: number): Promise<boolean> {
    const [before, after] = [await this.reader.read(older), await this.reader.read(newer)];
    return lacksChanges(before, after, this.sides);
  }

  /** The next older one that can be read */
  private async findOlder(index: number): Promise<number | undefined> {
    for (let i = index + 1; i < this.options.backups.length; i++) {
      if ((await this.count(i)) !== undefined) return i;
    }
    return undefined;
  }

  /** @returns undefined if the backup cannot be read, or its content is newer than the copy */
  private async count(index: number): Promise<number | undefined> {
    if (!this.counts.has(index)) this.counts.set(index, await this.compare(index));
    return this.counts.get(index);
  }

  private async compare(index: number): Promise<number | undefined> {
    const { backups, copyTime } = this.options;
    const readAt = Date.now();
    let version: LibraryVersion;
    try {
      version = await this.reader.read(index);
    } catch {
      return undefined;
    }
    // Its content was there since the one before was made
    if ((backups[index + 1]?.time ?? 0) > copyTime) return undefined;
    const isMadeAfterCopy = (backups[index]?.time ?? 0) > copyTime;
    if (isMadeAfterCopy && !existedBefore(version, copyTime, readAt)) return undefined;
    return countDifferences(version, this.sides);
  }
}

const isVersionOf = (a: LibraryVersion, b: LibraryVersion) =>
  compareWithLibrary(a.items, getLibraryKeys(b.items)).isVersion;

/**
 * Choose the common ancestor: the oldest of the backups from which the copy differs in the fewest
 * references; then, among that one and those before it, the same for the library.
 *
 * @returns undefined if there is none: backups are off, or all are later than the split; or the library
 *   or the copy has few references of the one that was found, so it was not made from it
 */
export async function chooseBase(options: ChooseBaseOptions): Promise<MergeBase | undefined> {
  const { library, copy, backups } = options;
  const reader = new BackupReader(backups);
  const ofCopy = await new BaseSearch(options, { own: copy, other: library }, reader).find();
  if (ofCopy === undefined) return undefined;
  // Newer ones are no ancestors of the copy. They can fit the library: if the copy is this computer's own
  // version, they were made since the other computer's took its place
  const sides = { own: library, other: copy };
  const index = await new BaseSearch(options, sides, reader, ofCopy).find();
  if (index === undefined) return undefined;

  const { path, time } = backups[index] as BackupEntry;
  const version = await reader.read(index);
  if (!isVersionOf(copy, version) || !isVersionOf(library, version)) return undefined;
  const laterStates = await findLaterStates(index, reader, options);
  const { differences } = countIn(version, options);
  const proven = await leaveOutUnproven(version, reader, options);
  return { path, time, differences, version: proven, laterStates };
}

/** A reference was changed in the backup after a version's: the version does not come from it */
const isNewerThan = (backup: LibraryVersion, sides: Sides) =>
  match(backup, sides).some(
    ({ base, own, other }) =>
      base &&
      hasStoredTimestamp(backup, base) &&
      [own, other].some((item) => item && timestampOf(base) > timestampOf(item))
  );

/**
 * References that were changed between the common ancestor and newer backups that could be the split as
 * well: nothing in them is later than in both versions.
 */
async function findLaterStates(
  index: number,
  reader: BackupReader,
  options: ChooseBaseOptions
): Promise<Map<string, CslItem[]>> {
  const sides = { own: options.copy, other: options.library };
  const base = await reader.read(index);
  const before = new Map(match(base, sides).map((reference) => [reference.uuid, reference.base]));
  const states = new Map<string, CslItem[]>();
  for (let i = index - 1; i >= 0; i--) {
    if ((options.backups[i + 1]?.time ?? 0) > options.copyTime) break;
    const version = await reader.read(i).catch(() => undefined);
    if (!version) continue;
    if (isNewerThan(version, sides)) break;
    for (const { uuid, base: item } of match(version, sides)) {
      const old = before.get(uuid);
      if (!item || !old || differingFields(old, item).length === 0) continue;
      states.set(uuid, [...(states.get(uuid) ?? []), item]);
    }
  }
  return states;
}

/**
 * References of a backup that may have been changed in it after the split, as far as their times tell. A
 * reference that the version has exactly as the backup shows that the split was not before the time of
 * that reference. One that was changed later in the backup, and differs in the version, can be a change
 * that the version never had.
 */
function findUnproven(backup: LibraryVersion, sides: Sides): Set<CslItem> {
  const references = match(backup, sides).flatMap(({ base, own, other }) => {
    if (!base || !hasStoredTimestamp(backup, base)) return [];
    const time = timestampOf(base);
    const isSame = own && timestampOf(own) === time && differingFields(base, own).length === 0;
    return [{ base, time, isProof: own && (isSame || isAsAdded(base, own)), own, other }];
  });
  const splitAfter = references.reduce(
    (latest, { isProof, time }) => (isProof ? Math.max(latest, time) : latest),
    0
  );
  return new Set(
    references
      .filter(({ isProof, own, other, time }) => !isProof && time > splitAfter && (own || other))
      .map(({ base }) => base)
  );
}

async function readOldest(
  reader: BackupReader,
  { backups }: ChooseBaseOptions
): Promise<LibraryVersion | undefined> {
  for (let i = backups.length - 1; i >= 0; i--) {
    const version = await reader.read(i).catch(() => undefined);
    if (version) return version;
  }
  return undefined;
}

/**
 * Leave out references that may have been changed after the split, so that they are merged as if both
 * sides had added them. Only those that the oldest backup has like that already: a later change was
 * compared with the backup before it.
 */
async function leaveOutUnproven(
  version: LibraryVersion,
  reader: BackupReader,
  options: ChooseBaseOptions
): Promise<LibraryVersion> {
  const { library, copy } = options;
  const unproven = new Set([
    ...findUnproven(version, { own: copy, other: library }),
    ...findUnproven(version, { own: library, other: copy }),
  ]);
  if (unproven.size === 0) return version;
  const oldest = new Map(
    (await readOldest(reader, options))?.items.map((item) => [item.custom?.uuid, item])
  );
  const isInOldest = (item: CslItem) => {
    const old = oldest.get(item.custom?.uuid);
    return old !== undefined && differingFields(old, item).length === 0;
  };
  return {
    ...version,
    items: version.items.filter((item) => !unproven.has(item) || !isInOldest(item)),
  };
}

const countIn = (
  version: LibraryVersion,
  { library, copy }: Pick<ChooseBaseOptions, "library" | "copy">
) => ({ version, differences: countDifferences(version, { own: copy, other: library }) });

/**
 * The common ancestor that the user chose.
 * @throws if the file cannot be read, or is not a library
 */
export async function readChosenBase(
  path: string,
  sides: Pick<ChooseBaseOptions, "library" | "copy">
): Promise<MergeBase> {
  return { path, ...countIn(await readLibraryVersion(path), sides) };
}

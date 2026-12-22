/**
 * The common ancestor of the library and a conflict copy, among this computer's backups (ADR-019,
 * section 3).
 *
 * The backups are the states that the library had here, one after another. The other computer started
 * from one of them: the split. Which one is told by the copy, since every reference that the other
 * computer did not touch is in it exactly as it was at the split.
 */

import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { parseLibraryFile } from "../../core/csl-json/parser";
import type { CslItem } from "../../core/csl-json/types";
import { type BackupEntry, countRecentBackups } from "../../utils/backup";
import { differingFields } from "../merge/fields";
import { matchReferences } from "../merge/match";
import type { LibraryVersion } from "../merge/types";

export interface MergeBase {
  path: string;
  /** When the backup was made; absent for a file that the user chose */
  time?: number;
  /** References that differ between it and the copy: what the other computer changed since */
  differences: number;
  version: LibraryVersion;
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

interface Sides {
  library: LibraryVersion;
  copy: LibraryVersion;
}

/**
 * How many references of the backup and the copy differ, or are in only one of them. One that neither
 * the library nor the copy has does not count: it was removed before the split, or on both sides.
 */
function countDifferences(backup: LibraryVersion, { library, copy }: Sides): number {
  return matchReferences({ base: backup, library, copy }).filter((reference) => {
    const { base, copy: ofCopy } = reference;
    if (!base) return ofCopy !== undefined;
    if (!ofCopy) return reference.library !== undefined;
    if (differingFields(base, ofCopy).length > 0) return true;
    return hasStoredTimestamp(backup, base) && timestampOf(base) !== timestampOf(ofCopy);
  }).length;
}

/** The backup has a reference as it was changed after the copy's: the copy does not come from it */
function hasLaterChange(backup: LibraryVersion, { library, copy }: Sides): boolean {
  return matchReferences({ base: backup, library, copy }).some(
    ({ base, copy: ofCopy }) =>
      base &&
      ofCopy &&
      hasStoredTimestamp(backup, base) &&
      timestampOf(base) > timestampOf(ofCopy) &&
      differingFields(base, ofCopy).length > 0
  );
}

/**
 * Whether something that was changed between two backups is not in the copy as in the newer one: a field,
 * or a whole reference. The other computer may have changed it again; or it never had the change.
 *
 * @param isComplete - No state is missing between the two
 */
function lacksChanges(
  older: LibraryVersion,
  newer: LibraryVersion,
  { library, copy }: Sides,
  isComplete: boolean
): boolean {
  const before = new Map(
    matchReferences({ base: older, library, copy }).map((reference) => [reference.uuid, reference])
  );
  return matchReferences({ base: newer, library, copy }).some((reference) => {
    const { uuid, base, copy: ofCopy } = reference;
    const old = before.get(uuid)?.base;
    // Removed between the two
    if (!base) return old !== undefined && ofCopy !== undefined;
    if (!ofCopy) {
      const isChanged = !old || differingFields(old, base).length > 0;
      return reference.library !== undefined && isChanged;
    }
    const inCopy = differingFields(base, ofCopy);
    // Added between the two: the copy has it from the newer one, or from a state that is missing
    if (!old) return !isComplete && inCopy.length > 0;
    return differingFields(old, base).some((field) => inCopy.includes(field));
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

export interface ChooseBaseOptions extends Sides {
  /** Newest first, as `listBackups()` gives them */
  backups: BackupEntry[];
  /** When the copy was last changed */
  copyTime: number;
  /** `backup.max_generations`: tells where backups may have been deleted */
  maxGenerations: number;
}

class BaseSearch {
  private readonly counts = new Map<number, number | undefined>();

  constructor(private readonly options: ChooseBaseOptions) {}

  async find(): Promise<MergeBase | undefined> {
    const best = await this.findBest();
    const safe = best === undefined ? undefined : await this.skipLaterStates(best);
    if (safe === undefined) return undefined;
    const index = await this.followCopy(safe);
    const backup = this.options.backups[index] as BackupEntry;
    const differences = (await this.count(index)) ?? 0;
    return { path: backup.path, time: backup.time, differences, version: await this.read(index) };
  }

  /** The oldest with the fewest differences */
  private async findBest(): Promise<number | undefined> {
    const { backups, copyTime } = this.options;
    const firstBefore = backups.findIndex((backup) => backup.time <= copyTime);
    const start = Math.max(0, (firstBefore < 0 ? backups.length : firstBefore) - 1);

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
   * make changes of this computer look as if the other one had undone them, while an older one only
   * makes changes appear on both sides. So go back to one that does not look later.
   */
  private async skipLaterStates(best: number): Promise<number | undefined> {
    // The one before fits less, so without a state missing between them, the split is not before it
    if (this.isNext(best + 1, best) && (await this.count(best + 1)) !== undefined) return best;

    for (let index = best; ; ) {
      const older = await this.findOlder(index);
      if (!(await this.looksLater(index, older))) return index;
      if (older === undefined) return undefined;
      index = older;
    }
  }

  /**
   * Several states fit as well if this computer changed only references that the other one changed too.
   * Go on to a newer one as long as the copy has all that was changed in between: then nothing can look
   * undone, and what the copy has from this computer does not look like its own changes.
   */
  private async followCopy(safe: number): Promise<number> {
    let index = safe;
    while (index > 0 && (await this.count(index - 1)) !== undefined) {
      if (await this.isUnseen(index, index - 1)) break;
      index--;
    }
    return index;
  }

  private async looksLater(index: number, older: number | undefined): Promise<boolean> {
    const version = await this.read(index);
    if (hasLaterChange(version, this.options)) return true;
    if (older !== undefined) return this.isUnseen(older, index);
    // Of those beyond the limit, the oldest are deleted
    return this.options.backups.length >= this.options.maxGenerations;
  }

  /** Whether no state is missing between two backups: the newest ones are all kept */
  private isNext(older: number, newer: number): boolean {
    return older === newer + 1 && older < countRecentBackups(this.options.maxGenerations);
  }

  /** Whether the copy lacks something that this computer changed between two backups */
  private async isUnseen(older: number, newer: number): Promise<boolean> {
    const [before, after] = [await this.read(older), await this.read(newer)];
    return lacksChanges(before, after, this.options, this.isNext(older, newer));
  }

  private async findOlder(index: number): Promise<number | undefined> {
    for (let i = index + 1; i < this.options.backups.length; i++) {
      if ((await this.count(i)) !== undefined) return i;
    }
    return undefined;
  }

  private read(index: number): Promise<LibraryVersion> {
    return readLibraryVersion(this.options.backups[index]?.path ?? "");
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
      version = await this.read(index);
    } catch {
      return undefined;
    }
    // Its content was there since the one before was made
    if ((backups[index + 1]?.time ?? 0) > copyTime) return undefined;
    const isMadeAfterCopy = (backups[index]?.time ?? 0) > copyTime;
    if (isMadeAfterCopy && !existedBefore(version, copyTime, readAt)) return undefined;
    return countDifferences(version, this.options);
  }
}

/**
 * Choose the common ancestor: the oldest of the backups from which the copy differs in the fewest
 * references. Later states differ from it also in what this computer changed since the split.
 *
 * @returns undefined if there is none, such as with backups off, or all are later than the split
 */
export async function chooseBase(options: ChooseBaseOptions): Promise<MergeBase | undefined> {
  return new BaseSearch(options).find();
}

/**
 * The common ancestor that the user chose.
 * @throws if the file cannot be read, or is not a library
 */
export async function readChosenBase(path: string, sides: Sides): Promise<MergeBase> {
  const version = await readLibraryVersion(path);
  return { path, differences: countDifferences(version, sides), version };
}

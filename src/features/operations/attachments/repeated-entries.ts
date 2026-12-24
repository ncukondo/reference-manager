/**
 * Lists that record a name more than once (#200): sync of earlier versions could add a second entry.
 */

import { isDeepStrictEqual } from "node:util";
import type { AttachmentFile } from "../../attachments/types.js";

/** The entries of one name that differ in role, label or anything else */
export interface DifferingEntries {
  filename: string;
  entries: AttachmentFile[];
}

export interface RepeatedEntries {
  /** The names whose entries are equal in everything: one is enough */
  equal: string[];
  /** The names whose entries differ: only the user can tell which one is right */
  differing: DifferingEntries[];
}

/** Find the names that the list records more than once, exactly as they are written. */
export function findRepeatedEntries(files: AttachmentFile[]): RepeatedEntries {
  const byName = new Map<string, AttachmentFile[]>();
  for (const file of files) {
    const entries = byName.get(file.filename);
    if (entries) entries.push(file);
    else byName.set(file.filename, [file]);
  }
  const repeated: RepeatedEntries = { equal: [], differing: [] };
  for (const [filename, entries] of byName) {
    if (entries.length < 2) continue;
    if (entries.every((entry) => isDeepStrictEqual(entry, entries[0]))) {
      repeated.equal.push(filename);
    } else {
      repeated.differing.push({ filename, entries });
    }
  }
  return repeated;
}

/** The list with only the first entry of each of the names. */
export function withOneEntryOf(files: AttachmentFile[], names: string[]): AttachmentFile[] {
  const seen = new Set<string>();
  return files.filter(({ filename }) => {
    if (!names.includes(filename)) return true;
    if (seen.has(filename)) return false;
    seen.add(filename);
    return true;
  });
}

/** The names that the list records, for the comparison with the folder: equal entries count once. */
export function namesOfEntries(files: AttachmentFile[]): string[] {
  return withOneEntryOf(files, findRepeatedEntries(files).equal).map((f) => f.filename);
}

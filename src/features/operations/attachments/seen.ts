/**
 * A caller of sync looks at the folder first, to choose names and roles or to ask the user, and then
 * lets sync change what it saw. Sync looks again: on a cloud drive, a file may be readable only one of
 * the two times. What the caller did not see is left as it is and reported (#200).
 */

import type { ChangedName } from "./changed-names.js";
import type { FolderContent } from "./folder-content.js";

/** What a caller saw: the result of its dry run has it */
export interface SeenDifferences {
  newFiles: { filename: string }[];
  missingFiles: string[];
  changedNames?: ChangedName[];
  /** The files that the list recorded then */
  existingFiles?: { filename: string }[];
}

/** What sync knows about the list and the files, apart from what it found in the folder */
export interface KnownFiles {
  /** The files that the list records */
  recordedFiles: { filename: string }[];
  /** The new names that this run would have given (key: current filename) */
  renames: Record<string, string>;
}

/** A file or entry that sync was to change, but left as it is */
export interface LeftOutFile {
  filename: string;
  /** In words for the user */
  reason: string;
}

/** What sync finds now */
interface FoundDifferences<T extends { filename: string }> {
  newFiles: T[];
  missingFiles: string[];
  changedNames: ChangedName[];
}

/** Which kinds of changes the caller asked for */
interface AskedChanges {
  add: boolean;
  remove: boolean;
  correct: boolean;
}

/** What sync found, and how to say why a file is left out */
interface Comparison<T extends { filename: string }> {
  found: FoundDifferences<T>;
  seen: SeenDifferences;
  recorded: Set<string>;
  renames: Record<string, string>;
  content: FolderContent;
}

const isSameName = (a: ChangedName) => (b: ChangedName) =>
  a.filename === b.filename && a.recordedAs === b.recordedAs;

function unreadableReason({ unreadable }: FolderContent, name: string): string | undefined {
  const reason = unreadable.find((u) => u.filename === name)?.reason;
  return reason && `it cannot be read now: ${reason}`;
}

function findLeftOutCorrections<T extends { filename: string }>({
  found,
  seen,
  recorded,
  content,
}: Comparison<T>): LeftOutFile[] {
  const seenChanged = seen.changedNames ?? [];
  const isNew = (c: ChangedName) =>
    !seenChanged.some(isSameName(c)) && !recorded.has(c.filename) && recorded.has(c.recordedAs);
  // Without the old name in the list, another command has corrected it
  const isLost = (c: ChangedName) =>
    recorded.has(c.recordedAs) && !found.changedNames.some(isSameName(c));
  return [
    ...found.changedNames.filter(isNew).map(({ filename, recordedAs }) => ({
      filename,
      reason: `it was not seen before as the file recorded as ${recordedAs}`,
    })),
    ...seenChanged.filter(isLost).map(({ filename }) => ({
      filename,
      reason: unreadableReason(content, filename) ?? "its name changed again",
    })),
  ];
}

function findLeftOutAdditions<T extends { filename: string }>({
  found,
  seen,
  recorded,
  renames,
  content,
}: Comparison<T>): LeftOutFile[] {
  const seenNames = seen.newFiles.map((f) => f.filename);
  const foundNames = found.newFiles.map((f) => f.filename);
  const known = new Set([...foundNames, ...found.changedNames.map((c) => c.filename), ...recorded]);
  // Another sync gives the same new name. It has recorded it meanwhile, and the file is there
  const isRenamed = (name: string) => {
    const newName = renames[name];
    return (
      newName !== undefined &&
      !content.names.includes(name) &&
      content.names.includes(newName) &&
      recorded.has(newName) &&
      !seen.existingFiles?.some((f) => f.filename === newName)
    );
  };
  const describe = (name: string) =>
    unreadableReason(content, name) ??
    (content.names.includes(name) ? "it is no file any more" : "it is not in the folder any more");
  return [
    ...seenNames
      .filter((name) => !known.has(name) && !isRenamed(name))
      .map((filename) => ({ filename, reason: describe(filename) })),
    ...foundNames
      .filter((name) => !seenNames.includes(name) && !recorded.has(name))
      .map((filename) => ({ filename, reason: "it was not there before, or could not be read" })),
  ];
}

function findLeftOutRemovals<T extends { filename: string }>({
  found,
  seen,
  recorded,
  content,
}: Comparison<T>): LeftOutFile[] {
  const isThere = (name: string) => recorded.has(name) && !found.missingFiles.includes(name);
  const describe = (name: string) => unreadableReason(content, name) ?? "its file is there now";
  return [
    ...seen.missingFiles
      .filter(isThere)
      .map((filename) => ({ filename, reason: `${describe(filename)}, so its entry is kept` })),
    ...found.missingFiles
      .filter((name) => !seen.missingFiles.includes(name) && recorded.has(name))
      .map((filename) => ({
        filename,
        reason: "its file was not missing before, so its entry is kept",
      })),
  ];
}

/**
 * Limit the differences to those that the caller saw.
 * @returns The differences that are left, and what the caller asked to change but is left out. What
 *   another command has done meanwhile is not left out
 */
export function limitToSeen<T extends { filename: string }>(
  found: FoundDifferences<T>,
  seen: SeenDifferences,
  asked: AskedChanges,
  { recordedFiles, renames }: KnownFiles,
  content: FolderContent
): FoundDifferences<T> & { leftOut: LeftOutFile[] } {
  const recorded = new Set(recordedFiles.map((f) => f.filename));
  const comparison = { found, seen, recorded, renames, content };
  const all = [
    ...(asked.correct ? findLeftOutCorrections(comparison) : []),
    ...(asked.add ? findLeftOutAdditions(comparison) : []),
    ...(asked.remove ? findLeftOutRemovals(comparison) : []),
  ];
  return {
    newFiles: found.newFiles.filter((f) => seen.newFiles.some((s) => s.filename === f.filename)),
    missingFiles: found.missingFiles.filter((name) => seen.missingFiles.includes(name)),
    changedNames: found.changedNames.filter((c) => seen.changedNames?.some(isSameName(c))),
    // Each file once
    leftOut: all.filter((f, i) => all.findIndex((g) => g.filename === f.filename) === i),
  };
}

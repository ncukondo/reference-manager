/**
 * Files whose names changed only in letter case or Unicode form (NFC/NFD), for example renamed in a
 * file manager from `fulltext.pdf` to `Fulltext.pdf` (#188).
 */

/** A recorded file that has another name in the folder now */
export interface ChangedName {
  /** The name in the folder */
  filename: string;
  /** The name in the list */
  recordedAs: string;
}

/** The same for names that differ only in letter case or Unicode form */
export function nameKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

/** Whether the names look the same: they differ only in Unicode form */
export function differsOnlyInForm(a: string, b: string): boolean {
  return a !== b && a.normalize("NFC") === b.normalize("NFC");
}

function groupByKey(names: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const key = nameKey(name);
    const group = groups.get(key);
    if (group) group.push(name);
    else groups.set(key, [name]);
  }
  return groups;
}

/**
 * Find the files in the folder whose names differ from missing ones only in letter case or Unicode
 * form, though they are not taken for the same files (`findChangedNames`).
 */
export function findSimilarFiles(missingNames: string[], fileNames: string[]): ChangedName[] {
  const files = groupByKey(fileNames);
  return [...new Set(missingNames)].flatMap((recordedAs) =>
    (files.get(nameKey(recordedAs)) ?? []).map((filename) => ({ filename, recordedAs }))
  );
}

/**
 * Find the recorded files that have another name in the folder. Only a single recorded name and a
 * single file that fit each other are the same file: with more, they are different files. The rule
 * does not depend on the file system.
 *
 * @param recordedNames - The names in the list, with duplicates
 * @param fileNames - The names of the files in the folder
 */
export function findChangedNames(recordedNames: string[], fileNames: string[]): ChangedName[] {
  const files = groupByKey(fileNames);
  const changed: ChangedName[] = [];
  for (const [key, recorded] of groupByKey(recordedNames)) {
    const found = files.get(key) ?? [];
    const [recordedAs, filename] = [recorded[0], found[0]];
    if (recorded.length !== 1 || found.length !== 1) continue;
    if (recordedAs === undefined || filename === undefined || recordedAs === filename) continue;
    changed.push({ filename, recordedAs });
  }
  return changed;
}

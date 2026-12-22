import { extname } from "node:path";

/** What sync clients put between the library's stem and the rest of a copy's name */
const SEPARATORS = new Set(["-", "_", ".", " ", "(", "["]);

/** Temporary files of a write (ADR-018) and of other programs */
const TEMPORARY_EXTENSION = ".tmp";

const fold = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * Whether a file name in the library's folder can be a conflict copy of the library (ADR-019,
 * section 1): it starts with the library's stem and a separator, and ends with its extension.
 *
 * Clients name copies differently, by language, user or computer name, so the rule is broad, and the
 * content of a file decides whether it matters.
 *
 * @param libraryName - File name of the library, such as `library.json`
 * @param name - A file name in the same folder
 */
export function isConflictCopyName(libraryName: string, name: string): boolean {
  const library = fold(libraryName);
  const candidate = fold(name);
  if (candidate === library || candidate.endsWith(TEMPORARY_EXTENSION)) return false;

  const extension = extname(library);
  const stem = library.slice(0, library.length - extension.length);
  if (!candidate.startsWith(stem) || !candidate.endsWith(extension)) return false;
  // At least the separator lies between the stem and the extension
  if (candidate.length <= stem.length + extension.length) return false;
  return SEPARATORS.has(candidate.charAt(stem.length));
}

/**
 * What only a sync client puts between the stem and the extension, case-folded (ADR-019, section 1).
 * Only in the forms that the clients give, so that a user's name such as `library_conflicts_notes.json`
 * is not taken for one.
 */
const CLIENT_MARKS = [
  // In parentheses after a space, with the words that the clients write, not any "conflict" that a user
  // may write there ("library (conflict notes).json"): Dropbox ("(Taro's conflicted copy 2026-12-22)",
  // "(Case Conflict)", "(Selective Sync Conflict)", "(Ignored Item Conflict)", "(Unicode Encoding
  // Conflict)", in Japanese "(Taro の競合コピー 2026-12-22)" or "の競合したコピー", in Spanish "(copia en
  // conflicto de Taro 2026-12-22)"), Nextcloud ("(conflicted copy 2026-12-22 093612)") and Seafile
  // ("(SFConflict taro@example.com 2026-12-22-09-36-12)")
  /^ \(.*(conflicted copy|case conflict|sync conflict|item conflict|encoding conflict|sfconflict|copia en conflicto|競合(した)?コピー).*\)$/,
  // Google Drive: "library [Conflict].json", possibly numbered
  /^ \[conflict( \d{1,3})?\]$/,
  // ownCloud and older Nextcloud clients: "library_conflict-20261222-093612.json"
  /^_conflict-\d{8}-\d{6}$/,
  // Syncthing: "library.sync-conflict-20261222-093612-ABCDEFG.json"
  /^\.sync-conflict-\d{8}-\d{6}(-[0-9a-z]+)?$/,
  // iCloud Drive on a Mac: "library 2.json"; a year such as "library 2024.json" is not one
  /^ \d{1,3}$/,
  // iCloud for Windows and Google Drive: "library (1).json"
  /^ ?\(\d{1,3}\)$/,
];

/** What `set-aside` adds while it holds a copy (`set-aside.ts`) */
const HELD_SUFFIX = /\.set-aside-\d+-\d+$/;

/**
 * Whether a candidate's name has a mark that only a sync client gives: then it is a copy, whatever its
 * content shares with the library. OneDrive (`-<computer name>`) and Box (`(<address>)`) give names
 * that a user could also choose, so their copies are told by content alone.
 */
export function isClientMarkedName(libraryName: string, name: string): boolean {
  if (!isConflictCopyName(libraryName, name)) return false;
  const library = fold(libraryName);
  const extension = extname(library);
  const stem = library.slice(0, library.length - extension.length);
  const candidate = fold(name);
  // A copy held by a set-aside that stopped keeps the mark of its name
  const mark = candidate
    .slice(stem.length, candidate.length - extension.length)
    .replace(HELD_SUFFIX, "");
  return CLIENT_MARKS.some((pattern) => pattern.test(mark));
}

/** The name of a copy that `set-aside` held and left, without what it added; other names as they are */
export function originalNameOf(name: string): string {
  // A library without an extension
  if (HELD_SUFFIX.test(name)) return name.replace(HELD_SUFFIX, "");
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  return `${stem.replace(HELD_SUFFIX, "")}${extension}`;
}

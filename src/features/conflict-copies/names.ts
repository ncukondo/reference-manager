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

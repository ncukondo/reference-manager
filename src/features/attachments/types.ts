import path from "node:path";
import type { z } from "zod";
import type { AttachmentFileSchema, AttachmentsSchema } from "../../core/csl-json/types.js";

/**
 * Attachment file metadata stored in reference's custom field.
 * Derived from AttachmentFileSchema (Zod) to ensure single source of truth.
 */
export type AttachmentFile = z.infer<typeof AttachmentFileSchema>;

/**
 * Attachments container stored in reference's custom.attachments field.
 * Derived from AttachmentsSchema (Zod) to ensure single source of truth.
 */
export type Attachments = z.infer<typeof AttachmentsSchema>;

/**
 * Reserved role identifiers with special constraints
 */
export const RESERVED_ROLES = ["fulltext", "supplement", "notes", "draft", "archive"] as const;

export type ReservedRole = (typeof RESERVED_ROLES)[number];

/**
 * Check if a role is a reserved role
 */
export function isReservedRole(role: string): role is ReservedRole {
  return RESERVED_ROLES.includes(role as ReservedRole);
}

/**
 * Get file extension from filename (without leading dot)
 */
export function getExtension(filename: string): string {
  const ext = path.extname(filename);
  return ext.startsWith(".") ? ext.slice(1).toLowerCase() : ext.toLowerCase();
}

/**
 * The fulltext file among `files` of the format of `filename` (its extension), other than that file.
 * A list records one fulltext file of each format; lists written by earlier versions may record more,
 * and the first is then the one that commands use.
 */
export function findFulltextOfFormat<T extends Pick<AttachmentFile, "filename" | "role">>(
  files: readonly T[],
  filename: string
): T | undefined {
  const ext = getExtension(filename);
  return files.find(
    (f) => f.role === "fulltext" && f.filename !== filename && getExtension(f.filename) === ext
  );
}

/**
 * Whether the name is that of the convention for a fulltext file: `fulltext.<ext>`, without a label,
 * in any case. Of two new fulltext files of a format, this one is the fulltext.
 */
export function isFulltextName(filename: string): boolean {
  return path.parse(filename).name.toLowerCase() === "fulltext";
}

/** The formats of fulltext files, by extension: PDF and Markdown */
export const FULLTEXT_EXTENSIONS = ["pdf", "md"] as const;

/** Whether a file of this name may be a fulltext: a PDF or Markdown file, in any case */
export function isFulltextFormat(filename: string): boolean {
  return (FULLTEXT_EXTENSIONS as readonly string[]).includes(getExtension(filename));
}

/**
 * The extension that `attach add` gives a file (without dot): in lower case, and `md` for a fulltext
 * named `.markdown`, as `fulltext attach` names it.
 */
export function recordedExtension(role: string, extension: string): string {
  const ext = extension.toLowerCase();
  return role === "fulltext" && ext === "markdown" ? "md" : ext;
}

/** Why a file cannot be recorded as fulltext */
export type FulltextProblem<T> =
  /** It is not a PDF or Markdown file */
  | { kind: "format" }
  /** Its format has a fulltext: the first one of the list */
  | { kind: "taken"; fulltext: T };

/**
 * The limit of fulltext files, for every command that records one (`attach add`, `fulltext attach`,
 * `attach sync`): a fulltext is a PDF or Markdown file, and a list records one of each format. Lists
 * of earlier versions may record more, or of other formats; only those of the file's format count.
 *
 * @param files - The entries of the list; an entry of the file's own name does not count
 * @returns Why the file cannot be recorded as fulltext, or undefined if it can
 */
export function checkFulltext<T extends Pick<AttachmentFile, "filename" | "role">>(
  files: readonly T[],
  filename: string
): FulltextProblem<T> | undefined {
  if (!isFulltextFormat(filename)) return { kind: "format" };
  const fulltext = findFulltextOfFormat(files, filename);
  return fulltext ? { kind: "taken", fulltext } : undefined;
}

/**
 * Check if archive files satisfy the constraint: max 1 file
 */
export function isValidArchiveFiles(files: AttachmentFile[]): boolean {
  const archiveFiles = files.filter((f) => f.role === "archive");
  return archiveFiles.length <= 1;
}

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
 * Whether the name is that of the convention for a fulltext file: `fulltext.<ext>`, without a label.
 * Of two new fulltext files of a format, this one is the fulltext.
 */
export function isFulltextName(filename: string): boolean {
  return path.parse(filename).name === "fulltext";
}

/**
 * Check if fulltext files satisfy the constraint: max 2 files (1 PDF + 1 Markdown)
 */
export function isValidFulltextFiles(files: AttachmentFile[]): boolean {
  const fulltextFiles = files.filter((f) => f.role === "fulltext");

  if (fulltextFiles.length > 2) {
    return false;
  }

  if (fulltextFiles.length <= 1) {
    return true;
  }

  // Exactly 2 files: must be 1 PDF and 1 Markdown
  const extensions = fulltextFiles.map((f) => getExtension(f.filename));
  const pdfCount = extensions.filter((ext) => ext === "pdf").length;
  const mdCount = extensions.filter((ext) => ext === "md").length;

  return pdfCount === 1 && mdCount === 1;
}

/**
 * Check if archive files satisfy the constraint: max 1 file
 */
export function isValidArchiveFiles(files: AttachmentFile[]): boolean {
  const archiveFiles = files.filter((f) => f.role === "archive");
  return archiveFiles.length <= 1;
}

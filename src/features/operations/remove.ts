import type { CslItem } from "../../core/csl-json/types.js";
import type { ILibrary, IdentifierType } from "../../core/library-interface.js";
import {
  type AttachmentCleanupResult,
  type AttachmentLocations,
  cleanUpAttachments,
} from "../attachments/cleanup.js";
import type { FulltextType } from "../fulltext/index.js";
import { extensionToFormat, findFulltextFiles } from "./fulltext-adapter/index.js";

/**
 * Options for removeReference operation
 */
export interface RemoveOperationOptions {
  /** Reference ID or UUID */
  identifier: string;
  /** Identifier type: 'id' (default), 'uuid', 'doi', 'pmid', or 'isbn' */
  idType?: IdentifierType;
  /** Where the attachments are. Without it, they are neither deleted nor reported */
  locations?: AttachmentLocations;
  /** Delete the attached files, whatever their role (default: keep and report them) */
  deleteAttachments?: boolean;
}

/**
 * Result of removeReference operation
 */
export interface RemoveResult {
  /** Whether the reference was removed */
  removed: boolean;
  /** The removed item (if found and removal succeeded) */
  removedItem?: CslItem;
  /** Deleted and remaining attachment files (only if there were any on disk) */
  attachments?: AttachmentCleanupResult;
}

/** More than one reference matches, so it is not certain which one is meant. */
export class AmbiguousReferenceError extends Error {
  constructor(identifier: string, idType: IdentifierType, matches: CslItem[]) {
    const list = matches.map(({ title, custom }) => `${custom?.uuid} (${title || "no title"})`);
    const hint =
      idType === "uuid"
        ? "Give them different uuids in the library file first."
        : `Remove one by its uuid instead (ref remove --uuid): ${list.join(", ")}`;
    super(
      `${matches.length} references have the ${idType} "${identifier}". Nothing was removed. ${hint}`
    );
    this.name = "AmbiguousReferenceError";
  }
}

/**
 * Refuse an id or uuid that several references share, as can happen in a hand-edited or merged
 * library: the library would remove any one of them, and its files with it.
 */
async function assertUnambiguous(
  library: ILibrary,
  identifier: string,
  idType: IdentifierType
): Promise<void> {
  if (idType !== "id" && idType !== "uuid") return;
  const matches = (await library.getAll()).filter(
    (item) => (idType === "uuid" ? item.custom?.uuid : item.id) === identifier
  );
  if (matches.length > 1) {
    throw new AmbiguousReferenceError(identifier, idType, matches);
  }
}

/** Options that remove exactly this reference: ids can occur twice, and can be reassigned. */
export function removalTargetOf(
  item: CslItem
): Pick<RemoveOperationOptions, "identifier" | "idType"> {
  const uuid = item.custom?.uuid;
  return uuid ? { identifier: uuid, idType: "uuid" } : { identifier: item.id, idType: "id" };
}

/**
 * Get fulltext attachment types from a CSL item.
 */
export function getFulltextAttachmentTypes(item: CslItem): FulltextType[] {
  const types: FulltextType[] = [];

  // Check attachments structure
  const attachments = item.custom?.attachments;
  const fulltextFiles = findFulltextFiles(attachments);
  for (const file of fulltextFiles) {
    const ext = file.filename.split(".").pop()?.toLowerCase();
    const format = ext ? extensionToFormat(ext) : undefined;
    if (format && !types.includes(format)) {
      types.push(format);
    }
  }

  return types;
}

/**
 * Remove a reference from the library, save, and then delete or report its attachments.
 *
 * Works on the files itself, so the result is the same whether `library` is local or a client of
 * the HTTP server (which listens on this machine only).
 *
 * @param library - The library to remove from
 * @param options - Remove options including identifier and lookup method
 * @returns Result indicating success, the removed item and what became of its attachments
 * @throws AmbiguousReferenceError if several references match; nothing is removed then
 */
export async function removeReference(
  library: ILibrary,
  options: RemoveOperationOptions
): Promise<RemoveResult> {
  const { identifier, idType = "id", locations, deleteAttachments = false } = options;

  await assertUnambiguous(library, identifier, idType);
  const { removed, removedItem } = await library.remove(identifier, { idType });
  if (!removed) {
    return { removed: false };
  }

  // Files cannot be brought back, so they are touched only once the removal is on disk
  await library.save();

  if (!removedItem) {
    return { removed: true };
  }
  const attachments =
    locations !== undefined
      ? await cleanUpAttachments(removedItem, {
          locations,
          deleteFiles: deleteAttachments,
          getOtherItems: () => library.getAll(),
        })
      : undefined;
  return { removed: true, removedItem, ...(attachments && { attachments }) };
}

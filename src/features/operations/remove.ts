import type { CslItem } from "../../core/csl-json/types.js";
import type { IdentifierType, LibraryAccess } from "../../core/library-interface.js";
import {
  type AttachmentCleanupResult,
  type AttachmentLocations,
  cleanUpAttachments,
} from "../attachments/cleanup.js";
import type { FulltextType } from "../fulltext/index.js";
import { checkingTheCurrentLibrary } from "./attachments/current-library.js";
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

/**
 * More than one reference matches, so it is not certain which one is meant. The message is for the
 * user.
 */
export class AmbiguousReferenceError extends Error {
  override readonly name = "AmbiguousReferenceError";
}

/**
 * Tell how to remove one of several matching references, whatever interface the user has.
 *
 * Does not list the uuids: the library file may lack them, and then every start makes up new ones.
 */
function describeAmbiguity(identifier: string, idType: "id" | "uuid", matches: CslItem[]): string {
  const allDiffer = (values: (string | undefined)[]) => new Set(values).size === matches.length;
  let hint =
    "They also have the same uuid, so correct the library file in a text editor: delete the entry you do not need, or give it another id.";
  if (idType === "uuid") {
    hint = allDiffer(matches.map((item) => item.id))
      ? `Remove one by its id instead: ${matches.map((item) => item.id).join(", ")}.`
      : "Correct the library file in a text editor: delete the entry you do not need, or its uuid.";
  } else if (allDiffer(matches.map((item) => item.custom?.uuid))) {
    hint =
      "To choose one, run `ref remove` without an identifier in a terminal and select it from the list. If the library file has a uuid for it, `ref remove --uuid <uuid>` works too.";
  }
  const titles = matches.map((item) => (item.title ? `"${item.title}"` : "(no title)")).join(", ");
  return `${matches.length} references have the ${idType} "${identifier}": ${titles}. Nothing was removed. ${hint}`;
}

/**
 * Refuse an id or uuid that several references share, as can happen in a hand-edited or merged
 * library: the library would remove any one of them, and its files with it.
 * removeReference() does this too; call it earlier to refuse before asking the user anything.
 * @throws AmbiguousReferenceError
 */
export async function assertUnambiguous(
  library: LibraryAccess,
  target: Pick<RemoveOperationOptions, "identifier" | "idType">
): Promise<void> {
  assertUnambiguousIn(await library.getAll(), target);
}

function assertUnambiguousIn(
  items: CslItem[],
  { identifier, idType = "id" }: Pick<RemoveOperationOptions, "identifier" | "idType">
): void {
  if (idType !== "id" && idType !== "uuid") return;
  const matches = items.filter(
    (item) => (idType === "uuid" ? item.custom?.uuid : item.id) === identifier
  );
  if (matches.length > 1) {
    throw new AmbiguousReferenceError(describeAmbiguity(identifier, idType, matches));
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
 * @param library - The library to remove from
 * @param options - Remove options including identifier and lookup method
 * @returns Result indicating success, the removed item and what became of its attachments
 * @throws AmbiguousReferenceError if several references match; nothing is removed then
 */
export async function removeReference(
  library: LibraryAccess,
  options: RemoveOperationOptions
): Promise<RemoveResult> {
  const { identifier, idType = "id", locations, deleteAttachments = false } = options;

  const { removed, removedItem } = await library.write((draft) => {
    assertUnambiguousIn(draft.getAll(), { identifier, idType });
    return draft.remove(identifier, { idType });
  });
  if (!removed) {
    return { removed: false };
  }

  // Files cannot be brought back, so they are touched only now that the removal is on disk. Another
  // reference may start to use them meanwhile, so they are checked against the current file
  if (!removedItem) {
    return { removed: true };
  }
  const attachments =
    locations !== undefined
      ? await cleanUpAttachments(removedItem, {
          locations,
          deleteFiles: deleteAttachments,
          ...checkingTheCurrentLibrary(library),
        })
      : undefined;
  return { removed: true, removedItem, ...(attachments && { attachments }) };
}

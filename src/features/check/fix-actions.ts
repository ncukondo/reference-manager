import type { CslItem, SupersededReason } from "../../core/csl-json/types.js";
import type { FoundAgain, LibraryAccess } from "../../core/library-interface.js";
import { type AttachmentLocations, formatAttachmentCleanup } from "../attachments/cleanup.js";
import type { ContactOptions } from "../import/fetcher.js";
import { describeAmbiguity } from "../operations/ambiguity.js";
import type { DeprecateResult } from "../operations/deprecate.js";
import { removeReference } from "../operations/remove.js";
import { findShownReference } from "../operations/shown-reference.js";
import { applyUserChanges } from "../operations/user-changes.js";
import type { CheckFinding, FieldDiff } from "./types.js";

export type FixActionType =
  | "add_retracted_tag"
  | "add_retraction_note"
  | "remove_from_library"
  | "update_from_published"
  | "add_published_and_supersede"
  | "add_version_tag"
  | "add_concern_tag"
  | "add_concern_note"
  | "update_all_fields"
  | "update_selected_fields"
  | "skip";

export interface FixAction {
  type: FixActionType;
  label: string;
}

export interface FixActionResult {
  applied: boolean;
  message: string;
  removed?: boolean;
  /** Set if the reference is not in the library any more: another process has removed it */
  gone?: boolean;
  /** The reference after the fix, for the next one */
  item?: CslItem;
}

/** The tag and the beginning of the note for an article that does not stand, or not wholly (#199) */
interface RetractionWords {
  tag: string;
  noun: string;
  note: string;
}

const RETRACTED: RetractionWords = { tag: "retracted", noun: "retraction", note: "RETRACTED" };

function retractionWords({ type }: CheckFinding): RetractionWords {
  switch (type) {
    case "withdrawn":
      return { tag: "withdrawn", noun: "withdrawal", note: "WITHDRAWN" };
    case "removed":
      return { tag: "removed", noun: "removal", note: "REMOVED BY PUBLISHER" };
    case "partially_retracted":
      return { tag: "partially-retracted", noun: "retraction", note: "PARTIALLY RETRACTED" };
    default:
      return RETRACTED;
  }
}

/** What the new DOI is: of a preprint the published version, otherwise as the update says */
function versionWords({ details }: CheckFinding): {
  tag: string;
  noun: string;
  reason: SupersededReason;
} {
  switch (details?.updateType) {
    case "new_version":
      return { tag: "has-new-version", noun: "new version", reason: "other" };
    case "new_edition":
      return { tag: "has-new-edition", noun: "new edition", reason: "other" };
    default:
      return {
        tag: "has-published-version",
        noun: "published version",
        reason: "published_version",
      };
  }
}

export function getFixActionsForFinding(finding: CheckFinding): FixAction[] {
  switch (finding.type) {
    case "retracted":
    case "withdrawn":
    case "removed":
    case "partially_retracted": {
      const { tag, noun } = retractionWords(finding);
      return [
        { type: "add_retracted_tag", label: `Add tag "${tag}"` },
        { type: "add_retraction_note", label: `Add note with ${noun} details` },
        // The rest of a partially retracted article still stands
        ...(finding.type === "partially_retracted"
          ? []
          : [{ type: "remove_from_library" as const, label: "Remove from library" }]),
        { type: "skip", label: "Skip" },
      ];
    }
    case "version_changed": {
      const { tag, noun } = versionWords(finding);
      return [
        // Listed first: overwriting in place changes what the existing citation key resolves
        // to, which breaks a manuscript already citing the preprint. Adding the published
        // version alongside and forwarding the old record keeps both working (#108).
        {
          type: "add_published_and_supersede",
          label: `Add ${noun} as a new record, supersede this one`,
        },
        { type: "update_from_published", label: `Update metadata from ${noun}` },
        { type: "add_version_tag", label: `Add tag "${tag}"` },
        { type: "skip", label: "Skip" },
      ];
    }
    case "concern":
      return [
        { type: "add_concern_tag", label: 'Add tag "expression-of-concern"' },
        { type: "add_concern_note", label: "Add note with concern details" },
        { type: "skip", label: "Skip" },
      ];
    case "metadata_mismatch":
    case "metadata_outdated":
      return [
        { type: "update_all_fields", label: "Update all changed fields from remote" },
        { type: "skip", label: "Skip" },
      ];
    default:
      return [];
  }
}

function addTag(item: CslItem, tag: string): string[] {
  const existing = (item.custom?.tags as string[] | undefined) ?? [];
  if (existing.includes(tag)) {
    return existing;
  }
  return [...existing, tag];
}

function buildNoteText(prefix: string, finding: CheckFinding): string {
  const parts = [prefix];
  if (finding.details?.retractionDate) {
    parts.push(`Date: ${finding.details.retractionDate}`);
  }
  if (finding.details?.retractionDoi) {
    parts.push(`DOI: ${finding.details.retractionDoi}`);
  }
  return parts.join(". ");
}

function appendNote(existingNote: string | undefined, newNote: string): string {
  if (existingNote) {
    return `${existingNote}\n\n${newNote}`;
  }
  return newNote;
}

/** Why nothing was done: the reference that was shown is not there, or not certain. */
function notFoundResult(
  item: CslItem,
  { ambiguity }: Exclude<FoundAgain, { item: CslItem }>
): FixActionResult {
  return ambiguity
    ? { applied: false, message: `Not applied: ${describeAmbiguity(item.id, ambiguity)}` }
    : { applied: false, message: `Reference ${item.id} does not exist any more`, gone: true };
}

/**
 * Write the fields of a fix to the reference as it is now, and report the outcome. Tags and notes
 * are added to; another field that has changed since the check leaves the reference alone
 * (ADR-018, section 3).
 *
 * @param item - The reference as the user was shown it
 * @param updates - Its fields with the values of the fix
 */
async function applyUpdates(
  library: LibraryAccess,
  item: CslItem,
  updates: Partial<CslItem>,
  message: string
): Promise<FixActionResult> {
  const result = await library.write((draft) => {
    const found = findShownReference(draft, item);
    return found.item ? applyUserChanges(draft, item, updates) : { notFound: found };
  });
  if ("notFound" in result) return notFoundResult(item, result.notFound);
  if (result.errorType === "conflict") {
    const fields = result.conflicts.join(", ");
    return {
      applied: false,
      message: `Not applied: another command has changed ${fields} of ${item.id} since the check`,
    };
  }
  if (result.errorType === "ambiguous" && "ambiguity" in result) {
    return notFoundResult(item, { problem: "ambiguous", ambiguity: result.ambiguity });
  }
  return result.item
    ? { applied: true, message, item: result.item }
    : notFoundResult(item, { problem: "removed" });
}

async function applyTagAction(
  library: LibraryAccess,
  item: CslItem,
  tag: string
): Promise<FixActionResult> {
  const updates = { custom: { tags: addTag(item, tag) } } as Partial<CslItem>;
  return applyUpdates(library, item, updates, `Added tag "${tag}"`);
}

async function applyNoteAction(
  library: LibraryAccess,
  item: CslItem,
  prefix: string,
  finding: CheckFinding
): Promise<FixActionResult> {
  const noteText = buildNoteText(prefix, finding);
  const note = appendNote(item.note, noteText);
  return applyUpdates(library, item, { note }, `Added note: ${noteText}`);
}

async function applyUpdateFromPublished(
  library: LibraryAccess,
  item: CslItem,
  finding: CheckFinding,
  contact: ContactOptions
): Promise<FixActionResult> {
  const newDoi = finding.details?.newDoi;
  if (!newDoi) {
    return { applied: false, message: "No published DOI available in finding details" };
  }
  const { fetchDoi } = await import("../import/fetcher.js");
  const fetchResult = await fetchDoi(newDoi, contact);
  if (!fetchResult.success) {
    return {
      applied: false,
      message: `Failed to fetch metadata for ${newDoi}: ${fetchResult.error}`,
    };
  }
  const { id: _id, custom: _custom, ...metadata } = fetchResult.item;
  return applyUpdates(library, item, metadata, `Updated metadata from ${newDoi}`);
}

/**
 * Add the published version as its own record and point the old one at it.
 *
 * The alternative action overwrites the existing record in place, which silently changes what
 * the preprint's citation key resolves to. This keeps both records: the manuscript citing the
 * preprint still resolves, and every read command reports where to cite instead (#108).
 */
async function applyAddPublishedAndSupersede(
  library: LibraryAccess,
  item: CslItem,
  finding: CheckFinding,
  contact: ContactOptions
): Promise<FixActionResult> {
  const newDoi = finding.details?.newDoi;
  if (!newDoi) {
    return { applied: false, message: "No published DOI available in finding details" };
  }

  // The published version may already have been imported separately — reuse it rather than
  // adding a second copy, which would just create the duplicate this feature exists to resolve.
  let metadata: CslItem | undefined;
  if (!(await library.find(newDoi, { idType: "doi" }))) {
    const { fetchDoi } = await import("../import/fetcher.js");
    const fetchResult = await fetchDoi(newDoi, contact);
    if (!fetchResult.success) {
      return {
        applied: false,
        message: `Failed to fetch metadata for ${newDoi}: ${fetchResult.error}`,
      };
    }
    // Drop the fetched id and custom block: Library.add generates a citation key that cannot
    // collide, and a uuid the superseded pointer can target.
    const { id: _id, custom: _custom, ...fields } = fetchResult.item;
    metadata = fields as CslItem;
  }

  const { deprecateInDraft } = await import("../operations/deprecate.js");
  const { found, published, outcome } = await library.write((draft) => {
    const found = findShownReference(draft, item);
    const published =
      draft.find(newDoi, { idType: "doi" }) ?? (metadata ? draft.add(metadata) : undefined);
    const outcome: DeprecateResult | undefined =
      published &&
      (found.item
        ? deprecateInDraft(draft, {
            identifier: found.item,
            target: published,
            reason: versionWords(finding).reason,
          })
        : { applied: false, errorType: "not_found" });
    return { found, published, outcome };
  });

  if (!published || !outcome) {
    return { applied: false, message: `The reference for ${newDoi} was removed meanwhile` };
  }
  if (!outcome.applied) {
    // The new record is in the library, so say so rather than implying nothing happened
    return {
      applied: false,
      message: `Added ${published.id}, but could not mark ${item.id} as superseded (${outcome.errorType ?? "unknown"})`,
      ...(found.problem === "removed" && { gone: true }),
    };
  }

  return {
    applied: true,
    message: `Added ${published.id} and marked ${item.id} as superseded by it`,
    ...(outcome.item && { item: outcome.item }),
  };
}

async function applyUpdateAllFields(
  library: LibraryAccess,
  item: CslItem,
  finding: CheckFinding,
  contact: ContactOptions,
  notationDiffs: FieldDiff[]
): Promise<FixActionResult> {
  let fetchedItem: CslItem;

  if (item.DOI) {
    const { fetchDoi } = await import("../import/fetcher.js");
    const fetchResult = await fetchDoi(item.DOI, contact);
    if (!fetchResult.success) {
      return {
        applied: false,
        message: `Failed to fetch metadata for DOI ${item.DOI}: ${fetchResult.error}`,
      };
    }
    fetchedItem = fetchResult.item;
  } else if (item.PMID) {
    const { fetchPmids } = await import("../import/fetcher.js");
    const results = await fetchPmids([item.PMID], {});
    const result = results[0];
    if (!result || !result.success) {
      return {
        applied: false,
        message: `Failed to fetch metadata for PMID ${item.PMID}: ${result?.error ?? "unknown error"}`,
      };
    }
    fetchedItem = result.item;
  } else {
    return { applied: false, message: "No DOI or PMID available for metadata update" };
  }

  const updatedFields = [
    ...(finding.details?.updatedFields ?? []),
    ...notationDiffs.map(({ field }) => field),
  ];
  const updates: Partial<CslItem> = {};
  for (const field of updatedFields) {
    if (field in fetchedItem) {
      (updates as Record<string, unknown>)[field] = (fetchedItem as Record<string, unknown>)[field];
    }
  }
  if (Object.keys(updates).length === 0) {
    return { applied: false, message: "No fields to update" };
  }
  return applyUpdates(library, item, updates, `Updated fields: ${updatedFields.join(", ")}`);
}

/**
 * Update the fields from the record of an agency other than Crossref, with the values that the comparison
 * takes: in the language of the reference, and only of fields that can be compared (#194).
 */
async function applyUpdateFromAgency(
  library: LibraryAccess,
  item: CslItem,
  finding: CheckFinding,
  { agency, doi }: { agency: string; doi: string },
  notationDiffs: FieldDiff[]
): Promise<FixActionResult> {
  const { queryAgency } = await import("./agency-client.js");
  const answer = await queryAgency(agency, doi);
  if (!answer.success) {
    const message = `Failed to fetch metadata for DOI ${doi}: ${answer.error}`;
    return { applied: false, message };
  }
  const { compareWithRecord } = await import("./agency-comparator.js");
  const { fieldDiffs, notationDiffs: inNotation, values } = compareWithRecord(item, answer.record);
  const current = new Map(
    [...fieldDiffs, ...inNotation].map(({ field, remote }) => [field, remote])
  );

  // Only what the user was shown is written
  const shown = [...(finding.details?.fieldDiffs ?? []), ...notationDiffs];
  if (shown.some(({ field, remote }) => current.get(field) !== remote)) {
    const message = `Not applied: ${item.id} and the record of ${agency} do not differ any more as shown. Check again with \`--days 0\``;
    return { applied: false, message };
  }
  const named = [
    ...(finding.details?.updatedFields ?? []),
    ...notationDiffs.map(({ field }) => field),
  ];
  const fields = named.filter((field) => current.has(field));
  if (fields.length === 0) return { applied: false, message: "No fields to update" };
  const updates = Object.fromEntries(
    Object.entries(values).filter(([field]) => fields.includes(field))
  ) as Partial<CslItem>;
  return applyUpdates(library, item, updates, `Updated fields: ${fields.join(", ")}`);
}

/** Remove a reference. Its attachments are kept, and the message tells where they are. */
async function applyRemoval(
  library: LibraryAccess,
  item: CslItem,
  locations: AttachmentLocations | undefined
): Promise<FixActionResult> {
  const { removed, notFound, attachments } = await removeReference(library, {
    identifier: item,
    ...(locations && { locations }),
  });
  if (!removed) return notFoundResult(item, notFound ?? { problem: "removed" });
  const files = attachments ? `\n${formatAttachmentCleanup(attachments)}` : "";
  return { applied: true, message: `Removed ${item.id}${files}`, removed: true };
}

export async function applyFixAction(
  library: LibraryAccess,
  item: CslItem,
  finding: CheckFinding,
  actionType: FixActionType,
  locations?: AttachmentLocations,
  /** The user's contact address, sent with the DOI requests (#162) */
  contact: ContactOptions = {},
  /** Fields that `update_all_fields` takes from the remote record, too, as the user was shown (#209) */
  notationDiffs: FieldDiff[] = [],
  /** The registration agency of the DOI, if it is not Crossref: the fields are taken from its record (#194) */
  agency?: string
): Promise<FixActionResult> {
  switch (actionType) {
    case "add_retracted_tag":
      return applyTagAction(library, item, retractionWords(finding).tag);

    case "add_retraction_note":
      return applyNoteAction(library, item, retractionWords(finding).note, finding);

    case "add_concern_tag":
      return applyTagAction(library, item, "expression-of-concern");

    case "add_concern_note":
      return applyNoteAction(library, item, "EXPRESSION OF CONCERN", finding);

    case "add_version_tag":
      return applyTagAction(library, item, versionWords(finding).tag);

    case "remove_from_library":
      return applyRemoval(library, item, locations);

    case "update_from_published":
      return applyUpdateFromPublished(library, item, finding, contact);

    case "add_published_and_supersede":
      return applyAddPublishedAndSupersede(library, item, finding, contact);

    case "update_all_fields":
      if (agency !== undefined && item.DOI) {
        const registration = { agency, doi: item.DOI };
        return applyUpdateFromAgency(library, item, finding, registration, notationDiffs);
      }
      return applyUpdateAllFields(library, item, finding, contact, notationDiffs);

    // Individual field selection is not available in the CLI.
    case "update_selected_fields":
      return { applied: false, message: "Field selection not available in CLI mode" };

    case "skip":
      return { applied: true, message: "Skipped" };

    default:
      return { applied: false, message: `Unknown action: ${actionType}` };
  }
}

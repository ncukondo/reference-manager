import { z } from "zod";
import { splitKeywords } from "./keyword";

// Every object here passes unknown keys through. The library file is rewritten as a whole from
// the parsed data, so a key dropped on read would be lost on the next save (#128).

// CSL-JSON Name (Person)
const CslNameSchema = z
  .object({
    family: z.string().optional(),
    given: z.string().optional(),
    literal: z.string().optional(),
    "dropping-particle": z.string().optional(),
    "non-dropping-particle": z.string().optional(),
    suffix: z.string().optional(),
  })
  .passthrough();

// CSL-JSON Date
const CslDateSchema = z
  .object({
    "date-parts": z.array(z.array(z.number())).optional(),
    raw: z.string().optional(),
    season: z.string().optional(),
    circa: z.boolean().optional(),
    literal: z.string().optional(),
  })
  .passthrough();

// Attachment file metadata
export const AttachmentFileSchema = z
  .object({
    filename: z.string(),
    role: z.string(),
    label: z.string().optional(),
  })
  .passthrough();

// Attachments container
export const AttachmentsSchema = z
  .object({
    directory: z.string(),
    files: z.array(AttachmentFileSchema),
  })
  .passthrough();

// Check finding
const CheckFindingSchema = z
  .object({
    type: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

// Check result data
const CheckDataSchema = z
  .object({
    checked_at: z.string(),
    status: z.string(),
    findings: z.array(CheckFindingSchema),
  })
  .passthrough();

/** Name the JSON type of a value, as zod does in its messages. */
function describeType(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

// Keywords (#153): the CSL-JSON string ("a; b") or an array of strings, either one turned into the
// in-memory array. Any other value is reported, never dropped: a value dropped on read would be lost
// on the next save. See spec/features/metadata.md.
const KeywordSchema = z
  .unknown()
  .transform((value, ctx) => {
    if (typeof value === "string") return splitKeywords(value);
    if (Array.isArray(value)) {
      const invalid = value.findIndex((element) => typeof element !== "string");
      if (invalid < 0) return splitKeywords(value as string[]);
      ctx.addIssue({
        code: "invalid_type",
        expected: "string",
        input: value[invalid],
        path: [invalid],
        message: `expected string, received ${describeType(value[invalid])}`,
      });
      return z.NEVER;
    }
    ctx.addIssue({
      code: "custom",
      message: `expected a string of keywords separated by ";" or an array of strings, received ${describeType(value)}`,
      params: { fix: 'write the keywords as one string separated by ";"' },
    });
    return z.NEVER;
  })
  .optional();

// CSL-JSON Custom Metadata
// uuid, created_at, timestamp are optional in schema because:
// 1. Other software (e.g., Zotero) may set custom fields without these
// 2. Missing fields are auto-populated by ensureCustomMetadata() after parsing
const CslCustomSchema = z
  .object({
    uuid: z.string().optional(),
    created_at: z.string().optional(),
    timestamp: z.string().optional(),
    additional_urls: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    arxiv_id: z.string().optional(),
    eric_id: z.string().optional(),
    scopus_id: z.string().optional(),
    attachments: AttachmentsSchema.optional(),
    check: CheckDataSchema.optional(),
    // Successor pointer (#108). Holds the successor's uuid, not its citation key —
    // keys are renamed by collision resolution, so a key-valued pointer would dangle
    // silently. See spec/features/superseded.md.
    superseded_by: z.string().optional(),
    // Kept as a free string rather than an enum: a reason written by another tool
    // must not make the whole library fail to load. `ref deprecate` enforces the
    // SUPERSEDED_REASONS union at the CLI boundary.
    superseded_reason: z.string().optional(),
    superseded_at: z.string().optional(),
  })
  .passthrough();

/** Reasons `ref deprecate` accepts for `custom.superseded_reason`. */
export const SUPERSEDED_REASONS = ["duplicate", "published_version", "other"] as const;

export type SupersededReason = (typeof SUPERSEDED_REASONS)[number];

// CSL-JSON Item
export const CslItemSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    title: z.string().optional(),
    author: z.array(CslNameSchema).optional(),
    editor: z.array(CslNameSchema).optional(),
    issued: CslDateSchema.optional(),
    accessed: CslDateSchema.optional(),
    "container-title": z.string().optional(),
    "container-title-short": z.string().optional(),
    volume: z.string().optional(),
    issue: z.string().optional(),
    page: z.string().optional(),
    DOI: z.string().optional(),
    PMID: z.string().optional(),
    PMCID: z.string().optional(),
    ISBN: z.string().optional(),
    ISSN: z.string().optional(),
    URL: z.string().optional(),
    abstract: z.string().optional(),
    publisher: z.string().optional(),
    "publisher-place": z.string().optional(),
    note: z.string().optional(),
    keyword: KeywordSchema,
    custom: CslCustomSchema.optional(),
    // Allow additional fields
  })
  .passthrough();

// Item fetched from a remote service (Crossref, PubMed, ...). Unlike a library item, it keeps only
// the known keys of names and dates: services attach their own (affiliation, sequence, ORCID, ...).
export const FetchedCslItemSchema = CslItemSchema.extend({
  author: z.array(CslNameSchema.strip()).optional(),
  editor: z.array(CslNameSchema.strip()).optional(),
  issued: CslDateSchema.strip().optional(),
  accessed: CslDateSchema.strip().optional(),
});

// CSL-JSON Library (array of items)
export const CslLibrarySchema = z.array(CslItemSchema);

export type CslCustom = z.infer<typeof CslCustomSchema>;
export type CslItem = z.infer<typeof CslItemSchema>;
export type CslLibrary = z.infer<typeof CslLibrarySchema>;

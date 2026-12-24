/**
 * Check feature types
 */

export type CheckStatus =
  | "ok"
  | "retracted"
  | "withdrawn"
  | "removed"
  | "partially_retracted"
  | "concern"
  | "version_changed"
  | "metadata_mismatch"
  | "metadata_outdated";

/** `agency`: the registration agency of a DOI that Crossref does not hold, for the metadata only (#194) */
export type CheckSource = "crossref" | "pubmed" | "agency";

/** A field whose value differs from the remote record; null if it is missing */
export interface FieldDiff {
  field: string;
  local: string | null;
  remote: string | null;
}

export interface CheckFinding {
  type: CheckStatus;
  message: string;
  details?: {
    /** The notice of a retraction, withdrawal, removal or expression of concern, and its date */
    retractionDoi?: string;
    retractionDate?: string;
    newDoi?: string;
    /** `new_version` or `new_edition`; absent if `newDoi` is the published version of a preprint */
    updateType?: string;
    updatedFields?: string[];
    /** The registration agency whose record the metadata was compared with; absent if it is Crossref or PubMed */
    agency?: string;
    /** Only real differences: see `CheckResult.notationDiffs` for the others */
    fieldDiffs?: FieldDiff[];
  };
  /**
   * The sources that found it, each with the DOI or PMID it was asked about. Absent in a finding kept
   * from a check of version 0.39.0 or before
   */
  sources?: Partial<Record<CheckSource, string>>;
  /** When it was found, if it is kept from an earlier check because its source did not answer now */
  keptFrom?: string;
}

/**
 * A field that was not compared, as the record of the agency does not have it in the language of the
 * reference (#194): only in Japanese, or not in Japanese. `no_full_title`: a journal of which the record
 * has only abbreviations and the like.
 */
export interface NotCompared {
  field: string;
  reason: "only_in_japanese" | "not_in_japanese" | "no_full_title";
}

/** An update that is worth knowing, but no problem of the reference, such as a correction (#199) */
export interface CheckNotice {
  /** Crossref's update type: `correction`, `erratum`, ..., or one that is not known here */
  type: string;
  message: string;
  /** The DOI of the notice */
  doi?: string;
  date?: string;
}

/** The text of a finding of PubMed, which gives no details. `concern` only in checks saved before #199 */
export const PUBMED_MESSAGES: { [type in CheckStatus]?: string } & Record<
  "retracted" | "concern",
  string
> = {
  retracted: "This article is marked as retracted in PubMed",
  concern: "Expression of concern noted in PubMed",
};

/** What is checked: the fields against the remote record, and updates such as retractions */
export type CheckPart = "metadata" | "updates";

/** What of a reference could not be checked, with which source, and why (#192). */
export type Unverified = { parts: CheckPart[]; message: string } & (
  | { reason: "other_agency"; source: "crossref"; agency: string }
  /** The DOI is not registered, or PubMed has no such PMID */
  | { reason: "not_found"; source: CheckSource }
  /** The PMID is malformed: PubMed was not asked */
  | { reason: "invalid_identifier"; source: CheckSource }
  | {
      reason: "service_failed";
      source: CheckSource;
      service: "crossref" | "doi.org" | "pubmed" | "jalc";
      /** Set if `source` is `agency` */
      agency?: string;
      error: string;
    }
  /** The agency has no record to give: it says so, or answers with something else, such as a page */
  | {
      reason: "no_record";
      source: "agency";
      service: "doi.org" | "jalc";
      agency: string;
      error: string;
    }
  /** The check itself failed */
  | { reason: "check_failed"; error: string }
);

export interface CheckResult {
  id: string;
  uuid: string;
  /**
   * `warning` if there are findings, even if a source is unverified; `unverified` if there are none, but
   * not all could be checked
   */
  status: "ok" | "warning" | "unverified" | "skipped";
  findings: CheckFinding[];
  /**
   * Fields that are only written in another way than in the remote record (#209). They are no finding: the
   * output has only their number, and they are not saved. Absent if there are none
   */
  notationDiffs?: FieldDiff[];
  /** Absent if there are none, and if the metadata was compared with Crossref or PubMed */
  notCompared?: NotCompared[];
  /** They do not change the status. Absent if there are none */
  notices?: CheckNotice[];
  /** Absent if all was checked */
  unverified?: Unverified[];
  checkedAt: string;
  /** The sources that answered */
  checkedSources: string[];
}

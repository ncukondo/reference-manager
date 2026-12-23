/**
 * Check feature types
 */

export type CheckStatus =
  | "ok"
  | "retracted"
  | "concern"
  | "version_changed"
  | "metadata_mismatch"
  | "metadata_outdated";

export type CheckSource = "crossref" | "pubmed";

export interface CheckFinding {
  type: CheckStatus;
  message: string;
  details?: {
    retractionDoi?: string;
    retractionDate?: string;
    newDoi?: string;
    updatedFields?: string[];
    fieldDiffs?: Array<{
      field: string;
      local: string | null;
      remote: string | null;
    }>;
  };
  /**
   * The sources that found it, each with the DOI or PMID it was asked about. Absent in a finding kept
   * from a check of version 0.39.0 or before
   */
  sources?: Partial<Record<CheckSource, string>>;
  /** When it was found, if it is kept from an earlier check because its source did not answer now */
  keptFrom?: string;
}

/** The text of a finding of PubMed, which gives no details */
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
      service: "crossref" | "doi.org" | "pubmed";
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
  /** Absent if all was checked */
  unverified?: Unverified[];
  checkedAt: string;
  /** The sources that answered */
  checkedSources: string[];
}

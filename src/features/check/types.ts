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
}

export type CheckSource = "crossref" | "pubmed";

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

/**
 * The types of findings, most severe first, with their names in the text output.
 * See spec/features/check.md "Detection Targets".
 */
import type { CheckFinding, CheckStatus } from "./types.js";

export type FindingType = Exclude<CheckStatus, "ok">;

const LABELS: Record<FindingType, string> = {
  retracted: "RETRACTED",
  withdrawn: "WITHDRAWN",
  removed: "REMOVED",
  partially_retracted: "PARTIALLY RETRACTED",
  concern: "CONCERN",
  version_changed: "VERSION",
  metadata_mismatch: "MISMATCH",
  metadata_outdated: "OUTDATED",
};

const SEVERITY = Object.keys(LABELS);

/** The type of the most severe finding; undefined if there is none */
export function mostSevereType(findings: Pick<CheckFinding, "type">[]): string | undefined {
  const rank = (type: string) =>
    SEVERITY.includes(type) ? SEVERITY.indexOf(type) : SEVERITY.length;
  return findings.map(({ type }) => type).sort((a, b) => rank(a) - rank(b))[0];
}

/** The label of a finding, such as `RETRACTED`. A type of another version is a `WARNING` */
export function findingLabel(type: string | undefined): string {
  return SEVERITY.includes(type ?? "") ? LABELS[type as FindingType] : "WARNING";
}

/**
 * What the updates of a Crossref record mean for the reference (#199): findings, or notices that leave
 * it `ok`. See spec/features/check.md "Crossref Update Types".
 */
import type { CrossrefUpdateInfo } from "./crossref-client.js";
import type { CheckFinding, CheckNotice } from "./types.js";

type Meaning = Pick<CheckFinding, "type"> & { message: string };

/** Something happened to the work; the DOI is that of the notice */
const EVENTS = new Map<string, Meaning>([
  ["retraction", { type: "retracted", message: "This article was retracted" }],
  ["withdrawal", { type: "withdrawn", message: "This article was withdrawn" }],
  ["removal", { type: "removed", message: "This article was removed by its publisher" }],
  [
    "partial_retraction",
    { type: "partially_retracted", message: "Part of this article was retracted" },
  ],
  ["expression_of_concern", { type: "concern", message: "Expression of concern issued" }],
]);

/** Another work replaces it; the DOI is that of the new one */
const VERSIONS = new Map<string, string>([
  ["new_version", "New version available"],
  ["new_edition", "New edition available"],
]);

const NOTICES = new Map<string, string>([
  // Only those under the same DOI: there is no other work to go to
  ["new_version", "New version published under the same DOI"],
  ["new_edition", "New edition published under the same DOI"],
  ["addendum", "Addendum published"],
  ["clarification", "Clarification published"],
  ["correction", "Correction published"],
  ["corrigendum", "Corrigendum published"],
  ["erratum", "Erratum published"],
]);

/**
 * Sort the updates of a work into findings and notices.
 * @param publishedDois - The published versions, if it is a preprint. An update that names one of them
 *   as a new version adds nothing
 */
export function interpretUpdates(
  updates: CrossrefUpdateInfo[],
  publishedDois: string[] = []
): { findings: CheckFinding[]; notices: CheckNotice[] } {
  const findings = publishedDois.map((doi) => versionFinding("Published version available", doi));
  const notices: CheckNotice[] = [];
  const published = new Set(publishedDois.map((doi) => doi.toLowerCase()));

  for (const update of updates) {
    const event = EVENTS.get(update.type);
    const version = update.isInPlace ? undefined : VERSIONS.get(update.type);
    if (event) {
      findings.push(eventFinding(event, update));
    } else if (!version) {
      notices.push(toNotice(update));
    } else if (!published.has(update.doi?.toLowerCase() ?? "")) {
      findings.push(versionFinding(version, update.doi, update.type));
    }
  }
  return { findings, notices };
}

function withDate(message: string, date: string | undefined): string {
  if (!date) return message;
  const isDay = date.split("-").length === 3;
  return `${message} ${isDay ? "on" : "in"} ${date}`;
}

function eventFinding({ type, message }: Meaning, { doi, date }: CrossrefUpdateInfo): CheckFinding {
  return {
    type,
    message: withDate(message, date),
    details: { ...(doi && { retractionDoi: doi }), ...(date && { retractionDate: date }) },
  };
}

function versionFinding(message: string, doi?: string, updateType?: string): CheckFinding {
  return {
    type: "version_changed",
    message: doi ? `${message}: ${doi}` : message,
    details: { ...(doi && { newDoi: doi }), ...(updateType && { updateType }) },
  };
}

function toNotice({ type, doi, date }: CrossrefUpdateInfo): CheckNotice {
  const message = NOTICES.get(type) ?? `Update of the type "${type}" published`;
  return { type, message: withDate(message, date), ...(doi && { doi }), ...(date && { date }) };
}

/**
 * The record of a DOI that is registered with another agency than Crossref (#194): of JaLC from its own
 * API, which has the entries of all languages, of any other agency from doi.org.
 */
import type { RequestRun } from "../import/request-run.js";
import { type AgencyRecord, readCslRecord, readJalcRecord } from "./agency-record.js";

export type AgencyResult =
  | { success: true; record: AgencyRecord }
  | { success: false; service: "jalc" | "doi.org"; error: string; isLasting?: boolean };

/**
 * @param agency - As doi.org names it
 * @param run - The run of `ref check` that the request belongs to; without one it is sent once
 */
export async function queryAgency(
  agency: string,
  doi: string,
  run?: RequestRun
): Promise<AgencyResult> {
  const fetcher = await import("../import/fetcher.js");
  const isJalc = agency.toLowerCase() === "jalc";
  const service = isJalc ? "jalc" : "doi.org";

  const answer = await (isJalc
    ? fetcher.fetchJalcRecord(doi, run)
    : fetcher.fetchCslRecord(doi, run));
  if (!answer.success) {
    const { error, isLasting = false } = answer;
    return { success: false, service, error, isLasting };
  }
  const record = isJalc ? readJalcRecord(answer.record) : readCslRecord(answer.record, doi);
  if (record) return { success: true, record };
  const name = isJalc ? "JaLC API" : "doi.org";
  const error = `${name} returned a record without readable metadata for DOI ${doi}`;
  return { success: false, service, error };
}

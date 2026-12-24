import type { CslItem } from "../../core/csl-json/types.js";
import type { LocalMetadataFields } from "./metadata-comparator.js";

/** The fields of a reference to compare */
export function localFieldsOf(item: CslItem): LocalMetadataFields {
  const local: LocalMetadataFields = {};
  if (item.title !== undefined) local.title = item.title;
  if (item.author !== undefined)
    local.author = item.author as Array<{ family?: string; given?: string }>;
  if (item["container-title"] !== undefined) local["container-title"] = item["container-title"];
  if (item.type !== undefined) local.type = item.type;
  if (item.page !== undefined) local.page = item.page;
  if (item.volume !== undefined) local.volume = item.volume;
  if (item.issue !== undefined) local.issue = item.issue;
  if (item.issued !== undefined) local.issued = item.issued as { "date-parts"?: number[][] };
  return local;
}

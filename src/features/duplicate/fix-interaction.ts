/**
 * Interactive keeper selection for `ref duplicates --fix` (#108).
 *
 * Mirrors `src/features/check/fix-interaction.ts`: an Ink `Select` per group, TTY only. Which
 * record to keep is a judgement call the tool cannot make — `suggestKeeper` only decides which
 * option is pre-selected.
 */

import type { CslItem } from "../../core/csl-json/types.js";
import type { LibraryAccess } from "../../core/library-interface.js";
import type { SelectOption } from "../interactive/components/index.js";
import { referenceName } from "../interactive/reference-name.js";
import { runSelectPrompt } from "../interactive/select-prompt.js";
import { type MarkGroupResult, markGroupDuplicates } from "../operations/duplicates.js";
import type { DuplicateGroup } from "./scanner.js";
import { suggestKeeper } from "./scanner.js";

export interface DuplicateFixResult {
  /** Groups presented to the user */
  groups: number;
  /** Groups where a keeper was chosen and pointers were written */
  fixed: number;
  /** Groups the user skipped or cancelled out of */
  skipped: number;
  /** References that now point at a keeper */
  marked: string[];
  /** References that could not be marked, with the reason */
  failed: { id: string; error: string }[];
  /** Set if the user ended the fixes with Ctrl-C: this group and those after it were left as they are */
  interrupted?: true;
  /** Why the fixes stopped: this group could not be saved. Nothing of it was, those before it were */
  error?: string;
}

/** One-line description of a member of a group, enough to tell versions of the same work apart. */
export function describeCandidate(item: CslItem, group: CslItem[], suggested: boolean): string {
  const year = item.issued?.["date-parts"]?.[0]?.[0];
  const parts = [referenceName(item, group)];
  if (year) parts.push(String(year));
  if (item["container-title"]) parts.push(String(item["container-title"]));
  if (item.volume) {
    parts.push(item.issue ? `${item.volume}(${item.issue})` : item.volume);
  }
  if (item.page) parts.push(item.page);
  const line = parts.join(" · ");
  return suggested ? `${line}  [suggested]` : line;
}

/** Header naming what put the group together. */
export function describeGroup(group: DuplicateGroup): string {
  const matched = group.types.map((type) => `${type}=${group.keys[type]}`).join(", ");
  return `${group.items.length} references match on ${matched}`;
}

/** The values are the references themselves: two of them can have the same id. `null` skips the group */
function buildOptions(group: DuplicateGroup, suggested: CslItem): SelectOption<CslItem | null>[] {
  const ordered = [suggested, ...group.items.filter((i) => i !== suggested)];
  const options: SelectOption<CslItem | null>[] = ordered.map((item) => ({
    label: `Keep ${describeCandidate(item, group.items, item === suggested)}`,
    value: item,
  }));
  options.push({ label: "Skip this group", value: null });
  return options;
}

/**
 * Walk the groups, asking which reference to keep, and point the rest at it.
 *
 * @param groups - Groups from a scan
 * @param library - The library to modify
 */
export async function runDuplicateFixInteraction(
  groups: DuplicateGroup[],
  library: LibraryAccess
): Promise<DuplicateFixResult> {
  const result: DuplicateFixResult = {
    groups: groups.length,
    fixed: 0,
    skipped: 0,
    marked: [],
    failed: [],
  };

  for (const group of groups) {
    const suggested = suggestKeeper(group.items);
    const answer = await runSelectPrompt(describeGroup(group), buildOptions(group, suggested));

    if (answer.type === "interrupted") {
      result.interrupted = true;
      break;
    }
    if (answer.type === "cancelled" || answer.value === null) {
      result.skipped++;
      continue;
    }

    const keeper = answer.value;
    const nameOf = (item: CslItem) => referenceName(item, group.items);
    let marked: MarkGroupResult;
    try {
      marked = await markGroupDuplicates(library, keeper, group.items, "duplicate", nameOf);
    } catch (error) {
      // Such as a lock that is not free: the next groups would fail the same way
      result.error = error instanceof Error ? error.message : String(error);
      break;
    }
    result.marked.push(...marked.marked);
    result.failed.push(...marked.failed);
    if (marked.marked.length > 0) {
      result.fixed++;
      process.stderr.write(
        `  Marked ${marked.marked.join(", ")} as superseded by ${nameOf(keeper)}\n`
      );
    }
    for (const failure of marked.failed) {
      process.stderr.write(`  Error: could not mark ${failure.id} (${failure.error})\n`);
    }
  }

  return result;
}

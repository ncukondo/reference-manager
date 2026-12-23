/**
 * The questions of `ref conflicts merge` in a terminal: one for each conflict (ADR-019, section 3).
 */

import type { MergePlan } from "../../features/conflict-copies/merge.js";
import type { SelectOption } from "../../features/interactive/components/index.js";
import { runSelectPrompt } from "../../features/interactive/select-prompt.js";
import type {
  FieldConflict,
  MergeDecision,
  MergeOptions,
  MergeSide,
} from "../../features/merge/index.js";
import { openConflicts } from "../../features/merge/index.js";
import { toVisibleLine } from "../../utils/printable.js";
import { PromptCancelledError } from "../helpers.js";
import { describeConflict } from "./conflicts-merge-values.js";

const MAX_TITLE_LENGTH = 60;

/** For this conflict only, or also for all that follow */
type Answer = { decision: MergeDecision; isForAll?: true };

function formatTitle(title: unknown): string {
  const characters = Array.from(typeof title === "string" ? title : "(no title)");
  const isLong = characters.length > MAX_TITLE_LENGTH;
  return isLong ? `${characters.slice(0, MAX_TITLE_LENGTH - 1).join("")}…` : characters.join("");
}

/** @param position - Which conflict of the copy it is, such as `3/12` */
function formatQuestion(plan: MergePlan, conflict: FieldConflict, position: string): string {
  const item = plan.result.items.find(({ custom }) => custom?.uuid === conflict.uuid);
  return [
    `Conflict ${position} in ${plan.copy.name}: ${conflict.id} "${formatTitle(item?.title)}"`,
    ...describeConflict(conflict).map((line) => `  ${line}`),
    "Which value should the library have?",
  ]
    .map(toVisibleLine)
    .join("\n");
}

function createOptions(following: number): SelectOption<Answer>[] {
  const forAll = (side: MergeSide): SelectOption<Answer> => ({
    label: `The ${side === "library" ? "library's" : "copy's"} value, here and in all that follow`,
    value: { decision: side, isForAll: true },
    hint: `${following} more in this copy`,
  });
  return [
    { label: "The library's value", value: { decision: "library" } },
    { label: "The copy's value", value: { decision: "copy" } },
    {
      label: "Leave this whole reference as it is in the library",
      value: { decision: "leave" },
      hint: "without the copy's other changes of it",
    },
    ...(following > 0 ? [forAll("library"), forAll("copy")] : []),
  ];
}

/**
 * Ask about each open conflict of a plan. One of a reference that is left as it is needs no answer any more.
 *
 * @returns The answers, for a merge of the same versions
 * @throws PromptCancelledError if a question is not answered
 */
export async function askAboutConflicts(
  plan: MergePlan
): Promise<NonNullable<MergeOptions["decide"]>> {
  const conflicts = openConflicts(plan.result);
  const decisions = new Map<FieldConflict, MergeDecision>();
  const left = new Set<string>();
  let forAll: MergeDecision | undefined;
  for (const [index, conflict] of conflicts.entries()) {
    if (left.has(conflict.uuid)) continue;
    if (!forAll) {
      const following = conflicts.slice(index + 1).length;
      const question = formatQuestion(plan, conflict, `${index + 1}/${conflicts.length}`);
      const answer = await runSelectPrompt(question, createOptions(following));
      if (answer.type !== "selected") throw new PromptCancelledError();
      const { decision, isForAll } = answer.value;
      if (isForAll) forAll = decision;
      if (decision === "leave") left.add(conflict.uuid);
      decisions.set(conflict, decision);
    } else {
      decisions.set(conflict, forAll);
    }
  }
  const keyOf = ({ uuid, field }: FieldConflict) => JSON.stringify([uuid, field]);
  const byKey = new Map([...decisions].map(([conflict, decision]) => [keyOf(conflict), decision]));
  return (conflict) => (left.has(conflict.uuid) ? "leave" : byKey.get(keyOf(conflict)));
}

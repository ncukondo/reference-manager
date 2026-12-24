/**
 * What the user can do about a name that `attach sync` finds recorded more than once with entries that
 * differ (#200). The commands must work as they are, and lose or replace nothing.
 */

import { generateFilename } from "../../features/attachments/filename.js";
import {
  type AttachmentFile,
  checkFulltext,
  getExtension,
} from "../../features/attachments/types.js";
import { nameKey } from "../../features/operations/attachments/changed-names.js";
import type { DifferingEntries } from "../../features/operations/attachments/repeated-entries.js";
import type { SyncAttachmentResult } from "../../features/operations/attachments/sync.js";
import { TakenNames } from "../../features/operations/attachments/taken-names.js";
import { formatFileArgument } from "./conflicts.js";

/** Role, label and whatever else the entry has, as the entries differ in one of them */
function describeEntry({ filename: _, role, label, ...others }: AttachmentFile): string {
  return [
    `role: ${role}`,
    ...(label === undefined ? [] : [`label: "${label}"`]),
    ...Object.entries(others).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
  ].join(", ");
}

/**
 * A label with which `attach add` gives the file a name that no other file has, so that nobody has to
 * replace one with `--force`: the label of the entry, else with a number
 */
function findFreeLabel({ filename, role, label }: AttachmentFile, taken: TakenNames) {
  const extension = getExtension(filename);
  let free = label;
  let name = generateFilename(role, extension, free);
  for (let n = 2; taken.find(name, filename) !== undefined; n++) {
    free = label ? `${label} ${n}` : String(n);
    name = generateFilename(role, extension, free);
  }
  return { label: free, isOwnName: nameKey(name) === nameKey(filename) };
}

/** The command that records the file again as this entry has it */
function addCommand(entry: AttachmentFile, argument: string, path: string, taken: TakenNames) {
  const { label, isOwnName } = findFreeLabel(entry, taken);
  const role = formatFileArgument(entry.role) ?? "<role>";
  const labelArgument = label ? (formatFileArgument(label) ?? "<label>") : undefined;
  // Only the file itself has the name then, and it is recorded by no entry after `detach`
  const isForced = isOwnName && labelArgument !== "<label>" && role !== "<role>";
  return [
    `ref attach add ${argument} ${path} --role ${role}`,
    ...(labelArgument ? [`--label ${labelArgument}`] : []),
    "--move",
    ...(isForced ? ["--force"] : []),
  ].join(" ");
}

/** Why the file cannot be recorded as fulltext again, if it cannot */
function describeFulltextProblem(filename: string, others: AttachmentFile[]): string | undefined {
  const problem = checkFulltext(others, filename);
  if (!problem) return undefined;
  return problem.kind === "taken"
    ? `${problem.fulltext.filename} is the fulltext ${getExtension(filename).toUpperCase()}`
    : "a fulltext is a PDF or Markdown file";
}

/** What the user should know about the commands */
function formatNotes(entries: AttachmentFile[], fulltextProblem: string | undefined): string[] {
  const lost = new Set(
    entries.flatMap(({ filename: _, role: _role, label: _label, ...more }) => Object.keys(more))
  );
  return [
    ...(fulltextProblem && entries.some((entry) => entry.role === "fulltext")
      ? [`  It can be recorded again, but not as fulltext: ${fulltextProblem}`]
      : []),
    ...(lost.size > 0 ? [`  These commands do not keep: ${[...lost].join(", ")}`] : []),
  ];
}

function formatCommands(
  { filename, entries }: DifferingEntries,
  result: SyncAttachmentResult,
  argument: string
): string[] {
  const others = (result.existingFiles ?? []).filter((f) => f.filename !== filename);
  const taken = new TakenNames([...(result.folderNames ?? []), ...others.map((f) => f.filename)]);
  const path =
    formatFileArgument(`${result.directoryPath ?? ""}/${filename}`) ?? "<path of the file>";
  const fulltextProblem = describeFulltextProblem(filename, others);
  const adds = entries
    .filter((entry) => entry.role !== "fulltext" || !fulltextProblem)
    .map((entry) => `    ${addCommand(entry, argument, path, taken)}`);
  const notes = formatNotes(entries, fulltextProblem);
  if (adds.length === 0) return notes;

  const name = formatFileArgument(filename) ?? "<filename>";
  const unique = [...new Set(adds)];
  return [
    "  To keep one, remove them from the list (the file stays):",
    // Otherwise the name would be taken for an option
    `    ref attach detach ${argument} ${filename.startsWith("-") ? "-- " : ""}${name}`,
    `  and then record the file again${unique.length > 1 ? " with one of these" : ""}:`,
    ...unique,
    ...notes,
  ];
}

/**
 * Show the entries of a name that differ, and how to solve it
 * @param argument - The identifier as an argument of a command
 */
export function formatDifferingEntries(
  differing: DifferingEntries,
  result: SyncAttachmentResult,
  argument: string
): string[] {
  const { filename, entries } = differing;
  const lines = [
    `Recorded ${entries.length} times with different entries, left as they are: ${filename}`,
    ...entries.map((entry) => `  ${describeEntry(entry)}`),
  ];
  const isOf = (other: { filename: string }) => nameKey(other.filename) === nameKey(filename);
  if (result.missingFiles.includes(filename)) {
    return [...lines, "  The file is missing: --fix removes these entries"];
  }
  if (result.unreadable?.some(isOf)) {
    return [...lines, "  Make the file readable first, then run sync again to see how to keep one"];
  }
  if (result.leftOut?.some(isOf)) return lines;
  return [...lines, ...formatCommands(differing, result, argument)];
}

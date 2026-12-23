/**
 * Action menu for interactive search mode.
 * Allows users to perform actions on selected references.
 */

import { stringify as yamlStringify } from "yaml";
import type { CitationKeyFormat } from "../../config/schema.js";
import { toSerializableCslLibrary } from "../../core/csl-json/serializer.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { formatBibliographyCSL, formatBibtex } from "../format/index.js";
import type { SelectOption } from "./components/index.js";

/**
 * Action types available in the action menu.
 */
export type ActionType =
  | "show"
  | "key-default"
  | "cite-default"
  | "cite-choose"
  | "open-url"
  | "open-fulltext"
  | "manage-attachments"
  | "edit"
  | "output-format"
  | "remove"
  | "cancel";

/**
 * Output format types for the output format submenu.
 */
export type OutputFormatType =
  | "output-ids"
  | "output-csl-json"
  | "output-bibtex"
  | "output-yaml"
  | "cancel";

/**
 * Side-effect action types that perform operations rather than producing stdout output.
 */
const SIDE_EFFECT_ACTIONS: ReadonlySet<ActionType> = new Set([
  "open-url",
  "open-fulltext",
  "manage-attachments",
  "edit",
  "remove",
]);

/**
 * Check if an action is a side-effect action.
 */
export function isSideEffectAction(action: ActionType): boolean {
  return SIDE_EFFECT_ACTIONS.has(action);
}

/**
 * Result from action menu selection.
 */
export interface ActionMenuResult {
  /** Selected action type */
  action: ActionType;
  /** Generated output (empty for cancel and side-effect actions) */
  output: string;
  /** Whether the prompt was cancelled */
  cancelled: boolean;
  /** Selected items (for side-effect actions) */
  selectedItems?: CslItem[];
}

/**
 * Config options for action choices.
 */
export interface ActionChoicesConfig {
  defaultKeyFormat?: CitationKeyFormat | undefined;
}

/**
 * Config options for output generation.
 */
export interface GenerateOutputConfig {
  defaultKeyFormat?: CitationKeyFormat | undefined;
  defaultStyle?: string | undefined;
}

/**
 * Generate action choices for the action menu.
 * Returns different choices based on the number of selected entries.
 */
export function getActionChoices(
  count: number,
  config: ActionChoicesConfig = {}
): SelectOption<ActionType>[] {
  const { defaultKeyFormat = "pandoc" } = config;
  const isSingle = count === 1;
  const formatLabel = defaultKeyFormat === "latex" ? "LaTeX" : "Pandoc";

  const keyLabel = isSingle ? `Citation key (${formatLabel})` : `Citation keys (${formatLabel})`;

  const choices: SelectOption<ActionType>[] = [];

  if (isSingle) {
    choices.push({ label: "Show details", value: "show" });
  }

  choices.push(
    { label: keyLabel, value: "key-default" },
    { label: "Cite", value: "cite-default" },
    { label: "Cite (choose style)", value: "cite-choose" }
  );

  if (isSingle) {
    choices.push(
      { label: "Open URL", value: "open-url" },
      { label: "Open fulltext", value: "open-fulltext" }
    );
  }

  choices.push({ label: isSingle ? "Edit reference" : "Edit references", value: "edit" });

  if (isSingle) {
    choices.push({ label: "Manage attachments", value: "manage-attachments" });
  }

  choices.push(
    { label: "Export (choose format)", value: "output-format" },
    { label: "Remove", value: "remove" },
    { label: "Cancel", value: "cancel" }
  );

  return choices;
}

/**
 * Available action choices for the action menu (default, single entry).
 * @deprecated Use getActionChoices(count, config) for dynamic choices.
 */
export const ACTION_CHOICES: SelectOption<ActionType>[] = getActionChoices(1);

/**
 * Output format choices for the output format submenu.
 */
export const OUTPUT_FORMAT_CHOICES: SelectOption<OutputFormatType>[] = [
  { label: "IDs (citation keys)", value: "output-ids" },
  { label: "CSL-JSON", value: "output-csl-json" },
  { label: "BibTeX", value: "output-bibtex" },
  { label: "YAML", value: "output-yaml" },
  { label: "Cancel", value: "cancel" },
];

/**
 * Available style choices for citation style selection.
 */
export const STYLE_CHOICES: SelectOption<string>[] = [
  { label: "APA", value: "apa" },
  { label: "Vancouver", value: "vancouver" },
  { label: "Harvard", value: "harvard" },
];

/**
 * Generate output for the given action and items.
 */
export function generateOutput(
  action: ActionType | OutputFormatType,
  items: CslItem[],
  config: GenerateOutputConfig = {}
): string {
  const { defaultKeyFormat = "pandoc", defaultStyle = "apa" } = config;

  switch (action) {
    case "output-ids":
      return items.map((item) => item.id).join("\n");

    case "output-csl-json":
      return JSON.stringify(toSerializableCslLibrary(items), null, 2);

    case "output-bibtex":
      return formatBibtex(items);

    case "output-yaml":
      return yamlStringify(toSerializableCslLibrary(items)).trimEnd();

    // cite-default uses config.defaultStyle; cite-choose has its style
    // overridden by the caller (SearchFlowApp) before reaching here.
    case "cite-default":
    case "cite-choose":
      return formatBibliographyCSL(items, { style: defaultStyle });

    case "key-default":
      if (defaultKeyFormat === "latex") {
        return `\\cite{${items.map((i) => i.id).join(",")}}`;
      }
      return items.map((i) => `@${i.id}`).join("; ");

    // show is executed by the caller after TUI exit (needs library/attachments config)
    case "show":
    case "cancel":
      return "";

    default:
      return "";
  }
}

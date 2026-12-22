/**
 * Edit feature entry point
 *
 * Orchestrates the edit workflow:
 * 1. Serialize items to YAML/JSON
 * 2. Create temp file
 * 3. Open editor
 * 4. Parse edited content
 * 5. Return edited items
 */

import type { CslItem } from "../../core/csl-json/types.js";
import {
  type EditFormat,
  EditTextError,
  createTempFile,
  deleteTempFile,
  openEditor,
  prepareEditTextDirectory,
  readTempFile,
  removeOldEditTexts,
  writeTempFile,
} from "./edit-session.js";
import type { EditValidationError } from "./edit-validator.js";
import { validateEditedItems } from "./edit-validator.js";
import { serializeToJsonWithErrors } from "./json-serializer.js";
import { deserialize, serialize } from "./serializer.js";
import { runValidationPrompt } from "./validation-prompt.js";
import { serializeToYamlWithErrors } from "./yaml-serializer.js";

export type { EditFormat };

export interface EditOptions {
  format: EditFormat;
  editor: string;
}

export interface EditResult {
  success: boolean;
  editedItems: Record<string, unknown>[];
  /**
   * The file with the edited text, after it was read successfully or could not be parsed. The caller
   * deletes it once the changes are saved, or names it if they are not, so that they are not lost
   */
  textFile?: string;
  error?: string;
  aborted?: boolean;
}

/**
 * Serializes edited items with error annotations based on format.
 *
 * @param editedItems - User's edited items (preserves their changes)
 * @param errors - Validation errors per item index
 * @param format - Output format (yaml or json)
 * @param originalItems - Original items for protected fields (optional)
 */
function serializeWithErrors(
  editedItems: Record<string, unknown>[],
  errors: Map<number, EditValidationError[]>,
  format: EditFormat,
  originalItems?: CslItem[]
): string {
  return format === "yaml"
    ? serializeToYamlWithErrors(editedItems, errors, originalItems)
    : serializeToJsonWithErrors(editedItems, errors, originalItems);
}

/** Makes the text to edit, after deleting the texts kept by earlier edits long ago */
function createEditText(serialized: string, format: EditFormat): string | EditTextError {
  try {
    const directory = prepareEditTextDirectory();
    removeOldEditTexts(directory);
    return createTempFile(serialized, format, directory);
  } catch (error) {
    if (error instanceof EditTextError) return error;
    throw error;
  }
}

/**
 * Executes the edit workflow with validation retry loop.
 *
 * @param items - The CSL items to edit
 * @param options - Edit options (format, editor)
 * @returns The edit result containing edited items or error
 */
export async function executeEdit(items: CslItem[], options: EditOptions): Promise<EditResult> {
  // 1. Serialize items, 2. Create temp file
  const created = createEditText(serialize(items, options.format), options.format);
  if (created instanceof EditTextError) {
    return { success: false, editedItems: [], error: created.message };
  }
  return editText(items, options, created);
}

/** The edit-validate loop on the text in `tempFilePath` */
async function editText(
  items: CslItem[],
  { format, editor }: EditOptions,
  tempFilePath: string
): Promise<EditResult> {
  // Unless the user has edited text that is not saved yet
  let deleteText = true;

  try {
    // Edit-validate loop
    while (true) {
      // 3. Open editor and wait
      const exitCode = openEditor(editor, tempFilePath);

      if (exitCode !== 0) {
        return {
          success: false,
          editedItems: [],
          error: `Editor exited with code ${exitCode}`,
        };
      }

      // 4. Read edited content
      const editedContent = readTempFile(tempFilePath);

      // 5. Parse edited content
      let editedItems: Record<string, unknown>[];
      try {
        editedItems = deserialize(editedContent, format);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deleteText = false;
        return {
          success: false,
          editedItems: [],
          textFile: tempFilePath,
          error: `Parse error: ${message}`,
        };
      }

      // 6. Validate edited items
      const validationResult = validateEditedItems(editedItems, items, format);

      if (validationResult.valid) {
        // Validation passed - return success
        deleteText = false;
        return {
          success: true,
          editedItems,
          textFile: tempFilePath,
        };
      }

      // 7. Validation failed - prompt user
      const choice = await runValidationPrompt(validationResult, items);

      switch (choice) {
        case "re-edit": {
          // Re-serialize edited items (preserving user changes) with error annotations
          const annotated = serializeWithErrors(
            editedItems,
            validationResult.errors,
            format,
            items // Pass original items for protected fields
          );
          writeTempFile(tempFilePath, annotated);
          // Continue loop to re-open editor
          break;
        }
        case "restore": {
          // Re-serialize original items (without errors)
          const original = serialize(items, format);
          writeTempFile(tempFilePath, original);
          // Continue loop to re-open editor
          break;
        }
        case "abort":
          return {
            success: false,
            editedItems: [],
            aborted: true,
          };
      }
    }
  } finally {
    // Cleanup
    if (deleteText) {
      deleteTempFile(tempFilePath);
    }
  }
}

// Re-export utilities for CLI use
export { deleteTempFile, KEEP_EDIT_TEXT_DAYS } from "./edit-session.js";
export { resolveEditor } from "./editor-resolver.js";
export { deserializeFromJson, serializeToJson } from "./json-serializer.js";
export { deserializeFromYaml } from "./yaml-deserializer.js";
export { serializeToYaml } from "./yaml-serializer.js";

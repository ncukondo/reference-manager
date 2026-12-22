# Edit Command

Edit references interactively using an external editor.

## Purpose

Enable users to edit one or more references by opening them in their preferred text editor:
- Direct editing of CSL-JSON fields in human-readable format
- Batch editing of multiple references at once
- Validation and error recovery workflow

## Command Interface

```bash
ref edit <identifier>...
ref edit --uuid <uuid>...
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<identifier>...` | One or more citation keys or UUIDs |

### Options

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Interpret identifiers as UUIDs |
| `--format <format>` | `-f` | Output format: `yaml` (default), `json` |

### Examples

```bash
# Edit single reference by citation key
ref edit Smith-2024

# Edit multiple references
ref edit Smith-2024 Doe-2023 Johnson-2022

# Edit by UUID
ref edit --uuid 550e8400-e29b-41d4-a716-446655440000

# Edit in JSON format
ref edit Smith-2024 --format json
```

## Behavior

### Editor Selection

Editor resolution order (same as Git):
1. `$VISUAL` environment variable
2. `$EDITOR` environment variable
3. Platform-specific fallback:
   - Linux/macOS: `vi`
   - Windows: `notepad`

### Edit Workflow

1. **Load**: Fetch specified references from library
2. **Serialize**: Convert to YAML (or JSON) with protected fields as comments
3. **Write**: Create temporary file with appropriate extension (`.yaml` or `.json`)
4. **Edit**: Open editor synchronously and wait for exit
5. **Parse**: Read and parse edited content
6. **Validate**: Three-stage validation (see Validation Pipeline)
7. **On error**: Insert error details into file, prompt user (see Validation Error Handling)
   - Re-edit → go to step 4
   - Restore original → go to step 2
   - Abort → go to step 9 without saving; the command prints `Edit aborted.` and exits with 2, as a cancelled `remove` does
8. **Update**: If all valid, write the fields that the user changed (see Changed Fields)
9. **Cleanup**: Delete temporary file

### YAML Format (Default)

```yaml
# === Protected Fields (do not edit) ===
# uuid: 550e8400-e29b-41d4-a716-446655440000
# created_at: 2024-01-01T00:00:00.000Z
# timestamp: 2024-03-15T10:30:00.000Z
# fulltext:
#   pdf: Smith-2024-PMID12345678-550e8400.pdf
# ========================================

- id: Smith-2024
  type: article-journal
  title: "Machine Learning in Medicine: A Review"
  author:
    - family: Smith
      given: John
    - family: Doe
      given: Jane
  issued: "2024-03-15"
  container-title: Nature Medicine
  volume: "30"
  issue: "3"
  page: "100-120"
  DOI: "10.1038/s41591-024-01234-5"
  PMID: "12345678"
  abstract: |
    This is a multi-line abstract that demonstrates
    how YAML handles long text naturally without
    escaping or special formatting.
  keyword:
    - machine learning
    - deep learning
    - neural networks
  custom:
    tags:
      - review
      - important
    additional_urls:
      - "https://example.com/supplementary"
```

### Field Transformations

The following fields are transformed for better editability:

| Field | Internal Format | Edit Format | Notes |
|-------|-----------------|-------------|-------|
| `issued` | `{ "date-parts": [[2024, 3, 15]] }` | `"2024-03-15"` | ISO 8601 partial date |
| `accessed` | `{ "date-parts": [[2024, 3, 15]] }` | `"2024-03-15"` | ISO 8601 partial date |
| `keyword` | `["a", "b"]` (internal) / `"a; b"` (file) | `["a", "b"]` | YAML array; the string `"a; b"` is accepted too (`features/metadata.md`) |

**Date format examples:**
- Year only: `"2024"`
- Year-month: `"2024-03"`
- Full date: `"2024-03-15"`

A date is shown in this form only if the form says all that it holds and reads back as the same date: one
date of whole numbers that exists, with a year from 1000 to 9999, and no other key. Any other date (a season,
the end of a range, `circa`, `raw`, `literal`, unknown keys, a month 13) is shown as its object, so that each
part can be changed or deleted (#157):

```yaml
  issued:
    date-parts:
      - - 2020
        - 3
    season: spring
```

An edited date replaces the stored one as a whole: what was deleted from the object is gone. A date left as
shown keeps its stored value.

On save, these are converted back to their internal/file formats.

### Unquoted Values (YAML)

The YAML is read with the core schema (`yaml.CORE_SCHEMA`), not js-yaml's default schema (#142):

- Dates need no quotes. `issued: 2024-03-15`, `issued: 2024-03` and `issued: 2024` are read like the quoted
  forms; the same holds for `accessed`
- No value becomes a date object. An unquoted date in any other field (`custom`, `original-date`, ...) is
  saved as the text that was written, e.g. `"2020-05-06"`. A date with a time stays text, so in `issued` or
  `accessed` it fails Stage 1 below
- YAML merge keys (`<<`) and explicit tags outside the core schema (`!!timestamp`, `!!binary`, `!!set`,
  `!!omap`, `!!pairs`) are not supported: `<<` is read as an ordinary key, and such a tag is a parse error.
  Core tags (`!!str`, `!!int`, `!!float`, `!!bool`, `!!null`, `!!seq`, `!!map`) still work. The serialized
  YAML never contains any of them

See: `src/features/edit/yaml-deserializer.ts`

### Validation Pipeline

Validation in three stages is applied after parsing edited content:

**Stage 1 — Edit-format validation (pre-transform):**
- Date fields (`issued`, `accessed`): if present and string, must match `ISO_DATE_REGEX` (`/^\d{4}(-\d{2})?(-\d{2})?$/`)
- Error message: `"Invalid date format (use YYYY, YYYY-MM, or YYYY-MM-DD)"`

**Stage 2 — CSL schema validation (post-transform):**
- After date transformation, validate each item against `CslItemSchema` (Zod). A field left empty (`null`)
  is a removal (see Removing Fields), so it is not validated
- Reports Zod error paths and messages (e.g., `author: Expected array, received string`). A deleted or empty
  `id` or `type` is reported as `required; it cannot be removed`

**Stage 3 — Values that can be saved (#157):**
- The fields that the user changed (see Changed Fields) must pass the checks of `spec/core/data-model.md`
  (Values Checked Before Saving): a CSL type, an `id` that is not empty, dates that exist
  (e.g., `issued: month 13 is not between 1 and 12`)
- A value that was shown and left as it is is not checked again; an item that matches none of the opened
  references is checked as a whole
- Stages 2 and 3 are reported together

Validation is per-item. If ANY item fails, all items are blocked until errors are resolved or user aborts.

### JSON Format

```json
[
  {
    "_protected": {
      "uuid": "550e8400-e29b-41d4-a716-446655440000",
      "created_at": "2024-01-01T00:00:00.000Z",
      "timestamp": "2024-03-15T10:30:00.000Z",
      "fulltext": {
        "pdf": "Smith-2024-PMID12345678-550e8400.pdf"
      }
    },
    "id": "Smith-2024",
    "type": "article-journal",
    "title": "Machine Learning in Medicine: A Review",
    "issued": "2024-03-15",
    "keyword": ["machine learning", "deep learning"]
  }
]
```

Note: In JSON format, protected fields are nested under `_protected` key and ignored on save.
Same field transformations (date, keyword) apply as in YAML format.

### Changed Fields

Only what the user changed is written, to the reference as it is then. Everything else keeps the values that
other commands may have saved while the editor was open.

- The text is compared with the original after the same conversion to text and back, so what the format
  cannot show is not taken for a change
- The unit is a field, or a key directly under `custom`. A list such as `author` or `custom.tags` counts as one
- A field that was shown and is no longer there (its line was deleted), or whose value was left empty (`null`),
  is removed; see Removing Fields
- Without any change, nothing is written, and the lock is not taken
- If another command has changed a field that the user changed too, so that it no longer has the value that the
  editor showed, the reference is not saved: it is reported as `conflict` with the fields, for example
  `Not saved: title was changed by another command meanwhile`. Writing would replace the other change without
  the user knowing it (ADR-018, section 3)
- Tags (`custom.tags`) and the note are exceptions: what the user added or removed is applied to the current
  ones, as with `tags+=`. A note that the user only added to is added to the current note; any other change
  to a note that has changed meanwhile is a conflict
- A reference is named by the id it has now, also if another command has changed it

See: `src/features/edit/user-changes.ts`, `src/features/operations/user-changes.ts`

### Removing Fields

To remove a field, delete its line (in JSON, its key) or leave its value empty: `volume:` or `volume: null`
in YAML, `"volume": null` in JSON (#157).

- This holds at the top level and directly under `custom` (`custom.tags`, `custom.rating`, ...). Deleting the
  whole `custom:` block, or all its lines, removes each field that it showed; the managed fields
  (`uuid`, `attachments`, `superseded_*`, ...) are never shown and stay
- A part of a date is removed by deleting it from the date's object (see Field Transformations)
- An unknown field that holds `null` is shown as `null`; deleting its line removes it. Leaving it as `null` is
  not a change
- `id` and `type` cannot be removed: Stage 2 reports them, and the user can edit again
- A removal is a change like any other: if another command has changed the field meanwhile, the reference is
  not saved (`conflict`). Removing `custom.tags` removes the tags that were shown and keeps those that another
  command has added meanwhile
- Deleting a whole reference from the text leaves it unchanged; `ref remove` removes references

### Keeping the Edited Text

The temporary file with the edited text is deleted only when everything in it was saved. It is kept, and its path
printed (`The edited text is kept in <path>`), if a reference was not saved (conflict, not found, ambiguous, ID
collision), if the library could not be written (for example, the lock was not free), and if the text could not
be parsed. It is deleted when the editor exits with an error or the user aborts after a validation error.

Kept texts are not left for ever (#161): they are in the folder of the texts (see Temporary File), and before
it makes a new text, `ref edit` deletes those there that were last changed more than 7 days ago. The message says so
(`ref edit deletes it after 7 days.`), so the user knows to save or copy the text before. A text that cannot be
deleted (an editor on Windows still has it open) is tried again by the next `ref edit`. Only files named
`ref-edit-*.yaml` or `ref-edit-*.json` in that folder are deleted. Versions before 0.39.0 kept texts in the temp
directory itself; those are not deleted, as other programs' files are there too. The age is that of the last
change, so the text of an editor left open for more than 7 days without saving can be deleted by another
`ref edit`.

### References That Share a UUID

A hand-edited or merged library can have one uuid several times. The text is still matched with the opened
references (`src/features/edit/match-originals.ts`), but a reference whose uuid several references have, when
it was opened or now, is not saved: which one is meant would be a guess. It is reported as
`Not saved: References <id>, <id> have the same uuid (<uuid>), ...`, which says how to tell them apart:
`ref remove <id>` for the copy that is not needed, or delete the `"uuid"` line of one of them in the library
file, which gives it a new uuid. `ref add` no longer creates such copies (`spec/features/add.md`).

### Protected Fields

The following fields are managed internally and cannot be edited:

| Field | Reason |
|-------|--------|
| `custom.uuid` | Internal identifier for merge operations |
| `custom.created_at` | Immutable creation timestamp |
| `custom.timestamp` | Auto-updated on modification |

Changes to protected fields are silently ignored.

### Validation Error Handling

When validation fails after editing, a three-part error recovery flow is triggered:

#### Terminal Display

Shown before the interactive prompt:

```
Validation errors (2 of 3 entries):
  Entry 1 (Smith-2024): issued
  Entry 3 (Doe-2023): author, type

What would you like to do?
❯ Re-edit (errors shown in file)
  Restore original (discard changes)
  Abort (exit without saving)
```

#### YAML Re-edit File Format

When re-editing after validation failure, error details are inserted as comments:

```yaml
# ⚠ Validation Errors (2 of 3 entries)
# ─────────────────────────────────────
# Smith-2024: issued
# Doe-2023: author, type
# ─────────────────────────────────────
---
# ⚠ Errors:
#   issued: Invalid date format (use YYYY, YYYY-MM, or YYYY-MM-DD)
#
# === Protected Fields (do not edit) ===
# uuid: 550e8400-...
- id: Smith-2024
  issued: "hello"
  ...
---
# === Protected Fields (do not edit) ===
# uuid: 661f9500-...
- id: Jones-2024
  ...
---
# ⚠ Errors:
#   author: Expected array, received string
#   type: Required
#
# === Protected Fields (do not edit) ===
# uuid: 772a0600-...
- id: Doe-2023
  author: John
  ...
```

- File top: summary listing which entries have errors and which fields
- Before each errored entry: detailed error messages as `# ⚠ Errors:` comment block
- Entries without errors: no error comments, only protected field comments as usual
- Error comments are stripped on re-parse (existing `#` comment stripping handles this)

#### JSON Re-edit File Format

When re-editing after validation failure, error details are added as `_errors` keys:

```json
[
  {
    "_errors": [
      "issued: Invalid date format (use YYYY, YYYY-MM, or YYYY-MM-DD)"
    ],
    "_protected": { "uuid": "550e8400-..." },
    "id": "Smith-2024",
    "issued": "hello"
  },
  {
    "_protected": { "uuid": "661f9500-..." },
    "id": "Jones-2024"
  },
  {
    "_errors": [
      "author: Expected array, received string",
      "type: Required"
    ],
    "_protected": { "uuid": "772a0600-..." },
    "id": "Doe-2023",
    "author": "John"
  }
]
```

- `_errors` key: array of error message strings, present only on items with errors
- `_errors` is stripped on re-parse (alongside `_protected`)
- No file-level summary in JSON (per-item `_errors` serves this purpose; terminal prompt shows the summary)

#### Prompt Options

| Choice | Behavior |
|--------|----------|
| Re-edit | Re-open editor with current (invalid) content + error annotations |
| Restore original | Overwrite temp file with original content, re-open editor |
| Abort | Exit without saving any changes |

### Multiple References

When editing multiple references:
- All references are placed in a single file as a YAML list (or JSON array)
- Each reference is identified by its `id` field
- References are matched by `custom.uuid` (from protected comments) for updating

## Technical Specifications

### Temporary File

- Location: `edit/` in the cache folder of the account (`src/config/paths.ts`): `$XDG_CACHE_HOME/reference-manager/edit`
  (`~/.cache/reference-manager/edit`) on Linux, `~/Library/Caches/reference-manager/edit` on macOS,
  `%LOCALAPPDATA%\reference-manager\Cache\edit` on Windows. Not the system temp directory: accounts can share
  it. A folder of its own, so that removing old kept texts touches no other file
- Access: for the account only. The folder is created with mode 0700 (a folder that is there is set to 0700)
  and the text with 0600; Windows has no such modes
- If the folder cannot be created or used (a file is in the way, permission denied, read-only or full drive),
  `ref edit` opens no editor, says why in words (`Cannot keep the text to edit in <folder>: <problem>`) and exits
  with 1
  (See: `src/features/edit/edit-session.ts`)
- Naming: `ref-edit-{timestamp}-{random}.{yaml|json}`, created only if absent, so edits started at the same moment never share a file
- Encoding: UTF-8
- Deleted when everything in it was saved or the edit was aborted; otherwise kept for 7 days (see Keeping the
  Edited Text)

### TTY Requirement

- **Requires TTY** for interactive editing
- Non-TTY environment: Exit with error code 1

```bash
# Works
ref edit Smith-2024

# Error: "Edit command requires a TTY"
echo "data" | ref edit Smith-2024
```

### Editor Invocation

```typescript
import { spawnSync } from 'node:child_process';

spawnSync(editor, [tempFilePath], {
  stdio: 'inherit',  // Connect to terminal
  shell: true,       // Handle editor with arguments
});
```

### UUID Matching

References are matched for update using the UUID from protected comments:
1. Parse protected comment block to extract UUID
2. Match edited content with original by UUID
3. If UUID missing or changed, match by `id` field as fallback

## Configuration

### Config File

```toml
[cli.edit]
default_format = "yaml"    # Default format: yaml, json
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `$VISUAL` | Preferred visual editor |
| `$EDITOR` | Fallback editor |

## Command Result

### EditCommandResult

```typescript
type EditItemState = 'updated' | 'unchanged' | 'not_found' | 'id_collision' | 'ambiguous';

interface EditItemResult {
  id: string;
  state: EditItemState;
  item?: CslItem;      // Current/updated item (when reference is found)
  oldItem?: CslItem;   // Item before update (for diff calculation)
  idChanged?: boolean;  // True if ID was changed due to collision resolution
  newId?: string;       // Resolved ID after collision (when idChanged=true)
}

interface EditCommandResult {
  success: boolean;
  results: EditItemResult[];
  parseError?: string;
  aborted?: boolean;
}
```

### State Descriptions

| State | Description | item | oldItem | idChanged | newId |
|-------|-------------|------|---------|-----------|-------|
| `updated` | Reference was modified | Updated item | Original item | If resolved | Resolved ID |
| `unchanged` | No changes detected | Current item | - | - | - |
| `not_found` | Reference not found in library | - | - | - | - |
| `id_collision` | New ID conflicts with existing (fail mode only) | - | Original item | - | - |
| `ambiguous` | Several references share its uuid and the ID does not decide; not saved | - | Original item | - | - |

### Change Detection

- Updates only occur when data actually changes
- Comparison excludes protected fields: `custom.timestamp`, `custom.uuid`, `custom.created_at`
- `timestamp` is only updated when actual changes are made

### Output Format

**Text output (with change details):**
```
Updated 2 of 3 references:
  - smith-2024a (ID collision resolved: smith-2024 → smith-2024a)
    id: "smith-2024" → "smith-2024a"
    title: "Old Title" → "New Title"
  - jones-2023
    author: +1 entry
No changes: 1
  - unchanged-2024
```

When an edited ID collides with an existing ID, it is auto-resolved by appending a suffix (same as `ref add`).
The resolved ID is shown with `(ID collision resolved: <requested> → <resolved>)` notation.

**Change detail format:**

| Field Type | Format | Example |
|------------|--------|---------|
| String | `"old" → "new"` | `title: "Old" → "New"` |
| Array (add) | `+N entries` | `author: +1 entry` |
| Array (remove) | `-N entries` | `keyword: -2 entries` |
| Array (mixed) | `+N/-M entries` | `author: +1/-1 entries` |
| Long string | Truncate at 25 chars | `abstract: "Long text..." → "New long..."` |
| Added field | `(added)` | `volume: (added) "10"` |
| Removed field | `(removed)` | `issue: "5" (removed)` |

## Error Handling

| Condition | Behavior |
|-----------|----------|
| Non-TTY environment | Error exit (code 1) |
| Reference not found | Included in results with `state: 'not_found'` |
| Some references could not be saved | The others are saved. Listed under `Failed:`, exit code 1 |
| ID collision | Auto-resolved with suffix (e.g., `Smith-2020a`); reported via `idChanged`/`newId` |
| No editor configured | Use platform fallback |
| Editor exit non-zero | Prompt: retry, restore, or abort |
| Parse error | Show error, prompt: re-edit, restore, or abort (all items fail) |
| Validation error | Show details in terminal, insert errors in file, prompt: re-edit, restore, or abort |
| Write conflict | Follow write-safety merge protocol |

## Dependencies

- **js-yaml**: YAML parsing and serialization
- **React Ink**: Interactive prompts for error recovery
- **child_process**: Editor invocation

## Related

- `spec/architecture/cli.md` - CLI commands
- `spec/core/data-model.md` - CSL-JSON structure
- `spec/features/write-safety.md` - Write conflict handling
- `spec/guidelines/validation.md` - Zod validation

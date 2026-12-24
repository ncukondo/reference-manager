# Attachments Management

## Purpose

Attach and manage files associated with references: full-text documents, supplementary materials, notes, drafts, and custom file types.

## Overview

- Each reference can have multiple attached files organized by role
- Files are stored in per-reference directories
- Supports reserved roles (fulltext, supplement, notes, draft) and custom roles
- `fulltext` command provides shorthand for paper-related operations
- `attach` command provides full control over all attachments

## Data Model

Attachment information is stored in the `custom.attachments` field:

```json
"custom": {
  "uuid": "123e4567-e89b-12d3-a456-426614174000",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "attachments": {
    "directory": "Smith-2024-PMID12345678-123e4567",
    "files": [
      { "filename": "fulltext.pdf", "role": "fulltext" },
      { "filename": "fulltext.md", "role": "fulltext" },
      { "filename": "supplement-table-s1.xlsx", "role": "supplement", "label": "Table S1" },
      { "filename": "notes.md", "role": "notes" },
      { "filename": "draft-v1.pdf", "role": "draft", "label": "v1" },
      { "filename": "slides-conference.pdf", "role": "slides", "label": "Conference 2024" }
    ]
  }
}
```

### Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `attachments.directory` | `string` | Yes | Directory name (relative to attachments base) |
| `attachments.files` | `array` | Yes | List of attached files |
| `files[].filename` | `string` | Yes | Filename (without path) |
| `files[].role` | `string` | Yes | Role identifier |
| `files[].label` | `string` | No | Human-readable label |

### Roles

#### Reserved Roles

| Role | Description | Constraints |
|------|-------------|-------------|
| `fulltext` | Paper body (PDF and/or Markdown) | One PDF and one Markdown file (`.pdf`, `.md`) |
| `supplement` | Official supplementary materials | Multiple allowed, any format |
| `notes` | User-created notes/summaries | Multiple allowed, any format |
| `draft` | Draft versions, revisions | Multiple allowed, any format |

**Extensions in any case:** an extension is compared in any case wherever this spec names one (`.PDF`
is a PDF, `.MD` a Markdown file), and so is the role at the start of a name of the convention
(`FULLTEXT.pdf`, `Notes-x.md`). A file that is renamed, by `attach add` or `attach sync`, gets its
extension in lower case (`README.MD` → `notes-README.md`).

**The fulltext limit:** `attach add`, `fulltext attach` and `attach sync` apply one rule (`checkFulltext`):
a fulltext is a PDF or Markdown file, and a list records one of each format. Only the fulltext of the
file's own format counts. `attach add --role fulltext` refuses another format, and says to use another
role (`--role supplement`); it records `.markdown` as `fulltext.md`, as `fulltext attach` does.
`attach sync` infers `fulltext.<ext>` of another format as `other` and refuses it as fulltext given by
`roleOverrides`.

**`--force` with a fulltext under another name:** a fulltext of the format may be recorded under a name
other than `fulltext.<ext>` (`Fulltext.pdf`, `fulltext.PDF`, `fulltext-v2.pdf`, kept by `attach sync`).
`fulltext attach --force` and `attach add --role fulltext --force` replace it under that name: the list
keeps the entry, and the file of that name gets the new content.

**More than one fulltext of a format:** the three commands never record a second fulltext file of a
format. Lists written by `attach sync` of earlier versions may record two fulltext PDFs, or a fulltext of
another format (`fulltext.txt`). Then the first one of a format in the list (the one recorded first) is
the fulltext, and the others do not count: the three commands alike record a fulltext Markdown beside two
PDFs, and a fulltext PDF beside `fulltext.txt` (a third PDF is refused as a second one).
`fulltext get` (with or without a format), `fulltext open`,
`fulltext detach --pdf`/`--markdown`, `attach open --role fulltext` and `attach get --role fulltext` use it.
`fulltext detach` without a format detaches all of them, and names each file
(`Detached pdf: fulltext.pdf`). Reach another one by its name
(`attach open <ref-id> <filename>`), or detach it and add it again with another role.

#### Custom Roles

Any string not matching reserved roles is allowed as a custom role:
- `slides`, `poster`, `code`, `data`, `review`, etc.
- No constraints on count or format
- Enables user-defined workflows

## Directory Structure

### Base Directory

```toml
[attachments]
# directory defaults to {data}/attachments (platform-specific data directory)
```

### Per-Reference Directories

```
attachments/
├── Smith-2024-PMID12345678-123e4567/
│   ├── fulltext.pdf
│   ├── fulltext.md
│   ├── supplement-table-s1.xlsx
│   ├── notes.md
│   └── slides-conference.pdf
└── Jones-2023-b5c6d7e8/
    ├── fulltext.pdf
    └── notes-chapter1.md
```

### Directory Name Format

```
{id}[-PMID{pmid}]-{uuid-prefix}/
```

- `id`: Citation key
- `pmid`: PMID if available
- `uuid-prefix`: First 8 characters of UUID (sufficient for uniqueness within library)

Examples:
- With PMID: `Smith-2024-PMID12345678-123e4567/`
- Without PMID: `Smith-2024-123e4567/`

### File Name Format

```
{role}[-{label-slug}].{ext}
```

- `role`: Role identifier
- `label-slug`: Slugified label (optional, filesystem-safe)
- `ext`: File extension

Examples:
- `fulltext.pdf`
- `fulltext.md`
- `supplement-table-s1.xlsx`
- `notes-reading-analysis.md`
- `draft-v1.pdf`

### Directory Lifecycle

| Event | Action |
|-------|--------|
| First file attached | Create directory |
| `attach open <id>` called | Create directory if not exists |
| Last file detached | Delete directory |
| ID or PMID changed | Rename directory, update metadata |

**Manual file addition workflow (non-TTY):**

1. `ref attach open Smith-2024` → Creates and opens directory (even if empty)
2. User drags files into directory via file manager
3. `ref attach sync Smith-2024 --yes` → Registers files in metadata

**Manual file addition workflow (TTY - interactive):**

1. `ref attach open Smith-2024` → Shows naming convention, creates and opens directory
2. User drags files into directory via file manager (any filename is acceptable)
3. User presses Enter in terminal
4. Files matching naming convention are auto-registered
5. Files with non-standard names trigger interactive role assignment and optional rename

## Commands

### `fulltext` Command (Paper Shorthand)

Shorthand for `attach` operations with `--role fulltext`.

#### `fulltext attach`

```bash
# From file path (format auto-detected)
ref fulltext attach <ref-id> <file-path>

# Explicit format
ref fulltext attach <ref-id> --pdf <file-path>
ref fulltext attach <ref-id> --markdown <file-path>

# From stdin
cat paper.pdf | ref fulltext attach <ref-id> --pdf
```

**Options:**
```
--pdf <path>       Attach as PDF
--markdown <path>  Attach as Markdown
--move             Move file instead of copy (default: copy)
--force            Overwrite existing attachment
```

**The type given must be the file's:** `--pdf` and `--markdown` name the recorded file
(`fulltext.pdf`, `fulltext.md`), so the file must hold that type. Refused, with nothing changed:

| Given | Message |
|-------|---------|
| `--markdown paper.pdf`, `--pdf paper.md` (the extension names the other type) | `paper.pdf is a PDF file, not Markdown. Attach it without --markdown` |
| `--pdf document.txt` that does not start with `%PDF-` | `document.txt is not a PDF file (it does not start with %PDF-)` |

A PDF with another extension or none (`--pdf download`) is recorded as `fulltext.pdf`, and text with
another extension as Markdown (`--markdown notes.txt` → `fulltext.md`). Content from stdin is not checked.

#### `fulltext get`

```bash
ref fulltext get <ref-id>                    # Both paths
ref fulltext get <ref-id> --pdf              # PDF path only
ref fulltext get <ref-id> --markdown         # Markdown path only
ref fulltext get <ref-id> --stdout            # Output markdown (auto-select)
ref fulltext get <ref-id> --pdf --stdout     # Output content
ref fulltext get <ref-id> --prefer markdown  # Preferred type path first
ref fulltext get id1 id2 id3                 # Multiple IDs
ref fulltext get id1 id2 -o json             # JSON output
```

**Options:**
```
--pdf              PDF path only
--markdown         Markdown path only
--stdout           Output content to stdout (single ID only); auto-selects markdown if no type specified
--prefer <type>    Preferred fulltext type (pdf or markdown); overrides config
-o, --output <format>  Output format: json|text (default: text)
```

When `--prefer` is specified and type is not explicitly selected (`--pdf`/`--markdown`), the preferred type path is listed first. Both paths are still returned.

**Multiple ID support:**

Accepts variadic arguments, multiple lines from stdin, or multi-select in interactive mode.

| Input | Single ID | Multiple IDs |
|-------|-----------|--------------|
| Argument | `ref fulltext get id1` | `ref fulltext get id1 id2 id3` |
| stdin | First line | All lines (whitespace/newline separated) |
| Interactive (TTY) | Single select | Multi select |

`--stdout` cannot be used with multiple identifiers.

**`--stdout` without `--pdf`/`--markdown`:** Automatically outputs markdown content if available. If only PDF exists, reports on stderr with guidance (`use --pdf flag to output`). If no fulltext exists, reports error.

**Text output (multiple IDs):**

stdout (success entries):
```
smith2020:
  pdf: /path/to/fulltext.pdf
  markdown: /path/to/fulltext.md
jones2021:
  pdf: /path/to/fulltext.pdf
```

stderr (failure entries):
```
Error: No fulltext attached to 'doe2022'
```

Single ID output is unchanged (backward compatible).

**JSON output (`-o json`):**

Single ID returns an object; multiple IDs return an array. See `spec/features/json-output.md` for schema.

#### `fulltext open`

```bash
ref fulltext open <ref-id>                   # Open preferred type (default: PDF)
ref fulltext open <ref-id> --pdf             # Open PDF
ref fulltext open <ref-id> --markdown        # Open Markdown
ref fulltext open <ref-id> --prefer markdown # Open Markdown if available
```

**Options:**
```
--pdf              Open PDF explicitly
--markdown         Open Markdown explicitly
--prefer <type>    Preferred fulltext type (pdf or markdown); overrides config
```

**File Priority (when format not specified):**

The priority is determined by the `--prefer` CLI option > `REFERENCE_MANAGER_FULLTEXT_PREFERRED_TYPE` env var > `fulltext.preferred_type` config > default (pdf).

| State | Behavior |
|-------|----------|
| PDF only | Open PDF |
| Markdown only | Open Markdown |
| Both exist | Open preferred type (default: PDF) |
| Neither exists | Error |

#### `fulltext detach`

```bash
ref fulltext detach <ref-id>                 # Detach both
ref fulltext detach <ref-id> --pdf           # Detach PDF only
ref fulltext detach <ref-id> --markdown      # Detach Markdown only
ref fulltext detach <ref-id> --remove-files  # Also delete files
```

### `attach` Command (General Purpose)

Full control over all attachments.

#### `attach open`

```bash
# Open attachments directory (interactive mode in TTY)
ref attach open <ref-id>

# Open specific file
ref attach open <ref-id> <filename>
ref attach open <ref-id> --role notes

# Output path instead of opening
ref attach open <ref-id> --print
ref attach open <ref-id> <filename> --print

# Skip interactive mode
ref attach open <ref-id> --no-sync
```

**Options:**
```
--print      Output path instead of opening
--role       Open file by role
--no-sync    Skip interactive sync prompt (TTY only)
```

**Behavior (directory mode, no filename specified):**

| Environment | Behavior |
|-------------|----------|
| TTY | Interactive mode: show convention, open directory, wait for Enter, auto-sync |
| Non-TTY | Open directory only |
| TTY + `--no-sync` | Open directory only (skip interactive sync) |

**TTY Interactive Mode:**

```
$ ref attach open Smith-2024

Opening attachments directory for Smith-2024...

File naming convention:
  fulltext.pdf / fulltext.md    - Paper body
  supplement-{label}.ext        - Supplementary materials
  notes-{label}.ext             - Your notes
  draft-{label}.ext             - Draft versions
  other names                   - You are asked for the role

Directory: ~/.local/share/reference-manager/attachments/Smith-2024-PMID12345678-123e4567/

Press Enter when done editing...
```

*User edits files in file manager, then presses Enter*

```
Scanning directory...

Found 2 new files:
  ✓ supplement-data.csv → role: supplement, label: "data"
  ✓ notes.md → role: notes

Updated metadata for Smith-2024.
```

*If non-standard filenames are detected, interactive role assignment is triggered:*

```
Scanning directory...

  ✓ supplement-data.csv → role: supplement, label: "data"

  mmc1.pdf → role: unknown (suggested: supplement)
  Assign role for mmc1.pdf:
    [1] fulltext
    [2] supplement (suggested)
    [3] notes
    [4] draft
    [5] other
  > 2
  Label (optional, Enter to skip):

  Rename mmc1.pdf → supplement.pdf? (y/N) y

Updated metadata for Smith-2024.
```

**File mode behavior:**
- With filename: Opens the specified file
- With filename or role: Opens the specified file

#### `attach add`

```bash
ref attach add <ref-id> <file-path> --role <role> [--label <label>]
```

**Options:**
```
--role <role>      Role for the file (required)
--label <label>    Human-readable label (optional)
--move             Move instead of copy
--force            Overwrite existing
```

A file of the same name in the folder is replaced only with `--force`: `File already exists: <name>` /
`Use --force to overwrite.` This applies also if the file is not recorded (it may have been put there by
hand), and the message then says so: ``<name> is in the folder but not recorded: `ref attach sync <id>`
records it; --force replaces it.`` (`fulltext attach` says the same.) If the old file cannot be replaced (for
example, a viewer on Windows has it open), the old file stays, the new one is kept beside it as
`<name>.new.<ext>`, and the command says where (exit code 1). The source of `--move` is deleted only when the
file is in place, and never if it is the attached file itself; if it cannot be deleted, the file is still
added and a warning names the source (`Warning: The source <path> was not deleted: <reason>`). See "Files and
the lock".

**Examples:**
```bash
ref attach add Smith-2024 supp.xlsx --role supplement --label "Table S1"
ref attach add Smith-2024 notes.md --role notes
ref attach add Smith-2024 slides.pdf --role slides --label "Conference 2024"
```

#### `attach list`

```bash
ref attach list <ref-id>                     # All attachments
ref attach list <ref-id> --role supplement   # Filter by role
```

**Output format:**
```
Attachments for Smith-2024 (Smith-2024-PMID12345678-123e4567/):

fulltext:
  fulltext.pdf
  fulltext.md

supplement:
  supplement-table-s1.xlsx - "Table S1"

notes:
  notes.md
```

#### `attach get`

```bash
ref attach get <ref-id> <filename>           # Get file path
ref attach get <ref-id> <filename> --stdout  # Output content
```

#### `attach detach`

```bash
ref attach detach <ref-id> <filename>        # Detach specific file
ref attach detach <ref-id> --role draft --all  # Detach all files of role
ref attach detach <ref-id> --role draft --all --remove-files  # Also delete
```

With `--remove-files`, the files are deleted with the checks of `remove` (see "Which files are deleted"),
against the library as it is then: a file that is recorded again meanwhile, or a folder that another
reference uses, is kept, and the output says why: `Detached: notes.md (not deleted: <reason>)`.

#### `attach sync`

Synchronize metadata with files on disk.

```bash
ref attach sync <ref-id>                     # Show diff (dry-run) with suggestions
ref attach sync <ref-id> --yes               # Apply changes with suggestions and rename
ref attach sync <ref-id> --yes --no-rename   # Apply without renaming files on disk
ref attach sync <ref-id> --fix               # Remove missing files from metadata
ref attach sync --all                        # Sync all references
```

**Behavior:**

1. Scan directory for files not in metadata, and for recorded files under a changed name (see below).
   Files that other commands are adding or deleting (`.refmgr-<uuid>.tmp`, `.refmgr-<uuid>.deleted`) are
   ignored; those older than a day are deleted. An entry that cannot be read is left out alone (see below)
2. Infer role/label from filename pattern
3. For ambiguous files (role = "other"), apply context-based role suggestion; a file named as the
   fulltext of a format that has one gets another role (see below)
4. In TTY mode, prompt for confirmation/override of suggested roles
5. Report (dry-run) or apply changes, and report what was recorded

**`--yes` behavior:**

When `--yes` is specified, all changes are applied without confirmation, including:
- Context-based role suggestions (e.g., `.pdf` → `fulltext`, `.md` → `notes`)
- File renames to match the naming convention
- Names in the list that changed only in letter case or Unicode form (below)
- Names that the list records more than once, with equal entries (below)

Use `--no-rename` to opt out of file renames while still applying role suggestions.

**Names that changed only in letter case or Unicode form (#188):**

A recorded name that is not in the folder and an unrecorded file whose name differs only in letter case or
Unicode form (NFC/NFD) are the same file, for example `fulltext.pdf` renamed to `Fulltext.pdf` in a file
manager. It is neither a new nor a missing file: role and label are kept, no role is suggested or asked for,
and the list takes the name that the folder gives. The file is not renamed, whatever the convention says
(so `--no-rename` makes no difference).

- The rule is the same on every file system. It applies only if exactly one recorded name and exactly one
  file fit each other. If both names are in the folder, or several files or entries fit, they are different
  files: new, missing or recorded, each for itself. Entries with exactly the same name count as several if they
  differ in anything, and as one if they are equal (see "Names recorded more than once")
- Letter case is compared with `toLowerCase()` after NFC normalization, not with full case folding, so a few
  names are not matched, such as Greek ones that end with a sigma (`notes-οδος.md`, `notes-ΟΔΟΣ.md`)
- Where they are different files, `--fix` removes the entries of the missing names. The list of missing or
  removed entries then says which file is there:
  `fulltext.pdf (the folder has Fulltext.pdf, which differs only in letter case or Unicode form)`
- `--yes` corrects the name. `--fix` alone does not: it only removes entries of missing files, so it keeps
  this one, lists the change and names `--yes`
- In TTY mode, sync shows the names and asks `Update these names in metadata?`, after the question about
  missing files and before those about new files. `attach open` asks the same. Each answer counts for
  itself: a name that changes while a question is open is not corrected without being asked about
- Output: `Changed 1 name (only in letter case or Unicode form):` in the preview, `Updated 1 name in
  metadata:` after the change, with a line `  fulltext.pdf → Fulltext.pdf` for each. `(Unicode form)` is
  added if the names differ only in that, because they look the same

See: `src/features/operations/attachments/changed-names.ts`

**Names recorded more than once (#200):**

Sync of earlier versions could add a second entry with the name of a missing file.

- If all entries of a name are equal in everything, `--yes` and `--fix` keep the first one. The preview has
  `Recorded more than once, with equal entries: 1 file`, the report `Kept one of the equal entries of 1 file in
  metadata:`, each with the names. In TTY mode, `attach sync` and `attach open` ask `Keep only one entry of
  each?`
- If any of them differs in role, label or anything else, none is removed, also not the equal ones among
  them: only the user can tell which one is right. Every run shows the entries and the commands that solve it:
  `ref attach detach <id> <name>` removes them and keeps the file, then one of `ref attach add <id> <path> --role
  <role> --label <label> --move`, one for each entry, records the file again
  - The commands work as they are shown (`--` before a name that starts with `-`) and replace no other file: if
    another file has the name that role and label give, the label gets a number. `--force` is there only if the
    file keeps its own name
  - The names that the same run gives to new files count as taken. In a terminal, also after `attach open`, the
    entries and commands are therefore shown after the changes, not before the questions
  - If a name cannot be quoted so that bash, zsh and PowerShell all read it alike (for example with both `'` and
    `$`), the commands have a placeholder such as `<filename>` in its place, which the user fills in
  - A second fulltext of a format is not offered, and other fields that the commands do not keep are named
  - While the file cannot be read, the commands would lose role and label, so sync says to make it readable first
- The entries of a missing file are all removed by `--fix`, whether they differ or not. The file is listed once
- If another command changed one of the equal entries before the lock, they are kept

See: `src/features/operations/attachments/repeated-entries.ts`

**Entries and folders that cannot be read (#200):**

- An entry of the folder that cannot be read (`stat` fails), such as a broken link, does not hinder the
  others. It is shown with the reason: `Cannot read 1 entry of the folder:`, `  notes.md (a broken link)`. It is
  no new file. If it is in the list, also under a name that differs only in letter case or Unicode form, it is
  neither missing nor corrected, and `--fix` keeps its entry, also if several entries fit
- An entry that was deleted after the folder was listed is not there
- If the folder itself cannot be read, sync fails with exit code 1 and changes nothing: `Cannot read the
  attachments directory <directory>: <reason>`. Only a folder that is not there "does not exist"

See: `src/features/operations/attachments/folder-content.ts`

**What changes between the two looks at the folder (#200):** `--yes` and the questions of a terminal (also of
`attach open`) look at the folder first, to choose roles and names, and again to make the changes. Only what
the first look showed is changed: a file is renamed only if it is recorded with its new name in the same run.
Anything else is left as it is, for example a file of a cloud drive that could be read only one of the two
times, or a file that was missing only once. The report names it with the reason (`Left out 1 file, which
changed while sync ran. Run the command again:`), and the exit code is 1; the other changes are made. What
another command has recorded, corrected or removed meanwhile is not counted: before it reports a file, sync
compares with the list as it is in the library file then. A new file that is gone counts as recorded if the
name that this run would have given it was recorded meanwhile and is in the folder.

If the sync itself fails, the exit code is 1 in a terminal, too, in `attach sync` and after `attach open`.

See: `src/features/operations/attachments/seen.ts`

**Filename inference:**

| Pattern | Inferred Role | Inferred Label |
|---------|---------------|----------------|
| `fulltext.{pdf,md}` | fulltext | - |
| `fulltext[-{label}].ext` of another format | other | name without extension |
| `supplement-{label}.ext` | supplement | {label} |
| `notes-{label}.ext` | notes | {label} |
| `draft-{label}.ext` | draft | {label} |
| `{custom}-{label}.ext` (not a reserved role) | other | `{custom}-{label}` |
| Other | other | name without extension |

The reserved role at the start of a name is matched in any case (`FULLTEXT.pdf` → fulltext). A file
inferred as `other` gets a suggested role (below); one kept as `other` is recorded with its label.

**Context-based role suggestion (for "other" files):**

When filename inference yields `role: "other"`, the system suggests a more likely role based on context:

| Condition | Suggested Role |
|-----------|---------------|
| `.pdf` file, no fulltext PDF exists | fulltext |
| `.pdf` file, a fulltext PDF already exists (recorded, or a new file of this sync) | supplement |
| `.md`/`.txt` file | notes |
| Data file (`.xlsx`, `.csv`, `.tsv`, `.zip`, `.tar.gz`) | supplement |
| Otherwise | other (no suggestion) |

Only a fulltext of the same format counts: a recorded `fulltext.md` leaves `fulltext` free for a PDF.
A Markdown or text file gets `notes` whatever is recorded: this tool writes a fulltext Markdown as
`fulltext.md` (`fulltext attach`, `fulltext fetch`, `fulltext convert`), which is named by the convention and keeps its
role, so a `.md` or `.txt` with another name is most likely the user's notes. A fulltext Markdown with
another name is recorded by choosing `fulltext` in TTY mode, by `roleOverrides`, or by
`fulltext attach`.
"Already exists" counts the files that the list records (without the missing ones that `--fix`
removes), the new files named by the convention, and the roles suggested for the new files before.
New files are taken in the order of their names, compared by UTF-16 code unit after NFC
normalization (macOS may give names in NFD), so the order is the same on every system. So of two new
PDFs with unknown names, only the first gets `fulltext`.

**One fulltext of each format:** a list records one fulltext file of each format (PDF, Markdown). A
new file named as the fulltext of a format that has one (`fulltext-v2.pdf` while `fulltext.pdf` is
recorded) is not recorded as fulltext: it gets `supplement`, with its label (`supplement-v2.pdf`). Of
two such new files of a format, the one named `fulltext.<ext>` stays the fulltext, whatever the order
of names (`fulltext-v2.pdf` sorts before `fulltext.pdf`); of two with labels, the first. In TTY mode,
the user is asked for its role, and `fulltext` is not among the choices for a format that has one,
for any new file. `attach sync` in TTY mode asks whether to remove the missing files before it asks
for roles: a missing fulltext whose entry is removed leaves `fulltext` free (and offered); one that
is kept does not.

Under the lock, sync checks this against the list as it is then, each time the change runs (it runs
again when another program changed the file under the lock): if a new file would be recorded as
the second fulltext of its format (given by `roleOverrides`, or named so by a caller that applies no
suggestions), nothing is changed:
`Cannot record <name> as fulltext: a fulltext PDF is already recorded (<name>). Nothing was changed`.
If that fulltext was recorded by another command after sync read the list, the roles were chosen
without it: `<name> was changed meanwhile by another command. Nothing was changed: run the command
again`.

In TTY mode, suggestions are used as default values in interactive prompts. In non-TTY mode, `--yes` applies suggestions automatically (see below).

**Interactive role assignment (TTY only):**

In TTY mode, when new files have ambiguous roles (inferred as "other"), the user is prompted to assign a role:

```
$ ref attach sync Smith-2024

Found 2 new files:
  supplement-data.csv → role: supplement, label: "data"

  mmc1.pdf → role: unknown (suggested: supplement)
  Assign role for mmc1.pdf:
    [1] fulltext
    [2] supplement (suggested)
    [3] notes
    [4] draft
    [5] other
  > 2
  Label (optional, Enter to skip): table-s1

  Rename mmc1.pdf → supplement-table-s1.pdf? (y/N) y

Add new files to metadata? (y/N) y
Changes applied.
```

Files matching the naming convention skip the prompt entirely.

Before `Add new files to metadata?`, the preview shows each file with the role and label that are
recorded (as the report after the changes does): a file whose role was chosen is recorded without the
label inferred from its old name (`paper.pdf → role: fulltext`, not `label: "paper"`); a file kept as
`other` keeps it. The same applies to the questions of `attach open`.

Ctrl+D or Ctrl+C at any of these questions (in `attach sync` and in `attach open`) cancels: nothing is
changed, and the command prints `Cancelled.` and exits with `2` (see `spec/architecture/cli.md`).
Answering no to `Add new files to metadata?` changes nothing too, but exits with `0`.

**Rename behavior:**

After role and label assignment, if the file's current name doesn't match the naming convention (`{role}[-{label}].{ext}`):

| Mode | Behavior |
|------|----------|
| TTY (interactive) | Prompt: `Rename mmc1.pdf → supplement-mmc1.pdf? (y/N)` |
| `--yes` | Rename automatically |
| `--yes --no-rename` | Keep original filename |

**A new name that is taken (#200):** the new name must be free in the folder (files, folders and entries
that cannot be read) and in the list, also in names that differ only in letter case or Unicode form. If it is
taken, a number is added before the extension: `supplement-mmc1-2.pdf`, `-3`, ... (before `.tar.gz` as a
whole). The same applies to two new files that would get one name. The label stays that of the suggestion.

- The name of a missing file is taken as long as the list has its entry. The new file need not be the same
  one, so it does not take over the entry, which stays missing. If the same run removes the entry (`--fix`),
  its name is free
- The preview and the questions show the name with its number. The preview without flags shows the names that
  `--yes` alone gives
- If the name was taken after that, by a file or by an entry of another command, nothing is changed, and the
  command says to run it again. The same holds for a caller of the operation whose `renames` has a taken name

See: `src/features/operations/attachments/taken-names.ts`

When rename is applied:
- The file is renamed on disk
- Metadata records the new filename

The new name is created first, as a link or a copy, and only if it is free; then the list is saved, and
then the old name is removed. If a name differs only in case, the file is renamed. If anything fails,
nothing is changed and the files keep the names that the library records.

When rename is declined or skipped, the file keeps its original name in both disk and metadata.

**Report after the changes:**

The report shows each new file as it was recorded: the name in the list, the old name if it was
renamed, and the role and label applied (not the ones inferred from the old name). A file that another
command recorded meanwhile is not counted. Missing files are listed as `Removed … from metadata` only
with `--fix`, and only those whose entries were removed; without `--fix` they are listed as missing,
with the hint to run with `--fix`. Likewise, new files are listed as added only with `--yes`; with
`--fix` alone they are listed as found, with the hint to run with `--yes`. When `--yes` or `--fix` had
nothing to change (`--yes` with only missing files), the report ends with `No changes made.` instead of
`Changes applied.`. Without `--yes` and `--fix`, nothing is changed: without a terminal, the preview
below shows what they would do (`To apply: … --yes` for new files, `To remove missing files: … --fix`).
After the questions of a terminal, the report names no flags, and answering no to every question
prints `No changes made.`

```
$ ref attach sync Smith-2024 --yes
Added 2 files:
  supplement-mmc1.pdf (renamed from mmc1.pdf) → role: supplement
  supplement-data.csv → role: supplement, label: "data"

Changes applied.
```

`attach sync` has no `-o json`. The sync operation (`syncAttachments`) returns the same as
`addedFiles` (`filename`, `role`, `label`, `renamedFrom`), the entries removed by `fix` as
`removedFiles`, and the list as it read it as `existingFiles`. The names that changed only in case or
Unicode form are `changedNames` (`filename`, the name in the folder; `recordedAs`, the name in the list), and
those that were corrected `correctedNames`. The option `correctNames` corrects them, or not, independently of
`yes`, which is its default. `similarFiles` has the same form, for files whose names differ only so from a
missing entry but that are not taken for the same file.

`unreadable` has the entries of the folder that cannot be read (`filename`, `reason`), `duplicateNames` the
names with several equal entries, `mergedNames` those that have one entry now, and `differingEntries` the names
whose entries differ (`filename`, `entries`). The option `mergeEntries` merges equal entries, or not; its default
is true with `yes` or `fix`. The option `seen` takes the result of a dry run: only the new files, missing files and
changed names in it are changed, and `leftOut` (`filename`, `reason`) has the others. `folderNames` has all names in the folder: together with the list, those that a new
name in `renames` must differ from.

**Role overrides (programmatic):**

The sync operation accepts optional `roleOverrides` for programmatic callers (scripts, HTTP API):
- Key: current filename
- Value: `{ role, label? }`
- Applied when `--yes` is active

**Non-TTY dry-run output:**

Dry-run shows the final result that `--yes` would produce, including suggested roles and renames:

```
$ ref attach sync Smith-2024

Sync preview for Smith-2024:
  New files:
    supplement-data.csv
      role: supplement, label: "data"
    mmc1.pdf
      role: supplement (suggested, inferred: other)
      rename: supplement-mmc1.pdf
    readme.md
      role: notes (suggested, inferred: other)
      rename: notes-readme.md

  Missing files (in metadata but not on disk):
    supplement-old.xlsx

To apply: ref attach sync Smith-2024 --yes
To apply without renaming: ref attach sync Smith-2024 --yes --no-rename
To remove missing files: ref attach sync Smith-2024 --fix
```

Non-TTY mode does not prompt interactively — suggestions are shown in dry-run and applied automatically with `--yes`.

## Platform Support

### File Opening

| OS | Command | Notes |
|----|---------|-------|
| macOS | `open` | Opens files and directories |
| Linux | `xdg-open` | Requires desktop environment |
| Windows | `cmd /c start ""` | Native support |
| WSL | `wslview` | Opens in Windows (requires wslu package) |

### WSL Detection

WSL is detected by:
- `WSL_DISTRO_NAME` environment variable exists, or
- `/proc/sys/fs/binfmt_misc/WSLInterop` exists

### WSL Notes

- `wslview` from `wslu` package is used
- If not installed, error message suggests: `sudo apt install wslu`
- Paths are automatically handled by wslview

### Turning Opening Off

With `REFERENCE_MANAGER_NO_OPEN=1`, nothing is opened with a system application: `attach open`,
`fulltext open`, `url --open` and the TUI actions resolve the path or URL, report it as usual
(`Opened pdf: <path>`, exit 0), and start no process. Other values, or none, open as usual.

The tests use it: `vitest.isolation.ts` sets it for every vitest project, so the CLI processes the
e2e tests start inherit it, and every `test-fixtures/*.sh` exports it (checked by
`src/test-isolation.test.ts`). A test must never start the developer's PDF viewer or browser.

## Configuration

```toml
[attachments]
# directory defaults to {data}/attachments
```

| Setting | Default | Description |
|---------|---------|-------------|
| `directory` | `{data}/attachments` | Base directory for attachments |

## Error Messages

| Situation | Message |
|-----------|---------|
| Reference not found | `Reference not found: Smith-2024` |
| No attachments | `No attachments for reference: Smith-2024` |
| No fulltext attached | `No fulltext attached to reference: Smith-2024` |
| File not found | `Attachment file not found: fulltext.pdf` |
| Fulltext of another format (`attach add`) | `A fulltext is a PDF or Markdown file (.pdf, .md). Attach other files with another role, such as --role supplement` |
| Second fulltext of a format (`attach add`) | `A fulltext PDF already exists. Use --force to overwrite.` |
| Opener not available (WSL) | `wslview not found. Install with: sudo apt install wslu` |
| Opener failed | `Failed to open: /path/to/file` |

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success |
| `1` | Error (reference not found, file not found, etc.) |
| `4` | I/O error (file operation failed) |

## Reference Removal Integration

When removing a reference via `remove` command:

| Condition | Behavior |
|-----------|----------|
| No attachments | Normal removal |
| Has attachments (TTY) | Warn, naming the files, and prompt. The files are kept and their location is reported |
| Has fulltext (non-TTY) | Refuse with exit code 1 |
| Has other attachments only (non-TTY) | Remove the reference. The files are kept and their location is reported |
| With `--force` | Remove the reference, delete the attachments of every role and list them |

If an id or uuid belongs to more than one reference, nothing is removed (exit code 1).
This comes before any question and before the hint to use `--force`. The message names the titles and
only what works in that case:

| The references share | Suggested |
|----------------------|-----------|
| The id | `ref remove` without an identifier, then select one from the list: exactly that one is removed. Or `--uuid`, if the library file has a uuid |
| The uuid | Remove one by its id |
| Both | Correct the library file in a text editor |

uuids are not listed: for a reference without a uuid in the file, every start makes up a new one.

Other interfaces:

| Interface | Attachments |
|-----------|-------------|
| `ref remove` | Kept and reported; deleted with `--force` |
| "Remove" in `ref search -t`, "Remove from library" in `ref check --fix` | Kept and reported |
| HTTP `DELETE` | Never deleted, only reported |

### Which files are deleted

Files are touched only after the removal has been saved to `library.json`. If saving fails, nothing
is deleted. The checks below use the library file as it is then, not as the command read it: another
command may have added a reference that uses the folder meanwhile. See "Files and the lock".

`library.json` may be edited by hand or by other tools, so the recorded paths are not trusted. A
file is deleted only if all of these hold; otherwise it is kept and reported with the reason:

- It is recorded in `attachments.files` under a plain file name (no path, not empty). **Files that
  are not recorded are never deleted**: the user may have put them there without `attach sync`.
- `attachments.directory` is a relative path strictly inside the attachments base directory, without
  `.`, `..` or empty segments. Nested folders are allowed.
- Neither that folder nor a folder between it and the base is a symbolic link. The base itself may
  be one.
- No remaining reference uses the same folder. The real paths of both are compared, and paths that
  differ only in case count as the same. If this cannot be determined, nothing is deleted.
- The folder does not hold the library file (nor its temporary files or copies next to it) or the
  library backups.

A recorded file that is itself a symbolic link is removed without touching its target, unless the
folder of a remaining reference is that link or is reached through it. The folder is deleted only if
it is empty afterwards.

The folder is checked again immediately before each file is deleted.

A file that cannot be deleted is reported with the error. A recorded file that is not found or cannot
be checked, e.g. because the drive of the attachments directory is not connected, is reported as not
confirmed, with the folder: it may still exist. In both cases the reference is removed and the exit
code stays `0`.

For a reference without attachment metadata, files in its default folder are reported too: they may
have been added by hand and never synced.

See: `src/features/attachments/cleanup.ts`

### Known limits

- Node.js cannot delete a file relative to an open folder. If another program replaces the folder by a
  symbolic link between the last check and the deletion of a file, a moment later, a file of the same
  name behind the link is deleted.
- Another reference is noticed by its folder. If its own folder contains a symbolic link to a single
  file of the removed reference, that link is left dangling.
- For a reference without attachment metadata, only the folder for its current id and PMID is
  checked. Files in a folder created under an older id are not reported.
- Parent folders of a nested folder stay, even if they are empty.
- The list of attachments is protected: `attach add`, `detach`, `sync` and `open` change entries of the list as it
  is when they write, so simultaneous commands keep each other's entries (ADR-018, section 3). A file that can no
  longer be recorded (the reference was removed, a fulltext of its format was added meanwhile) is not added.
- `attach detach --remove-files` (and `fulltext detach --remove-files`) deletes the files only after the list no
  longer names them. When the change of the list is refused (two references have the uuid), no file is deleted.

## Files and the lock

Attachment files are copied, renamed and deleted in an order that loses no file whatever fails, and that
never leaves a reference without its file; a crash can leave an extra file (ADR-018, section 4). Copying
and checking happen without the lock of the library. Under it there are only renames in the folder of the
reference (and, for `sync`, the removal of the old name), at most 5 s together.

| Operation | Order |
|-----------|-------|
| Add (`attach add`, `fulltext attach`, `fulltext fetch`) | Copy to a temporary name in the folder; under the lock: check the list, rename, save. If saving fails or the list refuses the file, the copy is removed |
| Replace (`--force`) | Copy to a temporary name; under the lock: save, then rename over the old file. If that fails, the old file stays and the new one is kept beside it |
| `--move` | The source is deleted last, after the save and the rename; never if it is the destination file itself |
| Rename (`attach sync`) | Link or copy to the new name, only if it is free; under the lock: check that each file is still the one sync saw (not recorded meanwhile, not replaced), create the new name, save, remove the old name. A name that differs only in case is renamed |
| Delete (`remove --force`, `detach --remove-files`) | Save, release the lock, check against the current file; take the lock again: if the library is unchanged since the checks, rename the files aside, release, delete. Otherwise check again, up to 3 times, then keep and report the files |

- Temporary and set-aside files are named `.refmgr-<uuid>.tmp` and `.refmgr-<uuid>.deleted`. `attach sync`
  ignores them and deletes those older than a day (left by a command that was killed).
- If the folder of a reference disappears during a copy, because a parallel `remove` deletes it, it is
  created again.
- `attach sync --yes` / `--fix` lists the folder without the lock. Under the lock it checks the files again:
  a new file to record must still be there, a missing file whose entry it removes must still be missing (a folder of that name is not the file),
  and a file it renames must be the same file and still unrecorded. The names are compared as the folder
  lists them, because a file system that ignores case also finds a file under other names. The same files
  must have changed only in case or Unicode form as before, and the new names must still be free in the folder and in
  the list, also in names that differ only so; a name that another command has corrected
  meanwhile is left as it is. Otherwise another command changed the
  folder meanwhile (`attach add --force`, `detach --remove-files`, ...): nothing is changed, and the command
  says `<name> was changed meanwhile by another command. Nothing was changed: run the command again` (exit
  code 1).
- The limit of 5 s applies only to the steps under the lock. A folder that does not answer within it (a
  cloud drive, a network share) releases the lock, so that other commands can write. A rename cannot be
  cancelled, so the command touches no more files, ends, and says that the result is unknown and where to
  look; files that were already set aside for deletion are named with their new names. The copy before the
  lock and the deletion after it have no limit: there a folder that does not answer can still hold up the
  command, but it blocks no other command.
- Files that were set aside but cannot be deleted, or whose folder was replaced, are renamed back. If that is
  not possible, the report names the file's new name.
- Ctrl+C or SIGTERM after the save of `remove` or `detach --remove-files` stops only the deletion: the files
  are kept, the report says that the check was interrupted, and the exit code is 130 or 143.
- Ctrl+C or a lock that is not released ends `attach add` before the file is in place: no copy is left, and
  the source of `--move` stays.

See: `src/features/attachments/file-steps.ts`, `src/features/operations/attachments/add.ts`,
`src/features/attachments/cleanup.ts`

## Limitations

### Out of Scope

- Full-text search within file content
- PDF metadata extraction
- OCR for scanned PDFs
- Thumbnail generation
- File format conversion

### Platform Notes

- **Windows**: Path length limited to 260 characters
  - Recommendation: Use short base directory path
- **WSL**: Requires `wslu` package for file opening

## Examples

```bash
# === Fulltext (paper) operations ===
ref fulltext attach Smith-2024 ~/Downloads/paper.pdf
ref fulltext attach Smith-2024 ~/Downloads/paper.md
ref fulltext open Smith-2024
ref fulltext get Smith-2024 --pdf

# === Supplement operations ===
ref attach add Smith-2024 table-s1.xlsx --role supplement --label "Table S1"
ref attach add Smith-2024 figure-s2.png --role supplement --label "Figure S2"

# === Notes operations ===
ref attach add Smith-2024 reading-notes.md --role notes --label "Reading Notes"
ref attach add Smith-2024 summary.md --role notes --label "Summary"

# === Custom role ===
ref attach add Smith-2024 slides.pdf --role slides --label "Conference 2024"
ref attach add Smith-2024 poster.pdf --role poster

# === Draft versions ===
ref attach add Smith-2024 draft-v1.pdf --role draft --label "Initial submission"
ref attach add Smith-2024 draft-v2.pdf --role draft --label "Revised"

# === Open attachments directory ===
ref attach open Smith-2024

# === List all attachments ===
ref attach list Smith-2024

# === Sync manually added files ===
ref attach sync Smith-2024 --yes

# === Detach specific file ===
ref attach detach Smith-2024 supplement-table-s1.xlsx

# === Detach all drafts ===
ref attach detach Smith-2024 --role draft --all --remove-files
```

# reference-manager

> Automate your literature workflow — from systematic reviews to manuscript writing

[![npm version](https://img.shields.io/npm/v/@ncukondo/reference-manager.svg)](https://www.npmjs.com/package/@ncukondo/reference-manager)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Status: Alpha](https://img.shields.io/badge/Status-Alpha-orange.svg)]()

A command-line reference management tool designed for automation. Works seamlessly with AI agents that can use a terminal (such as Claude Code), shell scripts and Pandoc.

## Why reference-manager?

Traditional reference managers (Zotero, Mendeley, EndNote) are designed for manual, GUI-based workflows. **reference-manager** takes a different approach:

- **Automation-first**: Every operation is available via CLI — no GUI required
- **AI-native**: Claude Code and other AI agents run the same commands as you, guided by the included Agent Skills
- **Single source of truth**: CSL-JSON format ensures compatibility and transparency
- **Pandoc-ready**: Generate citations in any style, ready for academic writing

## Use Cases

### Systematic Review / Scoping Review

Automate the tedious parts of literature reviews:

```bash
# Import references from multiple sources
ref add pmid:12345678 pmid:23456789
ref add "10.1234/example.doi"
ref add "ISBN:978-4-00-000000-0"
ref add exported-from-pubmed.nbib

# AI-assisted screening (with Claude Code)
# "Review the abstracts in my library and flag potentially relevant papers for my review on AI in medical education"

# Export for analysis (CSL-JSON array)
ref export --all > references.json
```

### Manuscript Writing

Streamline your writing workflow:

```bash
# Find and select references interactively
ref search -t "machine learning"
# → Select references with Space, then export as BibTeX or generate citations

# Generate citations
ref cite smith2024 jones2023 --style apa
# Output: (Smith, 2024; Jones, 2023)

# Attach and manage full-text PDFs
ref fulltext attach smith2024 ~/papers/smith2024.pdf

# Export for Pandoc (CSL-JSON array)
ref export --all > references.json
pandoc manuscript.md --citeproc --bibliography references.json -o manuscript.docx
```

### AI-Assisted Research

Let Claude help manage your references:

```
You: "Find all papers by Smith published after 2020"
Claude: [runs `ref search`] Found 3 references...

You: "Generate an APA citation for the machine learning paper"
Claude: [runs `ref cite`] Smith, J. (2024). Machine learning applications...

You: "Add this paper: 10.1234/example"
Claude: [runs `ref add`] Added reference: example2024
```

## Installation

### Single Binary (Recommended)

No runtime dependencies required. Download and install with one command:

```bash
curl -fsSL https://raw.githubusercontent.com/ncukondo/reference-manager/main/install.sh | bash
```

This installs a standalone `ref` binary to `~/.local/bin/`. Supports Linux (x64, arm64) and macOS (x64, arm64).

On Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/ncukondo/reference-manager/main/install.ps1 | iex
```

You can also download binaries directly from [GitHub Releases](https://github.com/ncukondo/reference-manager/releases/latest).

### Upgrading

```bash
ref upgrade          # Upgrade to the latest release via the detected install method
ref upgrade --check  # Report current vs. latest without applying the upgrade
```

`ref upgrade` detects whether you installed via `install.sh` (single binary),
`npm i -g`, `npm link`, or `npx`, then applies the right strategy:

- **Single binary**: downloads the platform asset from GitHub Releases,
  verifies it, and atomically replaces the running binary.
- **npm global**: prints the `npm i -g @ncukondo/reference-manager@latest`
  command (or runs it with `--yes`).
- **Dev / npx**: prints guidance and exits.

Pin a specific release with `--version v0.33.4`. Override the target
directory for the single-binary strategy with `--install-dir <path>`.

Running any command on a TTY also prints a one-line notice when a newer
release is available. Set `REFERENCE_MANAGER_NO_UPDATE_CHECK=1` or pass
`--no-update-check` to silence it.

### From npm

Requires Node.js 22.13 or later (except 23.0–23.3):

```bash
npm install -g @ncukondo/reference-manager
```

### From source

```bash
git clone https://github.com/ncukondo/reference-manager.git
cd reference-manager
npm install
npm run build
npm link
```

### AI Agent Setup

Let your AI coding agent handle the entire setup. Just give it this URL:

```
https://raw.githubusercontent.com/ncukondo/reference-manager/main/llms-install.md
```

The agent will install reference-manager, configure skills, and guide you through initial setup.

You can also install Agent Skills manually into your project:

```bash
ref install skills          # Install to current project
ref install skills --user   # Install to user-level (~/.agents/skills/)
ref install skills --force  # Overwrite existing files
```

Skills provide context-aware workflows for systematic reviews, manuscript writing, and fulltext management. Compatible with Claude Code, Codex CLI, Gemini CLI, Cursor, and other agents supporting the [Agent Skills](https://agentskills.io) standard.

## Quick Start

```bash
# Initialize (creates default config and empty library)
ref list

# Browse your library interactively (launches TUI search)
ref

# Add a reference by DOI
ref add "10.1038/nature12373"

# Add from PubMed
ref add pmid:25056061

# Add a book by ISBN
ref add "ISBN:978-4-00-000000-0"

# Search your library
ref search "author:smith machine learning"

# Generate a citation
ref cite smith2024 --style apa

# List all references
ref list
```

## AI Integration

AI agents that can use a terminal (Claude Code, Codex CLI, Gemini CLI, Cursor, ...) run `ref` directly. No server or registration is needed. Install the Agent Skills to teach them the commands and common workflows:

```bash
ref install skills
```

Most commands have JSON output for agents and scripts (`-o json`), and `ref <command> --help` describes every option. To use another library, set `library` in the [configuration](#configuration) or pass `--library <path>`.

### Moving from the MCP Server

The MCP server (`ref mcp`) and its Claude Desktop extension have been removed. `ref mcp` now only prints a notice and exits.

1. Note which library it used, if you gave `ref mcp` a `--library` or `--config` path or set **Config File Path** in the extension (the library is `library` in that config file).
2. Remove reference-manager from your MCP client:
   - **Claude Code**: `claude mcp remove reference-manager`
   - **Claude Desktop, extension**: uninstall it under **Settings** → **Extensions**. An installed extension does not update itself, so it keeps running the old version until you do
   - **Claude Desktop, manual configuration**: delete the `reference-manager` entry from `claude_desktop_config.json`
3. [Install `ref`](#installation) if you have not: `npx` and the extension did not.
4. If you noted a library in step 1, run `ref config set library <path>` (an absolute path, or one that starts with `~/`), or pass `--library <path>` each time. Otherwise `ref` uses the default library.
5. Let your agent use the CLI, as described above. An app without a terminal can no longer use reference-manager.

Do not pin an old version to keep `ref mcp`. It saves its own copy of the whole library, so it can overwrite changes made by other `ref` commands.

Old `mcp.*` settings and `REFERENCE_MANAGER_MCP_DEFAULT_LIMIT` are ignored. `ref config unset mcp` deletes them from the config file.

### Moving from the HTTP Server

The background server (`ref server`, `server.auto_start`) has been removed, too. Commands now work on the library file directly.

1. Run `ref server stop` **before** you upgrade. If you have already upgraded, run `ref server`: it names the process of an old server that may still be running, so that you can end it.
2. Remove `ref server` from your scripts. It now only prints a notice and exits with 1.

Old `server.*` and `watch.*` settings are ignored, whatever their value. `ref config unset server` and `ref config unset watch` delete them from the config file.

## Shell Completion

Enable intelligent tab completion for Bash, Zsh, or Fish:

```bash
# Install completion (asks which shell you use; run it in a terminal)
ref completion

# Or explicitly
ref completion install

# Remove completion (for every shell that has it)
ref completion uninstall
```

The completion script is that of the shell you choose, even if `$SHELL` names another one.

After installation, restart your shell or source the config file. Then:

```bash
ref <TAB>                    # Shows: list search add remove attach ...
ref list --<TAB>             # Shows: --json --sort --limit ...
ref list --sort <TAB>        # Shows: created updated published ...
ref cite <TAB>               # Shows: smith2023 jones2024 ...
ref cite smith<TAB>          # Shows: smith2023 smith2024-review
ref attach <TAB>             # Shows: open add list get detach sync
ref attach add <ID> --role <TAB>  # Shows: fulltext supplement notes draft
```

Completion includes:
- Subcommands and options
- Option values (sort fields, citation styles, attachment roles, etc.)
- Dynamic reference IDs from your library

## CLI Reference

### Interactive ID Selection

When you invoke certain commands without specifying IDs in a TTY environment, an interactive search prompt appears:

```bash
# These commands support interactive selection when ID is omitted
ref cite                  # Select references → generate citation
ref edit                  # Select references → open in editor
ref remove                # Select reference → confirm deletion
ref update                # Select reference → update flow
ref fulltext attach       # Select reference → attach file
ref fulltext open         # Select reference → open file
```

This makes it easy to quickly find and act on references without remembering citation keys.

### Basic Commands

```bash
# List all references
ref list
ref list -o json                     # { items, total, ... }; for CSL-JSON, use `ref export`
ref list -o bibtex

# List with sorting and pagination
ref list --sort published --order desc          # Latest first
ref list --sort author --limit 10               # First 10 by author
ref list --sort created -n 20 --offset 20       # Page 2 (items 21-40)
ref list --include-superseded                   # Also show deprecated records

# Search references
ref search "machine learning"
ref search "author:smith"
ref search "author:jones year:2024"
ref search "title:\"deep learning\""

# Interactive search (with real-time filtering)
ref search -t                         # Start interactive mode
ref search -t "machine learning"      # Pre-fill query

# Export raw CSL-JSON (for pandoc, jq, etc.)
ref export smith2024                          # Single reference (as object)
ref export smith2024 jones2023                # Multiple references (as array)
ref export --all                              # All references
ref export --search "author:smith"            # Search results
ref export smith2024 -o yaml                  # YAML format
ref export --all -o bibtex                    # BibTeX format

# Add references
ref add paper.json                    # From CSL-JSON file
ref add references.bib                # From BibTeX
ref add export.ris                    # From RIS
ref add pubmed.nbib                   # From PubMed (MEDLINE .nbib)
ref add "10.1038/nature12373"         # From DOI
ref add pmid:25056061                 # From PubMed ID
ref add "ISBN:978-4-00-000000-0"      # From ISBN
cat references.json | ref add         # From stdin (file content)
echo "10.1038/nature12373" | ref add  # From stdin (DOI auto-detect)
echo "12345678" | ref add -i pmid     # From stdin (PMID)
echo "ISBN:978-4-00-000000-0" | ref add -i isbn  # From stdin (ISBN)

# Remove a reference
ref remove smith2024
ref remove smith2024 --force          # Skip confirmation and delete attached files

# Update a reference
ref update smith2024 updates.json              # From JSON file
ref update smith2024 --set "title=New Title"   # Inline update

# Update with --set option (repeatable)
ref update smith2024 --set "title=New Title" --set "DOI=10.1234/example"

# Array operations (tags, keywords)
ref update smith2024 --set "custom.tags+=urgent"       # Add to array ("a,b" adds two tags)
ref update smith2024 --set "custom.tags-=done"         # Remove from array
ref update smith2024 --set "custom.tags=a,b,c"         # Replace array
ref update smith2024 --set "keyword=AI; Diabetes Mellitus, Type 2"  # Keywords are separated by ";"
ref update smith2024 --set "keyword+=deep learning"   # Add one or more keywords ("a; b")
ref update smith2024 --set "custom.tags-=draft" --set "custom.tags+=final"  # Applied in this order

# Set authors
ref update smith2024 --set "author=Smith, John"                    # Single author
ref update smith2024 --set "author=Smith, John; Doe, Jane"         # Multiple authors

# Set dates
ref update smith2024 --set "issued.raw=2024-03-15"

# Change citation key
ref update smith2024 --set "id=smith2024-revised"

# Clear a field (an empty value removes any field, lists included)
ref update smith2024 --set "abstract="
ref update smith2024 --set "custom.tags="
echo '{"abstract": null}' | ref update smith2024   # Same, from JSON

# Generate citations
ref cite smith2024
ref cite smith2024 jones2023 --style apa
ref cite smith2024 --style chicago-author-date -o html

# Interactive selection (no ID argument)
ref cite
# → Select references interactively → choose style → output citation

# Additional options
ref cite smith2024 --in-text                 # In-text citation: (Smith, 2024)
ref cite smith2024 --csl-file ./custom.csl   # Use custom CSL file
ref cite smith2024 --locale ja-JP            # Japanese locale
```

`add`, `update` and `edit` refuse a `type` that is not a CSL type (such as `article-journal`, `book`,
`chapter`), an empty `id` and dates that do not exist (`2021-13-45`), and change nothing. Values already in
the library are not checked again, so a library written by another tool stays readable.

Files may use LF, CRLF or CR line endings. An input from which no reference can be read (an empty file,
or only entries without fields) is reported as failed, and `ref add` exits with 1 when nothing was added
and an input failed. A CSL-JSON file with `[]` adds nothing without failing.

### Fulltext Management

```bash
# Attach files
ref fulltext attach smith2024 ~/papers/smith2024.pdf
ref fulltext attach smith2024 ~/notes/smith2024.md
ref fulltext attach smith2024 paper.pdf --move    # Move instead of copy
ref fulltext attach smith2024 paper.pdf --force   # Overwrite existing

# Get attached files
ref fulltext get smith2024 --pdf                  # Get PDF path
ref fulltext get smith2024 --markdown             # Get Markdown path
ref fulltext get smith2024 --pdf --stdout         # Output content to stdout
ref fulltext get smith2024 jones2023              # Multiple IDs at once
ref fulltext get smith2024 jones2023 -o json      # JSON output (array)
ref fulltext get smith2024 -o json                # JSON output (object)

# Open files with default application
ref fulltext open smith2024                       # Open PDF (or Markdown if no PDF)
ref fulltext open smith2024 --pdf                 # Open PDF explicitly
ref fulltext open smith2024 --markdown            # Open Markdown explicitly

# Open from search results (pipeline)
ref search "cancer" --ids-only | ref fulltext open                 # The first result
ref search "review" --ids-only | xargs -I{} ref fulltext open {}

# Detach files
ref fulltext detach smith2024 --pdf
ref fulltext detach smith2024 --pdf --remove-files  # Also delete the file
```

### Attachment Management

A more flexible attachment system supporting multiple files per reference with role-based categorization:

```bash
# Open reference's attachment folder (for drag-and-drop file management)
ref attach open smith2024                # Opens folder in file manager
ref attach open smith2024 --print        # Print path only (for scripting)

# Add attachments programmatically
ref attach add smith2024 supplement.xlsx --role supplement
ref attach add smith2024 notes.md --role notes
ref attach add smith2024 draft-v1.docx --role draft --label v1
ref attach add smith2024 file.pdf --role supplement --move   # Move instead of copy
ref attach add smith2024 file.pdf --role supplement --force  # Overwrite existing (also a file of that name put there by hand)

# List attachments
ref attach list smith2024                # List all attachments
ref attach list smith2024 --role supplement  # Filter by role

# Get attachment path
ref attach get smith2024 supplement-data.xlsx

# Sync metadata with filesystem (after manual file operations)
ref attach sync smith2024                # Show pending changes (dry-run)
ref attach sync smith2024 --yes          # Apply changes
ref attach sync smith2024 --fix          # Remove the entries of missing files
ref attach sync smith2024 --yes --fix    # Both

# Detach files
ref attach detach smith2024 supplement-data.xlsx
ref attach detach smith2024 supplement-data.xlsx --remove-files  # Also delete file
```

**Available Roles:**
- `fulltext` — Primary document: a PDF or Markdown file, one of each at most
- `supplement` — Supplementary materials, datasets
- `notes` — Research notes
- `draft` — Draft versions

**Manual Workflow:**
1. `ref attach open smith2024` — Opens folder in your file manager
2. Drag and drop files into the folder
3. `ref attach sync smith2024 --yes` — Updates metadata to include new files

`attach sync` suggests roles for files with other names (`mmc1.pdf`) and renames them to match
(`supplement-mmc1.pdf`). A PDF becomes `fulltext` only if no fulltext PDF is recorded; otherwise it becomes
`supplement`, also when it is named `fulltext-….pdf` (of `fulltext.pdf` and `fulltext-v2.pdf`, `fulltext.pdf`
is the fulltext). A Markdown or text file with another name (`readme.md`, `memo.txt`) becomes `notes`
(`notes-readme.md`): `fulltext.md` keeps its role. With `--yes`, it reports each file as recorded:
`supplement-mmc1.pdf (renamed from mmc1.pdf) → role: supplement`. Run it without `--yes` to see the
suggestions first, or with `--no-rename` to keep the names. If a new name is taken, by a file in the folder or by an
entry whose file is missing, a number is added: `supplement-mmc1-2.pdf`.

If only the case of a recorded file's name changed (`fulltext.pdf` renamed to `Fulltext.pdf` in a file manager),
it stays the same attachment: `--yes` records the new name and keeps the role and label
(`Updated 1 name in metadata`). In a terminal, sync asks first.

Files that are recorded but no longer in the folder are listed as missing (`Missing 1 file (in metadata but not
on disk)`), and their entries are kept. With `--fix`, sync removes those entries and lists them as removed
(`Removed 1 missing file from metadata`). In a terminal, `ref attach sync smith2024` asks first whether to remove
the entries of missing files, then for the roles of new files. Ctrl+C or Ctrl+D at a question cancels: nothing is
changed, and the command prints `Cancelled.` and exits with code 2.

A file that is there but cannot be read, such as a broken link, is not missing: sync names it with the reason and
keeps its entry, also with `--fix`.

If the list has several entries for one file, `--yes` and `--fix` keep one if they are equal in everything. If they
differ, for example in the label, sync changes none. It shows them with the commands to keep one: `ref attach detach`
removes them from the list (the file stays in the folder), and `ref attach add` records the file again.

If a file changes while sync runs, or can be read only part of the time, as on a cloud drive, sync leaves it as it is, says
so and exits with code 1. Run it again.

Files are organized by reference in directories named `Author-Year-ID-UUID` under the attachments directory.

### Reference Checking

Check your references for retractions, withdrawals, expressions of concern, preprint-to-published version changes, and metadata drift:

```bash
# Check specific references
ref check smith2024
ref check smith2024 jones2023

# Check all references in library
ref check --all

# Skip references checked within the last 30 days
ref check --all --days 30

# Skip metadata comparison (only check retractions/concerns/versions)
ref check --all --no-metadata

# JSON output
ref check --all -o json
ref check --all -o json --full    # Include full details

# Report only (do not save results to library)
ref check --all --no-save

# Interactive repair for findings (TTY only)
ref check --all --fix
```

Sources queried:
- **Crossref** (when DOI is present): Retractions (also partial), withdrawals, removals, expressions of concern, corrections, the published version of a preprint, new versions and editions, metadata comparison
- **PubMed** (when PMID is present): Retraction status (not expressions of concern: these are found by DOI only)
- **JaLC** and **doi.org** (when the DOI is registered with JaLC, DataCite or another agency than Crossref): metadata comparison only

**Corrections**, errata and the like are shown as notices (`ℹ Correction published on ...`) under the
reference and counted as `with notices`. They do not make it a warning: an article with a correction is still `[OK]`.

**Metadata comparison** detects drift between local and remote records:
- **Mismatch**: Title or author significantly differs from remote (likely wrong registration). Example: `[MISMATCH] smith-2024 — title: "Wrong Title" → "Correct Title"`
- **Outdated**: Publication fields (page, volume, issue, type) updated remotely since import. Example: `[OUTDATED] jones-2023 — page: (none) → "123-145"`

Differences only in notation are not reported, such as an abbreviated journal title (`Med. Teach.`), initials with or
without dots, upper and lower case, `<i>` tags, or a date without the day. The line after the summary has their number
(`Not reported: 12 differences only in notation, in 5 references`).

A record of JaLC can have the title, authors and journal in Japanese, English or both. They are compared only in the
language that your reference has, and `--fix` never replaces an English title by the Japanese one or the reverse. What
the record lacks in that language is named: `Not compared: title, author (the record has them only in Japanese)`. Dates
of datasets and software are not compared, as a DOI can stand for all versions.

Use `--fix` to interactively update changed fields from the remote source. This takes the notation of the remote record,
too: the question shows every field that would change.

For a preprint whose published version has appeared, `--fix` offers to **add the published version
as a new record and mark the preprint as superseded by it**. That option is listed first: updating
the preprint's metadata in place silently changes what its citation key resolves to, so a
manuscript citing the preprint would render the published article under a key that no longer
describes it. If the published DOI is already in your library, the existing record is reused.

**`[UNVERIFIED]`** means that a reference was not, or not fully, checked, so it may be
retracted without `ref check` noticing; the line below it says why:
- The DOI is registered with an agency other than Crossref, such as JaLC (J-STAGE) or DataCite: `ref check`
  compares its metadata, but only Crossref publishes updates such as retractions. Such a reference is never `[OK]`;
  check for a retraction on the publisher's page.
  If the agency has no record to give, the line says that the metadata was not compared either
- The DOI is not registered, PubMed does not have the PMID, or the PMID is malformed: the identifier may be mistyped.
  After you correct it, the next run asks again
- A service failed or did not answer: run `ref check` again later. The next run asks again,
  whatever `--days` says

A finding of one source, such as a retraction in PubMed, is shown and saved even if the other could not be
asked. A finding of an earlier check stays until its source answers again: it is shown with `Kept from the check
of <date>`.

Results are saved to `custom.check` by default for skip-if-recent logic.

Checking thousands of references takes a while; a line in the terminal shows how far it is. If Crossref,
PubMed or JaLC refuses requests for a moment, `ref check` waits and asks again. You can stop with Ctrl+C: the results so far
are saved and shown, and the next `ref check --all` goes on with the others. A second Ctrl+C ends it at once,
and the results may be lost.

`ref check` also lists the ids and uuids that several references of the library have, with how to correct
each (see [References With the Same ID](#references-with-the-same-id)).

### Superseded References

When two records point at the same work — an import duplicate, a preprint kept alongside its
published version, a conference paper and its journal article — mark the redundant one instead of
deleting it. Deleting would break any manuscript that already cites the old key.

```bash
# Cite Carless2023-yt instead of Carless2020-yj
ref deprecate Carless2020-yj --to Carless2023-yt --reason duplicate

# Reasons: duplicate | published_version | other (default: other)
ref deprecate preprint-2024 --to published-2025 --reason published_version

# Clear the mark
ref deprecate Carless2020-yj --unset

# JSON output
ref deprecate Carless2020-yj --to Carless2023-yt -o json
```

#### Finding duplicates retroactively

`add` skips duplicates as they arrive, but says nothing about what a library already holds. `ref
duplicates` applies the same matching rules to the whole library at once:

```bash
ref duplicates                          # doi, pmid, isbn, arxiv, eric, scopus
ref duplicates --by doi,pmid            # narrow the keys
ref duplicates --by title               # title + authors + year (noisier; opt-in)
ref duplicates -o json                  # machine-readable
ref duplicates --fix                    # choose a keeper per group (requires a TTY)
```

```
1. doi=10.1080/13562517.2020.1782372
   Carless2020-yj (2020)  Online first version
   Carless2023-yt (2023)  Version of record

1 duplicate group, 1 redundant record, among 6109 references.
Run with --fix in a terminal to choose which one to keep.
```

`--fix` walks each group and asks which record to keep, pre-selecting the more complete one — the
version of record is typically the one that gained volume, issue and page numbers. The rest are
marked as superseded by the keeper. Groups already linked this way stop being reported, so the
scan converges instead of repeating itself; `--include-resolved` shows them again.

#### How the mark is stored

The mark is stored under `custom.superseded_by` as the successor's UUID, so it survives citation
key renames. `ref deprecate` is the only writer — `update --set` and `edit` cannot touch these
fields, which is what keeps the successor-exists and cycle checks meaningful.

Read commands report a superseded record on **stderr**, never stdout, so pipelines are unaffected:

```
$ ref export --all -o json > refs.json
[SUPERSEDED] Carless2020-yj -> Carless2023-yt (duplicate)
1 superseded reference included. Update your manuscript keys.
```

| Command | Behavior |
|---------|----------|
| `show` | Warns; pretty output also shows a `SUPERSEDED by` line |
| `cite` | Warns per cited record |
| `search` | Warns; results are not filtered |
| `list` | Hides superseded records; `--include-superseded` shows them |
| `export` | Keeps the record in the output and warns |

`export` deliberately keeps superseded records: dropping one would leave an unresolvable citation
key in any manuscript still citing it, turning a warning into a failed bibliography build.

### Edit Command

Edit references interactively using your preferred text editor:

```bash
# Edit single reference
ref edit smith2024

# Edit multiple references
ref edit smith2024 jones2023

# Edit by UUID
ref edit --uuid 550e8400-e29b-41d4-a716-446655440000

# Edit in JSON format (default is YAML)
ref edit smith2024 --format json

# Interactive selection (no ID argument)
ref edit
```

**Editor selection** (same as Git):
1. `$VISUAL` environment variable
2. `$EDITOR` environment variable
3. Platform fallback: `vi` (Linux/macOS) or `notepad` (Windows)

**Features:**
- Opens references in YAML or JSON format
- Protected fields (uuid, timestamps, fulltext) shown as comments
- Validation with re-edit option on errors, including a `type` that is not a CSL type, an empty `id` and dates that do not exist
- Only the fields you changed are saved. A field that another command has changed while the editor was open is not overwritten: the command names it, and keeps your text (see [Simultaneous Commands](#simultaneous-commands))
- To remove a field, delete its line or leave its value empty (`volume:`, or `null` in JSON). `id` and `type` cannot be removed
- Date fields simplified to ISO format (`"2024-03-15"`). A date that holds more (a season, a range) is shown as it is stored, so each part can be changed or deleted

### Output Formats

For `list` and `search`:

| Format | Flag | Description |
|--------|------|-------------|
| Pretty | (default) | Human-readable format |
| JSON | `-o json` / `--json` | `{ items, total, limit, offset, nextOffset }`; the items are CSL-JSON |
| BibTeX | `-o bibtex` / `--bibtex` | BibTeX format |
| IDs only | `-o ids` / `--ids-only` | One ID per line |
| Citation keys | `--pandoc-key` / `--latex-key` | `@smith2024` / `\cite{smith2024}` |

`ref export` prints CSL-JSON as it is (an array for `--all`, `--search` or several IDs): use it for
Pandoc and other tools that read CSL-JSON.

### JSON Output for Scripting

The `add`, `remove`, and `update` commands support structured JSON output for scripting and automation:

```bash
# Add with JSON output (outputs to stdout)
ref add pmid:12345678 -o json
ref add paper.bib -o json --full    # Include full CSL-JSON data

# Remove with JSON output
ref remove smith2024 -o json
ref remove smith2024 -o json --full  # Include removed item data

# Update with JSON output
ref update smith2024 --set "title=New Title" -o json
ref update smith2024 --set "title=New" -o json --full  # Include before/after

# Pipeline examples
ref add pmid:12345678 -o json | jq '.added[].id' | xargs ref cite
ref add paper.bib -o json | jq -e '.summary.failed == 0'  # Check for failures
```

**Output structure:**

- `add`: Returns `{ summary, added[], skipped[], failed[] }` with counts and details
- `remove`: Returns `{ success, id, uuid?, title?, attachments?, item?, error? }`; `attachments` lists deleted, remaining and unconfirmed files
- `update`: Returns `{ success, id, uuid?, title?, idChanged?, previousId?, before?, after?, error? }`

**Options:**

| Option | Description |
|--------|-------------|
| `-o json` / `--output json` | Output JSON to stdout (default: text to stderr) |
| `--full` | Include full CSL-JSON data in output |

See `spec/features/json-output.md` for complete schema documentation.

### Search Query Syntax

- **Simple search**: `machine learning` (matches any field)
- **Field-specific**: `author:smith`, `title:neural`, `year:2024`
- **Phrase search**: `"machine learning"` (exact phrase)
- **Combined**: `author:smith "deep learning" 2024`

Supported field prefixes: `id:`, `author:`, `title:`, `year:`, `doi:`, `pmid:`, `pmcid:`, `isbn:`, `url:`, `keyword:`, `tag:`

### Interactive Search

Start an interactive search session with real-time filtering:

```bash
ref                              # Shortcut: launches TUI search directly
ref search -t                    # Start with empty query
ref search -t "machine learning" # Pre-fill the search query
```

**Features:**
- Real-time filtering as you type (200ms debounce)
- Multi-select with Space key
- Action menu for selected references:
  - Show details (single selection)
  - Citation keys (Pandoc or LaTeX)
  - Cite (default style or choose style)
  - Export (IDs, CSL-JSON, BibTeX, YAML)

**Navigation:**
| Key | Action |
|-----|--------|
| `↑` / `↓` | Move cursor |
| `Space` | Toggle selection |
| `Enter` | Open action menu |
| `Esc` / `Ctrl+C` | Cancel |

> **Note**: Interactive mode requires a TTY (terminal). It won't work in pipes or scripts.

### Sorting and Pagination

```bash
# Sort options
ref list --sort published              # Sort by publication date
ref list --sort created                # Sort by added date
ref list --sort updated                # Sort by modification date
ref list --sort author                 # Sort by first author name
ref list --sort title                  # Sort alphabetically by title
ref search "AI" --sort relevance       # Sort by search relevance (search only)

# Sort order
ref list --sort published --order asc  # Oldest first
ref list --sort published --order desc # Newest first (default)

# Pagination
ref list --limit 20                    # Show first 20 results
ref list -n 20 --offset 40             # Show items 41-60
```

When only part of the results is shown, the output starts with a line such as
`# Showing 41-60 of 150 references`. With `--ids-only`, `--uuid-only`, the key formats and BibTeX, that
line goes to stderr, so that a pipe gets only data:

```bash
ref search "author:smith" --limit 5 --ids-only | xargs ref cite
```

Sort field aliases: `pub`→`published`, `mod`→`updated`, `add`→`created`, `rel`→`relevance`

## Configuration

Configuration files follow platform conventions:

| Platform | Location |
|----------|----------|
| Linux | `~/.config/reference-manager/config.toml` |
| macOS | `~/Library/Preferences/reference-manager/config.toml` |
| Windows | `%APPDATA%\reference-manager\Config\config.toml` |

Default paths for data (library, fulltext, CSL styles):

| Platform | Location |
|----------|----------|
| Linux | `~/.local/share/reference-manager/` |
| macOS | `~/Library/Application Support/reference-manager/` |
| Windows | `%LOCALAPPDATA%\reference-manager\Data\` |

You can also use project-local configuration by creating `.reference-manager.config.toml` in any directory.

```toml
# Override library path (defaults to {data}/library.json)
library = "~/references.json"

# Logging level: silent, info, debug
log_level = "info"

# Your contact address for external services (see "Contact Address" below)
email = "user@example.com"

[backup]
max_generations = 50
max_age_days = 365
# Defaults to {cache}/backups
# directory = "~/reference-backups"

[attachments]
# Override attachments directory (defaults to {data}/attachments)
directory = "~/references/attachments"
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `REFERENCE_MANAGER_LIBRARY` | Override library file path |
| `REFERENCE_MANAGER_ATTACHMENTS_DIR` | Override attachments directory |
| `REFERENCE_MANAGER_LOCK_DIR` | Override the directory of the lock files, `~/.reference-manager/locks`. Must be an absolute path. See the warning in [Simultaneous Commands](#simultaneous-commands) |
| `REFERENCE_MANAGER_EMAIL` | Your contact address (overrides `email`). See [Contact Address](#contact-address) |
| `PUBMED_EMAIL` | Email for PubMed API (overrides `pubmed.email` and the contact address) |
| `PUBMED_API_KEY` | API key for PubMed (higher rate limits) |
| `UNPAYWALL_EMAIL` | Email for Unpaywall API (overrides the contact address) |
| `NCBI_EMAIL` | Email for NCBI API (overrides the contact address) |

### Contact Address

Some services ask clients to give a contact address. Set yours with `email` in the config, or with
`REFERENCE_MANAGER_EMAIL`:

```bash
ref config set email user@example.com
```

| Service | Used for | With your address |
|---------|----------|-------------------|
| Crossref | `ref add <DOI>`, `ref check` | 10 requests/second instead of 5 (the "polite pool"); Crossref can contact you before blocking |
| Google Books, Open Library | `ref add <ISBN>` | Open Library allows 3 requests/second instead of 1 (both receive the address) |
| PubMed, Unpaywall, NCBI | `ref add <PMID>`, `ref check`, `ref fulltext` | Used when `pubmed.email`, `fulltext.sources.unpaywall_email` or `fulltext.sources.ncbi_email` is not set |

`ref add <DOI>` also adds DOIs registered with JaLC (J-STAGE and other Japanese journals), keeping their
Japanese titles and names. When doi.org cannot give a DOI's record, `ref add` asks doi.org which agency
registered the DOI, then that agency: the Crossref REST API, or the JaLC REST API. The agency lookup and
JaLC receive no address.

Without an address, reference-manager sends none; Unpaywall is then skipped, as it requires one. A blank
address counts as none, and `REFERENCE_MANAGER_EMAIL=` (set but empty) sends none whatever the config
says. When Crossref or Open Library answers `ref add` that you sent too many requests, `ref add` says how
to set `email`.

> **Upgrading:** reference-manager no longer reads the general `EMAIL` environment variable, which other
> programs (git, mail tools) also read. If you relied on it, set `REFERENCE_MANAGER_EMAIL` or
> `ref config set email <address>` instead.

### Config Command

Manage configuration via CLI without manually editing TOML files:

```bash
# View all configuration
ref config show
ref config show -o json           # JSON format
ref config show --sources         # Show where each value comes from

# Get/set individual values
ref config get citation.default_style
ref config set citation.default_style chicago-author-date
ref config set --local citation.default_style ieee  # Project-local config
ref --config ./my-config.toml config set citation.default_style ieee  # This file only

# Reset to default
ref config unset citation.default_style

# List all available keys
ref config keys

# Show config file locations
ref config path

# Open config in editor
ref config edit
ref config edit --local           # Edit project-local config
```

**Key categories:**
- `library`, `log_level`, `email` — Core settings (`email`: your [contact address](#contact-address))
- `backup.*` — Backup configuration
- `citation.*` — Citation defaults (style, locale, format)
- `pubmed.*` — PubMed API credentials
- `fulltext.*` — Fulltext settings and source credentials
- `attachments.*` — Attachments storage
- `cli.*` — CLI behavior (limits, sorting, TUI mode)

### Simultaneous Commands

Several `ref` commands can change one library at the same time, for example when several agents work in parallel. Each change is made to the current file while the other commands wait, so none of them is lost. If two commands change the same field of a reference, the later one wins, with these exceptions:

- Tags added with `--set custom.tags+=...` and attachments added with `ref attach add` are added to the current list, so all of them are kept.
- `ref edit` and `ref check --fix` do not overwrite a field that another command has changed since they showed it. They leave that reference alone and name the field; tags and notes are added to instead. `ref edit` then keeps the edited text and prints its path, so nothing you typed is lost.
- A reference whose uuid another reference also has is not changed by `edit`, `attach`, `fulltext` or `check`, because which one is meant would be a guess. The message names both and how to tell them apart: `ref remove <id>` for an unneeded copy, or delete the `"uuid"` line of one of them in the library file. `ref add` treats a reference with a uuid that the library already has like any other, so adding your own export again is a duplicate (with `--force` it is added with a new uuid, without the attachments of the original), and no such copies arise.
- Attachment files are copied outside the lock and put in place together with their entry, so a file is never lost, whatever fails: `ref remove --force` and `ref attach detach --remove-files` delete only files that no reference records at that moment, and keep and report the others. A file of the same name that is not recorded is replaced only with `--force`. If an attachment folder (a cloud drive, for example) does not answer within 5 seconds while the library is locked, the command ends and says that the result is unknown, and other commands can go on writing. Copying before the lock and deleting after it have no such limit: a folder that does not answer can still hold up that command, but no other.

- A command that has to wait says so after 2 seconds. It gives up when one other command has held the lock for 30 seconds. Ctrl+C ends this waiting, and nothing is changed. If the command is waiting for the network or for input from a pipe, press Ctrl+C twice.
- The protection only works between commands of the same user account on the same computer, all in a version that has it. **End older versions that are still running**, above all MCP clients and extensions.
- Text editors, sync clients (OneDrive, Dropbox, ...) and `ref` on another computer do not know the lock. Changes that they saved before a write are kept, but one that arrives at the very moment of the write can be lost. `ref` in WSL and `ref` on Windows do not protect the library from each other either.

> **Warning**: Set `REFERENCE_MANAGER_LOCK_DIR` only if the default directory cannot be used, and then for **every** process that writes the library, including editors and agents that run `ref`. If only one of them has it, there is no protection between them, and no message tells you. Do not use a directory that is cleaned automatically, such as `/tmp`, and do not delete the lock files.

### Conflict Copies (OneDrive, Dropbox, ...)

If you keep your library in a synced folder and use it on two computers, both may change it before the sync client has passed the first change on. The client cannot join the two versions. It keeps one as `library.json` and puts the other beside it under another name, as a *conflict copy*:

| Client | Example |
|--------|---------|
| OneDrive | `library-DESKTOP-1AB2C3D.json` (name of the computer) |
| Dropbox | `library (Taro's conflicted copy 2026-12-22).json` (the words depend on the language) |
| iCloud | `library 2.json`, `library (1).json` |

**The changes in the copy are not lost, but they are not in your library either** until you merge the copy. It can be the version of the other computer or that of this one.

#### When the warning appears

`ref` looks for copies on every command. If one has changes, it says so, and the command goes on as usual:

```
Warning: library-DESKTOP-1AB2C3D.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.
```

1. **Let the sync finish on both computers.** Do the rest on one of them only, in a terminal. Choose one on which you used this library with `ref` before the conflict: its [backups](#backups) show what each side has changed.
2. **List the copies** with `ref conflicts`. If one is not a copy but another library that you keep there on purpose, [ignore it](#other-libraries-in-the-folder) first. Otherwise `merge` takes it too, and references that it does not have look as if they had been removed.
3. **See what a merge would change** with `ref conflicts merge --dry-run`. Nothing is written.
4. **Merge** with `ref conflicts merge`. It joins the changes of both computers: added references, removals, tags, attachments, and different fields of one reference. If both changed the same field to different values, it asks. The answers are:
   - the library's value, or the copy's value; also for all questions that follow, if there are more
   - leave this reference as it is in the library: then the copy's other changes of it are left out too
5. **Before you answer `y`, read what is dropped**: values, and references that are removed or not added. They will not be in the library after the merge; `taken` is what is there instead. The old value of a field that only one computer changed is listed too: that is no loss. Enter, `n` or Ctrl+C cancels here, and Esc or Ctrl+C at a question about a conflict; nothing is written then.
6. **Let the sync finish** before you go on at the other computer. The merged copy is moved out of the folder, compressed, into the backup directory, so it goes from the other computer as well.

In this example, one computer has set a note to "include" and the other to "exclude: not an RCT" (`...`: left out here):

```
$ ref conflicts merge
...
Conflict 1/1 in library-DESKTOP-1AB2C3D.json: Smith-2020 "Feedback in clinical education"
  note
    library: "include"
    copy:    "exclude: not an RCT" (reference changed later)
Which value should the library have?

  The library's value
❯ The copy's value
  Leave this reference as it is in the library (takes nothing of the copy)
...
  Values that are dropped: 1
    Smith-2020 note (conflict, decided by your answer)
      taken:   "exclude: not an RCT" (copy)
      dropped: "include" (library)
  Nothing is dropped by the following
...
This drops 1 value(s). Merge as shown? (y/N) y
Merged library-DESKTOP-1AB2C3D.json into the library: 2 changed, 1 added, 0 removed.
...
```

To discard a copy without merging it, use `ref conflicts set-aside --force "library-DESKTOP-1AB2C3D.json"`. It is moved to the backup directory too.

#### If the merge was wrong

`merge` ends with the steps to undo it, with the paths of your files. Undoing also takes back all that you changed in the library after the merge. Make sure that no `ref` command is running, go to the folder of the library, and keep this order. Paste the paths and names as `merge` prints them: those that need quotes in a shell, such as names with spaces or parentheses, have them. A few names cannot be pasted into every shell as they are: they are given as `<file>`, and their paths without quotes, so put them in quotes for your shell. The example is for Linux; on Windows, decompress as shown in [Backups](#backups), and replace the paths there together with their quotes.

```bash
cp library.json library.json.broken                    # keep the current file
# 1. Restore the library from before the merge
gunzip -c /home/taro/.cache/reference-manager/backups/library-39c07ee2/20261223T224233162Z-d922efb701df.json.gz > library.json
# 2. Put the copy back beside it (not needed after a merge with --keep)
gunzip -c /home/taro/.cache/reference-manager/backups/library-39c07ee2/conflict-copies/20261223T224233213Z-library-DESKTOP-1AB2C3D.json.gz > library-DESKTOP-1AB2C3D.json
# 3. Tell ref that the merge was undone: otherwise it does not merge the copy again
ref conflicts ignore --undo library-DESKTOP-1AB2C3D.json
# 4. Merge again
ref conflicts merge
```

If one of the copies was a [`known state`](#copies-that-ref-cannot-find), step 4 needs the names of the files, as `merge` prints them: `ref conflicts merge "library (1).json"`.

#### How to avoid conflicts

- Let the sync finish before you change the library on the other computer.
- Keep [backups](#backups) on, on every computer. Without one from before the conflict, `merge` cannot tell who changed what: it asks about every field that differs, and removes nothing. Without backups, a merge cannot be undone either.

#### Copies that `ref` cannot find

`ref` looks only in the folder of the library. If changes are missing without a warning, see what `ref conflicts` lists, and then look in the places where clients keep other versions. These can differ, so see the help of your client:

- Google Drive: the `Lost & Found` folder, for files that could not be uploaded
- OneDrive, Dropbox, Google Drive and others: the version history of the file
- iCloud: a copy that is not downloaded yet (a placeholder such as `.library 2.json.icloud`). Once it is downloaded, `ref` finds it

Put a file from the first two beside the library, under an unused name such as `library (1).json`, and go on with `ref conflicts` as above. From a version history, take the newest version that has the missing changes.

`ref` may list such a version as `known state`, because the library once had just this content on this computer. There is no warning then, and `merge` takes the file only if you name it:

```bash
ref conflicts merge --dry-run "library (1).json"
ref conflicts merge "library (1).json"
```

It cannot tell what has got lost since then from what you have changed or removed. So references, tags and attachment entries that you have removed since come back, without a question for each: look for them in the plan. About every other field that differs, `merge` asks. With `--prefer copy`, all of these other fields get the older value, and those that the file does not have are removed.

#### For scripts and AI agents

```bash
ref conflicts -o json                          # list the copies
ref conflicts merge --dry-run -o json          # the plan, with the conflicts
ref conflicts merge --prefer copy --dry-run    # the plan with the conflicts decided
ref conflicts merge --prefer copy --yes        # merge
```

Without a terminal, or with `-o json`, `merge` asks nothing. If one of these options is missing, it writes nothing, names it on stderr, and exits with code 2. None of them stands for another. **If none is needed, `merge` writes at once**, also without `--yes`.

| Option | Needed if |
|--------|-----------|
| `--prefer library`, `--prefer copy` | There are conflicts. All of them get the value of that side; the other changes of both sides are merged all the same |
| `--yes` | Something is dropped, as with every decision about a conflict. Look at the plan first |
| `--allow-removals` | [Many references](#details-and-limits) would go |

With `--dry-run`, the code is 2 too if there are open conflicts or `--allow-removals` is needed.

#### Details and limits

- **The list of dropped values can be the only sign of a wrong choice.** `merge` compares both versions with the last state that they had in common. It works this state out from the backups of this computer, and no record tells whether it is the right one. In most doubtful cases it asks, or keeps the reference, tag or attachment. But it can take the wrong value for:
  - a change made in a text editor instead of with `ref`, since it leaves no backup and does not change the reference's time
  - a value that you set back to an earlier one, if the other computer changed the same field
- `merge` also asks if it is `not certain which side changed it`, for example because a clock was wrong or the file was changed in a text editor. One of the two values can then be `(none)`.
- Something that one side removed can come back. A reference that one side removed and the other changed stays.
- `--base <backup file>` names the backup to compare with; `--no-base` merges as if there were none.
- If both sides describe an attachment differently (its label or role), the library's entry stays, also with `--prefer copy`. The plan says so.
- Of two records of `ref check`, the later one is taken, and the plan has only their number. If only the earlier one has a finding, such as a retraction or a correction, the plan lists it as dropped. The later check may only have missed it, because a service did not answer or `--no-metadata` was given. Check again after the merge with `ref check --days 0 <id>` (without `--days 0`, a recently checked reference is skipped).
- **Many removals**: if more than a tenth of the references (and more than 5) or half of them (and more than one) would go, counted over all copies merged at once, `merge` writes nothing and exits with code 2. So it does if any would go and one version has less than half of the other's references. Add `--allow-removals` if they are to go, or `--no-base` to keep all references of both.
- If you no longer have the output of a merge that you want to undo: both files are in the backup directory of the computer that merged (see [Backups](#backups)), the copy under `conflict-copies/`, named by the UTC time of the merge.
- Several copies are merged one after another. Each plan is for the library as the copies before it leave it.
- With `--keep`, a merged copy stays in the folder, without a warning until it changes. A copy that changes during the merge stays too, and is named again.
- Copies in the backup directory (`conflict-copies/`) are deleted after `max_age_days` (see [Backups](#backups)), except the newest 10.
- If moving a copy is interrupted, or a new file takes its name meanwhile, it can stay in the folder under a name such as `library-PC.set-aside-4242-1766395000000.json`. `ref conflicts` lists it: rename it back, or set it aside.

##### Which files are taken for copies

- A file with a name that only sync clients give, such as `library (Taro's conflicted copy 2026-12-22).json`, `library [Conflict].json`, `library.sync-conflict-….json`, `library 2.json` or `library (1).json`, always counts as a copy. Any other, such as `library-….json`, counts as one if at least half of its references are in the library (half of the library's, if the library has fewer). If the smaller of the two has fewer than 5 references, one in common is enough.
- **So a copy is missed** if its name is not one of those (OneDrive, Box) and the other computer replaced more than half of the references that both had, for example deleted 11 of 20 and added 10. There is no warning, but `ref conflicts` lists it as `not a library`: look there after a sync conflict.
- `known state`: the library has, or had before, this content on this computer (a backup). There is no warning. `ref conflicts set-aside` moves such copies out of the folder. If the library now lacks a change that is in one, [merge it by its name](#copies-that-ref-cannot-find).
- `unreadable`: damaged, or not completely synced yet. Every command warns of it too, with `it cannot be read`. If it stays so after the sync, open it in an editor to see what it holds.

##### Other libraries in the folder

A library of your own, such as `library-thesis.json` made from some of your references, can look like a copy. Do not merge it or set it aside, but stop the warning with `ref conflicts ignore --by-name library-thesis.json`.

- Use `--by-name` only for files that you named yourself: sync clients reuse their names for new copies. It is refused for names like `library (1).json`; give such a file a name of your own.
- The warning comes back if at least half of the library's references come to be in the file (a client may have reused the name), and once the file has been set aside or gone. Without `--by-name`, `ignore` holds until the file changes. `--undo` takes either back.
- If the file already had at least half of the library's references when you ignored it by name, having them does not bring the warning back. A later copy under the same name then goes unnoticed.

### Backups

Before every write, the current `library.json` is saved to the backup directory.

| OS | Default location |
|----|------------------|
| Linux | `~/.cache/reference-manager/backups/` |
| macOS | `~/Library/Caches/reference-manager/backups/` |
| Windows | `%LOCALAPPDATA%\reference-manager\Cache\backups\` |

Each library has its own subdirectory (`library-path.txt` inside tells which), with gzip-compressed files named by UTC time. The newest 10 (or half of `max_generations`, if that is less) are always kept, whatever their age. Older ones are thinned to one per hour and deleted after `max_age_days`, and at most `max_generations` are kept in total.

Two limits to know:

- Within an hour, only those newest backups and one older state are certain to be kept. After more saves than that, by one command such as `ref check --fix` or by several, the state from before them may be gone.
- If the library is damaged and you keep saving to it, backups of the damaged library gradually replace the good ones. Good backups older than `max_age_days` are deleted as soon as 10 newer ones exist (or half of `max_generations`, if that is less). Restore, or copy the good backup elsewhere, soon after you notice a problem.

If a backup cannot be written, `ref` warns and still tries to save your change. A file that cannot be read as a library is never overwritten: the command fails and names the newest backup. If the file is missing although it has backups, a warning says so.

Use `--no-backup` or `--backup-dir <path>` to change this for one command.

To restore, make sure that no `ref` command is running. Then go to the directory of your library and decompress a backup over it:

```bash
ls ~/.cache/reference-manager/backups/library-*/       # pick a backup
cp library.json library.json.broken                    # keep the current file
gunzip -c ~/.cache/reference-manager/backups/library-0a1b2c3d/20260115T120000000Z-0123456789ab.json.gz > library.json
```

On Windows (PowerShell, full paths required):

```powershell
$in = [IO.File]::OpenRead("C:\path\to\backup.json.gz")
$gz = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
$out = [IO.File]::Create("C:\path\to\library.json")
$gz.CopyTo($out); $out.Close(); $gz.Close(); $in.Close()
```

## Data Format

reference-manager uses [CSL-JSON](https://citeproc-js.readthedocs.io/en/latest/csl-json/markup.html) as its native format — the same format used by Pandoc, Zotero, and other academic tools.

### Pandoc Integration

```bash
# Export your library (CSL-JSON array)
ref export --all > references.json

# Use with Pandoc
pandoc manuscript.md \
  --citeproc \
  --bibliography references.json \
  --csl apa.csl \
  -o manuscript.docx
```

### Custom Fields

reference-manager extends CSL-JSON with a `custom` object for additional metadata:

```json
{
  "id": "smith2024",
  "type": "article-journal",
  "title": "Example Paper",
  "custom": {
    "uuid": "550e8400-e29b-41d4-a716-446655440000",
    "tags": ["important", "to-read"],
    "fulltext_pdf": "smith2024.pdf",
    "fulltext_md": "smith2024.md"
  }
}
```

### References With the Same ID

A library edited or merged by hand can contain two references with the same `id`, or the same `custom.uuid`.
No command guesses which one you mean: `show`, `cite`, `edit`, `update`, `remove` and the others refuse such an
id, change nothing, and name the references (exit code 1):

```text
Error: 2 references have the id "smith2024": "Title A" (uuid 1111...), "Title B" (uuid 2222...). ...
Choose one by its uuid, as in `--uuid 1111...`. To tell them apart for good, give one of them another id:
`ref update --uuid 2222... --set id=<new-id>`.
```

- Choose one with `--uuid <uuid>`, and give one of them another id with `ref update --uuid <uuid> --set id=<new-id>`
- If they also share the uuid, or the file has no uuid for them, open the library file in a text editor:
  delete the copy you do not need, or give it another id and delete its `"uuid"` line (it then gets a new one)
- `ref check` lists every such id and uuid of the library, whichever references it checks: one whose id is
  not repeated is enough, as in `ref check <id> --no-save`, or check them all with `ref check --all --no-save`
- On a selection screen (a command without an identifier, in a terminal) you can choose either of them
- One `ref add` no longer adds the same work twice: an item that duplicates an earlier one of the same input
  (the same DOI twice, for example) is skipped like a duplicate in the library, unless `--force` is given

## Project Status

**Alpha** — This project is under active development. APIs and commands may change between versions.

See [spec/tasks/ROADMAP.md](./spec/tasks/ROADMAP.md) for development progress and planned features.

## Development

### Build

```bash
npm run build
```

### Test

```bash
npm test                 # Run all tests
npm run test:watch       # Watch mode
npm run test:coverage    # Coverage report
```

### Quality Checks

```bash
npm run typecheck        # TypeScript type checking
npm run lint             # Linting
npm run format           # Code formatting
```

## License

MIT

## Links

- [Repository](https://github.com/ncukondo/reference-manager)
- [npm Package](https://www.npmjs.com/package/@ncukondo/reference-manager)
- [Issues](https://github.com/ncukondo/reference-manager/issues)
- [Documentation](./spec/)


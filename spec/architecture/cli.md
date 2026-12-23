# CLI Architecture

## Framework

- CLI framework: **Commander**

## Output & Logging

- Command results: `stdout`
- Logs and diagnostics: `stderr`
- Log levels: `silent`, `info` (default), `debug`

## Standard Input

- Commands that read stdin (`add`, `update`, `remove`, `fulltext attach`, ...) read it the same whether it
  is a file (`< file`), a pipe or `/dev/null`, with Node and in the Bun binary (#158)
- Read stdin with its `data`/`end` events (`readStream` in `src/cli/helpers.ts`), never with
  `for await`: in the Bun binary that gives nothing when stdin is a file
- Prompts read the terminal with `node:readline` (`readAnswer`). Ctrl+D (end of input) and Ctrl+C end a
  prompt without an answer: a confirmation (`readConfirmation`) is no, a choice (`readChoice`) gives its
  default, and `completion install` cancels. A prompt after stdin has ended asks nothing and answers the same
- `src/cli/stdin.e2e.test.ts` tests a redirect, a pipe and `/dev/null` with Node and the Bun binary

## Option Conventions

### Short Options

| Short | Long | Meaning | Commands |
|-------|------|---------|----------|
| `-i` | `--input` | Input format | `add` |
| `-o` | `--output` | Output format | all |
| `-f` | `--force` | Skip confirmation/duplicate check. `remove`: also delete attached files | `add`, `remove`, `fulltext` |
| `-t` | `--tui` | TUI (interactive) mode | `search` |
| `-n` | `--limit` | Result limit | `list`, `search` |

### Input Format (`--input` / `-i`)

Specifies how to interpret input data.

**Applies to:** `add`

| Value | Description |
|-------|-------------|
| `auto` | Auto-detect from extension/content (default) |
| `json` | CSL-JSON |
| `bibtex` | BibTeX |
| `ris` | RIS |
| `pmid` | PubMed ID |
| `doi` | Digital Object Identifier |
| `isbn` | ISBN |

### Output Format (`--output` / `-o`)

Specifies output format. Available values depend on command.

| Command | Values | Default |
|---------|--------|---------|
| `add`, `remove`, `update` | `json`, `text` | `text` |
| `list`, `search` | `pretty`, `json`, `bibtex`, `ids`, `uuid`, `pandoc-key`, `latex-key` | `pretty` |
| `show` | `pretty`, `json`, `yaml`, `bibtex` | `pretty` |
| `export` | `json`, `yaml`, `bibtex` | `json` |
| `cite` | `text`, `html`, `rtf` | `text` |
| `config show` | `text`, `json` | `text` |
| `conflicts` | `text`, `json` | `text` |

**Convenience flags for list/search:**

These are aliases for `--output`:

| Flag | Equivalent |
|------|------------|
| `--json` | `--output json` |
| `--bibtex` | `--output bibtex` |
| `--ids-only` | `--output ids` |
| `--key` | `--output <pandoc-key\|latex-key>` (uses `citation.default_key_format`) |
| `--uuid-only` | `--output uuid` |

### UUID Interpretation (`--uuid`)

When specified, interprets identifier arguments as UUIDs instead of citation keys.

**Applies to:** `remove`, `update`, `edit`, `cite`, `show`, `export`, `fulltext`

**Note:** For `list`/`search`, use `--output uuid` or `--uuid-only` to output UUIDs.

## Root Command Default Behavior

Running `ref` with no subcommand:
- **TTY**: Launches TUI search (same as `ref search -t`)
- **Non-TTY** (pipe, script): Shows help

This follows the same pattern as `ref attach` → `ref attach open`.

## Commands

| Command | Purpose |
|---------|---------|
| `ref` (no subcommand) | TUI search (TTY) / help (non-TTY) |
| `add [input...]` | Add references (CSL-JSON, BibTeX, RIS, PMID, DOI, ISBN) |
| `list` | List all references |
| `show <identifier>` | Show single-reference detail view |
| `search [query]` | Search references |
| `search -t [query]` | TUI search mode |
| `export [ids...]` | Export raw CSL-JSON for external tools |
| `remove <id>` | Remove a reference |
| `update <id>` | Update a reference |
| `cite <id>...` | Generate formatted citations |
| `edit [ids...]` | Edit references in external editor |
| `url [ids...]` | Show/open reference URLs (DOI, PubMed, etc.) |
| `check [ids...]` | Check reference status (retraction, version changes) |
| `duplicates` | Find references that point at the same work |
| `conflicts [subcommand]` | List, merge, set aside and ignore conflict copies of sync clients (`features/conflict-copies.md`) |
| `fulltext <subcommand>` | Manage full-text files (attach/get/detach/open) |
| `config <subcommand>` | Manage configuration (show/get/set/edit) |
| `completion [action]` | Manage shell completion (install/uninstall) |

### Removed: `mcp` and `server`

Both are hidden commands until 1.0: not in the help, not in shell completion. They say on stderr what replaces
them and exit with 1. An MCP client reads stdout as protocol messages, so nothing is written there, whatever
arguments follow (also `--help` and `--version`).

`ref server` also names the process in the portfile of an older version (`<tmp>/reference-manager/server.port`)
if it exists. It does not end it: the operating system can have given the id to another program.

See: `src/cli/commands/mcp.ts`, `src/cli/commands/server-notice.ts`, ADR-018

## Command Options

### add

```
ref add [input...] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--input <format>` | `-i` | Input format: json\|bibtex\|ris\|pmid\|doi\|isbn\|auto |
| `--force` | `-f` | Skip duplicate detection |
| `--output <format>` | `-o` | Output format: json\|text (default: text) |
| `--full` | | Include full CSL-JSON data in JSON output |
| `--verbose` | | Show detailed error information |

### list

```
ref list [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--output <format>` | `-o` | Output format: pretty\|json\|bibtex\|ids\|uuid |
| `--json` | | Alias for `--output json` |
| `--bibtex` | | Alias for `--output bibtex` |
| `--ids-only` | | Alias for `--output ids` |
| `--uuid-only` | | Alias for `--output uuid` |
| `--sort <field>` | | Sort field (see Pagination) |
| `--order <order>` | | Sort order: asc\|desc |
| `--limit <n>` | `-n` | Maximum results |
| `--offset <n>` | | Skip count |

### search

```
ref search [query] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--tui` | `-t` | Enable TUI (interactive) search mode |
| `--output <format>` | `-o` | Output format: pretty\|json\|bibtex\|ids\|uuid |
| `--json` | | Alias for `--output json` |
| `--bibtex` | | Alias for `--output bibtex` |
| `--ids-only` | | Alias for `--output ids` |
| `--uuid-only` | | Alias for `--output uuid` |
| `--sort <field>` | | Sort field (see Pagination) |
| `--order <order>` | | Sort order: asc\|desc |
| `--limit <n>` | `-n` | Maximum results |
| `--offset <n>` | | Skip count |

Query is required unless using `--tui`.

### show

```
ref show [identifier] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Interpret identifier as UUID |
| `--output <format>` | `-o` | Output format: pretty (default), json, yaml, bibtex |
| `--json` | | Alias for `--output json` |

Single reference only. Interactive selection if identifier omitted (TTY only).

### export

```
ref export [ids...] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Interpret identifiers as UUIDs |
| `--all` | | Export all references |
| `--search <query>` | | Export references matching search query |
| `--output <format>` | `-o` | Output format: json\|yaml\|bibtex (default: json) |

**Selection modes** (mutually exclusive): `[ids...]`, `--all`, `--search`

**Output behavior:**
- Single ID request: Output as object (not array)
- Multiple items / `--all` / `--search`: Output as array
- Empty results: `[]` with exit code 0
- Not found (by ID): Error with exit code 1

### remove

```
ref remove [identifier] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Interpret identifier as UUID |
| `--force` | `-f` | Skip confirmation prompt and delete attached files |
| `--output <format>` | `-o` | Output format: json\|text (default: text) |
| `--full` | | Include full CSL-JSON data in JSON output |

Interactive selection if identifier omitted. Without `--force`, attached files are kept and their
location is reported. See `spec/features/attachments.md`.

### update

```
ref update [identifier] [file] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Interpret identifier as UUID |
| `--set <field=value>` | | Set field value (repeatable) |
| `--output <format>` | `-o` | Output format: json\|text (default: text) |
| `--full` | | Include full CSL-JSON data in JSON output |

**--set Syntax:**

| Pattern | Description | Example |
|---------|-------------|---------|
| `field=value` | Set simple field | `--set "title=New Title"` |
| `field=` | Remove the field (any settable field, lists included) | `--set "abstract="`, `--set "custom.tags="` |
| `field=a,b,c` | Replace array; empty elements are dropped | `--set "custom.tags=a,b,c"` |
| `keyword=a; b` | Replace keywords (`;`-separated, a comma is part of a keyword) | `--set "keyword=AI; Diabetes Mellitus, Type 2"` |
| `field+=value` | Add to array (tags: one or more, comma-separated) | `--set "custom.tags+=urgent,review"` |
| `field-=value` | Remove from array | `--set "custom.tags-=done"` |
| `author=Family, Given` | Set author | `--set "author=Smith, John"` |
| `author=A; B` | Multiple authors | `--set "author=Smith, John; Doe, Jane"` |
| `issued.raw=date` | Set date (raw) | `--set "issued.raw=2024-03-15"` |
| `id=key` | Change citation key | `--set "id=new-key"` |

**Settable Fields:**
- String: `title`, `abstract`, `type`, `DOI`, `PMID`, `PMCID`, `ISBN`, `ISSN`, `URL`, `publisher`, `publisher-place`, `page`, `volume`, `issue`, `container-title`, `note`, `id`
- Array (+=/−=): `custom.tags` (comma-separated), `custom.additional_urls` (comma-separated with `=`, one URL
  with `+=`/`-=`); `keyword` (`;`-separated,
  `+=`/`-=` take one or more keywords; see `spec/features/metadata.md`)
- Name: `author`, `editor` (simple format only)
- Date: `issued.raw`, `accessed.raw`

**Empty values (#157):** an empty value after `=` removes the field, as `null` does in a JSON file: `title=`,
`keyword=`, `custom.tags=`, `author=`, `issued.raw=`. A list whose elements are all empty (`custom.tags= , `)
is removed too, and so is a list that `-=` leaves empty. Values are trimmed, for `+=`/`-=` too. `id=` and `type=` are refused, as these fields are required. `+=`/`-=` with nothing to add or
remove (`custom.tags+=`, `keyword-=;`) and `+=`/`-=` on a field that is not a list (`title+=x`) are errors.
Errors in `--set` exit with 1 and change nothing.

**Several `--set` on one field (#176)** are applied in the order given:
- `=` replaces; for a field that is not a list, the last `=` wins
- After an `=` on a list, the following `+=`/`-=` are applied to it at once:
  `--set "custom.tags=a,b" --set "custom.tags+=c"` gives `[a, b, c]`
- `+=`/`-=` without an `=` are applied in order to the list as it is under the lock (ADR-018, section 3), so a
  simultaneous command's change stays: on `[a, b]`, `--set "custom.tags-=a" --set "custom.tags+=z"` gives
  `[b, z]`

**Separators:** one per field, whatever the operator (#153): `;` for `keyword`, commas for `custom.tags`
(`custom.tags+=a,b` adds two tags). `custom.additional_urls` is split on commas by `=` only; `+=`/`-=` take
one URL.

**Checked values:** `type`, `id` and dates are checked before saving (`spec/core/data-model.md`, Values Checked
Before Saving): `--set type=nonsense` and `--set issued.raw=2021-13-45` are refused.

**Not settable via --set:**
- `custom.uuid`, `custom.created_at`, `custom.timestamp`
- Complex date with `date-parts` (use JSON file)

**Note:** `--set` and `[file]` are mutually exclusive.

**JSON file:** `null` removes a field, like `--set "field="`. See `spec/core/data-model.md`
(Removing Fields).

### edit

```
ref edit [identifier...] [options]
```

| Flag | Description |
|------|-------------|
| `--uuid` | Interpret identifiers as UUIDs |
| `--format <format>` | Edit format: yaml (default), json |
| `--editor <editor>` | Editor command (overrides $VISUAL/$EDITOR) |

**Note:** `--format` has no short option (to avoid conflict with `-f` for `--force`).

### cite

```
ref cite [id-or-uuid...] [options]
```

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Treat arguments as UUIDs |
| `--style <style>` | | CSL style name |
| `--csl-file <path>` | | Path to custom CSL file |
| `--locale <locale>` | | Locale code (e.g., en-US, ja-JP) |
| `--output <format>` | `-o` | Output format: text\|html\|rtf |
| `--in-text` | | Generate in-text citations |

### url

```
ref url [ids...] [options]
```

| Flag | Description |
|------|-------------|
| `--uuid` | Interpret identifiers as UUIDs |
| `--default` | Output single best URL by priority (DOI > URL > PMID > PMCID > additional_urls) |
| `--doi` | Output DOI URL only |
| `--pubmed` | Output PubMed URL only |
| `--pmcid` | Output PMC URL only |
| `--open` | Open URL in browser (implies `--default` when used alone) |

**Output behavior:**
- Single ID, no filter: All URLs, one per line
- Multiple IDs, no filter: TSV format (id\turl)
- With type filter (`--default`, `--doi`, etc.): Plain URL, one per line
- Interactive selection if identifier omitted (TTY only)

### check

```
ref check [ids...] [options]
```

Multiple IDs accepted (same as `cite`, `export`).

| Flag | Short | Description |
|------|-------|-------------|
| `--all` | | Check all references |
| `--search <query>` | | Check references matching search query |
| `--uuid` | | Interpret identifiers as UUIDs |
| `--output <format>` | `-o` | Output format: text\|json (default: text) |
| `--full` | | Include full details in JSON output |
| `--no-save` | | Report only, do not save results |
| `--fix` | | Interactive repair (TTY only) |
| `--days <n>` | | Skip recently checked (default: 7) |

**Selection modes** (mutually exclusive): `[ids...]`, `--all`, `--search`

Interactive selection if identifier omitted (TTY only).

What could not be checked is reported as `unverified`, never as `ok`. See `spec/features/check.md` for full
specification.

### fulltext

```
ref fulltext <subcommand> [identifier] [options]
```

**Subcommands:** `attach`, `get`, `detach`, `open`

Common options:

| Flag | Short | Description |
|------|-------|-------------|
| `--uuid` | | Interpret identifier as UUID |
| `--pdf` | | Target PDF file |
| `--markdown` | | Target Markdown file |

Subcommand-specific options:

| Subcommand | Flag | Short | Description |
|------------|------|-------|-------------|
| `attach` | `--move` | | Move file instead of copy |
| `attach` | `--force` | `-f` | Overwrite existing |
| `detach` | `--delete` | | Delete file from disk |
| `detach` | `--force` | `-f` | Skip confirmation |
| `get` | `--stdout` | | Output content to stdout |

### config

```
ref config <subcommand> [options]
```

**Subcommands:**

| Subcommand | Description |
|------------|-------------|
| `show` | Display effective configuration |
| `get <key>` | Get a specific value |
| `set <key> <value>` | Set a value |
| `unset <key>` | Remove a value |
| `edit` | Open config in editor |
| `path` | Show config file paths |
| `keys` | List available config keys |

**config show options:**

| Flag | Short | Description |
|------|-------|-------------|
| `--output <format>` | `-o` | Output format: text\|json |
| `--section <name>` | | Show specific section |
| `--sources` | | Include source information |

**config set/unset options:**

| Flag | Description |
|------|-------------|
| `--local` | Write to current directory config |
| `--user` | Write to user config |

With the global `--config <file>`, set/unset/edit change that file only; combined with `--local` or
`--user` it is an error. See `spec/features/config-command.md`.

## Pagination and Sorting

Available for `list` and `search` commands.

See `spec/features/pagination.md` for complete specification.

| Flag | Short | Description |
|------|-------|-------------|
| `--sort <field>` | | Sort field: `created`, `updated`, `published`, `author`, `title`, `relevance` (search only) |
| `--order <order>` | | Sort order: `asc`, `desc` |
| `--limit <n>` | `-n` | Maximum results (0 = unlimited) |
| `--offset <n>` | | Skip count (default: 0) |

**Defaults:**
- Sort: `updated` (descending)
- Limit: unlimited

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success |
| `1` | General error (validation, not found, duplicate) |
| `2` | Stopped without a change because a decision is missing: user cancelled (`remove`, `completion install`, `attach sync`, `edit` aborted after a validation error); for `conflicts merge`, many removals without `--allow-removals`, or, without a terminal, a conflict without `--prefer` or dropped values without `--yes` (`features/conflict-copies.md`) |
| `3` | Parse error (invalid JSON) |
| `4` | I/O error |
| `130` | Ended by SIGINT (Ctrl+C) |
| `143` | Ended by SIGTERM |

A command that finished in spite of the signal exits with `0`. See `spec/features/write-safety.md`.

At a prompt, Ctrl+C is read as a key, like Ctrl+D: the prompt ends without an answer, and a command that
then stops (`remove`, `completion install`, the questions of `conflicts merge`, of `attach sync` and of `attach open` in a
terminal) prints `Cancelled.` and exits with `2`, not `130`.

## Configuration

### File Format

- Format: TOML
- Extension: `.toml`

### Resolution Order (highest to lowest)

1. CLI arguments
2. Environment variables
3. Current directory: `.reference-manager.config.toml`
4. `$REFERENCE_MANAGER_CONFIG`
5. User config: Platform-specific location (see below)
6. Built-in defaults

### Default Paths

Paths follow platform conventions using XDG Base Directory Specification on Linux:

| Purpose | Linux | macOS | Windows |
|---------|-------|-------|---------|
| Config | `~/.config/reference-manager/` | `~/Library/Preferences/reference-manager/` | `%APPDATA%\reference-manager\Config\` |
| Data | `~/.local/share/reference-manager/` | `~/Library/Application Support/reference-manager/` | `%LOCALAPPDATA%\reference-manager\Data\` |
| Cache | `~/.cache/reference-manager/` | `~/Library/Caches/reference-manager/` | `%LOCALAPPDATA%\reference-manager\Cache\` |

| File | Default Location |
|------|------------------|
| User config | `{config}/config.toml` |
| Library | `{data}/library.json` |
| CSL styles | `{data}/csl/` |
| Attachments | `{data}/attachments/` |
| Backups | `{cache}/backups/<library-name>-<path hash>/` |

### Core Settings

```toml
# library defaults to {data}/library.json
log_level = "info"

[backup]
max_generations = 50
max_age_days = 365

[pubmed]
email = ""
api_key = ""

[citation]
default_style = "apa"
default_locale = "en-US"
default_format = "text"
default_key_format = "pandoc"  # "pandoc" | "latex"

# attachments.directory defaults to {data}/attachments
[cli]
default_limit = 0          # 0 = unlimited
default_sort = "updated"
default_order = "desc"

[cli.tui]
limit = 20                 # Max results in TUI mode
debounce_ms = 200          # Search debounce delay
clipboard_auto_copy = false # Auto-copy TUI output to clipboard
```

### Managing Configuration

Use the `config` command to view and modify settings without editing files directly.

See `spec/features/config-command.md` for complete specification.

## Library Access

Each command loads the library file itself, and changes it with `Library.write()`; see
`spec/features/write-safety.md`. No process stays in the background. `src/cli/reachability.test.ts` checks that no
server, its client or a file watcher comes back.

Commands work with `OperationsLibrary`, which wraps the `Library` and adds high-level operations (search, list,
cite, import, check, attachments). Operation functions take `LibraryAccess`, the methods of `Library` they use
(`find`, `getAll`, `write`), so commands can pass them either.

Loading it also names the conflict copies of sync clients beside it on stderr
(`spec/features/conflict-copies.md`).

See: `src/cli/execution-context.ts`, `spec/decisions/ADR-018-lock-and-reload-on-every-write.md`

## Global Options

```
--library <path>      Override library file path
--log-level <level>   Override log level
--config <path>       Use specific config file
--quiet / -q          Suppress non-error output
--verbose / -v        Enable verbose output
--no-backup           Disable backup for this operation
--backup-dir <path>   Override backup directory
--attachments-dir <path>  Override attachments directory
--clipboard           Copy output to system clipboard
--no-clipboard        Disable clipboard copy
--help / -h           Display help
--version / -V        Display version
```

## Interactive Features

- TTY detection for interactive prompts
- `remove` command shows confirmation unless `--force`
- Non-TTY: Prompts skipped, uses default behavior

### TUI Search

`ref search -t` provides an interactive search mode with:
- Real-time incremental search with debounce
- Multiple selection support
- Action menu for selected references

**Requires TTY**: Exits with error in non-TTY environment.

See `spec/features/interactive-search.md` for complete specification.

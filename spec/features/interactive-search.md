# TUI Search

Interactive incremental search mode for CLI with real-time filtering.

## Purpose

Enable users to search references interactively with:
- Real-time feedback as they type
- Easier discovery of references
- Direct selection and action on results
- Multiple selection for batch operations

## Command Interface

```bash
ref                             # Launches TUI search (TTY only)
ref search --tui [initial-query]
ref search -t [initial-query]
```

Running `ref` with no subcommand in a TTY launches TUI search (same as `ref search -t`).
In non-TTY contexts (pipes, scripts), `ref` shows the help message instead.

### Options

| Flag | Short | Description |
|------|-------|-------------|
| `--tui` | `-t` | Enable TUI (Terminal UI) search mode |

The optional `[initial-query]` pre-fills the search input.

### Examples

```bash
# Start TUI search
ref search -t

# Start with pre-filled query
ref search -t "machine learning"
ref search --tui "author:Smith"
```

## Behavior

### Search Input

- User types query in real-time
- Results update as user types (with 200ms debounce)
- Supports all existing query syntax (field prefixes, phrases, etc.)
- See `spec/features/search.md` for query syntax

### Results Display

Display format (detailed view):

```
? Search references: [user-input]
❯ [1] Smith, J., & Doe, A. (2020)
        Machine learning in medicine: A comprehensive review
        DOI: 10.1000/example | PMID: 12345678
  [2] Johnson, B. (2019)
        Deep learning approaches for medical imaging
        DOI: 10.1000/example2
  [ ] [3] Chen, L., et al. (2021)
        Neural networks in clinical practice
        PMCID: PMC1234567
```

**Display elements:**
- Checkbox state: `❯` (cursor), `◉` (selected), `◯` (unselected)
- Index number in brackets
- Authors (truncated if >3: "First, Second, et al.")
- Year in parentheses
- Title (truncated to fit terminal width)
- Identifiers: DOI, PMID, PMCID, ISBN (first available)

**Display limit:** 20 items (configurable)

### Navigation

| Key | Action |
|-----|--------|
| `↑` / `↓` | Move cursor |
| `Space` | Toggle selection |
| `a` | Select all visible |
| `i` | Invert selection |
| `Enter` | Open action menu |
| `Esc` / `Ctrl+C` | Cancel and exit |

### Action Menu

After pressing Enter with selection, the action menu is displayed. Available actions
vary based on the number of selected entries: single-entry selection shows additional
actions not available for multiple entries.

#### Single Entry Selected

```
? Action for 1 selected reference:
❯ Show details
  Citation key (Pandoc)
  Cite
  Cite (choose style)
  Open URL
  Open fulltext
  Edit reference
  Manage attachments
  Export (choose format)
  Remove
  Cancel
```

The "Citation key" label shows the current format from `config.citation.defaultKeyFormat`:
- `"pandoc"` → `Citation key (Pandoc)`
- `"latex"` → `Citation key (LaTeX)`

#### Multiple Entries Selected

```
? Action for 3 selected references:
❯ Citation keys (Pandoc)
  Cite
  Cite (choose style)
  Edit references
  Export (choose format)
  Remove
  Cancel
```

#### Output Format Submenu

When "Export (choose format)" is selected:

```
? Output format:
❯ IDs (citation keys)
  CSL-JSON
  BibTeX
  YAML
  Cancel
```

#### Action Categories

**Output actions** — generate text to `stdout`, then exit:

| Action | Output |
|--------|--------|
| Show details | `ref show` pretty format for the selected reference (single only) |
| Citation key | Pandoc: `@id` (single), `@id1; @id2` (multi). LaTeX: `\cite{id}` (single), `\cite{id1,id2}` (multi) |
| Cite | Formatted citations using `config.citation.defaultStyle` |
| Cite (choose style) | Prompt for style, then generate |
| Export IDs | Citation keys, one per line |
| Export CSL-JSON | JSON array of selected references |
| Export BibTeX | BibTeX entries |
| Export YAML | YAML formatted references |

**Side-effect actions** — perform an operation, then exit:

| Action | Behavior | Selection |
|--------|----------|-----------|
| Open URL | Open DOI/PubMed page in browser | Single only |
| Open fulltext | Open fulltext file in system viewer | Single only |
| Manage attachments | Open attachment directory, then sync | Single only |
| Edit reference(s) | Open editor with selected items | Single & multi |
| Remove | Delete with confirmation prompt. Attached files are kept and their location is reported | Single & multi |

**Other:**

| Action | Behavior |
|--------|----------|
| Cancel | Return to search screen |

#### Action Execution Flow

All actions exit the TUI after execution:

1. User selects action from menu
2. TUI exits (alternate screen restored)
3. Action is executed:
   - **Output actions**: result written to `stdout`
   - **Side-effect actions**: operation performed with output to `stderr`
4. Process terminates

### Output

- Output actions send result to `stdout`
- Side-effect actions send status messages to `stderr`
- Suitable for piping: `ref search -t | xargs ref cite`

## Technical Specifications

### Search Logic

Reuses existing search implementation:
- `tokenize()` from `src/features/search/tokenizer.ts`
- `search()` from `src/features/search/matcher.ts`
- `sortByRelevance()` from `src/features/search/sorter.ts`

No modifications to existing search logic required.

### Debounce

- 200ms delay before executing search
- Prevents excessive re-searches during typing
- Cancels pending search on new input

### Caching

- Cache `library.getAll()` results during TUI session
- Invalidate cache on session end
- No file system watching during TUI mode

### TTY Requirement

- **Requires TTY** for interactive prompts
- Non-TTY environment: Exit with error code 1

```bash
# Works
ref search -t

# Error: "TUI mode requires a TTY"
echo "query" | ref search -t
ref search -t > output.txt
```

## Configuration

### Config File

```toml
[cli.tui]
limit = 20              # Maximum displayed results
debounce_ms = 200       # Debounce delay in milliseconds
clipboard_auto_copy = false  # Auto-copy TUI output to clipboard
```

### Defaults

| Setting | Default | Description |
|---------|---------|-------------|
| `limit` | 20 | Maximum results displayed |
| `debounce_ms` | 200 | Search debounce delay |
| `clipboard_auto_copy` | `false` | Auto-copy output to system clipboard |

### Clipboard Auto-Copy

When `clipboard_auto_copy = true`, output from TUI actions is automatically copied to the system clipboard in addition to stdout.

**Three-layer control** (highest priority first):
1. CLI flag: `--clipboard` / `--no-clipboard` (applies to all commands)
2. Environment variable: `REFERENCE_MANAGER_CLIPBOARD_AUTO_COPY=1` (applies to all commands)
3. Config: `cli.tui.clipboard_auto_copy` (TUI output only)

Clipboard detection order: `pbcopy` (macOS) → `clip.exe` (WSL) → `wl-copy` (Wayland) → `xclip` (X11). If no clipboard command is available, a warning is shown on stderr and the command continues normally.

## Error Handling

| Condition | Behavior |
|-----------|----------|
| Non-TTY environment | Error exit (code 1) |
| Empty library | Show message, allow input |
| No results | Show "No matches found" |
| Search error | Display error, continue session |

## Future Extensions

Not in current scope, may be added later:

- **Buffer mode**: Accumulate selections across multiple searches
- **Preview pane**: Show full reference details
- **Configurable default action**: Skip action menu
- **Custom display format**: Configure which fields to show
- **Keyboard shortcuts**: Direct actions without menu (e.g., `c` for cite)
- **Open specific attachment**: Open a specific attached file (not just directory)

## Dependencies

- **React Ink**: Declarative terminal UI framework
- **ink-ui**: Component library for Ink
- See `spec/decisions/ADR-014-use-react-ink-for-tui.md`

## Related

- `spec/features/search.md` - Search query syntax
- `spec/features/pagination.md` - Sorting and limits
- `spec/architecture/cli.md` - CLI commands

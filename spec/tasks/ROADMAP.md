# ROADMAP

This document tracks development progress and task management for reference-manager.

For completed features and changes, see [CHANGELOG.md](../../CHANGELOG.md).

For detailed specifications, see [spec/](../).

## Task Management

### File Naming Convention

```
YYYYMMDD-##-feature-name.md
```

- **YYYYMMDD**: Task creation date
- **##**: Sequential number within the same day (01, 02, ...)
- **feature-name**: Kebab-case feature description

Example: `20260106-01-citation-clipboard.md`

### Workflow

1. Create task file from `_template.md`
2. Place in `spec/tasks/` (active tasks)
3. Create git worktree for implementation (see `spec/meta/development-process.md`)
4. Follow TDD process for implementation
5. On completion, move to `spec/tasks/completed/`

### Directory Structure

```
spec/tasks/
├── ROADMAP.md           # This file (progress tracking)
├── _template.md         # Task template
├── YYYYMMDD-##-name.md  # Active tasks
└── completed/           # Completed tasks
    └── YYYYMMDD-##-name.md
```

---

## Before Implementation

**Always read [`spec/meta/development-process.md`](../meta/development-process.md) before starting any implementation work.**

This document defines the workflow including TDD process, quality checks, and commit guidelines.

---

## Completed Phases

- **Phase 1-5**: Core functionality, CLI commands, Server, Build & Distribution
- **Phase 6**: Citation Generation (cite command)
- **Phase 7**: Multi-Format Import (add command with BibTeX, RIS, DOI, PMID support)
- **Phase 8**: Operation Integration (unified operations pattern)
- **Phase 9**: Server Mode Performance Optimization (ExecutionContext pattern)
- **Phase 10**: Full-text Management (attach, get, detach commands)
- **Phase 11**: Search Enhancements (uppercase matching, author given name, tags)
- **Phase 12**: MCP Server (stdio server, ILibrary interface, ILibraryOperations pattern)
- **Phase 13**: MCPB Publishing (manifest.json, release workflow, bundle creation)
- **Phase 14**: ISBN Support (detection, fetching, caching, duplicate detection, idType API)
- **Phase 15**: MCP ILibraryOperations Pattern (unified MCP tool implementation)
- **Phase 16**: Pagination and Sorting (sort/limit/offset for list and search commands)
- **Phase 17**: Shell Completion (Bash/Zsh/Fish auto-completion using tabtab)
- **Phase 18**: Interactive Search (Issue #16, real-time filtering with Enquirer)
- **Phase 19**: Fulltext Open Command (open PDF/Markdown with system default app)
- **Phase 20**: Update Command --set Option (inline field updates for update command)
- **Phase 21**: Search & Export Enhancements (search ID field, export command, edit command)
- **Phase 22**: Interactive ID Selection (fallback to interactive search for ID selection)
- **Phase 23**: Config Command (show/get/set/unset/list-keys/path/edit subcommands)
- **Phase 24**: CLI Option Consistency (unified input/output options, --tui, config keys)
- **Phase 25**: Attachments Architecture (per-reference directories, roles, attach command)
- **Phase 26**: React Ink Migration (replaced Enquirer with React Ink for all TUI)
- **Phase 27**: Update Change Detection (change details, accurate update/edit reporting)
- **Phase 28**: Edit/Update ID Collision Auto-Resolution
- **Phase 30a**: Citation Key Output Format (Pandoc/LaTeX key flags, config, TUI action)
- **Phase 30b**: URL Command (url resolution, ref url command with type filters and browser opening)
- **Phase 29**: Edit Validation Pipeline (two-stage validation, error annotation, retry loop)
- **DevOps**: workmux Integration (parallel agent orchestration with tmux)
- **Phase 30c**: TUI Action Menu Enhancement (dynamic actions, output submenu, side-effect actions, --config fix)
- **Phase 31**: Clipboard Support (clipboard auto-copy, --clipboard/--no-clipboard, env var, config, win32 support)
- **Phase 32a**: Root Command Default TUI Search (`ref` → TUI search on TTY, help on non-TTY)
- **Phase 33**: Sync Interactive Role Assignment (context-based role suggestion, interactive prompt, rename support)
- **Phase 34**: Fulltext Retrieval (OA Discovery & Download, `fulltext discover/fetch/convert`, `add --fetch-fulltext`)
- **Phase 35**: Resource Indicators (emoji indicators 📄📝📎🔗🏷 in pretty format and TUI interactive mode)
- **Phase 36**: Fulltext Preferred Type (configurable preferred type with 3-layer priority: config < env < CLI)
- **Phase 37**: TUI Indicator & Meta Line Improvements (text labels, formatSource, shared choice-builder, formatIdentifiers consolidation)
- **Phase 38**: CLI Help Enhancement (search help with query syntax, fields, case sensitivity, examples)
- **Phase 38**: Check Command (retraction/concern/version detection via Crossref & PubMed)
- **Phase 39**: Check Command — Metadata Comparison (title/author similarity, metadata drift detection, fix actions)
- **Phase 39**: Fulltext Get Multi-ID Support (variadic identifiers, JSON output format)
- **Phase 40**: Fulltext Fetch Failure Diagnostics (checkedSources, skipped, attempts, actionable hints)
- **Phase 41**: CslCustomSchema Type Refinement (typed `attachments`, `check`, `arxiv_id` fields, z.infer unification, cast removal)
- **Phase 42**: arXiv ID Import Support (detection, normalization, Atom API fetch, cache, rate limiter, importer, fulltext discovery, duplicate detection)

See [CHANGELOG.md](../../CHANGELOG.md) for details on implemented features.

---

## Active Tasks

### Fix: Server auto-start fails with bun-compiled binary (#81)

`startServerDaemon` constructs incorrect spawn arguments for bun-compiled binaries because `process.argv[1]` is the executable path (not a script path). Extract a shared `buildCliSpawnArgs` utility that detects the runtime and builds correct arguments.

- Task: `spec/tasks/completed/20260309-01-fix-server-autostart-bun-binary.md`
- Status: Done (PR #82)

### Phase 43: Fulltext Get --stdout Auto-Select Markdown (#77)

When `--stdout` is used without `--pdf`/`--markdown`, auto-select markdown content for output. If only PDF exists, report guidance on stderr.

- Task: `spec/tasks/completed/20260308-01-fulltext-get-stdout-auto-markdown.md`
- Status: Done (PR #78)

### Phase 44: Single-Binary Distribution (#79)

Provide single-binary distribution via `bun build --compile` and an installer script. Removes Node.js dependency, simplifies installation to `curl | bash`, and improves accessibility in PATH-restricted environments.

- Task: `spec/tasks/completed/20260308-02-single-binary-distribution.md`
- Status: Done (PR #80)

### Phase 45: PDF-to-Markdown Conversion

Extend `fulltext convert` to support PDF input using external CLI tools (marker, docling, mineru, pymupdf). Includes a pluggable custom converter system where users can register any CLI tool or script via configuration.

- Task: `spec/tasks/completed/20260317-01-pdf-to-markdown-convert.md`
- ADR: `spec/decisions/ADR-016-pdf-to-markdown-external-converters.md`
- Spec: `spec/features/fulltext-retrieval.md` (PDF Converter section)
- Status: Done (PR #83)

### Phase 46: Show Command (#84)

Add `ref show <id>` command for comprehensive single-reference detail view. Provides normalized, agent-friendly output with fulltext paths and attachment info — analogous to `git show` or `docker inspect`.

- Task: `spec/tasks/completed/20260317-02-show-command.md`
- Spec: `spec/features/show.md`
- Status: Done (PR #85)

### Phase 47: Install Skills Command & AI Agent Onboarding

Add `ref install --skills` command that installs Agent Skills (SKILL.md) for AI coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor, etc.). Skills are placed in `$PWD/.agents/skills/ref/` (standard path) with a symlink/junction at `$PWD/.claude/skills/ref` for Claude Code. Also creates `llms-install.md` for agent-guided onboarding via raw GitHub URL.

- Task: `spec/tasks/completed/20260325-01-install-skills-command.md`
- Status: Done (PR #86)

### Phase 48: URL Import — Phase 1 (Core Pipeline)

Import web pages as references via `ref add <URL>`. Core pipeline: URL/PubMed URL detection, Playwright + system Chrome page fetching, basic metadata (title, URL, accessed, type: webpage), Readability + Turndown Markdown fulltext, MHTML/HTML archiving, `archive` attachment role, `--archive-format`/`--no-archive` options, config.

- Task: `spec/tasks/completed/20260330-01-url-import-phase1.md`
- Spec: `spec/features/url-import.md`
- Status: Done (PR #87)

### Phase 49: URL Import — Phase 2 (Metadata Extraction)

Enhance URL import with full metadata extraction: JSON-LD (Schema.org), citation_* meta tags, Dublin Core, Open Graph. Auto-infer CSL type from JSON-LD `@type` (Legislation, Report, Article, etc.).

- Task: `spec/tasks/20260330-02-url-import-phase2.md`
- Spec: `spec/features/url-import.md`
- Status: Done (PR #88)

### Fix: Server Mutation Persistence (#93)

Server mutations are not persisted to `library.json` — data lives only in memory until lost. POST `/api/references/` lacks `save()`, shutdown doesn't flush, `server stop` doesn't signal the process.

- Task: `spec/tasks/completed/20260417-01-server-persistence-fix.md`
- Status: Done (PR #94)

### Phase 50: Self-Upgrade UX (#95)

Single-binary users have no built-in way to discover new releases. Add a non-intrusive version-check notification and a `ref upgrade` subcommand that detects the install method (single binary / npm global / dev) and upgrades appropriately. Two-stage rollout: notification first, `ref upgrade` second.

- Task: `spec/tasks/completed/20260420-01-self-upgrade.md`
- Spec: `spec/features/self-upgrade.md`
- Status: Done (Stage 1: PR #96, Stage 2: PR #97 closes #95)

### Fix: Upgrade Hardening (#101)

Harden self-upgrade: update-check fetch timeout (3s notifier / 30s explicit upgrade), atomic binary replacement on Unix, SHA256SUMS checksum verification, semver-aware update notification.

- Task: `spec/tasks/completed/20260712-01-upgrade-hardening.md`
- Status: Done (PR #103, closes #101)

### Refactor: Rename Duplicate normalizeIsbn Functions (#12)

Rename the two same-named `normalizeIsbn` functions for clarity: `parseIsbnInput` (import parsing) and `normalizeIsbnForComparison` (duplicate comparison). Pure rename, no behavior change.

- Task: `spec/tasks/completed/20260712-02-rename-normalize-isbn.md`
- Status: Done (PR #104, closes #12)

### Fix: `ref export` emits `keyword` as array — invalid CSL-JSON (#106)

`ref export -o json/yaml` could emit `keyword` as a JSON array (invalid CSL-JSON; spec expects a `"; "`-separated string), breaking pandoc/citeproc on the whole file. `formatExportOutput` bypassed the storage serializer's keyword normalization. Extracted reusable `toSerializableCslItem`/`toSerializableCslLibrary` helpers from `serializer.ts` and applied them to export JSON/YAML output (single-object and array shapes); BibTeX unaffected.

- Task: `spec/tasks/completed/20260724-01-fix-export-keyword-array.md`
- Status: Done (PR #107, closes #106)

### Fix: `config/loader.test.ts` is not isolated from the user-level config file (#105)

`src/config/loader.test.ts` read the developer's real `~/.config/reference-manager/config.toml`,
so default-value assertions failed on any machine that has one. All calls now route through a
`loadTestConfig()` helper that pins `userConfigPath` to a non-existent path in the per-test temp
directory, and every environment variable the loader reads is cleared before each test.

- Task: `spec/tasks/completed/20260807-01-isolate-config-loader-tests.md`
- Status: Done (PR #109, closes #105)

### Phase 51: Superseded References (#108)

Record that a reference should no longer be cited, and where to cite instead, without deleting it
— deleting would leave an unresolvable key in any manuscript that already cites it. Three parts:

- PR-1: `custom.superseded_by` (successor's uuid), `ref deprecate`, reference-time stderr
  warnings, `list --include-superseded` (PR #110)
- PR-2: `ref duplicates [--by ...] [--fix]` retroactive scan (PR #112)
- PR-3: `check --fix` action adding the published version as a new record and marking the old one
  (PR #113)

- Task: `spec/tasks/completed/20260807-02-superseded-pointers.md`
- Spec: `spec/features/superseded.md`
- Status: Done (closes #108)

---

## Next Steps

See "Lock and Reload on Every Write; Remove the HTTP and MCP Servers" below.

---

## Future Phases

### Phase 32: Advanced Features

Additional features beyond core functionality:

- Citation graph visualization
- Duplicate detection improvements
- Advanced search operators
- Tag management commands (add/remove tags)
- Note-taking integration
- LSP integration for text editors

---

## Contributing

When planning new features:

1. Create specification in `spec/features/`
2. Create ADR if architectural decision is needed in `spec/decisions/`
3. Create task file from `_template.md` in this directory
4. Follow TDD process (see `spec/guidelines/testing.md`)
5. Update CHANGELOG.md when complete
6. Move task file to `completed/`
### Fix: File Watcher Polling Fallback for Cloud-Synced Libraries

Server/MCP mode watches `library.json` with native FS events only, so changes synced from another
PC via OneDrive (especially through a WSL drvfs mount) are never noticed and the in-memory library
diverges from disk. Add an always-on `fs.stat` polling fallback to `FileWatcher`, expose
`watch.use_polling` for mounts where native watching fails outright, and forward `pollIntervalMs`
from MCP.

- Task: `spec/tasks/completed/20260911-01-file-watcher-polling-fallback.md`
- Spec: `spec/features/file-monitoring.md`
- Status: Done (PR #117)

### Fix: Library Data Safety (#121, #122, #125, #126, #127, #128, #134)

Changes could be lost, or the whole library made unreadable, without a warning.

- `null` in an update removes the field; saves are validated first (#121)
  - Task: `spec/tasks/completed/20261221-01-update-null-values.md`
  - Status: Done (PR #123)
- MCP `remove` saves the file (#126)
  - Task: `spec/tasks/completed/20261221-03-mcp-remove-save.md`
  - Status: Done (PR #129)
- BibTeX, RIS and NBIB entries with keywords can be imported (#127)
  - Task: `spec/tasks/completed/20261221-03-import-keywords.md`
  - Status: Done (PR #130)
- Unknown keys of authors, dates, attachments and check results are kept (#128)
  - Task: `spec/tasks/completed/20261221-03-preserve-unknown-fields.md`
  - Status: Done (PR #131)
- Saves and reloads run one at a time, so a change reported as successful stays in the file (#125)
  - Task: `spec/tasks/completed/20261221-04-serialize-saves.md`
  - Status: Done (PR #132)
- `library.json` is backed up before every write; a failed backup is reported (#122)
  - Task: `spec/tasks/completed/20261221-02-library-backup.md`
  - Status: Done (PR #124)
- Removing a reference deletes its attachments with `--force`, or keeps them and reports where they are (#134)
  - Task: `spec/tasks/completed/20261221-05-remove-attachments.md`
  - Status: Done (PR #137)

### Lock and Reload on Every Write; Remove the HTTP and MCP Servers (#135, #133)

Simultaneous `ref` processes must not remove each other's changes. See
`spec/decisions/ADR-018-lock-and-reload-on-every-write.md`, section 8, for scope and acceptance.
Nothing is released from `main` between step 2 and step 5.

- Step 1: lock module, Node versions
  - Task: `spec/tasks/completed/20261221-06-library-lock.md`
  - Status: Done (PR #139)
- Step 2: remove MCP
  - Task: `spec/tasks/completed/20261221-06-remove-mcp.md`
  - Status: Done (PR #140)
- Step 3a: `Library.write()` for all writes, CLI without a server (closes #133)
  - Task: `spec/tasks/completed/20261221-07-locked-writes.md`
  - Status: Done (PR #141)
- Step 3b: delete unreachable server code
  - Task: `spec/tasks/completed/20261222-02-remove-server.md`
  - Status: Done (PR #144)
- Step 4: remaining changes computed under the lock
  - Task: `spec/tasks/completed/20261222-03-changes-under-lock.md`
  - Status: Done (PR #150)
- Step 5: attachment files
  - Task: `spec/tasks/completed/20261222-04-attachment-files.md`
  - Status: Done (PR #151)

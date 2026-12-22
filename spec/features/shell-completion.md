# Shell Completion

## Purpose

Provide intelligent shell auto-completion for CLI commands to improve user productivity:
- **Command discovery**: Quickly find available subcommands
- **Option recall**: No need to memorize all flags
- **ID completion**: Dynamically complete reference IDs from the library

## Scope

- **Interfaces**: CLI only
- **Shells**: Bash, Zsh, Fish
- **Dependency**: `tabtab` npm package

## Command

```bash
ref completion [action]
```

| Action | Description |
|--------|-------------|
| `install` (default) | Install shell completion |
| `uninstall` | Remove shell completion, for every shell that has it |

### Examples

```bash
# Install completion
ref completion
ref completion install

# Remove completion
ref completion uninstall
```

## Completion Targets

### Subcommands

First positional argument completes available subcommands:

```bash
ref <TAB>
# → list search add remove update cite fulltext completion
# Hidden commands (removed ones such as mcp and server) are not offered
```

### Global Options

Available after any subcommand:

```bash
ref list --<TAB>
# → --help --version --config --library --quiet --verbose --log-level --no-backup --backup-dir
```

### Command-Specific Options

Each command provides its specific options:

| Command | Completable Options |
|---------|---------------------|
| `list` | `--json`, `--ids-only`, `--uuid`, `--bibtex`, `--sort`, `--order`, `--limit`, `-n`, `--offset` |
| `search` | Same as `list` |
| `add` | `--stdin`, `--link` |
| `remove` | `--force`, `--uuid` |
| `update` | `--field`, `--uuid` |
| `cite` | `--style`, `--csl-file`, `--locale`, `--format`, `--in-text`, `--uuid` |
| `config` | Subcommands: `show`, `get`, `set`, `unset`, `list-keys`, `path`, `edit` |
| `fulltext` | Subcommands: `attach`, `get`, `detach` |

### Option Values

Context-aware value completion:

| Option | Completable Values |
|--------|-------------------|
| `--sort` | `created`, `updated`, `published`, `author`, `title`, `relevance` (search only) |
| `--order` | `asc`, `desc` |
| `--format` (cite) | `text`, `html`, `rtf` |
| `--style` | `apa`, `vancouver`, `chicago-author-date`, `harvard1`, `ieee`, `mla` |
| `--log-level` | `silent`, `info`, `debug` |
| `config <subcmd>` | `show`, `get`, `set`, `unset`, `list-keys`, `path`, `edit` |
| `fulltext <subcmd>` | `attach`, `get`, `detach` |

### Dynamic ID Completion

Reference IDs are dynamically loaded from the library:

```bash
ref cite <TAB>
# → smith2023  jones2024-rna  wang2023-crispr ...

ref remove <TAB>
# → (same as above)

ref update <TAB>
# → (same as above)

ref fulltext get <TAB>
# → (same as above)
```

#### Completion Format

ID completions include brief context (Zsh/Fish):

```
smith2023:RNA interference mechanisms
jones2024:CRISPR applications in...
```

#### Commands Supporting ID Completion

| Command | Argument Position |
|---------|-------------------|
| `cite` | All positional arguments |
| `remove` | First positional argument |
| `update` | First positional argument |
| `fulltext get` | First positional argument |
| `fulltext attach` | First positional argument |
| `fulltext detach` | First positional argument |

## Implementation

### Library

- **Package**: `tabtab` (v3.x)
- **Why tabtab**:
  - Dynamic completion via Node.js execution
  - Battle-tested (used by npm, pnpm)
  - No external binary dependency for users

### Completion Flow

```
User types: ref cite sm<TAB>
              │
              ▼
    Shell invokes: ref completion
    with COMP_LINE="ref cite sm"
              │
              ▼
    Node.js process starts
              │
              ▼
    Parse completion context
              │
              ▼
    Load library (if ID completion)
              │
              ▼
    Filter and output candidates
              │
              ▼
    Shell displays matches
```

### Modules

```
src/cli/
├── completion.ts       # Completion logic
└── index.ts            # Register completion command
```

See: `src/cli/completion.ts`

## Performance

### Considerations

| Concern | Mitigation |
|---------|-----------|
| Node.js startup | ~100-300ms overhead (acceptable) |
| Library loading | tabtab caches for 5 minutes |
| Large libraries | Limit ID candidates to 100 |

### Caching

tabtab provides built-in result caching:
- Cache key: Full command line (e.g., `ref cite sm`)
- Cache TTL: 5 minutes
- Invalidation: Automatic after TTL

## Shell Setup

### Installation Location

| Shell | Configuration File |
|-------|-------------------|
| Bash | `~/.bashrc` or `~/.bash_profile` |
| Zsh | `~/.zshrc` |
| Fish | `~/.config/fish/config.fish` |

### Added Content

Single line is added to source the completion script:

```bash
# tabtab source for ref package
[ -f ~/.config/tabtab/ref.bash ] && source ~/.config/tabtab/ref.bash
```

### Interactive Install

`ref completion` asks on stderr, with its own prompts (`readAnswer`), not tabtab's: at the end of input
that one never ends, and loops in the Bun binary (#158).

```
Which shell do you use?
  1) bash (default)
  2) zsh
  3) fish
Enter number: 
Add completion to ~/.bashrc? (Y/n) 
```

- The default shell is that of `$SHELL` (bash if it is none of the three); a name is accepted too
- Answering `n` asks for another file, which must be an absolute path (`~/` allowed); empty cancels
- An unknown answer is asked again
- Ctrl+D or Ctrl+C at any question, or an empty other file, cancels: `Cancelled.`, exit code 2 (user
  cancelled, as `remove`; not 130), nothing written
- Then tabtab's installer writes the files. It chooses the script (`ref.bash`, `ref.zsh`, `ref.fish`) by
  `$SHELL`, so `$SHELL` names the chosen shell while it runs, and is restored after it (#178). When
  `$SHELL` is another shell, it says so on stderr: `Installing completion for fish, while $SHELL is bash.`
- It needs a terminal: when stdin is not one (a file, a pipe, `/dev/null`), it asks nothing and exits
  with 1: `Error: ref completion install needs a terminal, ...` (`ref completion` when typed so)

### Uninstall

`ref completion uninstall` removes the completion of every shell that has a script of `ref` in
`~/.config/tabtab` (`ref.bash`, `ref.zsh`, `ref.fish`), not only that of `$SHELL` (#178). tabtab removes the
line that loads it from the default file of that shell (`~/.bashrc`, `~/.zshrc`,
`~/.config/fish/config.fish`); a line added to another file stays, and then loads nothing. With none
installed, it says `Shell completion for ref is not installed.` and exits with 0. tabtab's closing line names
the shell: `=> Uninstalled completion for ref in fish`.

## Error Handling

| Scenario | Behavior |
|----------|----------|
| Library not found | Return empty completions (no error) |
| Library read error | Return empty completions (no error) |
| tabtab install fails | Show error message, exit code 1 |
| tabtab uninstall fails for a shell | `Error: could not uninstall completion for <shell>: <file> does not exist` (the reason in words, not Node's `ENOENT`), exit code 1; the other shells are still done |
| `install` without a terminal | Error message, exit code 1, asks nothing |
| `install` cancelled (Ctrl+D, Ctrl+C) | `Cancelled.`, exit code 2 |
| Unsupported shell | tabtab handles gracefully |

Completion errors are silent to avoid disrupting the user's workflow.

## Edge Cases

| Scenario | Behavior |
|----------|----------|
| Empty library | No ID completions offered |
| Very long ID | Truncate display, complete full ID |
| Special characters in ID | Properly escaped by tabtab |
| No config file | Use defaults, still complete commands |

## Configuration

No configuration needed. Shell completion uses the same config resolution as other commands.

## CLI Examples

```bash
# Install (interactive shell selection)
ref completion

# Tab completion examples after installation
ref <TAB>                    # Shows: list search add remove ...
ref list --<TAB>             # Shows: --json --sort --limit ...
ref list --sort <TAB>        # Shows: created updated published ...
ref cite <TAB>               # Shows: smith2023 jones2024 ...
ref cite smith<TAB>          # Shows: smith2023 smith2024-review
ref fulltext <TAB>           # Shows: attach get detach
ref fulltext get <TAB>       # Shows: (reference IDs)

# Uninstall
ref completion uninstall
```

## Related

- `spec/architecture/cli.md` - CLI command structure
- `spec/features/pagination.md` - Sort field names
- `spec/features/citation.md` - Citation styles

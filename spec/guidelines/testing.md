# Testing & Quality

## Test Framework

- Test framework: **vitest**
- Test command: `npm test` (non-watch mode, for CI and verification)
  - Non-watch mode is set in `vitest.config.ts` with `watch: false`
- Watch mode: `npm run test:watch` (interactive watch mode, for development)
  - Explicitly uses `--watch` flag to override config
- Run tests through the npm scripts (`npm run test:unit -- <file>`, `npm run test:e2e -- <file>`), not
  `npx vitest` without `--project` (blocked for Claude Code by `.claude/hooks/validate-vitest.sh`)
- Projects (`vitest.workspace.ts`): `unit` (`npm test`), `e2e` (`*.e2e.test.ts`, `npm run test:e2e`),
  `remote` (`*.remote.test.ts`, network, `npm run test:remote`); each runs only its own files
  - The projects extend `vitest.config.ts`, and extending joins arrays: keep `include` and `exclude` out of
    the base config, in the projects only (checked by `src/test-projects.test.ts`)

## Test-Driven Development (TDD) Workflow

All implementations MUST follow the TDD (Red-Green-Refactor) cycle:

### Step 1: Write Tests First (Red)
1. Create test file: `<module>.test.ts`
2. Write comprehensive test cases covering:
   - Normal cases
   - Edge cases
   - Error cases
   - Fallback behavior
3. Ensure tests are thorough and clear

### Step 2: Create Empty Implementation (Red)
1. Create implementation file: `<module>.ts`
2. Define function signatures with empty implementations:
   ```typescript
   export function myFunction(param: string): string {
     throw new Error("Not implemented");
   }
   ```
3. Export all required functions/classes

### Step 3: Verify Tests Fail (Red)
1. Run tests: `npm test -- <test-file>`
2. Confirm all tests fail with "Not implemented" errors
3. This ensures tests are actually testing the implementation

### Step 4: Implement (Green)
1. Implement the actual logic
   - **When importing already-implemented files**: verify parameter and return types before usage,
     with the agent's LSP tool where it has one (hover, go to definition), otherwise by reading the source
2. Run tests: `npm test -- <test-file>`
3. Iterate until all tests pass

### Step 5: Refactor (if needed)
1. Clean up code while keeping tests green
2. Verify tests still pass after refactoring

### Step 6: Quality Checks (Green)
After implementation is complete and all tests pass:

1. **Type check**: `npm run typecheck`
   - Ensure no TypeScript errors
2. **Lint**: `npm run lint`
   - Fix any linting issues
3. **Format**: `npm run format`
   - Apply consistent code formatting

All quality checks must pass before considering the implementation complete.

## Example TDD Session

```bash
# 1. Write tests
vim src/core/example.test.ts

# 2. Create empty implementation
vim src/core/example.ts

# 3. Verify tests fail (Red)
npm test -- example.test.ts
# Expected: All tests fail with "Not implemented"

# 4. Implement logic
vim src/core/example.ts

# 5. Verify tests pass (Green)
npm test -- example.test.ts
# Expected: All tests pass

# 6. Run all tests to ensure no regressions
npm test

# 7. Quality checks
npm run typecheck  # Type checking
npm run lint       # Linting
npm run format     # Code formatting
```

## Manual Verification

Some features require CLI-level verification beyond unit/integration tests.
When a task includes a **Manual Verification** section, follow the pattern below.

### Pattern

1. **Generate dummy data** using `test-fixtures/generate-dummy-library.mjs`
2. **Build** with `npm run build`
3. **Create a verification shell script** in `test-fixtures/test-<feature>.sh`
4. **Run the script** and confirm all assertions pass

### Verification Script Structure

```bash
#!/bin/bash
# test-fixtures/test-<feature>.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
source "$SCRIPT_DIR/lib/isolation.sh" # sets TEST_DIR and CONFIG; see Guidelines
LIBRARY_FILE="$TEST_DIR/library.json"
ref() { node "$PROJECT_DIR/bin/cli.js" --config "$CONFIG" --library "$LIBRARY_FILE" "$@"; }

PASS=0; FAIL=0
pass() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; echo "        $2"; }

# --- Setup ---
node "$SCRIPT_DIR/generate-dummy-library.mjs" "$LIBRARY_FILE" 40

# --- Tests ---
echo "=== Test N: description ==="
OUTPUT=$(ref <command> 2>&1 || true)
if echo "$OUTPUT" | grep -q '<expected>'; then
  pass "description"
else
  fail "description" "$OUTPUT"
fi

# JSON assertion example (using node inline):
# JSON_OUT=$(ref <command> -o json 2>/dev/null || true)
# if echo "$JSON_OUT" | node -e "
#   const d=[];process.stdin.on('data',c=>d.push(c));
#   process.stdin.on('end',()=>{
#     const o=JSON.parse(d.join(''));
#     process.exit(<condition> ? 0 : 1);
#   })
# "; then pass "..."; else fail "..." "$JSON_OUT"; fi

# --- Summary (lib/isolation.sh removes TEST_DIR on exit) ---
echo ""; echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -gt 0 ] && exit 1 || exit 0
```

### Guidelines

- **Non-TTY tests** (update, add, remove, etc.) can be fully automated in the script
- **TTY-required tests** (edit with EDITOR, search -t, etc.) should be documented as
  manual steps in the task file, with a note that they require a real terminal
- **Every script sources `test-fixtures/lib/isolation.sh`** before it runs `ref`, and sets no trap of
  its own (#155). The file makes `TEST_DIR` (removed on exit) and `CONFIG` (backups and attachments in
  `TEST_DIR`), and:
  - points `HOME`, the XDG directories, `TMPDIR` and the Windows ones into `TEST_DIR`, so that `ref`
    finds no config, library or cache of the user
  - changes to `TEST_DIR`: `ref` reads `.reference-manager.config.toml` in the working directory. Use
    absolute paths (`$SCRIPT_DIR`, `$PROJECT_DIR`) after it, and `cd` only within `TEST_DIR`
  - writes the paths in `$CONFIG` as Windows ones in Git Bash (`native_path`, with `cygpath -m`)
  - points **`REFERENCE_MANAGER_LOCK_DIR`** into `TEST_DIR`: the default lock directory is the real
    one whatever `HOME` is
  - exports **`REFERENCE_MANAGER_NO_OPEN=1`**, so that `fulltext open`, `attach open`, `url --open` and
    the like start no application (on WSL, `wslview` hands files to Windows), and
    `REFERENCE_MANAGER_NO_UPDATE_CHECK=1`
  - unsets the caller's `REFERENCE_MANAGER_*` settings, e-mail addresses and API keys, and
    `REF_SKIP_TTY_CHECK` (it pretends to have a terminal and changes what non-TTY checks test)
- **Every `ref` gets `--config "$CONFIG"` and `--library <file in TEST_DIR>`** all the same; do not
  choose the library with `REFERENCE_MANAGER_LIBRARY`. Commands printed for manual steps use a
  temporary config and library, too
- `src/test-isolation.test.ts` runs `lib/isolation.sh` and checks every script; `vitest.isolation.ts`
  does the same for vitest
- A script that needs the network (e.g. `test-check-metadata.sh`, Crossref) says so in its header
- Scripts live in `test-fixtures/` and are not gitignored
- Dummy data generator: `node test-fixtures/generate-dummy-library.mjs [path] [count]`

## Documentation Examples

Users and AI agents copy the commands of the Agent Skills (`src/cli/commands/install/skill-templates/`),
`README.md`, `README_ja.md` and `llms-install.md` as they are (#170, #171), so they are tested. The rules
are in `test-fixtures/doc-examples.ts`:

- **Examples**: each `ref` of the lines of fenced blocks marked `bash`, `sh` or `shell`, also after
  `VAR=value`, `do`, `then`, `time`, `sudo` or `xargs …`, inside `$(…)` and in a subshell `(…)` (with
  the directory of a `cd` before it on the line; a `cd` in a subshell ends with it); and inline code outside blocks that starts with
  `ref ` (`\|` in a table row is `|`). A fenced block without that mark (output, a session with `$`) is
  not checked
- **Placeholders** (`<id>`, `<key>`, …) get the values of `PLACEHOLDERS`; add a new one there. A line
  with `<TAB>` and `ref <command> …` are skipped
- **Parse** (`src/doc-examples.test.ts`): every example goes through the real Commander program with its
  actions replaced; unknown commands and options, bad values and excess arguments fail. Inline code
  may leave out required arguments (it names a command)
- **Run** (`src/doc-examples.e2e.test.ts`): block examples run on a copy of a fixture library, with
  the variables they assign, and must exit with 0. Not run (`classify()`): what needs a terminal (`ref`
  alone, `search -t`, `edit`, `completion`, `config edit`, `duplicates --fix`, `check --fix`, an
  omitted ID), queries a remote service (`check`, `upgrade`, `fulltext fetch|discover`, `add` of an
  identifier or URL, `--fetch-fulltext`) or needs a PDF converter, what `xargs` or `sudo` runs, and
  arguments with a shell variable or `$(…)`. Further checks:
  - Output redirected to `.json` must be a CSL-JSON array, to `.bib` BibTeX; output piped to `jq` must
    be JSON. `list`, `search`, `export`, `show`, `cite`, `url`, `fulltext get`, `attach list|get` must
    find something (not empty, `[]` or `{ "items": [] }`): a search for a field that does not exist fails
  - `update` must change the reference. Before `--set custom.tags+=x` (`keyword+=x`) the reference is
    given no x, before `-=x` an x, so that the example changes it whatever the fixture
  - An example must not `cd` out of the directory where it runs (also `~`), nor assign the variables
    that keep `ref` away from the user's files: `HOME`, `XDG_*`, `TMPDIR`, the Windows ones, `PATH`,
    `NODE_*` and `REFERENCE_MANAGER_*` except `REFERENCE_MANAGER_EMAIL` (`isolatedVariables()`)
  - A file that an example names must be in `FILES` of the test
- **No network**: the processes run with `test-fixtures/no-network.mjs` in `NODE_OPTIONS`, which makes
  every TCP connection and DNS lookup of Node fail (http, https, fetch, node-fetch), also in the Node
  processes that they start (sync-fetch); `src/doc-examples.test.ts` checks this. Programs that are
  not Node, such as the browser of Playwright, are not covered: examples that would start one (`ref add
  <URL>`) are not run

When an example cannot run here, write it so that `classify()` leaves it out (or use inline code),
rather than adding an exception to the test.

## Required Test Coverage

Required test areas:
- Normalization (identifier, search)
- Duplicate detection
- Merge logic
- ID generation
- CSL-JSON I/O (parser, serializer, validator)
- UUID management

## Quality Tools

- **Lint & format**: biome
  - Lint: `npm run lint`
  - Format: `npm run format`
- **Type checking**: TypeScript
  - Check: `npm run typecheck`
- **CI**: GitHub Actions
  - Runs on every push
  - Must pass before merge

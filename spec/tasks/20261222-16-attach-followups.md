# Task: Attach follow-ups (#179, #180)

## Purpose

Small mismatches found while reviewing PR #173 (`attach sync` role suggestions):

- #179: `attach sync` suggests `notes` for `.md` / `.txt` files with unknown names, as the spec says.
  Fulltext Markdown is normally created by this tool as `fulltext.md`, so a Markdown or text file with
  another name is most likely the user's notes. Files named by the convention (`fulltext.md`, ...)
  keep their roles.
- #180:
  1. A list of an earlier version with two fulltext PDFs: `attach sync` records a fulltext Markdown,
     but `fulltext attach` and `attach add` refused it ("max 2 files"). They now record it too: a list
     records one fulltext file of each format, and the first fulltext of a format counts.
  2. The TTY preview of `attach sync` (and `attach open`) showed the label inferred from the old name
     (`label: "paper"`) for a file whose role was changed, but the file is recorded without it. The
     preview shows what is recorded.
  3. `attach sync --yes` with only missing files printed two blank lines in a row.

## References

- Spec: `spec/features/attachments.md`
- Related: `src/features/operations/attachments/sync.ts`, `src/features/operations/attachments/add.ts`,
  `src/cli/commands/attach.ts`

## Steps

### Step 1: Suggest notes for `.md` / `.txt` with unknown names (#179)

- [x] Write test: `src/features/operations/attachments/sync.test.ts` (`suggestRoleFromContext`),
      `src/cli/commands/attach.test.ts` (suggestions, `--yes`)
- [x] Verify Red
- [x] Implement: `suggestRoleFromContext`
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Fulltext Markdown on a list with two fulltext PDFs (#180-1)

- [x] Write test: `src/features/operations/attachments/add.test.ts`, `src/cli/fulltext.e2e.test.ts`
      (`fulltext attach` calls `addAttachment`, which its unit test mocks)
- [x] Verify Red
- [x] Implement: `validateFulltextConstraint` counts the first fulltext of each format
- [x] Verify Green
- [x] Lint/Type check

### Step 3: TTY preview shows the label that is recorded (#180-2)

- [x] Write test: `src/cli/commands/attach.test.ts`
- [x] Verify Red
- [x] Implement: `buildPreviewFiles`
- [x] Verify Green
- [x] Lint/Type check

### Step 4: One blank line in the sync report (#180-3)

- [x] Write test: `src/cli/commands/attach.test.ts` (`formatAttachSyncOutput`)
- [x] Verify Red
- [x] Implement: `formatAttachSyncOutput`
- [x] Verify Green
- [x] Lint/Type check

### Step 5: Spec, README (en/ja), CHANGELOG, manual verification

- [x] `spec/features/attachments.md`
- [x] README.md / README_ja.md
- [x] CHANGELOG.md
- [x] `test-fixtures/test-sync-role-assignment.sh`: unknown `.md` / `.txt` get `notes`

### Step 6: Review of PR #184

- [x] `fulltext get` without a format returns the first fulltext PDF (`get.test.ts`)
- [x] `attach sync` says `No changes made.` after `--yes`/`--fix` that changed nothing; `--fix` lists
      the new files it left, with the hint to run with `--yes`
- [x] One fulltext limit (`checkFulltext`) for `attach add`, `fulltext attach`, `attach sync`: PDF or
      Markdown, one of each format; `fulltext attach --pdf x.txt` → `fulltext.pdf`
- [x] ADR-013 superseded note; `attach open` guide without `{custom}-{label}.ext`
- [x] Renames with a lower-case extension; reserved roles in names in any case; spec on extension case

### Step 7: Second review of PR #184

- [x] `fulltext attach` refuses a type the file does not hold (`--markdown x.pdf`, `--pdf x.md`, `--pdf`
      without `%PDF-`); `--markdown x.txt` → `fulltext.md` (e2e)
- [x] `--force` replaces a fulltext under another name (`Fulltext.pdf`, `fulltext-v2.pdf`) under that name
- [x] Sync preview without a terminal hints at `--fix`; spec on `(dry-run: …)` matches the output
- [x] `attach add --role fulltext x.markdown` → `fulltext.md`, as `fulltext attach`
- [x] `attach add` refusal of another format suggests `--role supplement`
- [x] Terminal: `No changes made.` when everything is declined; no flag hints after the questions
- Not in this PR: names whose case the user changed on a case-insensitive drive (follow-up issue)

## Manual Verification

**Script**: `test-fixtures/test-sync-role-assignment.sh`

Non-TTY tests (automated):
- [x] `attach sync --yes` records `readme.md` and `memo.txt` as `notes` (renamed `notes-readme.md`,
      `notes-memo.txt`); `fulltext.md` stays fulltext
- [x] `attach sync --yes` with only missing files: no two blank lines in a row
- [x] `fulltext attach` of a Markdown on a list with two fulltext PDFs records `fulltext.md`

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] e2e: attach, fulltext, attachment-files
- [x] Manual verification: `test-fixtures/test-sync-role-assignment.sh`
- [x] CHANGELOG.md updated
- [x] Close linked issues (`Closes #179`, `Closes #180` in PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)

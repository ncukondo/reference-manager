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

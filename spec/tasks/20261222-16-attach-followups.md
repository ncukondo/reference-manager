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

- [ ] Write test: `src/features/operations/attachments/sync.test.ts` (`suggestRoleFromContext`),
      `src/cli/commands/attach.test.ts` (suggestions, `--yes`)
- [ ] Verify Red
- [ ] Implement: `suggestRoleFromContext`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 2: Fulltext Markdown on a list with two fulltext PDFs (#180-1)

- [ ] Write test: `src/features/operations/attachments/add.test.ts`,
      `src/features/operations/fulltext/attach.test.ts`
- [ ] Verify Red
- [ ] Implement: `validateFulltextConstraint` counts the first fulltext of each format
- [ ] Verify Green
- [ ] Lint/Type check

### Step 3: TTY preview shows the label that is recorded (#180-2)

- [ ] Write test: `src/cli/commands/attach.test.ts`
- [ ] Verify Red
- [ ] Implement: `buildPreviewFiles`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 4: One blank line in the sync report (#180-3)

- [ ] Write test: `src/cli/commands/attach.test.ts` (`formatAttachSyncOutput`)
- [ ] Verify Red
- [ ] Implement: `formatAttachSyncOutput`
- [ ] Verify Green
- [ ] Lint/Type check

### Step 5: Spec, README (en/ja), CHANGELOG, manual verification

- [ ] `spec/features/attachments.md`
- [ ] README.md / README_ja.md (if they describe the suggestions)
- [ ] CHANGELOG.md
- [ ] `test-fixtures/test-sync-role-assignment.sh`: unknown `.md` / `.txt` get `notes`

## Manual Verification

**Script**: `test-fixtures/test-sync-role-assignment.sh`

Non-TTY tests (automated):
- [ ] `attach sync --yes` records `readme.md` and `memo.txt` as `notes` (renamed `notes-readme.md`,
      `notes-memo.txt`); `fulltext.md` stays fulltext
- [ ] `attach sync --yes` with only missing files: no two blank lines in a row

## Completion Checklist

- [ ] All tests pass (`npm run test`)
- [ ] Lint passes (`npm run lint`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] e2e: attach, fulltext, attachment-files
- [ ] Manual verification: `test-fixtures/test-sync-role-assignment.sh`
- [ ] CHANGELOG.md updated
- [ ] Close linked issues (`Closes #179`, `Closes #180` in PR description)
- [ ] Move this file to `spec/tasks/completed/` (on main after merge)

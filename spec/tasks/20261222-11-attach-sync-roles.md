# Task: `attach sync` roles and report (#154, #169)

## Purpose

`ref attach sync --yes` suggested `fulltext` for a new PDF while a fulltext PDF was already recorded
(the suggestion only looked at the new files), so two fulltext PDFs were recorded (#154). Two new PDFs
with unknown names were both suggested `fulltext` too. And the report after `--yes` showed the name and
role before the change (`mmc1.pdf → role: other`), not what was recorded (`fulltext-mmc1.pdf`, role
`fulltext`) (#169).

## References

- Issues: #154, #169
- Spec: `spec/features/attachments.md` (`attach sync`, fulltext role), ADR-018 (checks under the lock)
- Related: `src/features/operations/attachments/sync.ts`, `src/cli/commands/attach.ts`

## TDD Workflow

For each step, follow the Red-Green-Refactor cycle (see `spec/guidelines/testing.md`).

## Steps

### Step 1: Suggestions see the recorded files and each other

- [x] Write test: `src/cli/commands/attach.test.ts` (recorded fulltext PDF → new PDF gets
      `supplement`; two unknown PDFs → only the first gets `fulltext`; a new file named as fulltext
      while one of its format is recorded → `supplement`, label kept; TTY prompt offers no `fulltext`
      for a format that has one, and asks about the named one too)
- [x] Verify Red
- [x] Implement: the dry run returns the recorded list; suggestions and prompts take it as context
- [x] Verify Green
- [x] Lint/Type check

### Step 2: Never record a second fulltext of a format

- [x] Write test: `src/features/operations/attachments/sync.test.ts` (an added fulltext whose format
      is recorded: refused, nothing changed; recorded meanwhile by another command: "changed meanwhile")
- [x] Verify Red
- [x] Implement: check under the lock, with the other checks of ADR-018
- [x] Verify Green
- [x] Lint/Type check

### Step 3: Report what was recorded

- [x] Write test: `sync.test.ts` (result lists added files with recorded name, role, label, old name
      if renamed; a rename that was skipped keeps the old name) and `attach.test.ts` (output)
- [x] Verify Red
- [x] Implement
- [x] Verify Green
- [x] Lint/Type check

### Step 4: More than one fulltext of a format (from earlier versions)

- [x] Write test: the first recorded is used by `fulltext get/open` and `attach open/get --role`
- [x] Spec: `spec/features/attachments.md` ("More than one fulltext of a format")

### Step 5: Review of PR #173

- [x] Suggestions count only a fulltext of the same format (recorded `fulltext.md` + new PDF → fulltext)
- [x] Of new `fulltext.pdf` and `fulltext-v2.pdf`, `fulltext.pdf` stays the fulltext (tested in disk order)
- [x] The check for a second fulltext runs in the change, so again when it runs again under the lock
      (`sync.restart.test.ts`, with the real `Library`)
- [x] TTY sync asks about missing files before roles; a removed missing fulltext leaves `fulltext` offered
- [x] Without `--fix`, missing files are not reported as removed; `removedFiles` lists those removed
- [x] Names in NFC order
- [x] Tests: `addedFiles` omits a file recorded meanwhile; CLI-level "changed meanwhile"
      (`attach.sync.test.ts`)
- [x] "could not be classified" only before files that were not; `fulltext detach` names each file

## Manual Verification

**Script**: `test-fixtures/test-sync-role-assignment.sh` (Tests 6–10 added)

Non-TTY tests (automated):
- [x] Recorded fulltext PDF + new `mmc1.pdf` and `fulltext-v2.pdf`: `--yes` records
      `supplement-mmc1.pdf` and `supplement-v2.pdf` as supplement, and the report says so
- [x] Two unknown PDFs: one fulltext, one supplement
- [x] `--no-rename`: report shows the kept name with the applied role
- [x] New `fulltext.pdf` and `fulltext-v2.pdf`: `fulltext.pdf` stays the fulltext
- [x] Recorded `fulltext.md`, new `paper.pdf`: recorded as the fulltext PDF

## Completion Checklist

- [x] All tests pass (`npm run test`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [x] Build succeeds (`npm run build`)
- [x] Manual verification: `bash test-fixtures/test-sync-role-assignment.sh` (18 passed)
- [x] CHANGELOG.md updated
- [ ] Close linked issues (`Closes #154`, `Closes #169` in PR description)
- [ ] Move this file to `spec/tasks/completed/`

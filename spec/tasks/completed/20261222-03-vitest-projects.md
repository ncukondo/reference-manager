# Task: Each vitest project runs only its own tests (#147)

## Purpose

`npm run test:e2e` (`vitest run --project e2e`) ran the unit and remote tests too (207 files instead of 17),
and so did `npm run test:remote`. The projects of `vitest.workspace.ts` extend `vitest.config.ts`, and
vitest 2 joins arrays when extending, so the base `include: ["src/**/*.test.ts"]` was added to each
project's own `include`. `unit` was unaffected thanks to its `exclude`. CI's e2e step ran every unit test
a second time, and the network test of `remote`.

## References

- Issue: #147
- Related: `vitest.config.ts`, `vitest.workspace.ts`, `spec/guidelines/testing.md`

## Steps

### Step 1: No include in the base config

- [x] Write test: `src/test-projects.test.ts` (merging each project with the base, as `extends` does, keeps
      its own `include`; `unit` excludes the e2e and remote files)
- [x] Verify Red (all three projects)
- [x] Implement: remove `include` from `vitest.config.ts`
- [x] Verify Green: `vitest list --filesOnly` gives unit 190, e2e 17, remote 1 (208 in all)
- [x] Lint/Type check

## Completion Checklist

- [x] All tests pass (`npm run test:unit`, `npm run test:e2e`)
- [x] Lint passes (`npm run lint`)
- [x] Type check passes (`npm run typecheck`)
- [ ] Close linked issue (include `Closes #147` in PR description)
- [ ] Move this file to `spec/tasks/completed/`

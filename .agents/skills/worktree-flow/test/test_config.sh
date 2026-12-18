#!/usr/bin/env bash
# flow-config.sh: defaults, config values, role files, task-file matching.

cfg() { bash "$FLOW_SCRIPTS/flow-config.sh" "$@" 2>&1; }

test_config_defaults() {
  new_env config_defaults
  assert_eq "$(cfg tasks_dir)" "spec/tasks" "tasks_dir default"
  assert_eq "$(cfg roadmap)" "spec/tasks/ROADMAP.md" "roadmap follows tasks_dir"
  assert_eq "$(cfg roles_dir)" "spec/roles" "roles_dir default"
  assert_eq "$(cfg merge_method)" "squash" "merge_method default"
  assert_eq "$(cfg max_workers)" "4" "max_workers default"
  assert_eq "$(cfg check)" "" "no check by default"
  assert_eq "$(cfg spec_entry)" "" "no spec entry"
  mkdir -p spec && touch spec/_index.md
  assert_eq "$(cfg spec_entry)" "spec/_index.md" "reference-manager layout detected"
  touch spec/README.md
  assert_eq "$(cfg spec_entry)" "spec/README.md" "search-hub layout preferred"
  end_env
}

test_config_values() {
  new_env config_values
  mkdir -p .agents
  cat >.agents/worktree-flow.toml <<'TOML'
spec_entry   = "spec/_index.md"        # reference-manager
tasks_dir    = "docs/tasks"
roles_dir    = "docs/roles"
check        = "npm run test:all && npm run lint && npm run typecheck"
merge_method = "rebase"
max_workers  = 2
TOML
  assert_eq "$(cfg spec_entry)" "spec/_index.md" "spec_entry"
  assert_eq "$(cfg roadmap)" "docs/tasks/ROADMAP.md" "roadmap follows a custom tasks_dir"
  assert_eq "$(cfg check)" "npm run test:all && npm run lint && npm run typecheck" "check with &&"
  assert_eq "$(cfg merge_method)" "rebase" "merge_method"
  assert_eq "$(cfg max_workers)" "2" "bare number"
  all=$(cfg)
  assert_contains "$all" "config_file = $REPO/.agents/worktree-flow.toml" "lists the config file"
  end_env
}

test_role_file_resolution() {
  new_env role_file_resolution
  got=$(cfg --role-file implement)
  assert_eq "$got" "$(cd "$FLOW_SCRIPTS/.." && pwd)/roles/implement.md" "bundled role (absolute outside the repo)"
  assert_true "[[ -f '$got' ]]" "bundled role exists"
  assert_true "[[ -f '$(cfg --role-file review)' ]]" "bundled review role exists"
  mkdir -p spec/roles && echo "# mine" >spec/roles/implement.md
  assert_eq "$(cfg --role-file implement)" "spec/roles/implement.md" "repo's roles_dir wins (repo-relative)"
  out=$(cfg --role-file nope); rc=$?
  assert_rc "$rc" 1 "unknown role"
  end_env
}

test_task_file_matching() {
  new_env task_file_matching
  mkdir -p spec/tasks/completed
  for f in _template.md ROADMAP.md 20261016-01-provider-omits-block.md 20260713-01-rate-limiter-backoff-jitter.md \
           20260712-02-self-upgrade.md 20260101-01-alpha-cache.md 20260101-02-beta-cache.md 20260101-03-a.md; do
    echo x >"spec/tasks/$f"
  done
  echo x >spec/tasks/completed/20250101-01-provider-omits-block-old.md
  assert_eq "$(cfg --task-file feat/provider-omits-block)" "spec/tasks/20261016-01-provider-omits-block.md" "branch without prefix"
  assert_eq "$(cfg --task-file feature/self-upgrade)" "spec/tasks/20260712-02-self-upgrade.md" "other prefix"
  assert_eq "$(cfg --task-file fix/rate-limiter-jitter)" "spec/tasks/20260713-01-rate-limiter-backoff-jitter.md" "last-token fallback"
  assert_eq "$(cfg --task-file feat/new-cache)" "" "ambiguous last token -> nothing"
  assert_eq "$(cfg --task-file feat/roadmap)" "" "ROADMAP.md is never a task"
  assert_eq "$(cfg --task-file feat/template)" "" "_template.md is never a task"
  assert_eq "$(cfg --task-file fix/a)" "spec/tasks/20260101-03-a.md" "short name: several hits, exact suffix wins"
  assert_eq "$(cfg --task-file feat/unrelated-zzz)" "" "no match"
  end_env
}

#!/usr/bin/env bash
# Shared helpers for the t3-worktree scripts (T3 Code threads + git worktrees).
#
# Source this file from the other scripts in the same directory:
#   source "$SCRIPT_DIR/t3wt-lib.sh"
#
# The repository is derived from the CURRENT WORKING DIRECTORY. The scripts
# work from the main checkout and from inside any of its worktrees: the main
# checkout is found through `git rev-parse --git-common-dir`, never through a
# folder name (T3 worktree folders end in a random 16-hex suffix).
#
# Provides:
#   MAIN_ROOT                       - toplevel of the main checkout
#   REPO_NAME                       - basename of MAIN_ROOT
#   GIT_COMMON_DIR                  - absolute path of the shared .git directory
#   T3_BIN                          - t3 CLI (env T3_WORKTREE_T3 overrides)
#   T3CTL_BIN                       - t3ctl path, or empty when unavailable
#   t3wt_config_get <key> [default] - value of `key = "value"` in the config file
#   t3wt_worktree_root              - where T3 creates this repo's worktrees
#   t3wt_allowed_roots              - worktree_root + extra_allowed_worktree_roots (one per line)
#   t3wt_worktree_for_branch <br>   - path of the worktree that has <br> checked out
#   t3wt_branch_for_worktree <path> - branch checked out in <path> (git, not the folder name)
#   t3wt_list_worktrees             - "<path>\t<branch>" for every linked worktree
#   t3wt_project_threads            - JSON array of this project's threads (not archived)
#   t3wt_thread_detail <id>         - JSON of `t3 thread show <id>` (.thread)
#   t3wt_thread_state <detail-json> - running|pending|waiting|waiting-approval|completed|...
#   t3wt_threads_for_worktree <p>   - "<id>\t<state>" for threads whose worktreePath is <p>
#   t3wt_t3ctl_has <subcommand>     - exit 0 if t3ctl offers <subcommand>
#   t3wt_state_exit_code <state>    - wait-agents --exit-status code: 0 done, 3 failed/interrupted/cancelled,
#                                     4 waiting / waiting-approval, 1 gone or unknown

T3WT_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

t3wt_die() { echo "[t3-worktree] ERROR: $*" >&2; exit 1; }
t3wt_log() { echo "[t3-worktree] $*" >&2; }

GIT_COMMON_DIR="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || {
  echo "[t3-worktree] ERROR: not inside a git repository" >&2
  return 1 2>/dev/null || exit 1
}
MAIN_ROOT="$(cd "$GIT_COMMON_DIR/.." && pwd -P)"
REPO_NAME="$(basename "$MAIN_ROOT")"

T3_BIN="${T3_WORKTREE_T3:-t3}"

t3wt_find_t3ctl() {
  if [[ -n "${T3_WORKTREE_T3CTL:-}" ]]; then
    [[ "$T3_WORKTREE_T3CTL" == "none" ]] && return 0
    printf '%s\n' "$T3_WORKTREE_T3CTL"
  elif command -v t3ctl >/dev/null 2>&1; then
    command -v t3ctl
  elif [[ -x "$HOME/src/github.com/ncukondo/agent-manager/bin/t3ctl" ]]; then
    printf '%s\n' "$HOME/src/github.com/ncukondo/agent-manager/bin/t3ctl"
  fi
}
T3CTL_BIN="$(t3wt_find_t3ctl)"

# ---- config (.agents/t3-worktree.toml; .claude/t3-worktree.toml as fallback) ----

t3wt_config_file() {
  local f
  for f in "$MAIN_ROOT/.agents/t3-worktree.toml" "$MAIN_ROOT/.claude/t3-worktree.toml"; do
    [[ -f "$f" ]] && { printf '%s\n' "$f"; return 0; }
  done
  return 1
}

# Read one flat `key = value` line from a file (a small subset of TOML):
#   key = "basic string"     escapes \" \\ \n \t are understood
#   key = 'literal string'   taken as is (may contain ")
#   key = bare-value         numbers etc.; a trailing `# comment` is dropped
# No tables, arrays or multi-line strings. Prints the first match, or
# <default> when the key is absent.
toml_lite_get() {
  local file="$1" key="$2" default="${3:-}" line val out c i
  if [[ -f "$file" ]]; then
    line=$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$file" | head -1 || true)
    if [[ -n "$line" ]]; then
      val="${line#*=}"
      val="${val#"${val%%[![:space:]]*}"}"
      if [[ "${val:0:1}" == '"' ]]; then
        out=""
        i=1
        while (( i < ${#val} )); do
          c="${val:i:1}"
          if [[ "$c" == '\' ]]; then
            case "${val:i+1:1}" in
              '"') out+='"' ;;
              '\') out+='\' ;;
              n) out+=$'\n' ;;
              t) out+=$'\t' ;;
              *) out+="\\${val:i+1:1}" ;;
            esac
            i=$((i + 2))
            continue
          fi
          [[ "$c" == '"' ]] && break
          out+="$c"
          i=$((i + 1))
        done
        printf '%s\n' "$out"
        return 0
      fi
      if [[ "${val:0:1}" == "'" ]]; then
        val="${val:1}"
        printf '%s\n' "${val%%\'*}"
        return 0
      fi
      val="${val%%#*}"
      val="$(printf '%s' "$val" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
      printf '%s\n' "$val"
      return 0
    fi
  fi
  printf '%s\n' "$default"
}

t3wt_config_get() {
  local f
  f=$(t3wt_config_file) || { printf '%s\n' "${2:-}"; return 0; }
  toml_lite_get "$f" "$1" "${2:-}"
}

t3wt_expand_home() {
  local p="$1"
  # shellcheck disable=SC2088
  case "$p" in
    "~") p="$HOME" ;;
    "~/"*) p="$HOME/${p#\~/}" ;;
  esac
  printf '%s\n' "${p%/}"
}

t3wt_worktree_root() {
  t3wt_expand_home "$(t3wt_config_get worktree_root "$HOME/.t3/worktrees/$REPO_NAME")"
}

t3wt_allowed_roots() {
  local extra r
  t3wt_worktree_root
  extra=$(t3wt_config_get extra_allowed_worktree_roots "")
  for r in ${extra//,/ }; do
    t3wt_expand_home "$r"
  done
}

# ---- worktrees (always through git, never through folder names) ----

# "<path>\t<branch>" for each linked worktree (the main checkout is skipped).
# Detached worktrees have an empty branch.
t3wt_list_worktrees() {
  git -C "$MAIN_ROOT" worktree list --porcelain | awk -v main="$MAIN_ROOT" '
    function flush() { if (path != "" && path != main) print path "\t" branch; path = ""; branch = "" }
    /^worktree / { flush(); path = substr($0, 10) }
    /^branch /   { branch = substr($0, 8); sub(/^refs\/heads\//, "", branch) }
    END { flush() }'
}

t3wt_worktree_for_branch() {
  t3wt_list_worktrees | awk -F'\t' -v b="$1" '$2 == b { print $1; exit }'
}

t3wt_branch_for_worktree() {
  git -C "$1" branch --show-current 2>/dev/null
}

# ---- threads ----

# JSON array of this project's top-level threads (archived ones are not listed
# by T3). Fields used: threadId, title, status, waitingForInput.
t3wt_project_threads() {
  local out
  if [[ -n "$T3CTL_BIN" ]] && out=$("$T3CTL_BIN" status --all --json 2>/dev/null) && [[ -n "$out" ]]; then
    jq -c --arg root "$MAIN_ROOT" \
      '[.[] | select(.cwd == $root and .relationshipToParent != "subagent")]' <<<"$out"
    return 0
  fi
  out=$("$T3_BIN" thread list --project "$MAIN_ROOT" --json 2>/dev/null) || {
    t3wt_log "t3 thread list failed (is the T3 server running?)"
    echo "[]"
    return 0
  }
  jq -c '[.[] | select(.relationshipToParent != "subagent")]' <<<"$out"
}

t3wt_thread_detail() {
  "$T3_BIN" thread show "$1" --messages 0 --json 2>/dev/null | jq -c '.thread // empty'
}

t3wt_thread_state() {
  jq -r 'if (.pendingRequestCount // 0) > 0 then "waiting-approval"
         elif .waitingForInput == true then "waiting"
         else (.status // "unknown") end' <<<"$1"
}

# "<id>\t<state>" for each thread whose worktreePath is <path>
t3wt_threads_for_worktree() {
  local path="$1" id detail wt
  while IFS= read -r id; do
    [[ -n "$id" ]] || continue
    detail=$(t3wt_thread_detail "$id") || continue
    [[ -n "$detail" ]] || continue
    wt=$(jq -r '.worktreePath // empty' <<<"$detail")
    [[ -n "$wt" ]] || continue
    if [[ "$wt" == "$path" ]] || [[ -d "$wt" && "$(cd "$wt" && pwd -P)" == "$path" ]]; then
      printf '%s\t%s\n' "$id" "$(t3wt_thread_state "$detail")"
    fi
  done < <(t3wt_project_threads | jq -r '.[].threadId')
}

t3wt_t3ctl_has() {
  [[ -n "$T3CTL_BIN" ]] || return 1
  # Read the help first: `help | grep -q` fails under pipefail when grep stops early.
  local help
  help=$("$T3CTL_BIN" help 2>/dev/null || true)
  grep -qE "t3ctl $1( |\$)" <<<"$help"
}

t3wt_is_running_state() {
  case "$1" in running|pending|starting) return 0 ;; *) return 1 ;; esac
}

# Exit code of a stopped thread for `wait-agents.sh --exit-status` (same codes as
# `t3ctl wait --exit-status`).
t3wt_state_exit_code() {
  case "$1" in
    completed|idle) echo 0 ;;
    failed|interrupted|cancelled) echo 3 ;;
    waiting|waiting-approval) echo 4 ;;
    *) echo 1 ;;
  esac
}

# ---- worktree setup (run by spawn-agent.sh and the ensure-setup hook) ----

# Setup command for a checkout, from config `setup` (or the given override):
#   auto       lockfile in <dir>: pnpm / yarn / npm (empty + warning when none)
#   none       empty
#   <command>  the command itself (run with bash -c, so && and quotes work)
# Exit 1 for setup = "project" (T3's runOnWorktreeCreate does not run for
# worktrees created by `t3 thread start --worktree` / t3_thread_launch, v0.1.16).
# <where> is a checkout directory, or a git ref (lockfiles looked up in that commit).
t3wt_setup_command() {
  local where="$1" setup="${2:-}"
  [[ -n "$setup" ]] || setup=$(t3wt_config_get setup auto)
  has() {
    if [[ -d "$where" ]]; then [[ -f "$where/$1" ]]
    else git -C "$MAIN_ROOT" cat-file -e "$where:$1" 2>/dev/null
    fi
  }
  case "$setup" in
    auto)
      if has pnpm-lock.yaml; then echo "pnpm install --frozen-lockfile"
      elif has yarn.lock; then echo "yarn install --frozen-lockfile"
      elif has package-lock.json; then echo "npm ci"
      else
        t3wt_log "WARNING: setup=auto ですが lockfile（package-lock.json / pnpm-lock.yaml / yarn.lock）がありません。worktree の準備は何もしません。"
        t3wt_log "         準備が要るなら .agents/t3-worktree.toml に setup = \"<コマンド>\" を書いてください（不要なら setup = \"none\"）。"
      fi
      ;;
    none|"") ;;
    project)
      t3wt_log "ERROR: setup = \"project\" は使えません。T3 のプロジェクトの setup script（runOnWorktreeCreate）は、"
      t3wt_log "       t3 thread start --worktree や t3_thread_launch で作った worktree では実行されません（t3 v0.1.16）。"
      t3wt_log "       同じコマンドを setup = \"<コマンド>\" に書いてください。"
      return 1
      ;;
    *) printf '%s\n' "$setup" ;;
  esac
}

# Per-worktree git dir (absolute). Files there never show in `git status`.
t3wt_wt_git_dir() { git -C "$1" rev-parse --path-format=absolute --git-dir; }

# Run <cmd> once per worktree. A lock in the worktree's git dir keeps
# spawn-agent.sh and the ensure-setup hook from running it at the same time;
# the marker t3-worktree-setup-done makes later calls a no-op.
# Output goes to <git-dir>/t3-worktree-setup.log.
# Returns 0 (done now or before), 1 (failed), 2 (lock wait timed out).
t3wt_run_setup() {
  local wt="$1" cmd="$2" who="${3:-t3-worktree}" gd lock marker log waited=0 pid
  gd=$(t3wt_wt_git_dir "$wt") || return 1
  lock="$gd/t3-worktree-setup.lock"
  marker="$gd/t3-worktree-setup-done"
  log="$gd/t3-worktree-setup.log"
  T3WT_SETUP_LOG="$log"
  while ! mkdir "$lock" 2>/dev/null; do
    [[ -f "$marker" ]] && return 0
    pid=$(cat "$lock/pid" 2>/dev/null || true)
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      rm -rf "$lock"   # stale lock from a dead process
      continue
    fi
    if (( waited >= ${T3_WORKTREE_SETUP_LOCK_TIMEOUT:-1800} )); then
      return 2
    fi
    sleep 1
    waited=$((waited + 1))
  done
  echo "$$" >"$lock/pid"
  if [[ -f "$marker" ]]; then
    rm -rf "$lock"
    return 0
  fi
  T3WT_SETUP_RAN=1
  local rc=0
  {
    echo "### $(date '+%F %T') $who: $cmd (in $wt)"
    (cd "$wt" && T3_WORKTREE_MAIN_ROOT="$MAIN_ROOT" bash -c "$cmd") 2>&1 || rc=$?
    echo "### exit $rc"
  } >>"$log"
  if [[ $rc -eq 0 ]]; then
    printf '%s\t%s\t%s\n' "$(date '+%F %T')" "$who" "$cmd" >"$marker"
  fi
  rm -rf "$lock"
  [[ $rc -eq 0 ]]
}

t3wt_mark_setup_done() {
  local gd
  gd=$(t3wt_wt_git_dir "$1") || return 0
  [[ -f "$gd/t3-worktree-setup-done" ]] || printf '%s\t%s\t%s\n' "$(date '+%F %T')" "${2:-spawn-agent}" "(no setup)" >"$gd/t3-worktree-setup-done"
}

t3wt_archive_hint() {
  cat >&2 <<EOF
[t3-worktree] スレッド $1 のアーカイブは CLI からはできません（t3 v0.1.16 時点）。
  T3 のスレッドの中なら MCP:  t3_thread_organize  { "action": "archive", "threadId": "$1" }
  それ以外は T3 の画面でアーカイブしてください。
EOF
}

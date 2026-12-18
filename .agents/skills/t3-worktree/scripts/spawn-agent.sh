#!/usr/bin/env bash
set -euo pipefail

# Start an agent in a new T3 Code thread on its own git worktree.
#
# Usage:
#   spawn-agent.sh <branch> (--create | --pr <n> | --existing | --attach) [options] [-- <prompt>]
#
# Modes (exactly one):
#   --create          new branch <branch> from --base (default: origin/<default branch>)
#   --pr <n>          the head branch of PR <n> (resolved with gh); <branch> may be omitted
#   --existing        an existing remote branch origin/<branch>
#   --attach          a second thread on the existing worktree of <branch> (e.g. a reviewer);
#                     needs t3ctl with `spawn --existing-worktree`. No new worktree, no setup,
#                     .agent-role is left to the first thread. Refused while a thread there runs
#
# Options:
#   --base <ref>              base for --create (default: origin/<default branch>)
#   --role <name>             role of the agent (written to .agent-role; see SKILL.md)
#   --role-file <path>        file with the role's instructions, named in the prompt
#   --title <title>           thread title (default: <repo>-<role|agent>-<branch with / -> ->;
#                             with --attach t3ctl appends _<hostname>)
#   --provider <id> --model <slug>
#                             model of the new thread (default: same as the caller)
#   --effort <level>          override the effort option (effort / reasoningEffort)
#   --setup <auto|none|<command>>
#                             override `setup` of .agents/t3-worktree.toml
#   --ending <pr|report|none> how the prompt tells the agent to finish (default: pr)
#   --dry-run                 print the prompt and the t3 command, start nothing
#
# Flow: when there is a setup command, the thread starts with a short standby
# message; this script runs the setup in the new worktree (log and marker in
# the worktree's git dir), waits for the standby turn, then sends the task.
# Without setup the task is the first message.
#
# Output (stdout):
#   THREAD: <id>
#   WORKTREE: <path>
#   BRANCH: <branch>
#   TITLE: <title>
#   MODEL: <provider>/<model> <options> (from <source>)
#   SETUP: none | done (log: <path>) | failed (log: <path>) | reused (--attach)
#   TASK: sent to <id>                  (only after a setup)
#
# Exit: 0 ok, 1 error before/at start, 3 setup failed (thread left on standby,
# task not sent).
#
# The worktree folder name has a random suffix, so the path is read from the
# thread (worktreePath) or from `git worktree list`, never computed.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=t3wt-lib.sh
source "$SCRIPT_DIR/t3wt-lib.sh"

usage() {
  awk 'NR >= 4 && /^#/ { sub(/^# ?/, ""); print; next } NR >= 4 { exit }' "$0"
}

BRANCH=""
MODE=""
PR_NUMBER=""
BASE=""
ROLE=""
ROLE_FILE=""
TITLE=""
F_PROVIDER=""
F_MODEL=""
F_EFFORT=""
SETUP_OVERRIDE=""
ENDING="pr"
DRY_RUN=false
USER_PROMPT=""

set_mode() {
  [[ -z "$MODE" || "$MODE" == "$1" ]] || t3wt_die "--create / --pr / --existing / --attach は 1 つだけ指定してください"
  MODE="$1"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --create) set_mode create; shift ;;
    --existing) set_mode existing; shift ;;
    --attach) set_mode attach; shift ;;
    --pr) set_mode pr; PR_NUMBER="${2:?--pr needs a number}"; shift 2 ;;
    --base) BASE="${2:?--base needs a ref}"; shift 2 ;;
    --role) ROLE="${2:?--role needs a name}"; shift 2 ;;
    --role-file) ROLE_FILE="${2:?--role-file needs a path}"; shift 2 ;;
    --title) TITLE="${2:?--title needs a value}"; shift 2 ;;
    --provider) F_PROVIDER="${2:?--provider needs an id}"; shift 2 ;;
    --model) F_MODEL="${2:?--model needs a slug}"; shift 2 ;;
    --effort) F_EFFORT="${2:?--effort needs a level}"; shift 2 ;;
    --setup) SETUP_OVERRIDE="${2:?--setup needs a value}"; shift 2 ;;
    --ending) ENDING="${2:?--ending needs pr|report|none}"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; USER_PROMPT="$*"; break ;;
    -*) t3wt_die "unknown option: $1" ;;
    *)
      [[ -z "$BRANCH" ]] || t3wt_die "unexpected argument: $1"
      BRANCH="$1"; shift ;;
  esac
done

[[ -n "$MODE" ]] || { usage >&2; t3wt_die "--create / --pr <n> / --existing / --attach のどれかを指定してください"; }
case "$ENDING" in pr|report|none) ;; *) t3wt_die "--ending は pr / report / none のどれか" ;; esac
[[ -z "$F_PROVIDER" || -n "$F_MODEL" ]] || t3wt_die "--provider には --model も付けてください"

# ---- branch and base ----

# t3ctl offers `spawn <worktree> --existing-worktree` (the help line ends with `]`)
t3ctl_can_attach() { t3wt_t3ctl_has 'spawn .*--existing-worktree]?'; }

[[ "$MODE" == attach ]] || git -C "$MAIN_ROOT" fetch --quiet origin 2>/dev/null || t3wt_log "git fetch origin failed; using the refs already fetched"

if [[ "$MODE" == "pr" ]]; then
  pr_branch=$(gh pr view "$PR_NUMBER" --json headRefName --jq '.headRefName' 2>/dev/null) ||
    t3wt_die "PR #$PR_NUMBER のブランチを gh から取れませんでした"
  [[ -n "$pr_branch" ]] || t3wt_die "PR #$PR_NUMBER のブランチが空です"
  if [[ -n "$BRANCH" && "$BRANCH" != "$pr_branch" ]]; then
    t3wt_die "PR #$PR_NUMBER のブランチは $pr_branch です（指定: $BRANCH）"
  fi
  BRANCH="$pr_branch"
fi
[[ -n "$BRANCH" ]] || { usage >&2; t3wt_die "<branch> を指定してください"; }

existing_wt=$(t3wt_worktree_for_branch "$BRANCH")
mcp_attach_hint() {
  cat >&2 <<EOF
  t3ctl が spawn --existing-worktree に対応していないので、T3 のスレッドの中から MCP で起動します:
    t3_thread_launch { "title": "...", "message": "...",
      "workspaceStrategy": { "type": "existing_worktree", "worktreePath": "$1" } }
EOF
}
if [[ "$MODE" == attach ]]; then
  [[ -n "$existing_wt" ]] || t3wt_die "ブランチ $BRANCH の worktree がありません。新しく作るなら --create / --existing / --pr を使ってください"
  [[ -z "$BASE" ]] || t3wt_die "--base は --create のときだけ使えます"
  [[ "$SETUP_OVERRIDE" == "" || "$SETUP_OVERRIDE" == none ]] || t3wt_die "--attach では準備をしません（1 本目のときに済んでいます）"
  if ! t3ctl_can_attach; then
    echo "[t3-worktree] ERROR: --attach には t3ctl の spawn --existing-worktree が要ります" >&2
    mcp_attach_hint "$existing_wt"
    exit 1
  fi
  busy=""
  while IFS=$'\t' read -r tid tstate; do
    [[ -n "$tid" ]] || continue
    if t3wt_is_running_state "$tstate"; then busy+="${busy:+, }$tid ($tstate)"; fi
  done < <(t3wt_threads_for_worktree "$existing_wt")
  if [[ -n "$busy" ]]; then
    t3wt_die "この worktree で動いているスレッドがあります: $busy（1 つの worktree で同時に動くスレッドは 1 本まで。wait-agents.sh で終わるのを待ってから付けてください）"
  fi
elif [[ -n "$existing_wt" ]]; then
  echo "[t3-worktree] ERROR: ブランチ $BRANCH の worktree がすでにあります: $existing_wt" >&2
  if t3ctl_can_attach; then
    echo "  同じ worktree に 2 本目のスレッドを付けるときは: spawn-agent.sh $BRANCH --attach [--role ...] [-- <指示>]" >&2
  else
    mcp_attach_hint "$existing_wt"
  fi
  cat >&2 <<EOF
  前のスレッドが動いていないことを先に確かめてください（monitor-agents.sh）。
  作り直すときは remove-worktree.sh $BRANCH で片付けてから起動します。
EOF
  exit 1
fi
if [[ "$MODE" != attach ]] && git -C "$MAIN_ROOT" show-ref --verify --quiet "refs/heads/$BRANCH"; then
  t3wt_die "ローカルブランチ $BRANCH が worktree 無しで残っています。中身を確かめ、不要なら remove-worktree.sh $BRANCH --delete-branch で消してから起動してください"
fi

remote_exists() { git -C "$MAIN_ROOT" show-ref --verify --quiet "refs/remotes/origin/$1"; }

case "$MODE" in
  create)
    if remote_exists "$BRANCH"; then
      t3wt_die "origin/$BRANCH がすでにあります。既存のブランチで作業するときは --existing を使ってください"
    fi
    if [[ -z "$BASE" ]]; then
      default_branch=$(git -C "$MAIN_ROOT" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)
      default_branch="${default_branch#origin/}"
      if [[ -z "$default_branch" ]]; then
        if remote_exists main; then default_branch=main
        elif remote_exists master; then default_branch=master
        else t3wt_die "origin の既定のブランチが分かりません。--base を指定してください"
        fi
      fi
      BASE="origin/$default_branch"
    fi
    git -C "$MAIN_ROOT" rev-parse --verify --quiet "$BASE^{commit}" >/dev/null || t3wt_die "base が見つかりません: $BASE"
    ;;
  attach) ;;
  pr|existing)
    [[ -z "$BASE" ]] || t3wt_die "--base は --create のときだけ使えます"
    remote_exists "$BRANCH" || t3wt_die "origin/$BRANCH がありません（push 済みか確かめてください）"
    BASE="origin/$BRANCH"
    ;;
esac

# ---- model ----

SEL=""
SEL_FROM=""
caller_sel=""
if [[ -n "$T3CTL_BIN" && -n "${T3CODE_THREAD_ID:-}" ]]; then
  caller_sel=$("$T3CTL_BIN" caller-model 2>/dev/null || true)
  if [[ -n "$caller_sel" ]] && ! jq -e '(.model // "") != "" and ((.instanceId // .provider // "") != "")' <<<"$caller_sel" >/dev/null 2>&1; then
    caller_sel=""
  fi
fi
env_provider="${T3_WORKTREE_PROVIDER:-}"
env_model="${T3_WORKTREE_MODEL:-}"

if [[ -n "$F_MODEL" ]]; then
  provider="$F_PROVIDER"
  if [[ -z "$provider" ]]; then
    if [[ -n "$caller_sel" ]]; then provider=$(jq -r '.instanceId // .provider' <<<"$caller_sel")
    elif [[ -n "$env_provider" ]]; then provider="$env_provider"
    else t3wt_die "--model だけでは provider が決まりません。--provider も付けてください"
    fi
  fi
  SEL=$(jq -nc --arg p "$provider" --arg m "$F_MODEL" '{instanceId: $p, model: $m}')
  SEL_FROM="--model"
elif [[ -n "$caller_sel" ]]; then
  SEL=$(jq -c '{instanceId: (.instanceId // .provider), model, options: [.options[]?]}' <<<"$caller_sel")
  SEL_FROM="caller thread ${T3CODE_THREAD_ID}"
elif [[ -n "$env_provider" && -n "$env_model" ]]; then
  SEL=$(jq -nc --arg p "$env_provider" --arg m "$env_model" '{instanceId: $p, model: $m}')
  SEL_FROM="T3_WORKTREE_PROVIDER/T3_WORKTREE_MODEL"
else
  cat >&2 <<'EOF'
[t3-worktree] ERROR: モデルが決まりません。T3 のプロジェクトには既定のモデルを設定しない方針なので、次のどれかが要ります。
  - --provider <id> --model <slug> を付ける
  - T3 のスレッドの中から呼ぶ（t3ctl caller-model で起動元と同じモデルになる。t3ctl が必要）
  - 環境変数 T3_WORKTREE_PROVIDER と T3_WORKTREE_MODEL を設定する
EOF
  exit 1
fi

if [[ -n "$F_EFFORT" ]]; then
  SEL=$(jq -c --arg e "$F_EFFORT" '
    (if ((.instanceId // "") | test("codex"; "i")) then "reasoningEffort" else "effort" end) as $k |
    .options = ([.options[]? | select(.id != $k)] + [{id: $k, value: $e}])' <<<"$SEL")
  SEL_FROM+=", effort from --effort"
fi

MODEL_LINE=$(jq -r --arg from "$SEL_FROM" '
  ([.options[]? | " \(.id)=\(.value | tostring)"] | join("")) as $opts |
  "MODEL: \(.instanceId)/\(.model)\($opts) (from \($from))"' <<<"$SEL")


# ---- setup command (run by this script, not by the agent) ----
#
# T3's project setup script (runOnWorktreeCreate) is not run for worktrees
# created by `t3 thread start --worktree` (t3 v0.1.16), and a setup line in
# the prompt can be skipped by the agent. So when there is something to set
# up, the thread starts with a standby message, this script runs the setup in
# the new worktree, and only then sends the task.

SETUP_CMD=""
if [[ "$MODE" != attach ]]; then
  SETUP_CMD=$(t3wt_setup_command "$BASE" "$SETUP_OVERRIDE") || exit 1
fi

# ---- prompt ----

PROMPT=""
add_para() { PROMPT+="${PROMPT:+$'\n\n'}$1"; }

if [[ -n "$SETUP_CMD" ]]; then
  add_para "（この worktree の準備 \`$SETUP_CMD\` は起動スクリプトが実行済み。）"
fi
if [[ -n "$ROLE" && "$MODE" == attach ]]; then
  role_text="このスレッドの役割は \`$ROLE\`。この worktree の \`.agent-role\` は 1 本目のスレッドのものなので書き換えない。"
  if [[ -n "$ROLE_FILE" ]]; then
    role_text+="役割 \`$ROLE\` の指示は \`$ROLE_FILE\` にある。compact の後も読み直す。"
  fi
  add_para "$role_text"
elif [[ -n "$ROLE" ]]; then
  role_text="作業の前に \`.agent-role\` に \`$ROLE\` と書き（すでにあれば中身を確かめ）、AGENTS.md / CLAUDE.md の役割の指示に従う。"
  if [[ -n "$ROLE_FILE" ]]; then
    role_text+="役割 \`$ROLE\` の指示は \`$ROLE_FILE\` にある。compact の後も \`.agent-role\` を見て読み直す。"
  fi
  add_para "$role_text"
fi
[[ -n "$USER_PROMPT" ]] && add_para "$USER_PROMPT"
case "$ENDING" in
  pr) add_para "終わり方: 変更を commit して push し、PR を作る（まだ無ければ）。最後に \`PR <URL>, head <SHA>, checks <状態>\` の 1 行で報告して止まる。マージはしない。" ;;
  report) add_para "終わり方: 結果を要約して報告し、止まる。マージはしない。" ;;
  none) ;;
esac
[[ -n "$PROMPT" ]] || PROMPT="このスレッドは t3-worktree の spawn-agent.sh が起動しました。返事は「待機します」の一言だけにして、次の指示を待ってください。"

STANDBY_MESSAGE="${T3_WORKTREE_STANDBY_MESSAGE:-このスレッドは t3-worktree が起動しました。準備が終わるまで待機してください。返事は「待機します」の一言だけにして止まってください。作業の指示はこのあと送ります。}"

# ---- .agent-role stays out of git (shared info/exclude, not .gitignore) ----

ensure_excluded() {
  local exclude="$GIT_COMMON_DIR/info/exclude"
  mkdir -p "$(dirname "$exclude")"
  touch "$exclude"
  grep -qxF '.agent-role' "$exclude" || printf '%s\n' '.agent-role' >>"$exclude"
}

# ---- start ----

if [[ -z "$TITLE" ]]; then
  TITLE="$REPO_NAME-${ROLE:-agent}-${BRANCH//\//-}"
fi
PROJECT="$(t3wt_config_get t3_project "$MAIN_ROOT")"

args=(thread start "$PROJECT" - --worktree "$BASE" --branch "$BRANCH" --title "$TITLE" --json)
while IFS= read -r flag; do args+=("$flag"); done < <(jq -r '
  "--provider", .instanceId, "--model", .model,
  (.options[]? | "--option", "\(.id)=\(.value | tostring)")' <<<"$SEL")

if [[ "$MODE" == attach ]]; then
  # t3ctl picks the caller thread's model itself (with all its options); pass only what was chosen here
  targs=(spawn "$existing_wt" --existing-worktree --label "$TITLE" --task "$PROMPT")
  case "$SEL_FROM" in
    "caller thread"*) ;;
    *) targs+=(--provider "$(jq -r .instanceId <<<"$SEL")" --model "$(jq -r .model <<<"$SEL")") ;;
  esac
  [[ -z "$F_EFFORT" ]] || targs+=(--effort "$F_EFFORT")
  if [[ "$DRY_RUN" == true ]]; then
    printf 'DRY-RUN: %s' "$T3CTL_BIN"; printf ' %q' "${targs[@]}"; echo
    echo "WORKTREE: $existing_wt"
    echo "BRANCH: $BRANCH"
    echo "SETUP: reused"
    echo "$MODEL_LINE"
    echo "--- prompt ---"
    printf '%s\n' "$PROMPT"
    exit 0
  fi
  out=$("$T3CTL_BIN" "${targs[@]}" 2>&1) || t3wt_die "t3ctl spawn --existing-worktree が失敗しました: ${out:0:400}"
  THREAD=$(sed -n 's/^THREAD: //p' <<<"$out" | head -1)
  [[ -n "$THREAD" ]] || t3wt_die "t3ctl spawn の出力からスレッド id を読めません: ${out:0:400}"
  echo "THREAD: $THREAD"
  echo "WORKTREE: $existing_wt"
  echo "BRANCH: $(t3wt_branch_for_worktree "$existing_wt")"
  echo "TITLE: $(sed -n 's/^SESSION: //p' <<<"$out" | head -1)"
  m=$(grep '^MODEL: ' <<<"$out" | head -1 || true); echo "${m:-$MODEL_LINE}"
  echo "SETUP: reused"
  exit 0
fi

if [[ -n "$SETUP_CMD" ]]; then FIRST_MESSAGE="$STANDBY_MESSAGE"; else FIRST_MESSAGE="$PROMPT"; fi

if [[ "$DRY_RUN" == true ]]; then
  printf 'DRY-RUN: %s' "$T3_BIN"; printf ' %q' "${args[@]}"; echo
  echo "BRANCH: $BRANCH"
  echo "SETUP: ${SETUP_CMD:-(none)}"
  echo "$MODEL_LINE"
  if [[ -n "$SETUP_CMD" ]]; then
    echo "--- first message (standby; the task is sent after setup) ---"
    printf '%s\n' "$STANDBY_MESSAGE"
  fi
  echo "--- prompt ---"
  printf '%s\n' "$PROMPT"
  exit 0
fi

[[ -n "$ROLE" ]] && ensure_excluded

out=$(printf '%s' "$FIRST_MESSAGE" | "$T3_BIN" "${args[@]}" 2>&1) || t3wt_die "t3 thread start が失敗しました: ${out:0:400}"
THREAD=$(jq -r '.threadId // .thread.threadId // .id // empty' <<<"$out" 2>/dev/null || true)
[[ -n "$THREAD" ]] || t3wt_die "t3 thread start の出力からスレッド id を読めません: ${out:0:400}"
echo "THREAD: $THREAD"

# Wait for the worktree to appear (thread's worktreePath, else git worktree list).
WT=""
for _ in $(seq 1 "${T3_WORKTREE_POLL:-60}"); do
  detail=$(t3wt_thread_detail "$THREAD" || true)
  WT=""
  [[ -n "$detail" ]] && WT=$(jq -r '.worktreePath // empty' <<<"$detail" 2>/dev/null || true)
  [[ -z "$WT" ]] && WT=$(t3wt_worktree_for_branch "$BRANCH")
  [[ -n "$WT" && -d "$WT" ]] && break
  WT=""
  sleep "${T3_WORKTREE_POLL_INTERVAL:-1}"
done
if [[ -z "$WT" ]]; then
  echo "WORKTREE: (unknown)"
  echo "BRANCH: $BRANCH"
  echo "$MODEL_LINE"
  if [[ -n "$SETUP_CMD" ]]; then
    t3wt_log "ERROR: worktree が見つからないので準備ができず、作業の指示も送っていません（スレッド $THREAD は待機中）"
    exit 3
  fi
  t3wt_log "WARNING: worktree がまだ見つかりません。あとで git worktree list で確かめてください"
  exit 0
fi

ACTUAL_BRANCH=$(t3wt_branch_for_worktree "$WT")
[[ "$ACTUAL_BRANCH" == "$BRANCH" ]] || t3wt_log "WARNING: worktree のブランチが $ACTUAL_BRANCH です（期待: $BRANCH）"

case "$MODE" in
  pr|existing)
    # T3 does not set the upstream when it checks out an existing remote branch.
    git -C "$WT" branch --set-upstream-to="origin/$BRANCH" >/dev/null 2>&1 ||
      t3wt_log "WARNING: upstream を origin/$BRANCH にできませんでした"
    ;;
  create)
    # A new branch must not track its base (e.g. origin/main): `git push` would aim there.
    upstream=$(git -C "$WT" rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || true)
    if [[ -n "$upstream" && "$upstream" != "origin/$BRANCH" ]]; then
      git -C "$WT" branch --unset-upstream >/dev/null 2>&1 || true
      t3wt_log "upstream $upstream を外しました（最初の push は git push -u origin $BRANCH）"
    fi
    ;;
esac

if [[ -n "$ROLE" && ! -f "$WT/.agent-role" ]]; then
  printf '%s\n' "$ROLE" >"$WT/.agent-role"
fi

echo "WORKTREE: $WT"
echo "BRANCH: ${ACTUAL_BRANCH:-$BRANCH}"
echo "TITLE: $TITLE"
echo "$MODEL_LINE"

if [[ -z "$SETUP_CMD" ]]; then
  t3wt_mark_setup_done "$WT" spawn-agent
  echo "SETUP: none"
  exit 0
fi

# ---- setup, then the task ----

t3wt_log "setup: $SETUP_CMD（$WT）"
T3WT_SETUP_LOG=""
setup_rc=0
t3wt_run_setup "$WT" "$SETUP_CMD" spawn-agent || setup_rc=$?
if [[ $setup_rc -ne 0 ]]; then
  echo "SETUP: failed (log: $T3WT_SETUP_LOG)"
  {
    echo "[t3-worktree] ERROR: worktree の準備に失敗しました（exit の詳細はログ）。作業の指示は送っていません。"
    [[ -f "$T3WT_SETUP_LOG" ]] && tail -20 "$T3WT_SETUP_LOG" | sed 's/^/    /'
    echo "  スレッド $THREAD は待機中のままです。直して準備をやり直したら、指示を送ります:"
    echo "    send-to-agent.sh $THREAD \"<指示文>\""
    echo "  やめるときは remove-worktree.sh $BRANCH --force --delete-branch"
  } >&2
  exit 3
fi
echo "SETUP: done (log: $T3WT_SETUP_LOG)"

# Let the standby turn finish, so the task arrives as a fresh turn.
deadline=$((SECONDS + ${T3_WORKTREE_STANDBY_TIMEOUT:-300}))
while :; do
  detail=$(t3wt_thread_detail "$THREAD" || true)
  state=$([[ -n "$detail" ]] && t3wt_thread_state "$detail" || echo unknown)
  t3wt_is_running_state "$state" || break
  if (( SECONDS >= deadline )); then
    t3wt_log "WARNING: 待機の返事が終わりません（$state）。指示は次のターンとして入ります"
    break
  fi
  sleep "${T3_WORKTREE_POLL_INTERVAL:-2}"
done

printf '%s' "$PROMPT" | "$T3_BIN" thread send "$THREAD" - >/dev/null ||
  t3wt_die "準備は済みましたが、指示の送信に失敗しました。send-to-agent.sh $THREAD で送り直してください"
echo "TASK: sent to $THREAD"

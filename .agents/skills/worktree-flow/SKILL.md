---
allowed-tools: Bash(*/scripts/*.sh *), Bash(t3 thread *), Bash(~/src/github.com/ncukondo/agent-manager/bin/t3ctl *), Bash(t3ctl *), Bash(gh pr *), Bash(gh api *), Bash(git *), Bash(jq *), Read
argument-hint: implement / review / fix-reviews / merge <PR> / status / pr-comments <PR> と対象
description: タスク → PR → レビュー → マージの流れを、T3 のスレッドの worker と reviewer で回す（t3-worktree の上の層）。ROADMAP のタスクの並列実装（小さな指揮役）、PR のレビュー、指摘の修正、マージと後片付け、状態の確認、モデルの選び方の手順と、既定の roles（implement / review）・merge-pr.sh を持つ。「/implement」「/review」「/fix-reviews」「/merge-pr」「/status」「/pr-comments」に当たる作業で使う。
metadata:
    github-path: skills/worktree-flow
    github-ref: refs/heads/main
    github-repo: https://github.com/ncukondo/agent-skills
    github-tree-sha: 463709354b052ab86819da1574264fd4c51ea67e
name: worktree-flow
---
# worktree-flow: タスク → PR → レビュー → マージ

[t3-worktree](../t3-worktree/)（下の層: スレッドと worktree の起動・監視・後片付け）の上に、タスクを PR にしてマージするまでの流れを載せる skill。search-hub と reference-manager の `/implement` などの skill・`spec/roles`・`scripts/` の共通部分をここに集め、リポジトリごとの差は設定ファイルに寄せる。

- worker と reviewer は T3 のトップレベルのスレッドで動き、ユーザーが画面から直接見て話しかけられる
- 並列のときは**小さな指揮役**を置く（依存順・上限の順番待ち・main での後片付け・まとめた報告だけを持つ）。1 件だけなら指揮役なしで回せる
- 監視はポーリングせず、T3 の待ち合わせ（`wait-agents.sh` のバックグラウンド実行、MCP の `t3_thread_wait`・`watch_pull_request`）で起こしてもらう
- マージは**ユーザーの承認の後**、指揮役が 1 件ずつ行う
- ユーザーが判断を返すのは**指揮役（起動元）のスレッドだけ**。報告を読み終えた worker・reviewer のスレッドは settle して画面から下げる（[references/implement.md](references/implement.md)）

マージをユーザーだけが行うリポジトリ（bluewind など）は、この skill を使わず t3-worktree だけを使う。

## 前提

- **t3-worktree を同じ skills ディレクトリに入れる**（スクリプトは `../t3-worktree/scripts/` を使う）

  ```bash
  zsh -c 'source ~/.zsh_aliases && for s in "$@"; do gh skill install ncukondo/agent-skills "$s" || exit 1; done' _ t3-worktree worktree-flow
  ```

  dotfiles の `gh()` ラッパーが、Claude Code・codex・agy のどれからも読める場所に置く。codex と agy のシェルにはラッパーが無いので `zsh -c` から呼ぶ。codex は sandbox の外で実行する

- t3-worktree の前提（`t3`、`t3ctl`、`git`、`jq`）と `gh`
- 本体の checkout から実行する（指揮役は本体の main で動く）

## 操作ごとの手順

操作を始める前に、該当する references を読む。

| 操作 | 読むもの | 中身 |
|---|---|---|
| 実装を回す（`/implement`） | [references/implement.md](references/implement.md) | 小さな指揮役の持ち物、起動・待ち・起こされたときの判断、失敗と作り直し。1 件だけのとき |
| レビュー（`/review`、`/review-pr`） | [references/review.md](references/review.md) | 実装の worktree に reviewer を付ける（`spawn-agent.sh --attach`）、まとめてレビュー、別の提供元の 2 本目 |
| 指摘の修正（`/fix-reviews`） | [references/fix-reviews.md](references/fix-reviews.md) | changes requested の PR を探し、worker に直させる |
| コメント対応（`/pr-comments`） | [references/pr-comments.md](references/pr-comments.md) | worker がコメントに返信・修正する手順 |
| マージ（`/merge-pr`） | [references/merge.md](references/merge.md) | `merge-pr.sh` の動き、マージ後の ROADMAP、うまくいかないとき |
| 状態（`/status`） | [references/status.md](references/status.md) | スレッド・スレッドの無い worktree・PR・ROADMAP をまとめる。指揮役の作り直しにも使う |
| モデルの選び方 | [references/model-policy.md](references/model-policy.md) | 起動元と同じが基本。same / lighter / stronger / other-provider、2 回失敗したら上げる |

リポジトリの `/implement` などの呼び名は、そのまま使えるようにしてよい（リポジトリに「worktree-flow の references/implement.md に従う」とだけ書いた薄い skill を置く）。

## スクリプト

`scripts/` にある。`F` をこの skill の `scripts/` とする。t3-worktree のスクリプト（`spawn-agent.sh`・`monitor-agents.sh`・`wait-agents.sh`・`send-to-agent.sh`・`kill-agent.sh`・`remove-worktree.sh`）の場所は `bash "$F/flow-config.sh" --t3-worktree` で出る。

| スクリプト | 用途 |
|---|---|
| `flow-config.sh [<key>\|--role-file <role>\|--task-file <branch>\|--t3-worktree]` | 設定の値（既定込み）、役割の指示のファイル、ブランチのタスクファイル |
| `spawn-worker.sh <branch> <task-keyword> [--scope "<steps>"] [--existing] [spawn-agent の引数]` | implement の worker を起動する（`spawn-agent.sh --create --role implement --ending pr` の薄いラッパー）。`max_workers` に達していれば終了コード 4 で断る |
| `spawn-reviewer.sh <PR> [spawn-agent の引数]` | worktree の無い PR に reviewer を起動する（新しい worktree）。実装の worktree があるときは使わない（review.md の A） |
| `check-task-completion.sh <branch> pr-creation` / `<branch> review <PR>` | gh で段階を判定: `pending`・`ci-pending`・`ci-failed`・`completed` / `pending`・`approved`・`changes_requested`・`commented` |
| `merge-pr.sh <PR> [--squash\|--merge\|--rebase] [--no-task] [--force-worktree] [--dry-run]` | CI を待ってマージし、スレッド・worktree・ブランチ・タスクファイルを片付ける（merge.md） |

## 設定ファイル（`.agents/worktree-flow.toml`）

リポジトリの本体に置く（`.claude/worktree-flow.toml` でもよい）。形は t3-worktree の設定と同じ（1 行に `key = "値"`。配列は使えないので、`check` は 1 行のコマンドにする）。無ければ既定で動く。

```toml
spec_entry   = "spec/README.md"     # 既定: spec/README.md、無ければ spec/_index.md
tasks_dir    = "spec/tasks"         # 既定
roadmap      = "spec/tasks/ROADMAP.md"   # 既定: <tasks_dir>/ROADMAP.md
roles_dir    = "spec/roles"         # 既定。<roles_dir>/<role>.md が無ければ同梱の roles/
check        = "npm run test:all && npm run lint && npm run typecheck"   # 既定なし
merge_method = "squash"             # squash（既定）/ merge / rebase
max_workers  = 4                    # 既定 4
```

| リポジトリ | 違うところ |
|---|---|
| search-hub | `spec_entry = "spec/README.md"`。ほかは上の例のとおり |
| reference-manager | `spec_entry = "spec/_index.md"`。ほかは同じ |

worktree の準備（`npm ci` など）は worktree-flow ではなく t3-worktree の設定（`.agents/t3-worktree.toml` の `setup`）に書く。

## 役割（roles）

worker と reviewer の振る舞いは役割のファイルに書く。spawn は `--role` と `--role-file` で、worktree の `.agent-role`（gitignore 相当。`info/exclude`）に役割名を書かせ、指示文でファイルを名指しする。

- 既定は同梱の [roles/implement.md](roles/implement.md) と [roles/review.md](roles/review.md)
- リポジトリの `<roles_dir>/<role>.md` があればそちらを使う（`flow-config.sh --role-file <role>` で確かめられる）
- 終わり方は「報告して止まる」（`/exit` しない）。implement は `PR <URL>, head <SHA>, checks <状態>` の 1 行で終える
- 各リポジトリの AGENTS.md（か CLAUDE.md）に「`.agent-role` があれば、その役割の指示に従う」と書いておく（compact の後も役割を読み直せるように）

## 守ること

- 指揮役はコードを書かない・テストを実行しない・レビューしない・調査しない
- マージは**ユーザーの承認の後**だけ。worker と reviewer にはマージさせない
- main を触る処理（マージ・ROADMAP・タスクファイル）は指揮役 1 か所で、1 件ずつ
- 同時に動かすスレッドは `max_workers` まで。1 つの worktree で同時に動くスレッドは 1 本まで
- 完了待ちのループを自分で書かない（`wait-agents.sh` をバックグラウンドで、または MCP の待ち合わせ）
- レビューで見つけたことは、軽微なものも省かずにユーザーへ報告する

## テスト

```bash
bash skills/worktree-flow/test/run.sh      # 設定・タスクファイルの一致・merge-pr・spawn のラッパー（偽の gh / t3 / t3ctl）
```

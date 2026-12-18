# 状態を見る（`/status`）

プロジェクトと並列作業の今の状態をまとめる。指揮役を作り直したときの「状態の拾い直し」にも使う。`F` は worktree-flow の `scripts/`、`S` は t3-worktree の `scripts/`。

## 集めるもの

```bash
git branch --show-current && git status --short       # 本体の checkout
git worktree list
bash "$S/monitor-agents.sh"                                 # スレッドの状態・ブランチ・worktree
gh pr list --state open --json number,headRefName,title,reviewDecision
bash "$F/flow-config.sh"                                    # 設定（tasks_dir・roadmap・check・max_workers）
```

- `monitor-agents.sh` の `no-thread` の行は、**スレッドの無い worktree**（アーカイブ済み、または T3 の外で作られたもの）。マージ済みなら `remove-worktree.sh <branch> --delete-branch` で片付ける。作業中なら `spawn-agent.sh <branch> --attach` でスレッドを付け直す
- `waiting`・`waiting-approval` のスレッドは、人の答えを待っている。中身を読んでユーザーに伝える
- open な PR ごとに `bash "$F/check-task-completion.sh" <branch> pr-creation`、レビュー済みなら `... review <PR>` で段階を見る

ROADMAP の数え方（表の行に状態が書いてある形のとき）:

```bash
R=$(bash "$F/flow-config.sh" roadmap)
grep -E '^\|' "$R" | grep -c 'Done'; grep -E '^\|' "$R" | grep -c 'In Progress'; grep -E '^\|' "$R" | grep -cE 'Pending|Planned'
```

テストとビルドを見るときは、設定の `check`（`bash "$F/flow-config.sh" check`）を本体で実行する。指揮役は自分で実行せず、必要なら worker に頼む。

## 報告の形

```markdown
## 状態

### タスク
- Done: X / In Progress: X / Pending: X
- 次に着手できるもの: [名前](spec/tasks/xxx.md)

### 並列作業
| スレッド | 状態 | ブランチ | PR | 段階 |
|---|---|---|---|---|
| <id> | running | feat/x | #12 | ci-pending |

- スレッドの無い worktree: （あれば一覧と、片付けてよいか）
- 人の答えを待っているスレッド: （あれば中身）

### 本体
- ブランチ: main / commit していない変更: あり・なし
```

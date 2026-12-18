# レビューの指摘を直す（`/fix-reviews`）

修正の要求（changes requested）が付いた PR を、worker に直させる。`F` は worktree-flow の `scripts/`、`S` は t3-worktree の `scripts/`。

## 1. 対象を探す

```bash
gh pr list --state open --json number,headRefName,title,reviewDecision \
  --jq '.[] | select(.reviewDecision == "CHANGES_REQUESTED")'
```

無ければそう報告して終わる。

## 2. 指摘を集める

```bash
gh pr view <PR> --comments
gh api repos/{owner}/{repo}/pulls/<PR>/reviews --jq '.[] | select(.state == "CHANGES_REQUESTED") | .body'
gh api repos/{owner}/{repo}/pulls/<PR>/comments --jq '.[] | "\(.path):\(.line // .original_line) \(.body)"'
```

## 3. worker に頼む

指示文には指摘の全文（か、要点と `gh` で読む方法）を入れ、「直したら `PR <URL>, head <SHA>, checks <状態>` で報告して止まる」で終える。手順の細部は [pr-comments.md](pr-comments.md)。

| 状況 | やり方 |
|---|---|
| 実装の worktree があり、worker のスレッドが止まっている | `bash "$S/send-to-agent.sh" <worker のスレッド> "<指示文>"`（実装の文脈がそのまま使える） |
| worker のスレッドの文脈が尽きている | `bash "$S/send-to-agent.sh" <thread> --fresh "<指示文>"` で、指摘と「commit 済みの状態から直す」を送る |
| worktree が無い | `bash "$S/spawn-agent.sh" --pr <PR> --role implement --role-file "$(bash "$F/flow-config.sh" --role-file implement)" -- "<指示文>"` |
| worktree はあるがスレッドが無い（アーカイブ済み） | `bash "$S/spawn-agent.sh" <branch> --attach --role implement --role-file ... -- "<指示文>"` で付けるか、`remove-worktree.sh <branch>` してから上の `--pr` |

- 同時に動かすのは `max_workers` まで（reviewer と fixer も数える）
- 1 つの worktree で同時に動かすスレッドは 1 本まで（reviewer が動いていたら待つ）

## 4. 終わったら

報告の 1 行を受け取ったら、そのスレッドを settle し（[implement.md](implement.md) の「報告を読んだスレッドは settle する」）、ユーザーに「直したこと」を報告し、もう一度レビューするかマージするかを尋ねる（[review.md](review.md) / [merge.md](merge.md)）。

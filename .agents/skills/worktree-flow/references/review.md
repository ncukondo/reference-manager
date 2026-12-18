# PR をレビューする

`F` は worktree-flow の `scripts/`、`S` は t3-worktree の `scripts/`。reviewer の役割の指示は `F/flow-config.sh --role-file review`（リポジトリの `roles_dir` が優先、無ければ同梱の `roles/review.md`）。

## A. 実装の worktree でレビューする（既定）

実装の worker が止まった（completed）worktree に、**別のスレッド**として reviewer を付ける。worker と文脈を分けるため。

1. `bash "$S/monitor-agents.sh"` で、その worktree で動いているスレッドが無いことを確かめる（1 つの worktree で同時に動くのは 1 本まで。`--attach` も動いていれば断る）
2. 起動する

   ```bash
   bash "$S/spawn-agent.sh" <branch> --attach --role review \
     --role-file "$(bash "$F/flow-config.sh" --role-file review)" --ending report \
     --title "<repo>-review-<PR 番号>" -- \
     "PR #<n> をレビューする。結果を gh pr review で投稿し、Verdict と見つけたこと（軽微なものも全部）を要約して報告する。コードは直さない。"
   ```

   `.agent-role` は worker のものなので書き換えない（`--attach` の指示文にそう入る）。モデルは省くと起動元と同じになる。大きな PR なら `stronger`（[model-policy.md](model-policy.md)）。

   t3ctl が `spawn --existing-worktree` に対応していなければ、`spawn-agent.sh` は MCP の `t3_thread_launch`（`workspaceStrategy: existing_worktree`）の呼び方を出して止まるので、それで起動する

3. 待つ: `bash "$S/wait-agents.sh" <thread>` をバックグラウンドで（または MCP の `t3_thread_wait`）

別のやり方: worker のスレッド自身に `bash "$S/send-to-agent.sh" <thread> --fresh "<review の指示>"` を送る（文脈が消えるので、実装の先入観なしにレビューできる）。ただし実装の会話は失われる。

## B. worktree の無い PR をまとめてレビューする（`/review`）

```bash
gh pr list --state open --json number,headRefName,title
bash "$F/spawn-reviewer.sh" <PR 番号>     # origin/<branch> から新しい worktree を作って reviewer を起動
```

- そのブランチの worktree が残っていれば `spawn-reviewer.sh` は断る（A を使う）
- 同時に動かすのは `max_workers` まで。超えたら 1 本終わるのを待つ
- 1 つずつ順に起動する（worktree の作成がぶつからないように）

## C. 2 本目のレビュー（別の提供元）

重要な PR や大きな PR では、別の提供元（今は Claude ⇔ Codex）に**コメントだけ**の 2 本目を頼む（`other-provider`）。

```bash
bash "$S/spawn-agent.sh" --pr <n> --role review --ending report --provider <別の提供元> --model <モデル> -- \
  "PR #<n> を見て、気づいた問題を gh pr review <n> --comment で投稿する。commit・push・--approve・--request-changes はしない。<review.md の要点>"
```

- Codex には Claude の hooks・CLAUDE.md・`.claude/skills` が効かない。役割の要点と禁止事項を指示文に必ず書く
- 実装の worktree が残っていれば、`--pr` では断られる。そのときは `spawn-agent.sh <branch> --attach ... --provider <別の提供元> --model <モデル>` で付ける（1 本目の reviewer が終わってから）
- 結果は、指揮役が 1 本目の結果と並べてユーザーに報告する

## レビューが終わったら

```bash
bash "$F/check-task-completion.sh" <branch> review <PR>   # pending / approved / changes_requested / commented
gh pr view <PR> --json reviews
```

**見つけたことを省かずにユーザーへ報告する**（Critical/Major、Minor/Suggestions、テストと CI の状態）。そのうえで「マージするか、直すか」を尋ねる。reviewer のスレッドは止まっている。報告を読んだら settle する（`t3ctl settle <thread>`、または MCP の `t3_thread_organize`、`action: settle`。[implement.md](implement.md) の「報告を読んだスレッドは settle する」）。もう使わないなら `bash "$S/kill-agent.sh" <thread>` でアーカイブしてもよい（worktree は worker と共用なので消さない）。

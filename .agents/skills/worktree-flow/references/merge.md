# マージと後片付け（`/merge-pr`）

**ユーザーが承認した PR だけ**をマージする。マージは指揮役（か、指揮役なしならメインのスレッド）が、本体の checkout で **1 件ずつ順に**行う。worker・reviewer にはマージさせない。

```bash
bash "$F/merge-pr.sh" <PR 番号> [--squash|--merge|--rebase] [--no-task] [--force-worktree] [--dry-run]
```

`F` は worktree-flow の `scripts/`。

## merge-pr.sh がすること

1. `gh pr view` で状態を見る。閉じられた（マージされていない）PR はここで止まる。マージ済みなら後片付けだけ行う
2. CI を待つ（`gh pr checks`。失敗していれば止まる。check が 1 つも無ければ成功とみなす。`--ci-timeout`、既定 600 秒）
3. `gh pr merge --<方法>`（既定は設定の `merge_method`、無ければ squash）
4. 本体の checkout を base ブランチ（普通は main）にして更新する（`pull --ff-only`、だめなら `--rebase`。`--autostash`）。本体が別のブランチで変更があれば切り替えない
5. t3-worktree の `remove-worktree.sh <branch> --delete-branch`: ブランチのスレッドを止め（interrupt・アーカイブ）、worktree を消し、**ローカル**のブランチを消す。commit していない変更がある worktree は残す（`--force-worktree` で消す）
6. リモートのブランチが残っていれば消す
7. タスクファイルを `<tasks_dir>/completed/` に移す（`git mv`。commit はしない）。ブランチ名とファイル名の曖昧一致で、候補が 1 つに決まるときだけ移す

終了コード 0 で完了、1 でマージできなかったか後片付けが残った（出力を見る）。

## マージの後（指揮役が main で行う）

1. ROADMAP（`flow-config.sh roadmap`）の該当タスクを Done にする
2. タスクファイルの移動と ROADMAP をまとめて commit し、push する
3. 待ち行列に次のタスクがあれば起動する（[implement.md](implement.md)）

複数の PR をマージするときも、`merge-pr.sh` を順に実行する（並列にしない。main の更新とタスクファイルの移動がぶつかる）。

## うまくいかないとき

- **アーカイブの案内が出た**: t3ctl に `archive` が無いと、スレッドのアーカイブは MCP の `t3_thread_organize`（`action: archive`）か画面で行う
- **worktree が消えない**: commit していない変更がある。中身を確かめ、捨ててよければ `--force-worktree` で（マージ済みなら再実行すると後片付けだけ行う）
- **ローカルのブランチが残った**: push していないコミットがあるかもしれない。確かめて、不要なら `remove-worktree.sh <branch> --delete-branch --force`
- **タスクファイルが見つからない**: 名前が曖昧。手で `git mv <file> <tasks_dir>/completed/`

# 実装を回す（指揮役 / 1 件だけのとき）

ROADMAP のタスクを worker に実装させ、PR → レビュー → マージまで進める手順。`F` は worktree-flow の `scripts/`、`S` は t3-worktree の `scripts/`（`F/flow-config.sh --t3-worktree` で出る）。

## 1 件だけのとき（指揮役なし）

```bash
bash "$F/spawn-worker.sh" <branch> <task-keyword>       # THREAD: を控える
bash "$S/wait-agents.sh" <thread> --timeout 7200        # バックグラウンドで
```

worker は `PR <URL>, head <SHA>, checks <状態>` の 1 行で止まる。そのあとは [review.md](review.md) → ユーザーの判断 → [merge.md](merge.md)。

## 並列のとき: 小さな指揮役

メインのスレッドが指揮役になる。指揮役が持つのは次の 4 つだけ（ADR-007 の決定 C）。

1. **依存の順番**: ROADMAP の依存を見て、着手できるタスクを決める
2. **上限の順番待ち**: 同時に動かす worker は `max_workers`（既定 4）まで。超えるタスクは待ち行列に置き、1 本終わるたびに次を起動する（`spawn-worker.sh` は上限に達していると終了コード 4 で断る）
3. **main での後片付けを 1 か所に集める**: マージ（`merge-pr.sh`）・ROADMAP の更新・タスクファイルの移動・その commit は、指揮役だけが **1 件ずつ順に**行う。worker や reviewer に main を触らせない（同時に main の checkout を触ると衝突する）
4. **まとめた報告**: 各スレッドの結果を集め、ユーザーに 1 か所で報告し、判断（マージするか・直すか）を仰ぐ。**ユーザーが答えるのは指揮役のスレッドだけ**にする（下の「報告を読んだスレッドは settle する」）

指揮役は**自分でコードを書かない・テストを実行しない・レビューしない・調査しない**。それらは worker と reviewer に任せる。CI の監視とレビューの依頼の細部も、各スレッドの報告と T3 の通知に任せる。

### 手順

1. **タスクの分析**: `flow-config.sh roadmap` の ROADMAP で「Planned / Pending」のタスクと依存を見る。`git worktree list` と `bash "$S/monitor-agents.sh"` で、すでに動いているものを確かめる
2. **起動**: 着手できるタスクごとに、1 つずつ順に

   ```bash
   bash "$F/spawn-worker.sh" <branch> <task-keyword> [--scope "Steps 1 and 2 only"] [モデルの指定]
   ```

   出力の `THREAD:`・`BRANCH:`・`MODEL:` を控える（モデルの決め方は [model-policy.md](model-policy.md)）。`SETUP: failed` なら、ログを読んでユーザーに報告する（指示は送られていない）
3. **待つ（イベントで起こしてもらう）**: worker 1 本ごとに、完了待ちをバックグラウンドで走らせる

   ```bash
   bash "$S/wait-agents.sh" <thread> --timeout 7200      # run_in_background で。終わると起こされる
   ```

   T3 のスレッドの中なら、MCP の `t3_thread_wait`（最大 45 秒。時間切れなら呼び直す）や `t3_thread_launch` の `notifyOnCompletion` も使える。CI とレビューの変化は MCP の `watch_pull_request` で起こしてもらう。
   **ポーリングのループを自分で書かない**（`sleep` と状態確認の繰り返しは文脈を使い、zsh の単語分割で誤判定もする）
4. **起こされたら**: そのスレッドだけを見る

   ```bash
   t3ctl read <thread> --messages 3                 # 最後の報告（PR の 1 行）
   bash "$F/check-task-completion.sh" <branch> pr-creation   # pending / ci-pending / ci-failed / completed
   ```

   | 状態 | 次 |
   |---|---|
   | `completed`（PR あり・CI 成功） | レビューを起動する（[review.md](review.md)） |
   | `ci-failed` | 同じスレッドに `send-to-agent.sh <thread> "CI が落ちている。gh pr checks を見て直し、同じ 1 行で報告して"` |
   | `ci-pending` | `watch_pull_request` か、少し後にもう一度 |
   | `pending`（PR なし） | スレッドの最後を読む。質問待ちならユーザーに伝える。失敗なら下の「失敗したとき」 |

   報告を読んだら、そのスレッドを settle する（下の「報告を読んだスレッドは settle する」）
5. **レビューの結果をまとめて報告**: reviewer の結果（[review.md](review.md)）を、見つけたことを省かずにユーザーへ報告し、マージか修正かを尋ねる
6. **修正**（ユーザーが求めたら）: [fix-reviews.md](fix-reviews.md)
7. **マージ**（ユーザーの承認後）: [merge.md](merge.md)。1 件ずつ順に。終わったら ROADMAP を更新して commit・push し、待ち行列の次のタスクを起動する

### 報告を読んだスレッドは settle する

T3 の画面では、同じプロジェクトのスレッドが並んで出る。worker が `PR <URL>, …` で止まったスレッドを見たユーザーは、そこで答えてよいのか（レビュー前のマージなど）分からない。そこで、ユーザーが答える場所を指揮役のスレッドに 1 本化する。

- 指揮役は、worker・reviewer・fixer の**最後の報告を読んだら、そのスレッドを settle する**（`t3ctl settle <thread>`、または MCP の `t3_thread_organize`、`{"action": "settle", "threadId": "<thread>"}`）。画面で判断が要るものとして残るのは指揮役のスレッドだけになる
- settle は表示の整理だけ。スレッドと worktree は残り、あとで同じスレッドに指示を送れる（修正の依頼など）。送ったあとも settle のままなら `unsettle` する（`t3ctl unsettle <thread>`）
- settle **しない**: `waiting` / `waiting-approval`（ユーザーへの質問や承認で止まっている）スレッド。中身を指揮役からユーザーに伝え、答えは指揮役が送る
- ユーザーに報告するときは、判断を指揮役のスレッドで受けることを書き添える
- T3 のスレッドの外で指揮役を動かしているときは MCP が無いので、`t3ctl settle` を使う（t3ctl が無ければ、画面で settle するようユーザーに伝える）

### 失敗したとき

- スレッドが `failed`・`interrupted` で終わった、または同じ失敗を繰り返す: 中身を読み、同じスレッドに続きを送るか、`freshContext` で「commit 済みの状態から再開」を送る（MCP の `t3_thread_send`）
- **同じタスクで 2 回失敗した、CI が続けて落ちた**: `stronger` で作り直すか、`other-provider` に見立てを頼む（[model-policy.md](model-policy.md)）。作り直すときは、worker に commit・push させてから `remove-worktree.sh <branch> --delete-branch`（ローカルのブランチは push 済みのときだけ消える。spawn は worktree の無いローカルブランチがあると断る）→ `spawn-worker.sh <branch> <kw> --existing`
- `waiting` / `waiting-approval`: worker がユーザーへの質問か承認で止まっている。中身をユーザーに伝える（指揮役が勝手に答えない）

### 指揮役の文脈が尽きたとき・作り直したとき

指揮役は起こされたときだけ動くので文脈は小さく済むが、作り直してもよい。新しい指揮役は [status.md](status.md) で状態を拾い直す（動いているスレッド、スレッドの無い worktree、open な PR、ROADMAP）。

## worker の終わり方（決まり）

worker は PR を作り、`PR <URL>, head <SHA>, checks <状態>` の 1 行を報告して止まる。マージはしない。`/exit` もしない（スレッドは completed になり、あとで指示を足せる）。

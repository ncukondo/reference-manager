---
allowed-tools: Bash(*/scripts/*.sh *), Bash(t3 thread *), Bash(~/src/github.com/ncukondo/agent-manager/bin/t3ctl *), Bash(t3ctl *), Bash(git *), Bash(jq *), Read
argument-hint: <branch> と作業内容、または 監視・待ち・停止・後片付けなどの操作
description: T3 Code のスレッドと git worktree で並列エージェントを管理する。ブランチごとに T3 が作る worktree でスレッドを起動し（worktree の準備は起動スクリプトが実行してから指示を送る）、監視・完了待ち・指示・停止・後片付けを行う。並列実装・レビュー・調査のワーカーを起動するときに使う。マージはしない（流れは worktree-flow か各リポジトリの手順）。herdr-worktree の T3 版。
metadata:
    github-path: skills/t3-worktree
    github-ref: refs/heads/main
    github-repo: https://github.com/ncukondo/agent-skills
    github-tree-sha: 26bc53d0d0b70936b7d17a5b8909c2067723f89a
name: t3-worktree
---
# t3-worktree: T3 のスレッドで worktree の並列エージェントを管理する

ブランチごとに T3 Code（`t3 thread start --worktree`）が git worktree を作り、そこでスレッドを起動する。スレッドは T3 の画面のサイドバーに出るトップレベルのスレッドなので、ユーザーが直接見て話しかけられる。権限は T3 の既定（auto）。

[herdr-worktree](../herdr-worktree/) の T3 版。herdr の pane の代わりに T3 のスレッドを使う。この skill は下の層で、**マージをしない**。タスク → PR → レビュー → マージの流れは上の層の [worktree-flow](../worktree-flow/) か、各リポジトリの手順で行う。この skill だけを使うリポジトリもある（worktree-flow には依存しない）。

## 前提

- `t3`（T3 Code の CLI。v0.1.16 で確認）と、T3 のサーバーが動いていること
- `t3ctl`（agent-manager の `bin/t3ctl`）: 起動元のモデルの引き継ぎ、中断、完了待ちに使う。PATH に無ければ `~/src/github.com/ncukondo/agent-manager/bin/t3ctl` を探す。環境変数 `T3_WORKTREE_T3CTL` で場所を指定できる（`none` で使わない）。無いときは `t3` CLI でできる範囲（起動・送信・状態の表示・完了待ち）だけになる
- `git`、`jq`、`gh`（`--pr` を使うとき）
- **対象のリポジトリの中から実行する**。本体の checkout からでも worktree の中からでもよい（本体は `git rev-parse --git-common-dir` で探す）
- リポジトリが T3 にプロジェクトとして登録されていること（本体のパスで登録。複数あるときは設定 `t3_project` で id を指定）

## スクリプト一覧

スキルの `scripts/` にある。`<thread>` はスレッド id（t3ctl があればタイトルやラベルでもよい）。

| スクリプト | 用途 |
|---|---|
| `spawn-agent.sh <branch> (--create\|--pr <n>\|--existing\|--attach) [--base <ref>] [--role <r>] [--role-file <path>] [--title <t>] [--provider <p> --model <m>] [--effort <e>] [--setup <s>] [--ending pr\|report\|none] [--dry-run] [-- <prompt>]` | worktree とスレッドを作り、準備を実行してから指示を送る。`THREAD:`・`WORKTREE:`・`BRANCH:`・`TITLE:`・`MODEL:`・`SETUP:`・`TASK:` の行を出す |
| `monitor-agents.sh [--json] [--all]` | このリポジトリのスレッドの状態・ブランチ・worktree。スレッドの無い worktree も `no-thread` で出す。`--all` で本体の checkout のスレッドも出す |
| `wait-agents.sh <thread>... [--timeout <秒>] [--exit-status]` | どれも動いていない状態になるまで待つ（既定 7200 秒）。終了コード 0: 全部止まった、2: 時間切れ、1: エラー。`--exit-status` を付けると、止まり方も分ける: 0 全部完了、3 失敗・中断・取り消しがある、4 質問・承認待ちがある（重なったら 2 > 1 > 4 > 3 > 0）。t3ctl に `wait --exit-status` があればそれを使い、無ければ状態の行から同じように決める |
| `send-to-agent.sh <thread> "<text>" [--fresh]` | 指示を送る。動いているスレッドには次のターンとして入る |
| `kill-agent.sh <thread> [--keep]` | run を中断し、アーカイブする（アーカイブは「T3 の挙動の注意」の 3） |
| `remove-worktree.sh <branch> [--delete-branch] [--force]` | ブランチのスレッドを止め、worktree を消す。マージとは関係なく呼べる |

### spawn-agent.sh の起動の仕方

| 指定 | ブランチ | もと | upstream |
|---|---|---|---|
| `--create` | 新しいブランチ `<branch>` | `--base`（既定 `origin/<既定のブランチ>`、`git fetch` してから） | 付けない（最初の push は `git push -u origin <branch>`）。T3 が base を upstream にしたら外す |
| `--pr <n>` | PR の head ブランチ（`gh pr view` で引く） | `origin/<head>` | `origin/<head>` に設定する |
| `--existing` | 既存のリモートブランチ | `origin/<branch>` | `origin/<branch>` に設定する |
| `--attach` | worktree のあるブランチ | 既存の worktree（新しく作らない） | 触らない（下の「2 本目のスレッド」） |

- そのブランチの worktree がすでにあれば起動しない（`--attach` を除く）。2 本目のスレッドの付け方（下の節）を案内して止まる
- worktree の無いローカルブランチが残っていても起動しない（`remove-worktree.sh <branch> --delete-branch` で消してから）
- タイトルの既定は `<repo>-<role か agent>-<branch の / を - に>`（例: `search-hub-implement-feat-provider-omits`）
- `--dry-run` で、起動せずに `t3` のコマンド・準備のコマンド・指示文を確かめられる
- 終了コード: 0 成功、1 起動前・起動時のエラー、3 準備に失敗（スレッドは待機のまま、指示は未送信）

### 起動の流れと worktree の準備

T3 のプロジェクトの setup script（`runOnWorktreeCreate`）は、`t3 thread start --worktree` や MCP の `t3_thread_launch` で作った worktree では**実行されない**（t3 v0.1.16、bluewind で確認）。指示文に「最初に `npm ci` を実行」と書くだけでは、agent が飛ばすこともある。そこで spawn は準備を自分で実行してから指示を送る。

1. 準備のコマンドがあれば、スレッドを**待機の指示**（「準備が終わるまで待機。返事は『待機します』だけ」）で起動する。無ければ本来の指示で起動して 4 へ
2. スレッドの `worktreePath` で worktree を見つけ、upstream を整え、`.agent-role` を書く
3. worktree で準備を実行する（`bash -c` なので `&&` や引用符も使える）。出力は worktree の git dir の `t3-worktree-setup.log` に書き、成功したら同じ場所に `t3-worktree-setup-done` を置く（どちらも `git status` に出ない）。**失敗したら指示を送らずに止まり**、ログのパスとスレッド id を出す（終了コード 3）
4. 待機のターンが終わるのを待って（`T3_WORKTREE_STANDBY_TIMEOUT`、既定 300 秒。過ぎたら次のターンとして入る）、本来の指示を `t3 thread send` で送る

準備に失敗したときは、ログを読んで直し、worktree で準備をやり直してから `send-to-agent.sh <thread> "<指示文>"` で送る。やめるなら `remove-worktree.sh <branch> --force --delete-branch`。

画面から作ったスレッドなど、spawn を通らない worktree のための安全網として、SessionStart の hook `hooks/ensure-setup.sh` がある（下の「hooks の登録例」）。spawn と hook は同じ lock と完了の印を使うので、準備が 2 回走ることはない。

### 指示文の組み立て

本来の指示は、渡した本文の前後に次を足して 1 通にする（先頭から順に）。

1. **準備の済んだこと**（準備があったとき）: 「この worktree の準備 `<コマンド>` は起動スクリプトが実行済み」の 1 行
2. **役割**（`--role` のとき）: 「`.agent-role` に `<role>` と書き、AGENTS.md / CLAUDE.md の役割の指示に従う」。`--role-file` を付けると、役割の指示のファイルも名指しする。spawn も worktree ができたら `.agent-role` を書き、`$(git rev-parse --git-common-dir)/info/exclude` に `.agent-role` を足す（`.gitignore` は触らない）
3. **本文**（`-- <prompt>`）
4. **終わり方**（`--ending`。既定 `pr`）:
   - `pr`: commit・push して PR を作り、最後に **`PR <URL>, head <SHA>, checks <状態>`** の 1 行で報告して止まる。マージはしない
   - `report`: 結果を要約して報告し、止まる（レビュー・調査向け）
   - `none`: 何も足さない

`.agent-role` を読む側の指示は、各リポジトリの AGENTS.md（か CLAUDE.md）に書く。例:

```markdown
## Agent Role

`.agent-role`（gitignore 済み）があれば、そこに書かれた役割の指示（`spec/roles/<役割>.md`）に従う。compact の後も読み直す。
```

## 基本ワークフロー

```bash
S=<このスキルの scripts/ への絶対パス>   # 例: .claude/skills/t3-worktree/scripts

# 1. 起動（新しいブランチ + worktree + 準備 + スレッド）
bash "$S/spawn-agent.sh" feat/my-feature --create --role implement -- "docs/plan.md に従って実装する"
#   THREAD: <id> / WORKTREE: <パス> / BRANCH: feat/my-feature / MODEL: ... / SETUP: done ... を控える

# 2. 完了待ち（バックグラウンドで走らせ、終わったら起こしてもらう）
bash "$S/wait-agents.sh" <id1> <id2> --timeout 7200

# 3. 状態と出力の確認
bash "$S/monitor-agents.sh"
t3ctl read <id> --messages 3        # または t3 thread show <id> --messages 3

# 4. 追加の指示
bash "$S/send-to-agent.sh" <id> "CI が落ちているので直して"

# 5. 後片付け（マージの後、または作業をやめたとき）
bash "$S/remove-worktree.sh" feat/my-feature --delete-branch
```

- 並列に起動するときも spawn は 1 つずつ順に実行する（`git fetch` と worktree の作成がぶつからないように）。同時に動かすのは 4 本程度までを目安にする
- 完了待ちを自分でループに書かない。`wait-agents.sh` をバックグラウンドで走らせるか、T3 のスレッドの中なら MCP の `t3_thread_wait` を使う。オーケストレーターのシェルが zsh だと `for t in $THREADS` が単語分割されず、「全部終わった」と誤判定する（herdr-worktree で実際に起きた事故）
- `waiting`（質問待ち）・`waiting-approval`（承認待ち）でも待ちは終わる。そのスレッドは人が答えないと進まないので、中身を読んで対応する。質問待ちのスレッドに `send` すると、それが答えになる

## 設定ファイル（`.agents/t3-worktree.toml`）

リポジトリの本体に置く（`.claude/t3-worktree.toml` でもよい）。TOML の小さな部分だけを読む: 1 行に `key = "値"`（`\"` と `\\` が使える）か `key = '値'`（そのまま）。表・配列・複数行は使えない。行末の `# コメント` は可。無くても動く。

```toml
setup = "auto"                       # auto（既定）/ none / "<コマンド>"
# worktree_root = "~/.t3/worktrees/search-hub"           # 既定 ~/.t3/worktrees/<本体のフォルダ名>
# extra_allowed_worktree_roots = "~/.herdr/worktrees/search-hub"   # 移行期間など。空白かカンマ区切り
# t3_project = "<T3 のプロジェクト id>"                    # 同じパスにプロジェクトが複数あるとき
```

| `setup` | 動き |
|---|---|
| `auto`（既定） | base の lockfile で決める: `pnpm-lock.yaml` → `pnpm install --frozen-lockfile`、`yarn.lock` → `yarn install --frozen-lockfile`、`package-lock.json` → `npm ci`。どれも無ければ「何も準備しない」と**警告を出す**（黙って何もしないことにはしない） |
| `"<コマンド>"` | spawn（と ensure-setup の hook）が worktree で `bash -c` で実行する。環境変数 `T3_WORKTREE_MAIN_ROOT` に本体のパスが入る |
| `none` | 何もしない（警告も出さない） |

`project`（T3 のプロジェクトの setup script に任せる）は**使えない**。上に書いたとおり、agent が作る worktree では実行されないため。同じコマンドを `setup` に書く。

リポジトリごとの例:

```toml
# bluewind（Rust）: 元の checkout の target/ を写す
setup = "cargo xtask wt-init"

# search-hub: npm ci と serena の有効化
setup = "npm ci && mkdir -p .claude && printf '{\"enableAllProjectMcpServers\":true,\"enabledMcpjsonServers\":[\"serena\"]}' > .claude/settings.local.json"
```

長くなるならスクリプトにして `setup = "scripts/wt-setup.sh"` と書いてもよい。`spawn-agent.sh --setup <値>` で 1 回だけ上書きできる。`worktree_root` と `extra_allowed_worktree_roots` は、`monitor-agents.sh` の「スレッドの無い worktree」と hook の許可先に使う。

## 2 本目のスレッド（同じ worktree）

実装の worktree でレビューさせるときなどは、`--attach` で同じ worktree に別のスレッドを付ける（t3ctl の `spawn --existing-worktree` を使う。2026-12 から）。

```bash
bash "$S/spawn-agent.sh" <branch> --attach --role review --role-file <path> --ending report -- "<指示文>"
```

- その worktree で動いているスレッドがあれば断る（1 つの worktree で同時に動くスレッドは 1 本まで）。`wait-agents.sh` で終わるのを待ってから付ける
- 新しい worktree は作らず、準備もしない（1 本目のときに済んでいる）。`SETUP: reused` を出す
- `.agent-role` は 1 本目のスレッドのものなので書き換えない。役割は指示文に書く（`--role` を付けると、そのように書いた段落が入る）
- モデルは、T3 のスレッドから呼べば起動元と同じ（t3ctl が options ごと引き継ぐ）。`--provider`/`--model`/`--effort` で変えられる
- タイトルは t3ctl の形（`<title>_<hostname>`）になる
- t3ctl が `spawn --existing-worktree` に対応していなければ、MCP の呼び方を出して止まる:

  ```
  t3_thread_launch {
    "title": "<repo>-review-<branch>",
    "message": "<指示文。役割と終わり方も書く>",
    "workspaceStrategy": { "type": "existing_worktree", "worktreePath": "<WORKTREE の行のパス>" }
  }
  ```

- 同じスレッドの文脈を消して別の役割に切り替えるなら `send-to-agent.sh <thread> --fresh "<指示>"`（/clear 相当）
- 別の worktree でレビューさせるなら `spawn-agent.sh --pr <n>`（同じブランチの worktree が無いときだけ）

## 後片付け

`remove-worktree.sh <branch> [--delete-branch] [--force]` はマージと関係なく単独で呼べる。

1. `git worktree list` でブランチの worktree を探す
2. その worktree のスレッドを探し、動いていれば `t3ctl interrupt`、続けてアーカイブ（`t3ctl archive` があれば使う。無ければ MCP の呼び方を出す）
3. `git worktree remove`。commit していない変更や追跡していないファイルがあれば**消さずに止まる**（`--force` で消す。gitignore されたもの、`node_modules` や `.agent-role` は数えない）
4. `--delete-branch`: **ローカル**のブランチだけを消す。`git branch -d` で消せないとき（squash マージの後など）は、先端がリモートのブランチに含まれていれば消す。含まれていなければ push していないコミットがあるかもしれないので残す（`--force` で消す）。リモートのブランチは触らない
5. `git worktree prune`

worktree の中からは実行できない（本体の checkout から実行する）。スレッドを消しても worktree は残るので、`monitor-agents.sh` の `no-thread` の行で残りを拾う。

## モデルの選び方

モデル名は skill やタスクに書かない。書くのは「どう変えたいか」の意図だけにする。

- **既定は起動元と同じ**: spawn は次の順で決め、`MODEL:` 行に由来を出す
  1. `--provider` / `--model`（`--model` だけなら provider は起動元から）
  2. 起動元の T3 スレッドの modelSelection（`t3ctl caller-model`。options の effort ごと引き継ぐ）
  3. 環境変数 `T3_WORKTREE_PROVIDER` / `T3_WORKTREE_MODEL`（T3 の外やタイマーから呼ぶとき）
  4. どれも無ければ止まる（T3 のプロジェクトに既定モデルを設定しない方針なので、`t3 thread start` は provider と model を必須とする）
- `--effort <段階>` は effort だけを差し替える（Claude は `effort`、Codex は `reasoningEffort` に読み替える）

| 意図 | 使う場面 | 変え方 |
|---|---|---|
| `same`（既定） | 普通の実装・レビュー | 何も付けない |
| `lighter` | 文書・typo の修正、機械的な lint 修正、状態のまとめ | まず `--effort` を下げる。完全に機械的なら同じ提供元の 1 段下のモデル |
| `stronger` | 設計判断、原因のわかりにくい不具合、セキュリティ、大きな PR のレビュー、2 回続けて失敗したタスク | まず `--effort` を上げる。足りなければ同じ提供元の 1 段上のモデル |
| `other-provider` | 重要な PR の 2 本目のレビュー、行き詰まった不具合の別の見立て | 別の提供元（Claude ⇔ Codex）を `--provider`/`--model` で |

意図を実際のモデルに直す対応表は agent-manager の t3ctl に 1 つだけ置く予定（要望 R9）。それまでは、そのとき使えるモデルを `t3ctl caller-model` や T3 の画面で確かめて指定する。

**Codex（別の提供元）は、当面は読むだけの作業に限る**。Codex は AGENTS.md と `.agents/skills` を読むが、CLAUDE.md・`.claude/skills`（symlink でなければ）・Claude Code の hooks は効かない（試行 2 で確認）。force push の禁止などが効かないので、指示文に役割と「commit・push・PR の承認をしない」を必ず書き、結果は `gh pr review --comment` か報告に限る（`--ending report`）。

## T3 の挙動の注意

運用と試行（2026-12-18、t3 v0.1.16）で分かったこと。

1. **worktree のフォルダ名に乱数が付く**: `~/.t3/worktrees/<プロジェクト>/<ブランチの / を - に>-<16 桁の 16 進>`。**フォルダ名からブランチ名を作らない**、ブランチからパスを計算しない。ブランチは `git branch --show-current`、パスは `git worktree list --porcelain` かスレッドの `worktreePath`（`t3 thread show --json`）から取る。スクリプトはすべてこの方式
2. **既存のリモートブランチを checkout しても upstream が付かない**（`--worktree origin/<b> --branch <b>`）。付けないと agent の `git push` が失敗するか別の所へ行く。spawn の `--pr`・`--existing` は `git branch --set-upstream-to=origin/<b>` を実行する
3. **アーカイブは CLI からできない**（MCP の `t3_thread_organize` の `archive` か画面だけ）。中断も CLI に無く、t3ctl（WebSocket RPC）で補う。スレッドを消しても worktree は残る
4. **T3 のプロジェクトに既定モデルを設定しない**。設定すると t3ctl の規則で起動元のモデルより優先されてしまう。そのため spawn はモデルを必ず明示する（上の節）
5. **プロジェクトの setup script（`runOnWorktreeCreate`）は、agent が作る worktree では動かない**（`t3 thread start --worktree`・`t3_thread_launch`）。準備は spawn が実行する（「起動の流れと worktree の準備」）
6. `t3 thread start` は指示を必須とする（待機のスレッドは作れない）。そのため準備の間は短い待機の指示を送っておく
7. **スレッドの中では `T3CODE_THREAD_ID` が入る**（`CLAUDE_WORKER_ID` は入らない）。手動起動を止める hook はこれで見分ける
8. T3 の worktree でも CLAUDE.md・`.claude/skills`・`.claude/settings.json` の deny 規則・PreToolUse の hook は効く（本体のリポジトリの信頼が効く）
9. **Claude は `.agents/skills` を直接は読まない**。`.claude/skills` が `../.agents/skills` への symlink なら読む。Codex は `.agents/skills` と AGENTS.md を読む
10. `t3 thread list --json` には `branch`・`worktreePath` が無い（`t3 thread show --json` にはある）。monitor はスレッドごとに show を呼ぶので、スレッドが多いと数秒かかる
11. t3ctl の status・interrupt は T3 の非公開のローカル API を使う。`t3 update` の後は agent-manager の `bash test/t3ctl.sh` で確かめる

## hooks の登録例

`hooks/` のスクリプトは、各リポジトリが自分の `.claude/settings.json` に登録する（skill を入れただけでは効かない）。パスは skill を入れた場所に合わせる。必要なものだけ登録すればよい。

**スクリプトと hook は必ず `bash "<パス>"` で呼ぶ。** `gh skill install` で入れると、ファイルの実行権限が落ちる（0644 になる。2026-12-18、search-hub で確認）。そのため、パスを直接実行すると `Permission denied` になる。この skill の中でもスクリプトどうしは `bash` で呼んでいる。

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [
          { "type": "command",
            "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/skills/t3-worktree/hooks/check-worker-launch.sh\"" },
          { "type": "command", "timeout": 600,
            "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/skills/t3-worktree/hooks/ensure-setup.sh\"" }
      ] }
    ],
    "PreToolUse": [
      { "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/skills/t3-worktree/hooks/validate-worktree-path.sh\"" },
          { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR/.claude/skills/t3-worktree/hooks/block-force-push.sh\"" }
        ] }
    ]
  }
}
```

| hook | 動き |
|---|---|
| `validate-worktree-path.sh` | `git worktree add` の先を `worktree_root`（と `extra_allowed_worktree_roots`）の下に限る。リポジトリ名は `--git-common-dir` から取るので、worktree の中でも正しく判定する（`$CLAUDE_PROJECT_DIR` のフォルダ名を使う旧版は worktree の中で誤っていた） |
| `check-worker-launch.sh` | T3 の worktree の中で、`T3CODE_THREAD_ID` も `CLAUDE_WORKER_ID` も無い（手で起動した）セッションを止め、spawn の使い方を案内する |
| `ensure-setup.sh`（任意） | worktree（本体以外）で完了の印が無ければ、設定の準備を実行して印を置き、agent に一言伝える。失敗しても止めず、ログのパスを伝えるだけ。spawn と同じ lock を使う。準備が長いので `timeout` を大きくする |
| `block-force-push.sh` | `git push --force`・`-f`・`--force-with-lease`・`--force-if-includes`・`+<refspec>` を止める |

**これらの hook は Claude Code にしか効かない。** Codex など別の提供元のスレッドには効かない（試行 2 で確認）。提供元に依存しない守りとして、GitHub のブランチ保護（main への force push と削除の禁止）と、husky などで git の pre-push hook（force push を止める）を併用する。

## テスト

```bash
bash skills/t3-worktree/test/run.sh          # 偽の t3 / t3ctl / gh / npm と使い捨ての git リポジトリで確かめる
```

本物の T3 には触らない（HOME も一時フォルダに差し替える）。

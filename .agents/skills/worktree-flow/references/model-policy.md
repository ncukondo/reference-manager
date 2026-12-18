# モデルの選び方（ADR-007 の決定 10）

モデルの入れ替わりは早いので、**skill やタスクにモデル名を書かない**。書くのは「どう変えたいか」という相対的な意図だけにする。意図を実際のモデルに直す対応表は 1 か所（agent-manager の t3ctl。要望 R9）にだけ置く予定。

## 基本: 起動元と同じ

`spawn-agent.sh`（と `spawn-worker.sh`・`spawn-reviewer.sh`）は、指定が無ければ起動元のスレッドの provider・モデル・options をそのまま使う（`t3ctl caller-model`）。T3 のプロジェクトに既定モデルは設定しない（設定すると t3ctl の規則で起動元より優先されてしまう）。決め方の順番は t3-worktree の SKILL.md の「モデルの選び方」。

## 意図

| 意図 | 使う場面の例 | 変え方 |
|---|---|---|
| `same`（既定） | 普通の TDD 実装、普通のレビュー | 何も付けない |
| `lighter` | 文書・typo の修正、タスクファイルや ROADMAP の移動、lint の機械的な修正、CI の再実行、状態のまとめ | まず `--effort` を 1〜2 段下げる。完全に機械的なら同じ提供元の 1 段下のモデル |
| `stronger` | 設計の判断が要るタスク、仕様・ADR の決定、原因のわかりにくい不具合、セキュリティに関わる変更、大きな PR のレビュー、2 回続けて失敗したタスク | まず `--effort` を上げる。足りなければ同じ提供元の 1 段上のモデル |
| `other-provider` | 重要な PR や大きな PR の 2 本目のレビュー、行き詰まった不具合の別の見立て、設計の代案 | 別の提供元（今は Claude ⇔ Codex）。結果は指揮役が元の結果と並べて報告する |

- **誰が決めるか**: 指揮役（または spawn を呼ぶ agent）が、タスクの中身を見て決める。タスクファイルに意図が書いてあればそれを優先する（任意の項目の例: `Agent: same|lighter|stronger, second-opinion: yes/no`）
- **実際の指定**: 対応表が t3ctl に入るまでは、`--effort <段階>` と `--provider <id> --model <slug>` で指定する。使えるモデルと effort の段階は、`t3ctl caller-model` や T3 の画面でそのときに確かめる（effort の名前は Claude が `effort`、Codex が `reasoningEffort`。spawn が読み替える）
- 表に無いモデルが起動元のときや、決められないときは、起動元のままにする

## 途中で上げる

同じタスクで **worker が 2 回失敗した**、または **CI が続けて落ちた**ら、指揮役は次のどちらかにする。

1. `stronger` で作り直す（push 済みを確かめて `remove-worktree.sh <branch> --delete-branch` → `spawn-worker.sh <branch> <kw> --existing --effort <上の段階>` など）
2. `other-provider` に見立てを頼む（読むだけの作業として。下の注意）

3 回目も同じ失敗なら、作業を止めてユーザーに判断を仰ぐ。

## 記録

使ったモデルと理由を残す。spawn の出力の `MODEL: <provider>/<model> <options> (from <由来>)` の行と、変えた理由（「2 回失敗したので stronger」など）を、指揮役の報告に書く。費用と結果をあとで見比べられるようにするため。

## 別の提供元（Codex）を使うときの注意

- Codex は AGENTS.md と `.agents/skills` を読むが、CLAUDE.md・`.claude/skills`（symlink でなければ）・Claude Code の hooks は効かない（試行 2 で確認）。役割も force push の禁止も、そのままでは効かない
- 当面は**読むだけの作業**（レビューのコメント、見立て、代案）に限る。指示文に役割の要点と「commit・push・PR の承認をしない」を必ず書き、結果は `gh pr review --comment` か報告に限る（`--ending report`）
- 実装まで任せるのは、リポジトリが AGENTS.md に揃い、ブランチ保護と pre-push の hook で force push を防げるようになってから

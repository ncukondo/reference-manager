# PR のコメントに対応する（`/pr-comments`）

PR のコメントとレビューの指摘に、worktree の中で対応する手順。worker（implement の役割）が読む。

## 1. 読む

```bash
gh pr view <PR> --json title,author,state
gh api repos/{owner}/{repo}/pulls/<PR>/comments --jq '.[] | "[\(.id)] \(.user.login) \(.path):\(.line // .original_line)\n\(.body)\n---"'
gh pr view <PR> --json reviews --jq '.reviews[] | select(.state == "CHANGES_REQUESTED") | "\(.author.login)\n\(.body)\n---"'
```

コメントを分ける:

- **必須**: マージ前に直すもの
- **提案**: 任意の改善
- **質問**: 説明が要るもの

## 2. 1 件ずつ対応する

- **コードを直すとき**: 直して、意味のある単位で commit する（`git add` はファイル名を指定）
- **説明が要るとき**: コメントに返信して、根拠（コードや文書）を示す
- **同意しないとき**: 理由と代案を返信する

返信:

```bash
gh api repos/{owner}/{repo}/pulls/<PR>/comments/<comment_id>/replies -f body="Fixed in <commit>"
gh pr comment <PR> --body "<対応のまとめ>"
```

返信とコミットの言語は、リポジトリの決まり（AGENTS.md / CLAUDE.md）に従う。

## 3. push して報告する

```bash
git push
```

最後に `PR <URL>, head <SHA>, checks <状態>` の 1 行で報告して止まる。マージはしない。

## 指揮役から頼むとき

[fix-reviews.md](fix-reviews.md) の表のとおり、実装のスレッドに送るか、`spawn-agent.sh --pr <PR> --role implement` で起動する。指示文に「references/pr-comments.md の手順で対応する」と書けば足りる（skill が入っていれば worker も読める）。

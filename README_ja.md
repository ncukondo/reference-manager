# reference-manager

> 文献管理ワークフローを自動化 — システマティックレビューから論文執筆まで

[![npm version](https://img.shields.io/npm/v/@ncukondo/reference-manager.svg)](https://www.npmjs.com/package/@ncukondo/reference-manager)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Status: Alpha](https://img.shields.io/badge/Status-Alpha-orange.svg)]()

自動化を前提に設計されたコマンドライン文献管理ツールです。ターミナルを使えるAIエージェント（Claude Codeなど）やシェルスクリプト、Pandocとシームレスに連携できます。

## なぜ reference-manager？

従来の文献管理ツール（Zotero、Mendeley、EndNote）は手動のGUIベースのワークフロー向けに設計されています。**reference-manager** は異なるアプローチを取ります：

- **自動化ファースト**: すべての操作がCLIで利用可能 — GUIは不要
- **AIネイティブ**: Claude CodeなどのAIエージェントが、付属のAgent Skillsを参照しながら同じコマンドを実行
- **Single Source of Truth**: CSL-JSON形式で互換性と透明性を確保
- **Pandoc対応**: あらゆるスタイルで引用を生成、学術論文執筆に対応

## ユースケース

### システマティックレビュー / スコーピングレビュー

文献レビューの煩雑な作業を自動化：

```bash
# 複数のソースから文献をインポート
ref add pmid:12345678 pmid:23456789
ref add "10.1234/example.doi"
ref add "ISBN:978-4-00-000000-0"
ref add exported-from-pubmed.nbib

# AIによるスクリーニング支援（Claude Codeと連携）
# 「ライブラリ内の抄録をレビューして、AI医学教育に関するレビューに関連しそうな論文にフラグを付けて」

# 分析用にエクスポート（CSL-JSONの配列）
ref export --all > references.json
```

### 論文執筆

執筆ワークフローを効率化：

```bash
# インタラクティブに文献を検索・選択
ref search -t "machine learning"
# → Spaceキーで文献を選択し、BibTeX出力や引用生成

# 引用を生成
ref cite smith2024 jones2023 --style apa
# 出力: (Smith, 2024; Jones, 2023)

# フルテキストPDFを添付・管理
ref fulltext attach smith2024 ~/papers/smith2024.pdf

# Pandoc用にエクスポート（CSL-JSONの配列）
ref export --all > references.json
pandoc manuscript.md --citeproc --bibliography references.json -o manuscript.docx
```

### AI支援リサーチ

Claudeに文献管理を任せる：

```
あなた: 「2020年以降のSmithの論文をすべて見つけて」
Claude: [`ref search`を実行] 3件の文献が見つかりました...

あなた: 「機械学習の論文のAPA引用を生成して」
Claude: [`ref cite`を実行] Smith, J. (2024). Machine learning applications...

あなた: 「この論文を追加: 10.1234/example」
Claude: [`ref add`を実行] 文献を追加しました: example2024
```

## インストール

### 必要環境

- Node.js 22.13以上（23.0〜23.3を除く）

### npmから

```bash
npm install -g @ncukondo/reference-manager
```

### ソースから

```bash
git clone https://github.com/ncukondo/reference-manager.git
cd reference-manager
npm install
npm run build
npm link
```

## クイックスタート

```bash
# 初期化（デフォルト設定と空のライブラリを作成）
ref list

# DOIで文献を追加
ref add "10.1038/nature12373"

# PubMedから追加
ref add pmid:25056061

# ISBNで書籍を追加
ref add "ISBN:978-4-00-000000-0"

# ライブラリを検索
ref search "author:smith machine learning"

# 引用を生成
ref cite smith2024 --style apa

# すべての文献を一覧表示
ref list
```

## AI連携

ターミナルを使えるAIエージェント（Claude Code、Codex CLI、Gemini CLI、Cursorなど）は、`ref`を直接実行します。サーバーや登録は不要です。Agent Skillsをインストールすると、エージェントがコマンドとよくある作業の進め方を参照できます：

```bash
ref install skills
```

多くのコマンドは、エージェントやスクリプト向けにJSONで出力できます（`-o json`）。すべてのオプションは`ref <コマンド> --help`で確認できます。別のライブラリを使うには、[設定](#設定)の`library`を変えるか、`--library <path>`を付けます。

### MCPサーバーからの移行

MCPサーバー（`ref mcp`）と、Claude Desktop用の拡張機能は廃止しました。`ref mcp`は案内を表示して終了するだけです。

1. `ref mcp`に`--library`や`--config`のパスを渡していた場合や、拡張機能で**Config File Path**を設定していた場合は、使っていたライブラリの場所を控えます（設定ファイルでは`library`の値です）。
2. MCPクライアントからreference-managerを外します：
   - **Claude Code**: `claude mcp remove reference-manager`
   - **Claude Desktop（拡張機能）**: **設定** → **拡張機能**からアンインストールします。インストール済みの拡張機能は自動では更新されず、外すまで古い版が動き続けます
   - **Claude Desktop（手動設定）**: `claude_desktop_config.json`から`reference-manager`の項目を削除します
3. `ref`が未インストールなら、[インストール](#インストール)します。`npx`や拡張機能では、`ref`本体はインストールされていません。
4. 手順1でライブラリの場所を控えた場合は、`ref config set library <path>`（絶対パスか`~/`で始まるパス）で設定するか、毎回`--library <path>`を付けます。何もしないと、`ref`は既定のライブラリを使います。
5. エージェントには、上のとおりCLIを使わせます。ターミナルを使えないアプリからは、reference-managerを利用できなくなりました。

`ref mcp`を使い続けるために古い版を固定しないでください。古い版は自分が持つライブラリ全体の写しを保存するため、ほかの`ref`コマンドの変更を上書きすることがあります。

残っている`mcp.*`の設定と`REFERENCE_MANAGER_MCP_DEFAULT_LIMIT`は無視されます。`ref config unset mcp`で、設定ファイルから削除できます。

### HTTPサーバーからの移行

バックグラウンドのサーバー（`ref server`、`server.auto_start`）も廃止しました。コマンドはライブラリのファイルを直接読み書きします。

1. 更新する**前に**`ref server stop`を実行します。すでに更新した場合は`ref server`を実行してください。古いサーバーがまだ動いている可能性があれば、そのプロセスを表示するので、確かめて終了できます。
2. スクリプトから`ref server`を取り除きます。今は案内を表示し、終了コード1で終わるだけです。

残っている`server.*`と`watch.*`の設定は、値が何であっても無視されます。`ref config unset server`と`ref config unset watch`で、設定ファイルから削除できます。

## シェル補完

Bash、Zsh、Fishでインテリジェントなタブ補完を有効化：

```bash
# 補完をインストール（使うシェルを尋ねるので端末で実行する）
ref completion

# または明示的に
ref completion install

# 補完を削除（入っているすべてのシェルから）
ref completion uninstall
```

補完のスクリプトは、`$SHELL` が別のシェルでも、選んだシェルのものが書かれます。

インストール後、シェルを再起動するか設定ファイルをsourceしてください：

```bash
ref <TAB>                    # 表示: list search add remove attach ...
ref list --<TAB>             # 表示: --json --sort --limit ...
ref list --sort <TAB>        # 表示: created updated published ...
ref cite <TAB>               # 表示: smith2023 jones2024 ...
ref cite smith<TAB>          # 表示: smith2023 smith2024-review
ref attach <TAB>             # 表示: open add list get detach sync
ref attach add <ID> --role <TAB>  # 表示: fulltext supplement notes draft
```

補完機能の内容：
- サブコマンドとオプション
- オプション値（ソートフィールド、引用スタイル、添付ファイルロールなど）
- ライブラリからの動的な文献ID

## CLIリファレンス

### インタラクティブID選択

TTY環境でIDを指定せずに特定のコマンドを実行すると、インタラクティブな検索プロンプトが表示されます：

```bash
# これらのコマンドはID省略時にインタラクティブ選択をサポート
ref cite                  # 文献を選択 → 引用を生成
ref edit                  # 文献を選択 → エディタで開く
ref remove                # 文献を選択 → 削除確認
ref update                # 文献を選択 → 更新フロー
ref fulltext attach       # 文献を選択 → ファイル添付
ref fulltext open         # 文献を選択 → ファイルを開く
ref attach open           # 文献を選択 → フォルダを開く
```

引用キーを覚えていなくても、素早く文献を見つけて操作できます。

### 基本コマンド

```bash
# すべての文献を一覧表示
ref list
ref list -o json                     # { items, total, ... }。CSL-JSONは`ref export`で
ref list -o bibtex

# ソートとページネーション
ref list --sort published --order desc          # 新しい順
ref list --sort author --limit 10               # 著者名順で最初の10件
ref list --sort created -n 20 --offset 20       # ページ2（21-40件目）

# 文献を検索
ref search "machine learning"
ref search "author:smith"
ref search "author:jones year:2024"
ref search "title:\"deep learning\""

# インタラクティブ検索（リアルタイムフィルタリング）
ref search -t                         # インタラクティブモード開始
ref search -t "machine learning"      # クエリをプリフィル

# 生のCSL-JSONをエクスポート（pandoc、jq等向け）
ref export smith2024                          # 単一文献（オブジェクトとして）
ref export smith2024 jones2023                # 複数文献（配列として）
ref export --all                              # 全文献
ref export --search "author:smith"            # 検索結果
ref export smith2024 -o yaml                  # YAML形式
ref export --all -o bibtex                    # BibTeX形式

# 文献を追加
ref add paper.json                    # CSL-JSONファイルから
ref add references.bib                # BibTeXから
ref add export.ris                    # RISから
ref add pubmed.nbib                   # PubMed（MEDLINE形式 .nbib）から
ref add "10.1038/nature12373"         # DOIから
ref add pmid:25056061                 # PubMed IDから
ref add "ISBN:978-4-00-000000-0"      # ISBNから
cat references.json | ref add         # 標準入力から（ファイル内容）
echo "10.1038/nature12373" | ref add  # 標準入力から（DOI自動検出）
echo "12345678" | ref add -i pmid     # 標準入力から（PMID）
echo "ISBN:978-4-00-000000-0" | ref add -i isbn  # 標準入力から（ISBN）

# 文献を削除
ref remove smith2024
ref remove smith2024 --force          # 確認をスキップし、添付ファイルも削除

# 文献を更新
ref update smith2024 updates.json              # JSONファイルから
ref update smith2024 --set "title=New Title"   # インライン更新

# --setオプション（繰り返し可能）
ref update smith2024 --set "title=New Title" --set "DOI=10.1234/example"

# 配列操作（タグ、キーワード）
ref update smith2024 --set "custom.tags+=urgent"       # 配列に追加（"a,b" で 2 つ）
ref update smith2024 --set "custom.tags-=done"         # 配列から削除
ref update smith2024 --set "custom.tags=a,b,c"         # 配列を置換
ref update smith2024 --set "keyword=AI; Diabetes Mellitus, Type 2"  # キーワードは ";" で区切る
ref update smith2024 --set "keyword+=deep learning"   # キーワードを追加（"a; b" で複数）
ref update smith2024 --set "custom.tags-=draft" --set "custom.tags+=final"  # 書いた順に適用

# 著者を設定
ref update smith2024 --set "author=Smith, John"                    # 単一著者
ref update smith2024 --set "author=Smith, John; Doe, Jane"         # 複数著者

# 日付を設定
ref update smith2024 --set "issued.raw=2024-03-15"

# 引用キーを変更
ref update smith2024 --set "id=smith2024-revised"

# フィールドをクリア（空の値はどのフィールドも削除する。配列も同じ）
ref update smith2024 --set "abstract="
ref update smith2024 --set "custom.tags="
echo '{"abstract": null}' | ref update smith2024   # JSONで同じ操作

# 引用を生成
ref cite smith2024
ref cite smith2024 jones2023 --style apa
ref cite smith2024 --style chicago-author-date -o html

# インタラクティブ選択（ID引数なし）
ref cite
# → 文献をインタラクティブに選択 → スタイルを選択 → 引用を出力

# 追加オプション
ref cite smith2024 --in-text                 # 文中引用: (Smith, 2024)
ref cite smith2024 --csl-file ./custom.csl   # カスタムCSLファイルを使用
ref cite smith2024 --locale ja-JP            # 日本語ロケール
```

`add`・`update`・`edit` は、CSL の型でない `type`（正しい例: `article-journal`、`book`、`chapter`）、空の `id`、存在しない日付（`2021-13-45`）を受け付けず、何も変えません。ライブラリにすでにある値は検査し直さないので、ほかのツールが書いたライブラリも読めます。

ファイルの改行は LF・CRLF・CR のどれでも読み込めます。文献を1件も読み取れない入力（空のファイルや、中身のない項目だけのファイル）は失敗として報告されます。1件も追加されず、失敗した入力があるとき、`ref add` は終了コード 1 で終わります。`[]` だけの CSL-JSON ファイルは、何も追加せず、失敗にもなりません。

### フルテキスト管理

```bash
# ファイルを添付
ref fulltext attach smith2024 ~/papers/smith2024.pdf
ref fulltext attach smith2024 ~/notes/smith2024.md
ref fulltext attach smith2024 paper.pdf --move    # コピーではなく移動
ref fulltext attach smith2024 paper.pdf --force   # 既存を上書き

# 添付ファイルを取得
ref fulltext get smith2024 --pdf                  # PDFパスを取得
ref fulltext get smith2024 --markdown             # Markdownパスを取得
ref fulltext get smith2024 --pdf --stdout         # 内容を標準出力に

# デフォルトアプリでファイルを開く
ref fulltext open smith2024                       # PDFを開く（PDFがなければMarkdown）
ref fulltext open smith2024 --pdf                 # PDFを明示的に開く
ref fulltext open smith2024 --markdown            # Markdownを明示的に開く

# 検索結果から開く（パイプライン）
ref search "cancer" --ids-only | ref fulltext open                 # 最初の結果
ref search "review" --ids-only | xargs -I{} ref fulltext open {}

# ファイルを切り離す
ref fulltext detach smith2024 --pdf
ref fulltext detach smith2024 --pdf --remove-files  # ファイルも削除
```

### 添付ファイル管理

文献ごとに複数のファイルをロールベースで分類できる、より柔軟な添付ファイルシステム：

```bash
# 文献の添付ファイルフォルダを開く（ドラッグ＆ドロップでファイル管理）
ref attach open smith2024                # ファイルマネージャでフォルダを開く
ref attach open smith2024 --print        # パスのみ表示（スクリプト用）

# プログラムで添付ファイルを追加
ref attach add smith2024 supplement.xlsx --role supplement
ref attach add smith2024 notes.md --role notes
ref attach add smith2024 draft-v1.docx --role draft --label v1
ref attach add smith2024 file.pdf --role supplement --move   # コピーではなく移動
ref attach add smith2024 file.pdf --role supplement --force  # 既存を上書き（手で置いた同じ名前のファイルも）

# 添付ファイル一覧
ref attach list smith2024                # すべての添付ファイルを表示
ref attach list smith2024 --role supplement  # ロールでフィルタ

# 添付ファイルのパスを取得
ref attach get smith2024 supplement-data.xlsx

# メタデータをファイルシステムと同期（手動ファイル操作後）
ref attach sync smith2024                # 保留中の変更を表示（ドライラン）
ref attach sync smith2024 --yes          # 変更を適用
ref attach sync smith2024 --fix          # 欠落ファイルの記録をメタデータから削除
ref attach sync smith2024 --yes --fix    # その両方

# ファイルを切り離す
ref attach detach smith2024 supplement-data.xlsx
ref attach detach smith2024 supplement-data.xlsx --remove-files  # ファイルも削除
```

**利用可能なロール：**
- `fulltext` — メイン文書（PDF か Markdown のファイル。それぞれ 1 つまで）
- `supplement` — 補足資料、データセット
- `notes` — 研究ノート
- `draft` — 下書き版

**手動ワークフロー：**
1. `ref attach open smith2024` — ファイルマネージャでフォルダを開く
2. フォルダにファイルをドラッグ＆ドロップ
3. `ref attach sync smith2024 --yes` — メタデータを更新して新しいファイルを含める

`attach sync` は、規則に合わない名前のファイル（`mmc1.pdf`）に役割を勧め、それに合う名前に変えます
（`supplement-mmc1.pdf`）。PDF を `fulltext` にするのは、全文の PDF がまだ記録されていないときだけです。
記録されていれば `supplement` にします（`fulltext-….pdf` という名前でも同じです。`fulltext.pdf` と
`fulltext-v2.pdf` がともに新しいときは `fulltext.pdf` を全文にします）。ほかの名前の Markdown や
テキストのファイル（`readme.md`、`memo.txt`）は `notes` にします（`notes-readme.md`）。`fulltext.md` の
役割は変えません。`--yes` のときは、
記録したとおりに表示します: `supplement-mmc1.pdf (renamed from mmc1.pdf) → role: supplement`。
`--yes` なしで先に勧めを確かめられます。名前を変えないときは `--no-rename` を付けます。

記録されているファイルの名前が大文字小文字だけ変わったとき（ファイルマネージャで `fulltext.pdf` を `Fulltext.pdf` に
変えたときなど）は、同じ添付ファイルとして扱います。`--yes` で新しい名前を記録し、役割とラベルは残します
（`Updated 1 name in metadata`）。端末では先に確認します。

記録されているのにフォルダにないファイルは、欠落として表示し（`Missing 1 file (in metadata but not on disk)`）、
記録は残します。`--fix` を付けるとその記録を削除し、削除したものを表示します（`Removed 1 missing file from metadata`）。
端末で `ref attach sync smith2024` を実行すると、まず欠落ファイルの記録を削除するかを、次に新しいファイルの役割を尋ねます。
質問の途中で Ctrl+C または Ctrl+D を押すと取り消します。何も変更せず、`Cancelled.` と表示して終了コード 2 で終わります。

ファイルは添付ファイルディレクトリ配下の`著者-年-ID-UUID`形式のディレクトリに整理されます。

### 文献ステータスチェック

文献の撤回、懸念表明、プレプリントから出版版への更新を検出：

```bash
# 特定の文献をチェック
ref check smith2024
ref check smith2024 jones2023

# ライブラリ内のすべての文献をチェック
ref check --all

# 過去30日以内にチェック済みの文献をスキップ
ref check --all --days 30

# JSON出力
ref check --all -o json
ref check --all -o json --full    # 詳細情報を含む

# レポートのみ（結果をライブラリに保存しない）
ref check --all --no-save

# 問題が見つかった場合のインタラクティブ修復（TTYのみ）
ref check --all --fix
```

照会先：
- **Crossref**（DOIがある場合）: 撤回（一部撤回を含む）、取り下げ、削除、懸念表明、訂正、プレプリントの出版版、新しい版
- **PubMed**（PMIDがある場合）: 撤回ステータス（懸念表明は対象外で、DOIがある場合だけ見つかります）

**訂正**（correction、erratumなど）は、文献の下にお知らせ（`ℹ Correction published on ...`）として表示され、`with notices`として数えられます。警告にはならず、訂正のある文献も`[OK]`のままです。

**メタデータの比較**では、Crossref（DOIがない場合はPubMed）の記録と違う項目を`[OUTDATED]`、題名や著者が大きく違うものを`[MISMATCH]`として表示します。書き方だけの違いは指摘しません。雑誌名の略記（`Med. Teach.`）、頭文字の点の有無、大文字と小文字、`<i>`などのタグ、日のない日付などです。その件数だけを、集計の次の行に表示します（`Not reported: 12 differences only in notation, in 5 references`）。`--fix`で項目を更新すると、書き方も照会先の記録に合わせて変わります。変わる項目は、更新するかどうかを尋ねるときにすべて表示します。

**`[UNVERIFIED]`**は、その文献を確認できなかった（または一部しか確認できなかった）ことを示します。撤回されていても見つけられていない可能性があります。理由は次の行に表示されます：
- DOIがCrossref以外の機関（J-STAGEなどのJaLCや、DataCiteなど）に登録されている: メタデータも撤回などの更新情報も`ref check`の対象外です。出版元のページで確認してください
- DOIが登録されていない、PMIDがPubMedにない、またはPMIDの書式が誤っている: 識別子の誤りかもしれません。直した後は、次回もう一度問い合わせます
- サービスがエラーを返した、または応答しなかった: 時間をおいてもう一度`ref check`を実行してください。次回は`--days`の指定にかかわらず、もう一度問い合わせます

一方の照会先で見つかった問題（PubMedでの撤回など）は、もう一方に問い合わせられなかったときも表示され、保存されます。以前のチェックで見つかった問題は、見つけた照会先がもう一度答えるまで残り、`Kept from the check of <日付>`と表示されます。

結果はデフォルトで`custom.check`に保存され、再チェックのスキップ判定に使用されます。

文献が数千件あると時間がかかります。端末には進み具合が1行で表示されます。CrossrefやPubMedが一時的に要求を断ったときは、少し待ってからもう一度問い合わせます。Ctrl+Cで途中でやめると、それまでの結果を保存して表示します。次に`ref check --all`を実行すると、残りの文献から続けられます。Ctrl+Cをもう一度押すとすぐに終了しますが、結果は保存されないことがあります。

`ref check`は、ライブラリの中で複数の文献が持つidとuuidも、それぞれの直し方とともに示します（[同じidの文献](#同じidの文献)を参照）。

### editコマンド

外部エディタを使って文献をインタラクティブに編集：

```bash
# 単一文献を編集
ref edit smith2024

# 複数文献を編集
ref edit smith2024 jones2023

# UUIDで編集
ref edit --uuid 550e8400-e29b-41d4-a716-446655440000

# JSON形式で編集（デフォルトはYAML）
ref edit smith2024 --format json

# インタラクティブ選択（ID引数なし）
ref edit
```

**エディタの選択順序**（Gitと同じ）：
1. `$VISUAL` 環境変数
2. `$EDITOR` 環境変数
3. プラットフォームのフォールバック：`vi`（Linux/macOS）または `notepad`（Windows）

**機能：**
- YAMLまたはJSON形式で文献を開く
- 保護フィールド（uuid、タイムスタンプ、fulltext）はコメントとして表示
- エラー時に再編集オプションで検証（CSL の型でない `type`、空の `id`、存在しない日付もエラー）
- 変更した項目だけを保存。エディタを開いている間にほかのコマンドが変更した項目は上書きせず、その名前を表示して、編集した文章を残す（[同時に実行するコマンド](#同時に実行するコマンド)を参照）
- 項目を消すには、その行を消すか値を空にする（`volume:`、JSON では `null`）。`id` と `type` は消せない
- 日付フィールドはISO形式（`"2024-03-15"`）に簡略化。それ以上の情報（季節、範囲など）を持つ日付は保存された形のまま表示するので、部分ごとに変更・削除できる

### 出力フォーマット

`list`と`search`の場合：

| フォーマット | フラグ | 説明 |
|--------------|--------|------|
| Pretty | （デフォルト） | 人間が読みやすい形式 |
| JSON | `-o json` / `--json` | `{ items, total, limit, offset, nextOffset }`。itemsはCSL-JSON |
| BibTeX | `-o bibtex` / `--bibtex` | BibTeX形式 |
| IDのみ | `-o ids` / `--ids-only` | 1行に1つのID |
| 引用キー | `--pandoc-key` / `--latex-key` | `@smith2024` / `\cite{smith2024}` |

`ref export`はCSL-JSONをそのまま出力します（`--all`・`--search`・複数のIDでは配列）。Pandocなど
CSL-JSONを読むツールにはこちらを使います。

### スクリプト用JSON出力

`add`、`remove`、`update`コマンドはスクリプトや自動化のための構造化JSON出力をサポートしています：

```bash
# JSON出力で追加（標準出力に出力）
ref add pmid:12345678 -o json
ref add paper.bib -o json --full    # 完全なCSL-JSONデータを含む

# JSON出力で削除
ref remove smith2024 -o json
ref remove smith2024 -o json --full  # 削除されたアイテムのデータを含む

# JSON出力で更新
ref update smith2024 --set "title=New Title" -o json
ref update smith2024 --set "title=New" -o json --full  # 更新前後のデータを含む

# パイプラインの例
ref add pmid:12345678 -o json | jq '.added[].id' | xargs ref cite
ref add paper.bib -o json | jq -e '.summary.failed == 0'  # 失敗をチェック
```

**出力構造：**

- `add`: `{ summary, added[], skipped[], failed[] }` — 件数と詳細を含む
- `remove`: `{ success, id, uuid?, title?, attachments?, item?, error? }` — `attachments`は削除したファイル、残ったファイル、確認できなかったファイル
- `update`: `{ success, id, uuid?, title?, idChanged?, previousId?, before?, after?, error? }`

**オプション：**

| オプション | 説明 |
|------------|------|
| `-o json` / `--output json` | JSONを標準出力に出力（デフォルト: テキストを標準エラーに） |
| `--full` | 出力に完全なCSL-JSONデータを含む |

完全なスキーマのドキュメントは`spec/features/json-output.md`を参照してください。

### 検索クエリ構文

- **シンプル検索**: `machine learning`（任意のフィールドにマッチ）
- **フィールド指定**: `author:smith`, `title:neural`, `year:2024`
- **フレーズ検索**: `"machine learning"`（完全一致）
- **組み合わせ**: `author:smith "deep learning" 2024`

対応フィールドプレフィックス: `id:`, `author:`, `title:`, `year:`, `doi:`, `pmid:`, `pmcid:`, `isbn:`, `url:`, `keyword:`, `tag:`

### インタラクティブ検索

リアルタイムフィルタリングでインタラクティブな検索セッションを開始：

```bash
ref search -t                    # 空のクエリで開始
ref search -t "machine learning" # 検索クエリをプリフィル
```

**機能：**
- 入力に応じたリアルタイムフィルタリング（200msのdebounce）
- Spaceキーで複数選択
- 選択した文献に対するアクションメニュー：
  - ID（引用キー）を出力
  - CSL-JSONとして出力
  - BibTeXとして出力
  - 引用を生成（APAまたはスタイル選択）

**ナビゲーション：**
| キー | アクション |
|------|------------|
| `↑` / `↓` | カーソル移動 |
| `Space` | 選択の切り替え |
| `Enter` | アクションメニューを開く |
| `Esc` / `Ctrl+C` | キャンセル |

> **注意**: インタラクティブモードにはTTY（ターミナル）が必要です。パイプやスクリプト内では動作しません。

### ソートとページネーション

```bash
# ソートオプション
ref list --sort published              # 出版日順
ref list --sort created                # 追加日順
ref list --sort updated                # 更新日順
ref list --sort author                 # 第一著者名順
ref list --sort title                  # タイトルのアルファベット順
ref search "AI" --sort relevance       # 検索関連度順（検索のみ）

# ソート順序
ref list --sort published --order asc  # 古い順
ref list --sort published --order desc # 新しい順（デフォルト）

# ページネーション
ref list --limit 20                    # 最初の20件を表示
ref list -n 20 --offset 40             # 41-60件目を表示
```

結果の一部だけを表示するときは、出力の先頭に `# Showing 41-60 of 150 references` のような行が付きます。
`--ids-only`、`--uuid-only`、キーの形式、BibTeX では、この行は stderr に出るので、パイプの先にはデータだけが渡ります：

```bash
ref search "author:smith" --limit 5 --ids-only | xargs ref cite
```

ソートフィールドのエイリアス: `pub`→`published`, `mod`→`updated`, `add`→`created`, `rel`→`relevance`

## 設定

設定ファイルはプラットフォーム固有のディレクトリに配置されます：

| プラットフォーム | 場所 |
|------------------|------|
| Linux | `~/.config/reference-manager/config.toml` |
| macOS | `~/Library/Preferences/reference-manager/config.toml` |
| Windows | `%APPDATA%\reference-manager\Config\config.toml` |

データ（ライブラリ、フルテキスト、CSLスタイル）のデフォルトパス：

| プラットフォーム | 場所 |
|------------------|------|
| Linux | `~/.local/share/reference-manager/` |
| macOS | `~/Library/Application Support/reference-manager/` |
| Windows | `%LOCALAPPDATA%\reference-manager\Data\` |

任意のディレクトリに`.reference-manager.config.toml`を作成することで、プロジェクトローカルの設定も使用できます。

```toml
# ライブラリパスを上書き（デフォルトは{data}/library.json）
library = "~/references.json"

# ログレベル: silent, info, debug
log_level = "info"

# 外部サービスに伝える連絡先（下の「連絡先のメールアドレス」を参照）
email = "user@example.com"

[backup]
max_generations = 50
max_age_days = 365
# デフォルトは{cache}/backups
# directory = "~/reference-backups"

[attachments]
# 添付ファイルディレクトリを上書き（デフォルトは{data}/attachments）
directory = "~/references/attachments"
```

### 環境変数

| 変数 | 説明 |
|------|------|
| `REFERENCE_MANAGER_LIBRARY` | ライブラリファイルパスを上書き |
| `REFERENCE_MANAGER_ATTACHMENTS_DIR` | 添付ファイルディレクトリを上書き |
| `REFERENCE_MANAGER_LOCK_DIR` | ロックファイルのディレクトリ（`~/.reference-manager/locks`）を上書き。絶対パスで指定。[同時に実行するコマンド](#同時に実行するコマンド)の警告を参照 |
| `REFERENCE_MANAGER_EMAIL` | 連絡先のメールアドレス（`email`より優先）。[連絡先のメールアドレス](#連絡先のメールアドレス)を参照 |
| `PUBMED_EMAIL` | PubMed API用メールアドレス（`pubmed.email`と連絡先より優先） |
| `PUBMED_API_KEY` | PubMed APIキー（レートリミット向上） |
| `UNPAYWALL_EMAIL` | Unpaywall API用メールアドレス（連絡先より優先） |
| `NCBI_EMAIL` | NCBI API用メールアドレス（連絡先より優先） |

### 連絡先のメールアドレス

外部のサービスには、利用者の連絡先を伝えるよう求めているものがあります。自分のアドレスを、設定の`email`か
環境変数`REFERENCE_MANAGER_EMAIL`で指定します：

```bash
ref config set email user@example.com
```

| サービス | 使うコマンド | 連絡先を指定すると |
|----------|--------------|--------------------|
| Crossref | `ref add <DOI>`、`ref check` | 毎秒5件ではなく10件まで問い合わせられる（polite pool）。遮断の前にCrossrefから連絡を受けられる |
| Google Books、Open Library | `ref add <ISBN>` | Open Libraryは毎秒1件ではなく3件まで（アドレスは両方に送られる） |
| PubMed、Unpaywall、NCBI | `ref add <PMID>`、`ref check`、`ref fulltext` | `pubmed.email`・`fulltext.sources.unpaywall_email`・`fulltext.sources.ncbi_email`が未設定のときに使う |

`ref add <DOI>`は、JaLCに登録されたDOI（J-STAGEなど国内の雑誌）も、日本語の題名・著者名のまま追加します。
doi.orgから書誌を得られないときは、DOIを登録した機関をdoi.orgに問い合わせ、その機関（Crossref REST APIまたは
JaLC REST API）から取得します。登録機関の問い合わせとJaLCには連絡先を送りません。

指定しなければ連絡先は送りません。その場合、連絡先が必須のUnpaywallは使いません。空白だけのアドレスは指定なしと
同じです。`REFERENCE_MANAGER_EMAIL=`（空で設定）は、設定ファイルにかかわらず連絡先を送りません。`ref add`で
CrossrefやOpen Libraryから問い合わせが多すぎると返されたときは、`ref add`が`email`の設定方法を表示します。

> **更新するとき：** 一般的な環境変数`EMAIL`（gitやメールのツールなども読む）は読まなくなりました。これに頼って
> いた場合は、代わりに`REFERENCE_MANAGER_EMAIL`を設定するか、`ref config set email <アドレス>`を実行してください。

### configコマンド

TOMLファイルを直接編集せずにCLIで設定を管理：

```bash
# すべての設定を表示
ref config show
ref config show -o json           # JSON形式
ref config show --sources         # 各値のソースを表示

# 個別の値を取得/設定
ref config get citation.default_style
ref config set citation.default_style chicago-author-date
ref config set --local citation.default_style ieee  # プロジェクトローカル設定
ref --config ./my-config.toml config set citation.default_style ieee  # このファイルだけを変更

# デフォルトに戻す
ref config unset citation.default_style

# 利用可能なキーを一覧表示
ref config keys

# 設定ファイルの場所を表示
ref config path

# エディタで設定を開く
ref config edit
ref config edit --local           # プロジェクトローカル設定を編集
```

**キーのカテゴリ：**
- `library`, `log_level`, `email` — 基本設定（`email`：[連絡先のメールアドレス](#連絡先のメールアドレス)）
- `backup.*` — バックアップ設定
- `citation.*` — 引用のデフォルト（スタイル、ロケール、フォーマット）
- `pubmed.*` — PubMed API認証情報
- `fulltext.*` — フルテキスト設定とソース認証情報
- `attachments.*` — 添付ファイル保存先
- `cli.*` — CLI動作（制限、ソート、TUIモード）

### 同時に実行するコマンド

複数のエージェントを並行して動かす場合などに、いくつもの`ref`コマンドが同時に1つのライブラリを変更できます。1つのコマンドが最新のファイルに変更を加える間、ほかのコマンドは待つので、どの変更も失われません。同じ文献の同じ項目を2つのコマンドが変更した場合は、後のものが残ります。ただし、次の場合は別です。

- `--set custom.tags+=...`で加えたタグと`ref attach add`で加えた添付ファイルは、その時点の一覧に加わるので、すべて残ります。
- `ref edit`と`ref check --fix`は、表示した後にほかのコマンドが変更した項目を上書きしません。その文献には書き込まず、項目の名前を表示します。タグとノートは上書きせずに追加します。`ref edit`はこのとき編集した文章を残してパスを表示するので、入力した内容は失われません。
- ほかの文献と同じuuidを持つ文献は、どちらを指すのか決められないので、`edit`・`attach`・`fulltext`・`check`は変更しません。表示には両方の文献と見分け方を示します。不要な複製は`ref remove <id>`で削除するか、ライブラリファイルをテキストエディタで開いて片方の`"uuid"`の行を削除してください。`ref add`は、ライブラリにすでにあるuuidを持つ文献もほかの文献と同じように比べるので、書き出したものをもう一度加えると重複になり（`--force`のときは新しいuuidを付け、元の文献の添付ファイルは引き継がずに加えます）、このような複製はできません。
- 添付ファイルはロックの外でコピーし、一覧への記録と同時に所定の名前にするので、途中で何が失敗してもファイルは失われません。`ref remove --force`と`ref attach detach --remove-files`は、その時点でどの文献も記録していないファイルだけを削除し、ほかは残して表示します。記録されていない同じ名前のファイルは、`--force`のときだけ置き換えます。ライブラリのロック中に添付ファイルのフォルダ（クラウドドライブなど）が5秒以内に応答しないときは、結果が分からないと表示して終了し、ほかのコマンドは書き込みを続けられます。ロックの前のコピーと後の削除には、この制限はありません。応答しないフォルダがそのコマンドを止めることはありますが、ほかのコマンドは止めません。

- 待っているコマンドは、2秒後にそのことを表示します。ほかの1つのコマンドがロックを30秒間持ち続けると、あきらめて終了します。Ctrl+Cでこの待ちをやめると、何も変更しません。通信やパイプからの入力を待っているときは、Ctrl+Cを2回押してください。
- 保護が働くのは、同じコンピューターの同じユーザーアカウントで、この機能のある版どうしを使う場合だけです。**まだ動いている古い版は終了してください**。特にMCPクライアントと拡張機能に注意してください。
- テキストエディタ、同期クライアント（OneDrive、Dropboxなど）、別のコンピューターの`ref`は、このロックを知りません。書き込みの前に保存された変更は残りますが、書き込みとちょうど同時に届いた変更は失われることがあります。WSLの`ref`とWindowsの`ref`の間でも、保護は働きません。

> **警告**: `REFERENCE_MANAGER_LOCK_DIR`は、既定のディレクトリを使えない場合にだけ設定してください。設定するときは、`ref`を実行するエディタやエージェントも含め、ライブラリに書き込む**すべての**プロセスに設定します。1つのプロセスだけに設定すると、ほかのプロセスとの間の保護が無くなり、そのことを知らせる表示も出ません。`/tmp`のように自動で掃除されるディレクトリは使わず、ロックファイルも削除しないでください。

### 競合コピー（OneDrive、Dropboxなど）

1つのライブラリを2台のコンピューターで使い、同期クライアントが最初の変更を届ける前に両方で変更すると、クライアントは一方の版をライブラリとして残し、もう一方を*競合コピー*としてその横に置きます。たとえば`library-DESKTOP-1AB2C3D.json`（OneDrive）、`library (Taro's conflicted copy 2026-12-22).json`（Dropbox。表示する言語によって名前が変わります）、`library 2.json`（iCloud）です。そのコピーにある変更はライブラリに入っていません。

`ref`はコマンドのたびにライブラリの横にこのようなファイルがないか調べ、変更を含むコピーを標準エラー出力に表示します。

```
Warning: library-DESKTOP-1AB2C3D.json beside the library may be a sync conflict copy with changes that are not in the library. Run 'ref conflicts' to see what to do.
```

```bash
ref conflicts             # コピーの一覧と、できること
ref conflicts -o json
ref conflicts merge --dry-run   # コピーを取り込むと何が変わるかを表示する
ref conflicts merge       # 計画を表示し、確認してから取り込み、コピーをフォルダから移す
ref conflicts set-aside   # 新しい内容のないコピーをフォルダから移す
```

- このコンピューターのライブラリがすでに持ったことのある内容（バックアップと同じ内容）のコピーは*既知の状態*（known state）です。足りないものはないので、コマンドのたびには表示しません。
- `merge`は、2つの版が最後に同じだった状態をこのコンピューターのバックアップから探し、そこからの両方の変更を残します。どちらの版がコピーになっていてもかまいません。同じ文献の別々の項目、タグ、添付ファイルの記録、追加した文献、削除が対象です。片方が削除し、もう片方が変更した文献は残します。取り込む前のライブラリは、ほかの変更と同じくバックアップに残ります。
- 同じ項目を両方で違う値に変えていたときは、両方の値を表示します。端末では、そのような項目を1つずつ尋ねます。ライブラリの値を採るか、コピーの値を採るか（どちらも、残りの項目すべてに同じ答えを使えます）、その文献全体をライブラリのまま残すかを選ぶと、答えを反映した計画をもう一度表示します。Ctrl+CかEscで中止でき、そのときは何も書き込みません。端末でないとき、または`-o json`を付けたときは、何も書き込まずに終了コード2で終わります。`--prefer library`か`--prefer copy`を付けてもう一度実行すると、そのような項目はすべて指定した側の値になります。それ以外の変更は、どちらを選んでも両方とも取り込みます。時計のずれやテキストエディタでの変更などで、どちらが変えたのか確かでない項目も、同じように扱います。添付ファイルの記録（ラベルや役割）が両方で違うときは、`--prefer copy`を付けてもライブラリ側を残し、そのことを計画に表示します。`-o json`を付けると、スクリプトやAIエージェント向けに計画と競合をJSONで出力します。
- 使えるバックアップがないとき（バックアップを無効にしている、競合が古すぎるなど）は、値の違う項目がすべて競合になり、何も削除しません。`--no-base`を付けると、いつもこの方法で取り込みます。`--base <バックアップのファイル>`で、もとにするバックアップを指定できます。
- **「はい」と答える前に、計画の内容を確かめてください。**どちらかの版にあって、取り込んだ後のライブラリに残らない値・タグ・添付ファイルの記録・文献を、捨てる値（`dropped`）としてすべて、代わりに採る値（`taken`）と並べて表示します。端末では、その後で書き込んでよいかを尋ねます（既定は「いいえ」）。`--dry-run`は計画の表示だけをします。
- 端末でないとき、または`-o json`を付けたときは、捨てるものがあれば何も書き込まずに終了コード2で終わります。計画を確かめてから、`--yes`を付けてもう一度実行してください。競合があるときは、`--prefer`と`--yes`の両方が必要です。`--yes`は`--prefer`や`--allow-removals`の代わりにはなりません。捨てるものがなければ、`--yes`がなくても書き込みます。
- 両方が最後に同じだった状態はバックアップから推定するもので、それが正しいという記録はありません。疑わしいときは、たいてい競合として判断を求めるか、文献・タグ・添付ファイルの記録を残します。ただし、次の場合は違うほうの値を採ることがあり、捨てる値の一覧を見なければ気づけません。
  - `ref`ではなくテキストエディタでした変更（バックアップが残らず、文献の更新時刻も変わらないため）
  - 前の値に戻した項目（もう一方のコンピューターが同じ項目を変えていたとき）

  片方で削除したものが戻ることもあります。
- 取り込みを取り消すには、`merge`が最後に表示するバックアップを復元します（「[バックアップ](#バックアップ)」を参照）。その後でコピーをもう一度取り込むには、`conflict-copies/`にあるコピーを同じ方法でライブラリのフォルダに展開し（`--keep`を付けて取り込んだときは不要です）、続けて、コピーの名前を付けて`ref conflicts ignore --undo`を実行してください。取り込みを取り消したことが、これで`ref`に伝わります。手順はすべて、パスと名前を付けて`merge`が最後に表示します。
- `ref check`の記録は競合にせず、新しいほうを採ります。計画には件数だけが出ます。古いほうの記録にだけ撤回・取り下げ・訂正などの指摘があるときは、捨てるものとして計画に表示します。新しいほうのチェックでは、サービスが応答しなかったか`--no-metadata`を付けたために、見つからなかっただけかもしれません。取り込んだ後に`ref check --days 0 <id>`でもう一度確かめてください（`--days 0`がないと、最近チェックした文献は飛ばされます）。
- 複数のコピーは1つずつ順に取り込みます。それぞれの計画は、前のコピーを取り込んだ後のライブラリに対するものです。
- 取り込んだコピーは、`set-aside`（下記）と同じようにフォルダから移します。`--keep`を付けるとフォルダに残しますが、変わるまで表示しません。後で移すには、名前を付けて`set-aside`を実行します。取り込みの間に変わったコピーもフォルダに残り、また表示します。変更のあるコピーを取り込まずに捨てるときは、名前を付けて`set-aside --force`を実行します。
- ファイル名を付けない`merge`は、変更を含むコピーをすべて取り込みます。**わざとフォルダに置いている別のライブラリは、先に無視する設定にしてください（下記）**。そのファイルにない文献は、削除されたように見えるためです。
- 一度に取り込むコピー全部の合計で、文献の1割（かつ5件）を超えるか、半分以上（2件以上のとき）が無くなるとき、または一方の版にもう一方の文献の半分未満しかないときは、`merge`は何も書き込まず、該当する文献を表示して終了コード2で終わります。無くなってよければ`--allow-removals`を、両方の文献をすべて残すなら`--no-base`を付けて、もう一度実行してください。
- `set-aside`はコピーを圧縮してバックアップのディレクトリ（バックアップの横の`conflict-copies/`）に移し、フォルダから削除します。削除は同期されるので、ほかのコンピューターでも表示されなくなります。移したコピーは`max_age_days`（「バックアップ」を参照）を過ぎると削除されます。ただし新しい10個は残します。
- `set-aside`は作業中、コピーをライブラリの横で`library-PC.set-aside-4242-1766395000000.json`のような名前に変えます。途中で止まったときや、その間に同じ名前の新しいファイルが置かれたときは、コピーはその名前のまま残ります。`ref conflicts`はほかのコピーと同じく一覧に出すので、名前を戻すか、移してください。
- 同期クライアントだけが付ける名前（`library (Taro の競合コピー 2026-12-22).json`、`library [Conflict].json`、`library.sync-conflict-….json`、`library 2.json`、`library (1).json`など）のファイルは、いつもコピーとみなします。それ以外のファイルは、文献の半分以上（ライブラリのほうが文献が少なければ、ライブラリの文献の半分以上）がライブラリにあるときにコピーとみなします。少ないほうの文献が5件未満なら、共通の文献が1件あればコピーとみなします。
- そのため、名前がそのどれでもなく（OneDriveの`library-<コンピューター名>.json`、Box）、相手のコンピューターが両方にあった文献の半分を超えて入れ替えたコピー（たとえば20件のうち11件を消して10件を足したもの）は見逃します。それでも`ref conflicts`の一覧には「not a library」として出るので、同期の競合が起きたらそこも見てください。
- ライブラリの一部の文献から作った`library-thesis.json`のように、自分で名前を付けてわざと横に置いている別のライブラリが、コピーに見えることがあります。そのファイルは移さずに、`ref conflicts ignore --by-name library-thesis.json`で表示しないようにしてください。`--by-name`は自分で名前を付けたファイルだけに使ってください。同期クライアントは同じ名前を新しいコピーに使い回すからです。`library (1).json`のような名前には使えません。そうした名前のファイルをわざと置いているなら、自分で名前を付け直すか、`set-aside`で移してください。そのファイルにライブラリの文献の半分以上が入るようになったとき（クライアントが名前を使い回したかもしれません）は、また表示します。ただし、無視したときにすでにそうだったファイルは除きます。`set-aside`の後と、ファイルがいったん無くなった後も、また表示します。`--by-name`を付けない`ignore`は、ファイルが変わるまで表示しなくなります。どちらも`--undo`で元に戻します。
- 読めないコピー（壊れているもの、まだ同期し終わっていないもの）も表示します。同期が終わっても読めないままなら、エディタで開いて中身を確かめてください。
- Google ドライブの`Lost & Found`フォルダや版の履歴など、クライアントがほかの場所に置くコピーは見つけられません。iCloud がまだダウンロードしていないコピー（`.library 2.json.icloud`のような代わりのファイル）も見つけられません。

### バックアップ

書き込みのたびに、直前の`library.json`をバックアップディレクトリへ保存します。

| OS | デフォルトの場所 |
|----|------------------|
| Linux | `~/.cache/reference-manager/backups/` |
| macOS | `~/Library/Caches/reference-manager/backups/` |
| Windows | `%LOCALAPPDATA%\reference-manager\Cache\backups\` |

ライブラリごとにサブディレクトリがあり（どのライブラリのものかは中の`library-path.txt`に書かれています）、UTC時刻を名前にしたgzip圧縮ファイルが入ります。新しい10個（`max_generations`の半分のほうが少なければその数）は、古くなっても必ず残します。それより古いものは1時間に1個まで間引き、`max_age_days`を過ぎたら削除し、全体で`max_generations`個まで保持します。

知っておくべき限界が2つあります：

- 1時間以内のバックアップのうち、確実に残るのは、この新しいものと、それより古い状態1つだけです。それより多く保存すると、`ref check --fix`のような1つのコマンドでも、複数のコマンドでも、保存を始める前の状態が消えることがあります。
- 壊れたライブラリに保存を続けると、壊れた内容のバックアップが正常なものを少しずつ置き換えます。`max_age_days`を過ぎた正常なバックアップは、より新しいものが10個（`max_generations`の半分のほうが少なければその数）たまると削除されます。問題に気づいたら、早めに復元するか、正常なバックアップを別の場所にコピーしてください。

バックアップを書き込めない場合は、警告を表示したうえで、変更の保存を続けます。ライブラリとして読めないファイルは上書きしません。コマンドは失敗し、最新のバックアップの場所を表示します。バックアップがあるのにファイルが見つからない場合は、警告を表示します。

1回のコマンドだけ変えるには`--no-backup`または`--backup-dir <path>`を使います。

復元するには、`ref`コマンドが動いていないことを確かめます。そのあとライブラリのあるディレクトリに移動し、バックアップを展開して上書きします：

```bash
ls ~/.cache/reference-manager/backups/library-*/       # バックアップを選ぶ
cp library.json library.json.broken                    # 現在のファイルを残す
gunzip -c ~/.cache/reference-manager/backups/library-0a1b2c3d/20260115T120000000Z-0123456789ab.json.gz > library.json
```

Windows（PowerShell、フルパスで指定）：

```powershell
$in = [IO.File]::OpenRead("C:\path\to\backup.json.gz")
$gz = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
$out = [IO.File]::Create("C:\path\to\library.json")
$gz.CopyTo($out); $out.Close(); $gz.Close(); $in.Close()
```

## データ形式

reference-managerは[CSL-JSON](https://citeproc-js.readthedocs.io/en/latest/csl-json/markup.html)をネイティブ形式として使用します。これはPandoc、Zotero、その他の学術ツールで使用されているのと同じ形式です。

### Pandoc連携

```bash
# ライブラリをエクスポート（CSL-JSONの配列）
ref export --all > references.json

# Pandocで使用
pandoc manuscript.md \
  --citeproc \
  --bibliography references.json \
  --csl apa.csl \
  -o manuscript.docx
```

### カスタムフィールド

reference-managerは追加メタデータ用に`custom`オブジェクトでCSL-JSONを拡張しています：

```json
{
  "id": "smith2024",
  "type": "article-journal",
  "title": "Example Paper",
  "custom": {
    "uuid": "550e8400-e29b-41d4-a716-446655440000",
    "tags": ["important", "to-read"],
    "fulltext_pdf": "smith2024.pdf",
    "fulltext_md": "smith2024.md"
  }
}
```

### 同じidの文献

手で編集したりマージしたりしたライブラリには、同じ`id`や同じ`custom.uuid`の文献が2件以上あることがあります。
どちらを指すかを推測するコマンドはありません。`show`、`cite`、`edit`、`update`、`remove`などは、そのidでは何も変えずに止まり、該当する文献を示します（終了コード1）：

```text
Error: 2 references have the id "smith2024": "Title A" (uuid 1111...), "Title B" (uuid 2222...). ...
Choose one by its uuid, as in `--uuid 1111...`. To tell them apart for good, give one of them another id:
`ref update --uuid 2222... --set id=<new-id>`.
```

- `--uuid <uuid>`で1件を選べます。`ref update --uuid <uuid> --set id=<新しいid>`で一方のidを変えると、以後は区別できます
- uuidも同じ場合や、ライブラリファイルにuuidがない場合は、ライブラリファイルをテキストエディタで開き、不要な方を削除するか、一方のidを変えてその`"uuid"`の行を削除してください（新しいuuidが付きます）
- `ref check`は、どの文献をチェックしても、ライブラリ全体のこのようなidとuuidをすべて示します。重複していないidの1件で足ります（例：`ref check <id> --no-save`）。すべてをチェックするなら`ref check --all --no-save`です
- 選択画面（端末でidを指定せずにコマンドを実行したとき）では、どちらの文献も選べます
- 1回の`ref add`で同じ文献を2件追加することはなくなりました。同じ入力の中で前の項目と重複する項目（同じDOIが2回など）は、ライブラリとの重複と同じくスキップされます（`--force`を除く）

## プロジェクトステータス

**Alpha** — このプロジェクトは活発に開発中です。APIやコマンドはバージョン間で変更される可能性があります。

開発の進捗と予定機能については[spec/tasks/ROADMAP.md](./spec/tasks/ROADMAP.md)を参照してください。

## 開発

### ビルド

```bash
npm run build
```

### テスト

```bash
npm test                 # すべてのテストを実行
npm run test:watch       # ウォッチモード
npm run test:coverage    # カバレッジレポート
```

### 品質チェック

```bash
npm run typecheck        # TypeScript型チェック
npm run lint             # リント
npm run format           # コードフォーマット
```

## ライセンス

MIT

## リンク

- [リポジトリ](https://github.com/ncukondo/reference-manager)
- [npmパッケージ](https://www.npmjs.com/package/@ncukondo/reference-manager)
- [Issues](https://github.com/ncukondo/reference-manager/issues)
- [ドキュメント](./spec/)

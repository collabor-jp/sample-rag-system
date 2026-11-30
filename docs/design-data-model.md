# データモデル設計

## 4.1. 全体像

```mermaid
erDiagram
  sources ||--o{ documents : "読み込み元の下の文書（文書の ID の先頭のフォルダー名で結ぶ）"
  documents ||--o{ nodes : "文書のチャンク"
  collections ||--o{ nodes : "コレクションに入る"
  nodes ||--o{ nodes : "親と子（parent_id）"
  collections ||--o{ eval_runs : "評価に使ったコレクション"
  collections ||--o{ custom_pipelines : "独自のパイプラインのコレクション"
  jobs ||--o| eval_runs : "評価の処理"
  eval_runs ||--|{ eval_results : "質問ごとの結果"
  documents ||--o{ xl_tables : "Excel の表"
  graph_entities ||--o{ graph_relations : "関係の両端"
  graph_communities ||--o{ graph_entities : "コミュニティ"
```

- 既定のパイプラインは定数（`backend/src/pipelines/index.ts`。`docs/design-architecture.md`「パイプラインの定義」）で、テーブルには持たない。独自のパイプライン（B-041）は `custom_pipelines` に持つ。`eval_runs.pipeline_id` と `custom_pipelines.base_id` は、定数か `custom_pipelines` にある ID だけを書く（BR-24。業務ロジックで確かめる）
- 評価セットは `question_sets`・`questions` に持つ（B-057）。`data/eval/corpus_golden_set.csv` などの CSV は、取り込むとき（初めて起動したとき・［インポート］）に読むだけで、書き換えない（BR-06）。評価セットの表を参照するのは、評価と評価セットの処理だけ（BR-12）
- Chroma（`data/vectordb/`）のコレクションは、`collections` のベクトルを持つ行と同じ名前で作り、各ベクトルの ID は `nodes.node_id` と同じにする。本文は持たない

| テーブル | 型名 | 区分 | アプリからの操作 | サンプルの件数 |
|---|---|---|---|---|
| sources | `SourceRecord` | マスタ | 追加・削除（読み込み元の追加・解除。B-056） | 1（既定の読み込み元「corpus」） |
| documents | `DocumentRecord` | マスタ | 追加・更新（投入・削除で状態の列を変える）・削除（読み込み元の解除） | 30（読み込み元「corpus」のファイル） |
| collections | `CollectionRecord` | マスタ | 追加・更新（作成・再計算）。行は削除しない | 既定の 21 行 ＋ 追加したもの |
| nodes | `NodeRecord` | トランザクション | 追加・削除（投入・削除・作成・再計算） | 約 2,000（チャンク）＋ 親・木・要約【推測：企画書 6. のデモの値】 |
| nodes_backup | `NodeRecord` ＋ `jobId` | トランザクション | 追加・削除（処理の取り消し用。処理が完了したら消す） | 0 |
| settings | `SettingRecord` | マスタ | 更新 | 1（`llm_model`） |
| custom_pipelines | `CustomPipelineRecord` | マスタ | 追加・削除（未評価のものだけ。BR-27）。更新しない | 0 から |
| jobs | `JobRecord` | トランザクション | 追加・更新 | 0 から |
| job_logs | `JobLogRecord` | トランザクション | 追加だけ。削除しない（FR-73） | 処理ごとに数行〜数十行 |
| question_sets | `QuestionSetRecord` | マスタ | 追加・更新（下書き → 確定）・削除（評価に使っていないものだけ。BR-31） | 1（corpus_golden_set 版 1） |
| questions | `QuestionRecord` | マスタ | 追加・更新・削除（下書きのものだけ。BR-31） | 48（corpus_golden_set） |
| eval_runs | `EvalRunRecord` | トランザクション | 追加・更新（集計を書き込む）。削除しない | 0 から |
| eval_results | `EvalResultRecord` | トランザクション | 追加だけ。削除しない | 実行 × 評価セットの問題数 |
| `<コレクション>_fts`（例：md_500_fts） | — | 検索用（FTS5 の仮想テーブル） | 追加・削除 | md_500 と同じ件数 |
| xl_tables と xl_*（表ごと） | `XlTableRecord` | 検索用 | 作り直し（改善 11 の作成・再計算・Excel の投入） | 5 本の Excel のシートごと |
| graph_entities・graph_relations・graph_communities | `GraphEntityRecord` ほか | 検索用 | 作り直し（改善 10 の作成・再計算・投入） | — |

## 4.2. データの項目の定義

- 「キー」の列は、`shared/types.ts` のプロパティ名。データベースの列名は、キーを snake_case にしたもの
- 型は、整数を `INTEGER`、小数を `REAL`、文字列を `TEXT`、日時を `TEXT`（`YYYY-MM-DD HH:MM:SS`、日本時間）、真偽を `INTEGER`（0・1）で持つ

### 文書（documents）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 文書の ID | `docId` | 文字列 | 必須 | 主キー。「読み込み元のフォルダー名/ファイル名」（BR-29） | corpus/備品貸出規程（第3版）.docx |
| 形式 | `docType` | 文字列 | 必須 | txt／docx／xlsx／pptx／pdf | docx |
| 題名 | `title` | 文字列 | 必須 | ファイル名から拡張子を除いたもの | 備品貸出規程（第3版） |
| 投入したときのハッシュ | `sha256` | 文字列 | 任意 | 64 桁の 16 進。未登録は NULL | 3f9a… |
| 投入日時 | `ingestedAt` | 日時 | 任意 | 未登録（まだ投入していない・削除した）は NULL | 2026-10-30 09:12:00 |
| Markdown 変換の置き場 | `convertedPath` | 文字列 | 任意 | `converted/文書の ID.md`（フォルダー名のフォルダーの下）。txt は NULL。B-056 より前に変換したものは `converted/ファイル名.md` のまま | converted/corpus/備品貸出規程（第3版）.docx.md |
| 施行日 | `effectiveFrom` | 日付 | 任意 | `YYYY-MM-DD`。規程などで本文から取れたときだけ【推測】 | 2026-04-01 |
| 廃止日 | `effectiveTo` | 日付 | 任意 | `YYYY-MM-DD`。施行日 ≦ 廃止日。次の版の施行日の前日【推測】 | 2026-03-31 |

- 利用状態は持たず、求める（4.4.「計算で求める値」）
- 文書がどの読み込み元の下にあるかは、文書の ID の先頭のフォルダー名と、ファイル名で求める（フォルダーの読み込み元は同じフォルダー名の文書すべて、ファイルの読み込み元はフォルダー名とファイル名が同じ 1 件）。BR-29 で、同じフォルダー名の読み込み元が 2 つの場所から入らないようにしている

### 読み込み元（sources）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 読み込み元の ID | `sourceId` | 整数 | 必須 | 主キー。最大値 + 1 | 2 |
| 種類 | `kind` | 文字列 | 必須 | folder／file | folder |
| 名前 | `name` | 文字列 | 必須 | フォルダーはフォルダー名、ファイルはファイル名 | 01_規程 |
| フォルダー名 | `folder` | 文字列 | 必須 | 文書の ID の先頭に付ける名前。フォルダーは `name` と同じ、ファイルは親のフォルダーの名前。「/」を含まない | 01_規程 |
| 場所 | `path` | 文字列 | 必須 | 一意。シンボリックリンクを解いた絶対パス。`BROWSE_ROOT` の下（既定の読み込み元だけは `CORPUS_DIR`） | /Users/katagiri/Documents/備品管理/01_規程 |
| 追加した日時 | `addedAt` | 日時 | 必須 | | 2026-11-24 10:00:00 |

### コレクションの記録（collections）

画面イメージのデータ管理では「保存先の記録（indexes）」だが、用語集に合わせて `collections` と呼ぶ。

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| コレクションの名前 | `collectionId` | 文字列 | 必須 | 主キー（BR-14・BR-25）。英小文字・数字・`_` | md_500 |
| 種類 | `kind` | 文字列 | 必須 | chroma／fts5／docstore／chroma_docstore／sqlite_tables／chroma_sqlite | chroma |
| 読み込み | `loadMode` | 文字列 | 必須 | txt／converted（txt＋Markdown 変換） | converted |
| 分割 | `splitMode` | 文字列 | 必須 | para（段落優先）／heading（見出しで節）／pc（親子）／tree（3 階層）／raptor／graph／table／none | heading |
| 大きさ | `chunkSize` | 整数 | 任意 | 200・500・1000・1500 のどれか（BR-23） | 500 |
| 施行日のメタデータ | `hasMeta` | 真偽 | 必須 | splitMode が heading・pc・tree・none・raptor・graph のときだけ 1 にできる。既定の行では md_500・pc_child と、am_leaf・mr_reps・raptor_nodes・graph_entities（B-033）が 1 | 1 |
| キーワード検索用 | `ftsCollectionId` | 文字列 | 任意 | 外部キー → collections。FTS5 の相手 | md_500_fts |
| もとのコレクション | `baseCollectionId` | 文字列 | 任意 | 外部キー → collections。FTS5・親の保存先のもと | md_500（md_500_fts の行） |
| 既定のもの | `isBuiltin` | 真偽 | 必須 | 画面イメージのスクリプトの `COLLS` にあるものは 1 | 1 |
| 埋め込みのプロバイダ | `embeddingProvider` | 文字列 | 任意 | ベクトルを持つもので、作成済みのとき | openai |
| 埋め込みのモデル | `embeddingModel` | 文字列 | 任意 | 同上。名前で決まる（末尾が `_large` なら text-embedding-3-large、それ以外は text-embedding-3-small）。作成で記録し、再計算でも変わらない。投入・質問のベクトルもこのモデルで作る（BR-02・B-063） | text-embedding-3-small |
| 次元数 | `dimensions` | 整数 | 任意 | 1 以上 | 1536 |
| 作成日時 | `builtAt` | 日時 | 任意 | NULL は未作成 | 2026-11-02 13:43:20 |
| 追加日時 | `createdAt` | 日時 | 必須 | | 2026-10-26 10:06:00 |

既定の行（起動のときに、なければ入れる。`builtAt` は NULL）：flat_200・flat_500・flat_1500・files_500・md_500・md_500_fts・pc_child・pc_parent・am_leaf・mr_reps・xl_tables・raptor_nodes・graph_entities・graph_communities（14 行）と、am_leaf の節・章の保存先 am_nodes・pc_child の FTS5 pc_child_fts・mr_reps の親 mr_parent・graph のグラフ graph_relations（4 行）

B-033 で、am_leaf・mr_reps・raptor_nodes・graph_entities の `hasMeta` を 1 にした。起動のときに、既存のデータベースの collections を新しい CHECK で作り直し、この 4 行の `hasMeta` を 1 にする（作成済みのものは、作り直すまで施行日・廃止日を持たず、絞り込んでも全版が出る）

B-063 で、埋め込みのモデルを名前で決めるようにした（末尾が `_large` なら text-embedding-3-large、それ以外は small）。投入・質問は記録した `embeddingModel` で埋め込み、作成・再計算は名前のモデルで作る。B-063 より前に設定を切り替えて作った既定のコレクション（記録が名前と違うもの）は、記録のモデルのまま使え、［再計算］で名前のモデルに作り直す

B-032 で、キーワード検索用（FTS5）を 3 行足した：`am_leaf_fts`（相手 am_leaf の葉）・`mr_parent_fts`（相手 mr_parent の原文の親。もとのコレクションは mr_reps）・`raptor_nodes_fts`（相手 raptor_nodes の全階層）。起動のときに、既存のデータベースの相手の行の `ftsCollectionId` も書き足す

### 文書ストア（nodes）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| チャンクの ID | `nodeId` | 文字列 | 必須 | 主キー（BR-25）。`コレクション-連番 5 桁`。Chroma の ID と同じ | md_500-00412 |
| コレクション | `collectionId` | 文字列 | 必須 | 外部キー → collections | md_500 |
| 文書 | `docId` | 文字列 | 任意 | 外部キー → documents。文書をまたぐ要約（raptor・graph）は NULL | corpus/備品貸出規程（第3版）.docx |
| 種類 | `kind` | 文字列 | 必須 | chunk／parent／leaf／section／chapter／summary／representation／community | chunk |
| 本文 | `text` | 文字列 | 必須 | 見出しを付けるコレクションは先頭に `[題名 > 見出しのパス]` | [備品貸出規程（第3版） > 第3章 貸出期間 > 第8条（繁忙期の例外）] 1 名古屋… |
| 開始位置・終了位置 | `startPos`・`endPos` | 整数 | 任意 | 0 ≦ 開始 ≦ 終了（Markdown 変換した文書の中の文字の位置） | 5120・5398 |
| 見出しのパス | `headingPath` | 文字列 | 任意 | 見出しを付けないコレクションは空 | 第3章 貸出期間 > 第8条（繁忙期の例外） |
| 親 | `parentId` | 文字列 | 任意 | 外部キー → nodes | pc_parent-00120 |
| 階層 | `level` | 整数 | 必須 | 0 以上（葉・チャンクは 0） | 0 |
| 施行日・廃止日 | `effectiveFrom`・`effectiveTo` | 日付 | 任意 | 文書の値を写す（Chroma のメタデータにも入れる）。文書をまたぐもの（B-033）：raptor の要約は、その下のノードの期間の重なり（施行日は最も遅いもの、廃止日は最も早いもの）。graph_entities のエンティティは、出てくる節の期間を合わせたもの（施行日は最も早いもの、廃止日は最も遅いもの。どれかが NULL なら NULL）。コミュニティの要約は NULL | 2026-04-01・NULL |
| 表現の種類 | `repKind` | 文字列 | 任意 | summary／question／table（mr_reps だけ） | question |

- `nodes_backup` は同じ列に `jobId`（外部キー → jobs）を足したもの。投入・作成・再計算の前に、入れ替える行を写し、処理が失敗したら戻す（`docs/design-architecture.md`「更新処理の約束」）

### 設定（settings）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| キー | `key` | 文字列 | 必須 | 主キー。`llm_model`（LLM のモデル。FR-95） | llm_model |
| 値 | `value` | 文字列 | 必須 | Claude のモデルの ID | claude-haiku-5-5 |

- B-041 より前のデータベースに残る `active_pipeline`（使用中のパイプライン）の行は、読まない（使用中のパイプラインはなくした）。消さずに残す

### 独自のパイプライン（custom_pipelines）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| パイプラインの ID | `pipelineId` | 文字列 | 必須 | 主キー。`custom_` ＋ 2 桁以上の連番（既存の最大値 + 1。BR-21） | custom_01 |
| 名前 | `name` | 文字列 | 必須 | 1〜60 字。既定のパイプラインと独自のパイプラインの名前と重ならない | 絞り込み＋再ランキング |
| 複製元 | `baseId` | 文字列 | 必須 | 基準〜改善 6 か `custom_pipelines` の ID（前提のパイプラインになる） | md_filter |
| コレクション | `collectionId` | 文字列 | 必須 | `collections` にある、段落優先・見出しで節・親子のベクトルのコレクション（BR-13） | md_500 |
| 絞り込み | `filter` | 文字列 | 必須 | `none`／`date`（今の版に絞る） | date |
| 候補の取得 | `retrieve` | 文字列 | 必須 | `vec`／`hybrid`（ベクトル＋キーワードを RRF で統合） | vec |
| 採点し直し | `rerank` | 真偽 | 必須 | 0／1 | 1 |
| 渡す文脈 | `context` | 文字列 | 必須 | `chunk`（チャンク 5 件）／`parent`（親の節を最大 4 件） | chunk |
| 作成日時 | `createdAt` | 日時 | 必須 | | 2026-11-24 13:05:00 |

- 保存した後に変えない（変える API はない。BR-27）。評価したもの・評価が実行中か待ちのもの・複製元になっているものは削除できない

### 処理（jobs）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 処理の番号 | `jobId` | 整数 | 必須 | 主キー。最大値 + 1（BR-21） | 27 |
| 種類 | `kind` | 文字列 | 必須 | 投入／作成／再計算／評価／質問の作成 | 評価 |
| 対象 | `target` | 文字列 | 必須 | 画面に出す対象の文 | parent_child（pc_child） |
| パイプライン | `pipelineId` | 文字列 | 任意 | 評価のとき | parent_child |
| コレクション | `collectionId` | 文字列 | 任意 | 外部キー → collections。作成・再計算・評価のとき | pc_child |
| 読み込み元 | `sourceId` | 整数 | 任意 | 読み込み元ごとの投入のとき（B-056）。読み込み元を解除しても残す（外部キーにしない） | 2 |
| 評価セット | `questionSetId` | 整数 | 任意 | 評価のとき（B-057）。評価セットを消しても残す（外部キーにしない。評価に使ったものは消せない） | 1 |
| 質問の作成の入力 | `questionParamsJson` | 文字列 | 任意 | 質問の作成のとき。名前・自動で選ぶか・種類ごとの問題数・選んだ文書の JSON | {"name":"下期","auto":true,…} |
| 状態 | `status` | 文字列 | 必須 | 待ち／実行中／完了／失敗 | 完了 |
| 済んだ件数 | `done` | 整数 | 必須 | 0 ≦ done ≦ total（BR-23） | 48 |
| 全体の件数 | `total` | 整数 | 必須 | 1 以上 | 48 |
| エラー | `message` | 文字列 | 任意 | 失敗のとき（MSG-E14・E41〜E43） | LLM の呼び出しに失敗しました（RateLimitError: 429 Too Many Requests）。.env の接続情報を確かめてください。 |
| 受付日時・開始・終了 | `createdAt`・`startedAt`・`finishedAt` | 日時 | 受付は必須 | 受付 ≦ 開始 ≦ 終了（BR-22） | 2026-11-07 11:03:10 |

### 処理のログ（job_logs）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 処理 | `jobId` | 整数 | 必須 | 外部キー → jobs。主キーは（処理・行の番号） | 27 |
| 行の番号 | `seq` | 整数 | 必須 | 処理ごとに 1 から | 3 |
| 時刻 | `at` | 日時 | 必須 | | 2026-11-24 14:21:31 |
| レベル | `level` | 文字列 | 必須 | INFO／WARN／ERROR／STACK（スタックトレースの 1 行） | WARN |
| 内容 | `text` | 文字列 | 必須 | 質問・回答・チャンクの本文を入れない。API キーは伏せ字（BR-16） | 完了 チャンク 0 件・0 秒・埋め込み 0 回・LLM 0 回 |

### 評価セット（question_sets）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 評価セットの番号 | `questionSetId` | 整数 | 必須 | 主キー。最大値 + 1 | 1 |
| 名前 | `name` | 文字列 | 必須 | 空でない。（名前・版）で一意 | corpus_golden_set |
| 版 | `version` | 整数 | 必須 | 1 以上。同じ名前の最大 + 1（取り込み・作成・［編集］） | 1 |
| 作り方 | `origin` | 文字列 | 必須 | csv／llm（画面では CSV／LLM） | csv |
| 状態 | `status` | 文字列 | 必須 | 下書き／確定。確定したら質問を変えない（BR-31） | 確定 |
| 作り方の説明 | `source` | 文字列 | 必須 | CSV の場所、「自動で選んだ文書 n 本から作成」、「〜版 n から」 | data/eval/corpus_golden_set.csv（初めて起動したときに取り込み） |
| 使った文書 | `docsJson` | 文字列 | 必須 | 質問の作成で使った文書の ID の JSON（CSV は `[]`） | ["01_規程/社有車管理規程.docx"] |
| 自動で選んだか | `autoDocs` | 真偽 | 必須 | 質問の作成で、文書を自動で選んだら 1 | 0 |
| 作成日時 | `createdAt` | 日時 | 必須 | | 2026-11-24 10:00:00 |

### 評価セットの質問（questions）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 評価セット | `questionSetId` | 整数 | 必須 | 外部キー → question_sets。（評価セット・質問 ID）で主キー | 1 |
| 並び | `seq` | 整数 | 必須 | 1 から | 1 |
| 質問 ID | `questionId` | 文字列 | 必須 | 空でない。20 字まで | A1 |
| 質問の種類 | `category` | 文字列 | 必須 | 12 の質問の種類のどれか | A 手順 |
| 基礎の問 | `isBasic` | 真偽 | 必須 | CSV は「基礎の単元で答えられるか」。それ以外は正解の根拠がすべて txt なら 1 | 1 |
| 質問 | `question` | 文字列 | 必須 | 1〜1,000 字 | 共用のノートPCを借りたいです。… |
| 回答の要点 | `pointsJson` | 文字列 | 必須 | 文字列の配列の JSON（1 つ以上） | ["社内の申請フォーム"] |
| 正解の根拠 | `evidenceJson` | 文字列 | 必須 | `{ docId, quote }` の配列の JSON。K 未記載のほかは 1 つ以上 | [{"docId":"corpus/よくある問い合わせと回答.txt","quote":"…"}] |
| 備考 | `note` | 文字列 | 必須 | 空でもよい | txt の FAQ の 1 か所で答えられる |
| K 未記載の確認 | `kCheckJson` | 文字列 | 任意 | K 未記載だけ。`{"state":"none"}`（検索で答えなし）／`{"state":"found","docId","text"}`（答えがありそう）／`{"state":"confirmed"}`（担当が確かめた）。CSV で取り込んだものは NULL（BR-33） | {"state":"none"} |

### 評価の実行（eval_runs）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 実行の番号 | `runId` | 整数 | 必須 | 主キー。最大値 + 1（BR-21） | 10 |
| パイプライン | `pipelineId` | 文字列 | 必須 | パイプラインの定数にある ID | parent_child |
| コレクション | `collectionId` | 文字列 | 任意 | 外部キー → collections。router（改善 12）は自分のコレクションを持たないので NULL（型では空の文字列） | pc_child |
| 処理 | `jobId` | 整数 | 必須 | 外部キー → jobs。一意 | 26 |
| 状態 | `status` | 文字列 | 必須 | 実行中／完了／失敗 | 完了 |
| LLM のモデル | `llmModel` | 文字列 | 必須 | 評価に使った Claude のモデル（Azure はデプロイ名。FR-95・B-072） | claude-haiku-5-5 |
| 埋め込みのモデル | `embeddingModel` | 文字列 | 任意 | 評価に使ったベクトルのコレクションの埋め込みのモデル。違うモデルが混ざれば「・」でつなぐ。B-063 より前の実行は NULL（起動のときに列を足すだけで、埋めない） | text-embedding-3-large |
| 文書の組の指紋 | `corpusDigest` | 文字列 | 必須 | 登録した文書の ID とハッシュを並べた SHA-256。文書を入れ替えた前後の実行を見分け、比べるのは同じ指紋の実行どうし（BR-32） | 9c1e… |
| 評価セット | `questionSetId` | 整数 | 任意 | 外部キー → question_sets。B-057 より前の実行は、初めて起動したときに取り込んだ corpus_golden_set 版 1 に結び付ける（FR-37）。取り込めなかったときだけ NULL | 1 |
| 開始・終了 | `startedAt`・`finishedAt` | 日時 | 開始は必須 | 開始 ≦ 終了 | 2026-11-07 11:03:11 |
| 正答率・基礎の問・根拠の取得率 | `accuracy`・`basicAccuracy`・`recall` | 小数 | 完了のとき | 0〜100（%） | 54.2 |
| MRR・忠実性 | `mrr`・`faithfulness` | 小数 | 完了のとき | 0〜1 | 0.64 |
| 平均の応答時間・LLM 呼び出し・トークン数 | `avgLatencySec`・`avgLlmCalls`・`avgTokens` | 小数 | 完了のとき | 0 以上 | 7.9・2.0・11240 |

### 評価の質問ごとの結果（eval_results）

| 列名 | キー | 型 | 必須 | 制約 | 例 |
|---|---|---|---|---|---|
| 実行の番号 | `runId` | 整数 | 必須 | 外部キー → eval_runs。（runId, questionId）で主キー（BR-25） | 10 |
| 質問 ID | `questionId` | 文字列 | 必須 | 評価に使った評価セット（`eval_runs.questionSetId`）の質問 ID | L1 |
| 質問の種類 | `category` | 文字列 | 必須 | 12 の質問の種類のどれか | L 食い違い |
| 基礎の問 | `isBasic` | 真偽 | 必須 | 質問の基礎の問（`questions.isBasic`）を写す | 1 |
| 正答 | `correct` | 真偽 | 必須 | | 1 |
| 採点の理由 | `reason` | 文字列 | 必須 | 採点の LLM が返した理由 | 回答の要点をすべて満たす。 |
| 根拠の取得率 | `recall` | 小数 | 任意 | 0〜1。K（未記載）は NULL | 0.5 |
| 根拠の順位の逆数 | `reciprocalRank` | 小数 | 任意 | 0〜1。K は NULL | 1.0 |
| 忠実性 | `faithfulness` | 小数 | 必須 | 0〜1 | 0.95 |
| 応答時間・LLM 呼び出し・トークン数 | `latencySec`・`llmCalls`・`tokens` | 小数・整数・整数 | 必須 | 0 以上（回答の処理だけ。採点・忠実性の呼び出しは含めない） | 6.8・2・7820 |
| 回答 | `answer` | 文字列 | 必須 | | いいえ。… |
| 根拠 | `sourcesJson` | 文字列 | 必須 | `SourceView[]` の JSON | [...] |

### 検索用のテーブル

| テーブル | 列 | 補足 |
|---|---|---|
| `<コレクション>_fts` | `node_id`（UNINDEXED）・`text` | `CREATE VIRTUAL TABLE ... USING fts5(node_id UNINDEXED, text, tokenize='trigram')` |
| `xl_tables` | `table_name`（主キー。`xl_` ＋連番）・`doc_id`（外部キー → documents）・`sheet_name`・`columns_json`・`row_count` | 表の台帳 |
| `xl_NN` | Excel のシートの見出しの行を列名（`c1`〜、元の見出しは `columns_json`）にした TEXT の列 | シートごとに作り直す |
| `graph_entities` | `entity_id`（主キー）・`name`・`type`（文書／手続き／様式／部署／業者／備品）・`description`・`community_id`（外部キー → graph_communities） | Chroma の graph_entities は、この説明のベクトル |
| `graph_relations` | `relation_id`（主キー）・`source_id`・`target_id`（外部キー → graph_entities）・`relation`・`node_id`（外部キー → nodes。抜き出したもとの節） | |
| `graph_communities` | `community_id`（主キー）・`level`・`summary` | Chroma の graph_communities は、要約のベクトル |

### テーブルの作成（db.ts）

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sources (
  source_id  INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('folder','file')),
  name       TEXT NOT NULL,
  folder     TEXT NOT NULL CHECK (folder <> '' AND instr(folder, '/') = 0),
  path       TEXT NOT NULL UNIQUE,
  added_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  doc_id          TEXT PRIMARY KEY,
  doc_type        TEXT NOT NULL CHECK (doc_type IN ('txt','docx','xlsx','pptx','pdf')),
  title           TEXT NOT NULL,
  sha256          TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  ingested_at     TEXT,
  converted_path  TEXT,
  effective_from  TEXT,
  effective_to    TEXT,
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_from <= effective_to),
  CHECK ((sha256 IS NULL) = (ingested_at IS NULL))
);

CREATE TABLE IF NOT EXISTS collections (
  collection_id       TEXT PRIMARY KEY CHECK (collection_id GLOB '[a-z]*' AND collection_id NOT GLOB '*[^a-z0-9_]*'),
  kind                TEXT NOT NULL CHECK (kind IN ('chroma','fts5','docstore','chroma_docstore','sqlite_tables','chroma_sqlite')),
  load_mode           TEXT NOT NULL CHECK (load_mode IN ('txt','converted')),
  split_mode          TEXT NOT NULL CHECK (split_mode IN ('para','heading','pc','tree','raptor','graph','table','none')),
  chunk_size          INTEGER CHECK (chunk_size IS NULL OR chunk_size IN (200,500,1000,1500)),
  has_meta            INTEGER NOT NULL DEFAULT 0 CHECK (has_meta IN (0,1)),
  fts_collection_id   TEXT REFERENCES collections(collection_id),
  base_collection_id  TEXT REFERENCES collections(collection_id),
  is_builtin          INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0,1)),
  embedding_provider  TEXT,
  embedding_model     TEXT,
  dimensions          INTEGER CHECK (dimensions IS NULL OR dimensions >= 1),
  built_at            TEXT,
  created_at          TEXT NOT NULL,
  CHECK (has_meta = 0 OR split_mode IN ('heading','pc','tree','none','raptor','graph')),
  CHECK (split_mode <> 'heading' OR load_mode = 'converted')
);

CREATE TABLE IF NOT EXISTS nodes (
  node_id         TEXT PRIMARY KEY,
  collection_id   TEXT NOT NULL REFERENCES collections(collection_id),
  doc_id          TEXT REFERENCES documents(doc_id),
  kind            TEXT NOT NULL CHECK (kind IN ('chunk','parent','leaf','section','chapter','summary','representation','community')),
  text            TEXT NOT NULL,
  start_pos       INTEGER CHECK (start_pos IS NULL OR start_pos >= 0),
  end_pos         INTEGER CHECK (end_pos IS NULL OR end_pos >= start_pos),
  heading_path    TEXT NOT NULL DEFAULT '',
  parent_id       TEXT REFERENCES nodes(node_id) ON DELETE SET NULL,
  level           INTEGER NOT NULL DEFAULT 0 CHECK (level >= 0),
  effective_from  TEXT,
  effective_to    TEXT,
  rep_kind        TEXT CHECK (rep_kind IS NULL OR rep_kind IN ('summary','question','table'))
);
CREATE INDEX IF NOT EXISTS nodes_by_collection_doc ON nodes(collection_id, doc_id);
CREATE INDEX IF NOT EXISTS nodes_by_parent ON nodes(parent_id);

CREATE TABLE IF NOT EXISTS nodes_backup (
  job_id          INTEGER NOT NULL REFERENCES jobs(job_id),
  node_id         TEXT NOT NULL,
  collection_id   TEXT NOT NULL,
  doc_id          TEXT,
  kind            TEXT NOT NULL,
  text            TEXT NOT NULL,
  start_pos       INTEGER,
  end_pos         INTEGER,
  heading_path    TEXT NOT NULL,
  parent_id       TEXT,
  level           INTEGER NOT NULL,
  effective_from  TEXT,
  effective_to    TEXT,
  rep_kind        TEXT,
  PRIMARY KEY (job_id, node_id)
);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY CHECK (key IN ('active_pipeline','llm_model')),
  value  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS custom_pipelines (
  pipeline_id    TEXT PRIMARY KEY CHECK (pipeline_id GLOB 'custom_[0-9][0-9]*'),
  name           TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  base_id        TEXT NOT NULL,
  collection_id  TEXT NOT NULL REFERENCES collections(collection_id),
  filter         TEXT NOT NULL CHECK (filter IN ('none','date')),
  retrieve       TEXT NOT NULL CHECK (retrieve IN ('vec','hybrid')),
  rerank         INTEGER NOT NULL CHECK (rerank IN (0,1)),
  context        TEXT NOT NULL CHECK (context IN ('chunk','parent')),
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  job_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('投入','作成','再計算','評価','質問の作成')),
  target TEXT NOT NULL,
  pipeline_id TEXT,
  collection_id TEXT REFERENCES collections(collection_id),
  source_id INTEGER,
  question_set_id INTEGER,
  question_params_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('待ち','実行中','完了','失敗')),
  done INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
  total INTEGER NOT NULL CHECK (total >= 1),
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  CHECK (done <= total),
  CHECK (started_at IS NULL OR created_at <= started_at),
  CHECK (finished_at IS NULL OR (started_at IS NOT NULL AND started_at <= finished_at))
);

CREATE TABLE IF NOT EXISTS job_logs (
  job_id         INTEGER NOT NULL REFERENCES jobs(job_id),
  seq            INTEGER NOT NULL CHECK (seq >= 1),
  at             TEXT NOT NULL,
  level          TEXT NOT NULL CHECK (level IN ('INFO','WARN','ERROR','STACK')),
  text           TEXT NOT NULL,
  PRIMARY KEY (job_id, seq)
);

CREATE TABLE IF NOT EXISTS question_sets (
  question_set_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (name <> ''),
  version INTEGER NOT NULL CHECK (version >= 1),
  origin TEXT NOT NULL CHECK (origin IN ('csv','llm')),
  status TEXT NOT NULL CHECK (status IN ('下書き','確定')),
  source TEXT NOT NULL,
  docs_json TEXT NOT NULL DEFAULT '[]',
  auto_docs INTEGER NOT NULL DEFAULT 0 CHECK (auto_docs IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (name, version)
);
CREATE TABLE IF NOT EXISTS questions (
  question_set_id INTEGER NOT NULL REFERENCES question_sets(question_set_id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  question_id TEXT NOT NULL CHECK (question_id <> ''),
  category TEXT NOT NULL,
  is_basic INTEGER NOT NULL CHECK (is_basic IN (0,1)),
  question TEXT NOT NULL,
  points_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  k_check_json TEXT,
  PRIMARY KEY (question_set_id, question_id)
);
CREATE TABLE IF NOT EXISTS eval_runs (
  run_id INTEGER PRIMARY KEY,
  pipeline_id TEXT NOT NULL,
  collection_id TEXT REFERENCES collections(collection_id),
  job_id INTEGER NOT NULL UNIQUE REFERENCES jobs(job_id),
  status TEXT NOT NULL CHECK (status IN ('実行中','完了','失敗')),
  corpus_digest TEXT NOT NULL,
  llm_model TEXT NOT NULL,
  embedding_model TEXT,
  question_set_id INTEGER REFERENCES question_sets(question_set_id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  accuracy REAL CHECK (accuracy IS NULL OR accuracy BETWEEN 0 AND 100),
  basic_accuracy REAL CHECK (basic_accuracy IS NULL OR basic_accuracy BETWEEN 0 AND 100),
  recall REAL CHECK (recall IS NULL OR recall BETWEEN 0 AND 100),
  mrr REAL CHECK (mrr IS NULL OR mrr BETWEEN 0 AND 1),
  faithfulness REAL CHECK (faithfulness IS NULL OR faithfulness BETWEEN 0 AND 1),
  avg_latency_sec REAL CHECK (avg_latency_sec IS NULL OR avg_latency_sec >= 0),
  avg_llm_calls REAL CHECK (avg_llm_calls IS NULL OR avg_llm_calls >= 0),
  avg_tokens REAL CHECK (avg_tokens IS NULL OR avg_tokens >= 0),
  CHECK (finished_at IS NULL OR started_at <= finished_at)
);

CREATE TABLE IF NOT EXISTS eval_results (
  run_id           INTEGER NOT NULL REFERENCES eval_runs(run_id),
  question_id      TEXT NOT NULL,
  category         TEXT NOT NULL,
  is_basic         INTEGER NOT NULL CHECK (is_basic IN (0,1)),
  correct          INTEGER NOT NULL CHECK (correct IN (0,1)),
  reason           TEXT NOT NULL,
  recall           REAL CHECK (recall IS NULL OR recall BETWEEN 0 AND 1),
  reciprocal_rank  REAL CHECK (reciprocal_rank IS NULL OR reciprocal_rank BETWEEN 0 AND 1),
  faithfulness     REAL NOT NULL CHECK (faithfulness BETWEEN 0 AND 1),
  latency_sec      REAL NOT NULL CHECK (latency_sec >= 0),
  llm_calls        INTEGER NOT NULL CHECK (llm_calls >= 0),
  tokens           INTEGER NOT NULL CHECK (tokens >= 0),
  answer           TEXT NOT NULL,
  sources_json     TEXT NOT NULL,
  PRIMARY KEY (run_id, question_id)
);

CREATE TABLE IF NOT EXISTS xl_tables (
  table_name    TEXT PRIMARY KEY CHECK (table_name GLOB 'xl_[0-9]*'),
  doc_id        TEXT NOT NULL REFERENCES documents(doc_id),
  sheet_name    TEXT NOT NULL,
  columns_json  TEXT NOT NULL,
  row_count     INTEGER NOT NULL CHECK (row_count >= 0),
  UNIQUE (doc_id, sheet_name)
);

CREATE TABLE IF NOT EXISTS graph_communities (
  community_id  INTEGER PRIMARY KEY,
  level         INTEGER NOT NULL CHECK (level >= 0),
  summary       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS graph_entities (
  entity_id     INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('文書','手続き','様式','部署','業者','備品')),
  description   TEXT NOT NULL,
  community_id  INTEGER REFERENCES graph_communities(community_id),
  UNIQUE (name, type)
);

CREATE TABLE IF NOT EXISTS graph_relations (
  relation_id  INTEGER PRIMARY KEY,
  source_id    INTEGER NOT NULL REFERENCES graph_entities(entity_id),
  target_id    INTEGER NOT NULL REFERENCES graph_entities(entity_id),
  relation     TEXT NOT NULL,
  node_id      TEXT REFERENCES nodes(node_id) ON DELETE SET NULL
);

-- キーワード検索用（コレクションごとに作る。例）
CREATE VIRTUAL TABLE IF NOT EXISTS md_500_fts USING fts5(node_id UNINDEXED, text, tokenize = 'trigram');
```

## 4.3. 型定義（shared/types.ts）

フロントエンドとバックエンドの両方がこのファイルを `import type` で読む。型だけを置き、実行するコードは置かない。

```typescript
// ===== 保存するデータの 1 件に対応する型（キーは 4.2. の「キー」） =====
export type DocType = 'txt' | 'docx' | 'xlsx' | 'pptx' | 'pdf';
export type DocumentStatus = '利用中' | '利用中（要再登録）' | '未登録';
export type JobKind = '投入' | '作成' | '再計算' | '評価' | '質問の作成';
export type JobStatus = '待ち' | '実行中' | '完了' | '失敗';
export type LoadMode = 'txt' | 'converted';
export type SplitMode = 'para' | 'heading' | 'pc' | 'tree' | 'raptor' | 'graph' | 'table' | 'none';
export type ChunkSize = 200 | 500 | 1000 | 1500;
export type CollectionKind = 'chroma' | 'fts5' | 'docstore' | 'chroma_docstore' | 'sqlite_tables' | 'chroma_sqlite';
export type NodeKind = 'chunk' | 'parent' | 'leaf' | 'section' | 'chapter' | 'summary' | 'representation' | 'community';
export type Readiness = '利用可' | 'コレクション未作成';
export type QuestionCategory =
  | 'A 手順' | 'B 条件・例外' | 'C 版・時点' | 'D 広さの違い' | 'E 言い換え' | 'F 表の読み取り'
  | 'G 番号・名前' | 'H 表の条件検索' | 'I 横断のまとめ' | 'J 関係' | 'K 未記載' | 'L 食い違い';

export type SourceKind = 'folder' | 'file';
export interface SourceRecord { sourceId: number; kind: SourceKind; name: string; folder: string; path: string; addedAt: string }
export interface DocumentRecord {
  docId: string; docType: DocType; title: string; sha256: string | null; ingestedAt: string | null;
  convertedPath: string | null; effectiveFrom: string | null; effectiveTo: string | null;
}
export interface CollectionRecord {
  collectionId: string; kind: CollectionKind; loadMode: LoadMode; splitMode: SplitMode; chunkSize: ChunkSize | null;
  hasMeta: boolean; ftsCollectionId: string | null; baseCollectionId: string | null; isBuiltin: boolean;
  embeddingProvider: string | null; embeddingModel: string | null; dimensions: number | null; builtAt: string | null; createdAt: string;
}
export interface NodeRecord {
  nodeId: string; collectionId: string; docId: string | null; kind: NodeKind; text: string;
  startPos: number | null; endPos: number | null; headingPath: string; parentId: string | null; level: number;
  effectiveFrom: string | null; effectiveTo: string | null; repKind: 'summary' | 'question' | 'table' | null;
}
export type LlmModel = 'claude-haiku-5-5' | 'claude-sonnet-5-5' | 'claude-opus-5-5';
export interface SettingRecord { key: 'llm_model'; value: string }
export type CustomFilter = 'none' | 'date';
export type CustomRetrieve = 'vec' | 'hybrid';
export type CustomContext = 'chunk' | 'parent';
/** 独自のパイプラインの段階の設定（B-041。docs/design-architecture.md「独自のパイプライン」） */
export interface CustomPipelineSettings { collectionId: string; filter: CustomFilter; retrieve: CustomRetrieve; rerank: boolean; context: CustomContext }
export interface CustomPipelineRecord extends CustomPipelineSettings { pipelineId: string; name: string; baseId: string; createdAt: string }
export interface JobRecord {
  jobId: number; kind: JobKind; target: string; pipelineId: string | null; collectionId: string | null; sourceId: number | null;
  /** 評価に使う評価セット（評価）。questionParamsJson は質問の作成の入力（GenerateInput の JSON） */
  questionSetId: number | null; questionParamsJson: string | null; status: JobStatus;
  done: number; total: number; message: string; createdAt: string; startedAt: string | null; finishedAt: string | null;
}
export interface EvalRunRecord {
  runId: number; pipelineId: string; collectionId: string; jobId: number; status: '実行中' | '完了' | '失敗'; corpusDigest: string; llmModel: LlmModel;
  /** B-057 より前の実行で、既定の評価セットを取り込めなかったときだけ NULL */
  questionSetId: number | null;
  /** 評価に使ったベクトルのコレクションの埋め込みのモデル（違うものは「・」でつなぐ）。B-063 より前の実行は NULL */
  embeddingModel: string | null;
  startedAt: string; finishedAt: string | null; accuracy: number | null; basicAccuracy: number | null; recall: number | null;
  mrr: number | null; faithfulness: number | null; avgLatencySec: number | null; avgLlmCalls: number | null; avgTokens: number | null;
}
export interface EvalResultRecord {
  runId: number; questionId: string; category: QuestionCategory; isBasic: boolean; correct: boolean; reason: string;
  recall: number | null; reciprocalRank: number | null; faithfulness: number; latencySec: number; llmCalls: number; tokens: number;
  answer: string; sourcesJson: string;
}
/** 評価セット（B-057）。名前と版の組で 1 件。確定したものは変えない（BR-31） */
export type QuestionSetOrigin = 'csv' | 'llm';
export type QuestionSetStatus = '下書き' | '確定';
export interface QuestionSetRecord {
  questionSetId: number; name: string; version: number; origin: QuestionSetOrigin; status: QuestionSetStatus;
  /** 作り方の説明（CSV の場所／「自動で選んだ文書 n 本から作成」／「〜版 n から」） */
  source: string; docsJson: string; autoDocs: boolean; createdAt: string;
}
export interface Evidence { docId: string; quote: string }
/** K 未記載の確認（BR-33）。found は全文書の検索で答えがありそうだった箇所 */
export type KCheck = { state: 'none' } | { state: 'confirmed' } | { state: 'found'; docId: string; text: string };
export interface QuestionRecord {
  questionSetId: number; seq: number; questionId: string; category: QuestionCategory; isBasic: boolean; question: string;
  pointsJson: string; evidenceJson: string; note: string; kCheckJson: string | null;
}
export interface XlTableRecord { tableName: string; docId: string; sheetName: string; columnsJson: string; rowCount: number }
export interface GraphEntityRecord { entityId: number; name: string; type: '文書' | '手続き' | '様式' | '部署' | '業者' | '備品'; description: string; communityId: number | null }
export interface GraphRelationRecord { relationId: number; sourceId: number; targetId: number; relation: string; nodeId: string | null }
export interface GraphCommunityRecord { communityId: number; level: number; summary: string }

// ===== 画面に返す型（名称と計算で求める値を足したもの。〇〇View） =====
export interface PipelineKey { pipelineId: string; collectionId: string }
export interface StatusView {
  llmModel: LlmModel; llmModels: LlmModel[];
  embeddingProvider: string; embeddingModel: string; embeddingDimensions: number;
  runningJob: JobView | null; hasPendingJobs: boolean;
}
export interface ConnectionCheckResult { embedding: 'OK' | '失敗'; llm: 'OK' | '失敗'; error: string | null }
export interface DocumentView { docId: string; name: string; docType: DocType; status: DocumentStatus; markdown: '不要' | '変換済み' | '—'; ingestedAt: string | null; canDelete: boolean }
export interface DocumentTally { registered: number; stale: number; unregistered: number }
export interface DocumentSourceView { sourceId: number; kind: SourceKind; label: string; path: string; tally: DocumentTally; canIngest: boolean; documents: DocumentView[] }
export interface DocumentListView { summary: { total: number } & DocumentTally; sources: DocumentSourceView[]; documents: DocumentView[] }
export interface FsDirView { name: string; path: string; fileCount: number }
export interface FsFileView { name: string; path: string; docType: DocType | 'csv' }
export interface FsListView { path: string; parent: string | null; dirs: FsDirView[]; files: FsFileView[] }
export interface StageCell { value: string; changed: boolean }
export interface ChoiceOption { value: string; label: string; disabled: boolean; reason: string | null }
export interface PipelineRowView extends PipelineKey {
  no: string; name: string; isCustom: boolean; collectionChanged: boolean;
  load: StageCell; split: StageCell; index: StageCell; route: StageCell;
  filter: StageCell; retrieve: StageCell; rerank: StageCell; context: StageCell;
  baseId: string | null; readiness: Readiness; accuracy: number | null;
}
export interface NeededCollectionView { collectionId: string; kindLabel: string; readiness: '準備済み' | '未作成' }
export interface PipelineDetailView extends PipelineRowView {
  description: string; neededCollections: NeededCollectionView[]; blockedReason: string | null; evaluated: boolean; canDelete: boolean;
}
export interface SourceView { rank: number; docId: string | null; docName: string; headingPath: string; excerpt: string; score: number }
export interface AskResult extends PipelineKey {
  answer: string; isNoInfo: boolean; route: string | null; sources: SourceView[];
  latencySec: number; llmCalls: number; tokens: number; headingNote: string;
}
export interface Delta { text: string; tone: 'good' | 'bad' | 'none' }
export interface KpiView { label: string; value: string; delta: Delta | null; note: string }
export interface TypeCompareRow { category: QuestionCategory | '全体（根拠の取得率）'; base: string; current: string; currentHigher: boolean; delta: Delta }
export interface RunView { runId: number; at: string; llmModel: LlmModel; questionSetLabel: string; corpusLabel: string; isCurrentCorpus: boolean; accuracy: number; basicAccuracy: number; recall: number; mrr: number; faithfulness: number }
export interface QuestionResultView {
  questionId: string; category: QuestionCategory; question: string; correct: boolean; baseCorrect: boolean | null;
  change: '改善' | '悪化' | '変化なし' | '—'; reason: string;
}
export interface EvaluationView extends PipelineKey {
  name: string; questionSet: QuestionSetOption | null; baseKey: PipelineKey | null; baseState: 'なし' | '未評価' | '評価済み';
  kpis: KpiView[]; typeCompare: TypeCompareRow[]; runs: RunView[]; questions: QuestionResultView[];
}
export interface ComparisonRow extends PipelineKey {
  no: string; name: string; accuracy: number; basicAccuracy: number; recall: number; mrr: number;
  faithfulness: number; avgLatencySec: number; avgLlmCalls: number; avgTokens: number; llmModel: LlmModel; embeddingModel: string | null;
}
export interface CompareCell { value: string; best: boolean }
export interface CompareTableRow { label: string; isTotal: boolean; cells: CompareCell[] }
export interface ComparisonView {
  questionSet: QuestionSetOption | null; corpus: { docCount: number; digest: string };
  all: ComparisonRow[]; selected: (PipelineKey & { name: string; colorIndex: number; embeddingModel: string | null })[];
  table: CompareTableRow[]; chart: { category: QuestionCategory; values: number[] }[];
}
export interface JobView extends JobRecord { progressPct: number }
export interface CollectionView {
  collectionId: string; kindLabel: string; usedByBuiltin: string[]; usedByCustom: string[]; count: number | null; countNote: string;
  readiness: '準備済み' | '未作成'; embeddingModel: string | null; dimensions: number | null;
  builtAt: string | null; canView: boolean;
  /** ［作成］／［再計算］のどちらを出すか。組に入る行で、主と一緒に作るものは null（BR-35） */
  action: '作成' | '再計算' | null;
  /** action が null のとき、一緒に作る主のコレクション */
  withPrimary: string | null;
  /** 同じ組の作成・再計算が待ちか実行中なら MSG-E70。押せない理由 */
  blockedReason: string | null;
}
export interface CollectionListView {
  embedding: { provider: string; model: string; dimensions: number }; collections: CollectionView[];
  nodeKinds: { kind: NodeKind; count: number }[];
}
export interface CollectionPreview { name: string; ftsName: string | null; error: string | null }
export interface CustomPipelinePreview {
  baseId: string; settings: CustomPipelineSettings; bases: { pipelineId: string; label: string }[];
  cells: { load: StageCell; split: StageCell; index: StageCell; collection: StageCell; route: StageCell; filter: StageCell; retrieve: StageCell; rerank: StageCell; context: StageCell };
  options: { collectionId: ChoiceOption[]; filter: ChoiceOption[]; retrieve: ChoiceOption[]; rerank: ChoiceOption[]; context: ChoiceOption[] };
  /** 保存できない理由（名前が空・重なり・選んだ組み合わせが成り立たない）。保存できるときは null */
  error: string | null;
}
export interface ChunkCountView { columns: string[]; totals: number[]; rows: { docId: string; name: string; docType: DocType; counts: (number | null)[] }[] }
export interface StoreItemView { store: string; kind: string; name: string; rows: number | null; disabled: boolean }
export interface StoreTreeView { stores: { store: string; path: string; groups: { label: string; items: StoreItemView[] }[] }[] }
export interface StoreContentView {
  store: string; kind: string; name: string; rows: number; description: string;
  meta: { key: string; value: string }[]; columns: string[]; data: string[][];
  /** 行ごとのチャンクの本文（切らない）。Chroma のコレクションと nodes だけ。行を押したときに、すぐ下に開いて出す（FR-82） */
  rowTexts?: string[];
}

// ===== 画面から送る型（〇〇Input） =====
export interface AskInput { question: string; collectionId?: string }
export interface EvaluationInput { collectionId?: string; questionSetId?: number }
export interface QuestionInput { questionId: string; category: QuestionCategory; question: string; points: string[]; evidence: Evidence[]; note: string }
/** docIds を渡したときは［詳しく設定する］（文書と counts を自分で選ぶ）。渡さないときは total（24／48）を 12 の種類に等分し、文書は自動で選ぶ */
export interface GenerateInput { name: string; total?: 24 | 48; docIds?: string[]; counts?: Partial<Record<QuestionCategory, number>> }
export interface CsvImportInput { path: string }
export interface CustomPipelineInput extends CustomPipelineSettings { name: string; baseId: string }
export type EmbeddingModel = 'text-embedding-3-small' | 'text-embedding-3-large';
export interface CollectionInput { load: LoadMode; split: 'para' | 'heading'; size: ChunkSize; meta: boolean; fts: boolean; model: EmbeddingModel }

// ===== 共通（処理の受付・エラーの本文 ApiErrorBody など） =====
export interface JobAccepted { jobId: number; collectionId?: string }
export interface ApiErrorBody { error: string; details?: string[] }
export interface LlmModelInput { llmModel: LlmModel }
```

## 4.4. 取り込みと書き出しの規則

### 文書の取り込み（投入）

- 対象は読み込み元の下の文書。フォルダーの読み込み元はその直下の、ファイルの読み込み元はそのファイルの、拡張子が txt・docx・xlsx・pptx・pdf の通常のファイル（シンボリックリンク・名前が「.」で始まるものは除く）。それ以外は一覧に出さない。txt は UTF-8（BOM 付きも可）で読む
- 既定の読み込み元（FR-09）：`sources` の表を初めて作ったとき（新しいデータベースか、B-056 より前のデータベース）だけ、`CORPUS_DIR`（既定は `data/corpus/`）があれば、フォルダー名「corpus」の読み込み元として入れる。すべて解除した後に起動し直しても戻さない。B-056 より前のデータベースの文書の ID（`corpus/〇〇`）は、そのまま読み込み元「corpus」の下の文書になる
- 読み込み元ごとの投入（FR-02）：処理の `sourceId` の読み込み元の下の、未登録・利用中（要再登録）の文書だけを入れる。`sourceId` のない投入（`POST /api/documents/ingest`）は、すべての読み込み元の文書を対象にする
- 読み込み元の解除（FR-08）：その下の文書のうち投入したものは、文書の削除（FR-04）と同じくチャンクを消し、その下の文書の行と読み込み元の行を消す。`data/converted/` の Markdown は消さない
- 投入する前に、対象の文書を形式ごとに読み、読めない（壊れたファイル・パスワード付きなど）ときは、その処理を失敗にして MSG-E14 を出し、何も入れない（1 件でも読めなければ取り込まない）
- Markdown 変換の規則（FR-03）：Word は見出しのスタイルを `#` の見出しに、表を Markdown の表にする。Excel はシートごとに `## シート名` と表にする（空の行・列は除く）。PowerPoint はスライドごとに `## スライド n タイトル`、本文、発表者のノートを `> ノート:` で残す。PDF はページの上の表題とページ番号（ページごとに同じ位置に繰り返す行）を除き、表は行と列の並びを保つ
- チャンクを入れる順：文書 × 作成済みのコレクションごとに、古いチャンクを `nodes_backup` に写して消し（BR-07）、分割・埋め込み・保存する。flat_* のコレクションには txt だけを入れる
- 文書の削除（FR-04）：その文書のチャンクを、すべてのコレクションの `nodes`・FTS5・Chroma から消し、`documents` の `sha256`・`ingestedAt` を NULL にする（行は残す）。`data/converted/` の Markdown も消さない（文書ではなくアプリが作ったものだが、もう一度投入すれば上書きされる）

### 評価セットの取り込み（B-057）

- CSV（初めて起動したときの `data/eval/corpus_golden_set.csv`〔環境変数 `EVAL_PATH`〕と、［インポート］で選んだもの）は、取り込むときに読むだけで書き換えない（BR-06）。UTF-8（BOM 付きでもよい）、見出しは「質問ID,質問の種類,基礎の単元で答えられるか,質問,正解の根拠,回答の要点,備考」
- 検査の順：形式（見出しの列）→ 値の型（質問の種類が 12 のどれか、基礎が「はい」「いいえ」、質問が 1〜1,000 字）→ 主キーの重複（質問 ID）→ 件数（1〜200 問）。問題はまとめて返し、1 件でもあれば取り込まない（422・MSG-E61）。48 問・種類ごとに 4 問の条件は、B-057 で外した（業務データの一部から作る評価セットを受け付けるため）
- 「正解の根拠」は `|` で区切り、各項目を `文書の ID#抜き出し文` に分ける。「回答の要点」は `|` で区切る
- 取り込んだものは「確定」の評価セットにする。名前はファイル名（拡張子を除く）で、同じ名前があれば次の版にする。既定のもの（FR-37）は、評価セットの表を初めて作るときだけ取り込み、それまでの評価の実行（`question_set_id` が NULL）を結び付ける
- 根拠の照合（BR-33）：登録した文書（利用中・利用中（要再登録））で今ファイルがあるものの、今のファイルを Markdown 変換した本文（空白を除く）に、抜き出し文（空白を除く）が含まれるかを見る。変換した本文は、ファイルの SHA-256 が同じあいだバックエンドで覚えておく

### 接続の設定（.env）

- `.env`（環境変数 `ENV_PATH`）は、`npm run setup` と SC-08（`PUT /api/settings/keys`・`provider`・`embedding-model`・`llm-model`）から書く。`キー=値` の 1 行ずつで、変えるキー（`ANTHROPIC_API_KEY`・`OPENAI_API_KEY`・`AOAI_API_KEY`・`AOAI_DEPLOYMENT`〔`PUT /api/settings/llm-model` の foundry〕・`EMBEDDING_PROVIDER`・`LLM_PROVIDER`・`EMBEDDING_MODEL`）の行だけを置き換え、ほかの行はそのまま残す。ファイルの権限は 600。キーの値は英数字と「-」「_」だけを受け付ける（改行や `=` で別の行を書き込ませないため。BR-16）

### 書き出し・控え・引き継ぎ

- 書き出しの機能は持たない（企画書にない。Excel をデータの置き場にしない。企画書 6.）
- 控え（バックアップ）の機能は持たない（企画書 8. の今回の扱い。`docs/backlog.md` B-005）。必要なときは、アプリを止めてから `data/rag.db` と `data/vectordb/` を一緒に写す（2 つは対になっていて、片方だけ戻すとチャンクとベクトルが食い違う）
- 初期の状態に戻す：アプリを止めて `data/rag.db`・`data/vectordb/`・`data/converted/` を消し、起動すると空の状態から作り直す（文書と評価セットは消えない）。評価の記録も消えるので、利用者に確かめてから行う
- 引き継ぎ：文書の入れ替えは備品管理担当が、読み込み元のフォルダーにファイルを置いて投入する（読み込み元の場所は PC ごとに違うので、別の PC に写したときは読み込み元を追加し直す）。パイプラインを採った理由の残し方は未決（`docs/PRD.md`「未決事項」）

### 日付の扱い

- アプリの中とデータベースでは、日付を `YYYY-MM-DD`、日時を `YYYY-MM-DD HH:MM:SS` の文字列で扱う
- `Date` の `toISOString()` で日付の文字列を作らない。日本時間の日付が UTC に直されて 1 日前になる。年・月・日（`getFullYear()` / `getMonth()` / `getDate()`）から作る
- 「今日」は、バックエンドの PC の日付（日本時間）から同じ方法で求める。施行日・廃止日での絞り込み（改善 3）もバックエンドで行う

### 計算で求める値（データには持たない）

| 値 | 求め方 | 使う場所 |
|---|---|---|
| 利用状態（`status`） | `ingestedAt` が NULL なら「未登録」。今のファイルの SHA-256 が `sha256` と違えば「利用中（要再登録）」。同じなら「利用中」 | SC-00、投入の対象（FR-02・FR-05） |
| Markdown 変換（`markdown`） | txt は「不要」、`convertedPath` があれば「変換済み」、なければ「—」 | SC-00 |
| 保存件数（`count`） | そのコレクションの `nodes` の件数（pc_parent は親の節の数）。FTS5 は相手のコレクション（`ftsCollectionId` でそれを指すもの）と同じ件数 | SC-06、文書ストアの件数 |
| コレクションの準備（`readiness`） | `builtAt` が NULL なら「未作成」。それ以外は「準備済み」 | SC-01・SC-06 |
| コレクションの埋め込みのモデル（`CollectionView.embeddingModel`） | ベクトルを持つもので、作成済みなら記録した `embeddingModel`、未作成なら名前で決まるモデル（末尾が `_large` なら text-embedding-3-large、それ以外は small）。ベクトルを持たないものは NULL | SC-06（BR-02） |
| コレクションの操作（`CollectionView.action`・`withPrimary`・`blockedReason`） | `POST /api/collections/〈id〉/rebuild` が受け付ける処理の対象がその行自身なら、その処理の種類（作成／再計算）。対象が主のコレクション（組に入る行。FTS5 は主の組が未作成のとき）なら `action` は null で、`withPrimary` に主の名前。同じ組（主が同じ）の作成・再計算の処理が「待ち」か「実行中」なら `blockedReason` に MSG-E70 | SC-06（BR-35。B-074） |
| パイプラインの準備（`readiness`） | 必要なコレクション（router は振り分け先のすべて）のどれかが未作成なら「コレクション未作成」、すべて準備済みなら「利用可」 | SC-01（BR-10） |
| 正答率（`accuracy`） | 正答の数 ÷ 評価セットの問題数 × 100。種類ごとはその種類の正答の数 ÷ その種類の問題数 × 100、基礎の問は基礎の正答の数 ÷ 基礎の問の数 × 100（corpus_golden_set では 48・4・12） | SC-01〜SC-03 |
| 根拠の取得率（`recall`） | 1 問ごとに、正解の根拠のうち答えに使った根拠と重なった数 ÷ 正解の根拠の数。全体は K 以外の質問の平均 × 100 | SC-02・SC-03 |
| 根拠の順位（`mrr`） | 1 問ごとに、正解の根拠と最初に重なった根拠の順位の逆数（重ならなければ 0）。全体は K 以外の質問の平均 | SC-02・SC-03 |
| 忠実性（`faithfulness`） | 1 問ごとの値（LLM が判定）の、評価セットのすべての質問の平均 | SC-02・SC-03 |
| 前提との差（`delta`） | このパイプラインの値 − 同じコレクションの前提のパイプラインの、同じ評価セット・今の文書の組の最新の完了した実行の値（BR-11・BR-32）。割合は「+n.npt」、秒・回は少ないほど良い | SC-02 |
| 正誤の変化（`change`） | 最新の実行と、前提の最新の実行の同じ質問の正答を比べる | SC-02 |
| いちばん良い値（`best`） | 行ごとに、選んだパイプラインの値の最大（正答率・取得率・MRR）か最小（応答時間・呼び出し・トークン数）。全部同じなら付けない | SC-03 |
| 文書の組の指紋（`corpusDigest`） | 登録した文書の `docId` と `sha256` を `docId` の順に並べた文の SHA-256 | 評価の実行（文書を入れ替えた前後を見分ける）。比べるのは今の指紋の実行だけ（BR-32） |
| 要確認（`checkCount`・`check`） | 正解の根拠の文書が登録した文書にないか、抜き出し文が今の中身にない質問。K 未記載は `kCheckJson` が found の質問（BR-33） | SC-03・評価と確定の受付 |
| パイプラインの表の正答率 | 既定の評価セット（確定したもののうち最初に作ったもの）で評価した最新の実行の正答率 | SC-01・SC-07 |
| 進み具合（`progressPct`） | `done ÷ total × 100` を整数に丸める | SC-04 |

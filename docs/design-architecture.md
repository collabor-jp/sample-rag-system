# アーキテクチャ設計

## 3.1. 全体構成

```mermaid
flowchart LR
  user["備品管理担当・改善する人"] --> fe
  subgraph pc["担当の PC 1 台"]
    fe["フロントエンド<br/>React + TypeScript<br/>localhost:46000"]
    be["バックエンド<br/>Express + TypeScript<br/>127.0.0.1:46001<br/>（処理の実行も同じプロセス）"]
    db[("data/rag.db<br/>SQLite3<br/>（データの正）")]
    vdb[("Chroma<br/>127.0.0.1:46002<br/>data/vectordb/")]
    files[/"data/corpus/（文書・読むだけ）<br/>data/eval/corpus_golden_set.csv（読むだけ）<br/>data/converted/（Markdown 変換）"/]
  end
  ai["OpenAI（埋め込み）<br/>Anthropic（LLM：Claude）"]
  fe -->|"/api/...<br/>Vite の proxy"| be
  be <-->|"SQL・トランザクション"| db
  be <-->|"ベクトルの追加・削除・検索"| vdb
  be -->|"読む／converted に書く"| files
  be -->|"HTTPS（.env の接続情報）"| ai
```

- フロントエンド（画面）とバックエンド（処理）を分け、REST API（JSON）でやり取りする
- 業務ルールの判定と、ID から名称を引く処理、指標の計算は、バックエンドだけで行う。フロントエンドは表示と入力の形の検査だけを行う
- 開発時は、Vite の proxy が `/api` をバックエンドに転送する。オリジンが 1 つになるので、CORS の設定はしない
- データの正はデータベース `data/rag.db`（SQLite3）。チャンクの本文・位置・見出しのパス・親は SQLite3 の文書ストア（`nodes`）に置き、Chroma はチャンクの ID・ベクトル・検索に使うメタデータだけを持つ（画面イメージのデータ管理の説明「Chroma は本文を持たず、ここから引く」）。1 つの操作で複数の表を変えても、途中の失敗でデータが食い違わない
- 文書（`data/corpus/`）と評価セット（`data/eval/corpus_golden_set.csv`）は、取り込み元として読むだけで、アプリから書き換えない（BR-06）。Markdown 変換の結果は `data/converted/` に書き、データ管理で見られるようにする。Excel は文書の 1 つとして読み、改善 11 では表を SQLite3 のテーブルにも読み込む。アプリのデータの置き場としては使わない（企画書 6.）
- 処理（投入・作成・再計算・評価）は、バックエンドの同じプロセスの中で、1 件ずつ順に実行する（BR-04）。処理は `jobs` に記録してから実行するので、画面は処理の進み具合を API で読む
- 採らなかった案：
  - 処理を別のプロセス（ワーカー）で動かす … 1 人・1 台で使い、処理は 1 件ずつなので、同じプロセスで足りる。プロセスが増えると起動と停止の手順が増える
  - ベクトルも SQLite3（sqlite-vec など）に入れる … 画面イメージと企画書 4.7 が、ストアを「ファイル・SQLite3・Chroma・環境変数」としているため、Chroma を使う
  - Chroma に本文も持たせる … 親の節・木の要約・表など、ベクトルを持たない保存先と本文の扱いを 1 か所（`nodes`）にそろえるため

## 3.2. 構成要素と責務

| 層 | ファイル | 責務 | ここでしないこと |
|---|---|---|---|
| 画面 | `frontend/src/App.tsx` | タブの切り替え、ヘッダー・帯・フッターのメッセージの表示、処理中の取り直し（2 秒ごと） | 業務ルールの判定 |
| 画面 | `frontend/src/screens/*.tsx` | 画面ごとの一覧・フォーム・操作（SC-00〜SC-06） | ID から名称を引く、指標を計算する |
| 画面 | `frontend/src/components/*.tsx` | 共通の部品（ヘッダー・帯・フッター・確認ダイアログ・ピル・セグメント・表・棒グラフ） | API を呼ぶ |
| API の呼び出し | `frontend/src/api.ts` | `fetch` を 1 か所にまとめ、失敗を `ApiError`（status・message・details）にして投げる | 画面ごとに `fetch` を書く |
| 型 | `shared/types.ts` | 画面と API でやり取りするデータの型 | 実行するコードを置く（型だけにする） |
| ポート | `shared/ports.ts` | ポートの決め方（46000 + 系統 × 10 + 役割。docs/implementation.md「ポート」） | ポートの番号を他のファイルに直接書く |
| 起動 | `backend/src/index.ts` | Express の起動（`127.0.0.1:46001`）、JSON の受け取り、共通のエラー処理、処理の実行の開始 | 業務の処理 |
| API | `backend/src/routes.ts` | URL と業務ロジックの関数の対応づけ、リクエストの形の検査、ステータスコードへの変換 | データを直接書き換える |
| 業務ロジック | `backend/src/store.ts` | 業務ルールの判定（BR）、利用状態・準備・コレクションを選べる条件の判定、名称の解決と計算で求める値、1 つの操作を 1 つのトランザクションにまとめる指示 | SQL を書く、ファイルの形式を扱う、LLM を呼ぶ |
| 処理の実行 | `backend/src/jobs.ts` | 処理の受付（待ち）・1 件ずつの実行・進み具合の記録・失敗の記録と取り消し・再起動のときの中断の記録 | 業務ルールの判定 |
| パイプライン | `backend/src/pipelines/*.ts` | 15 のパイプラインの定義（段階の手法・前提・必要なコレクション）と、検索・回答の処理。`index.ts` に定義の表、手法ごとに 1 ファイル | データベースを直接書き換える（蓄積は `ingest.ts` を通す） |
| 蓄積 | `backend/src/ingest.ts` | 文書をコレクションに入れる・消す（分割・見出しのパス・施行日・親子・木・表現・表・グラフ） | 業務ルールの判定 |
| 評価 | `backend/src/eval.ts` | 評価に使う評価セットの質問の読み込み、その質問すべての回答・採点・指標の計算 | 検索・回答の中身を変える（パイプラインをそのまま呼ぶ） |
| 評価セット | `backend/src/questionSets.ts` | CSV のインポートと検査、既定の評価セット（FR-37）、根拠の照合と要確認（BR-33）、根拠の前後、質問の作成の処理（文書を選ぶ・下書き・K 未記載の確認）、下書きの直し・確定・新しい版・削除（BR-31） | 検索・回答のパイプラインに評価セットを渡す（BR-12） |
| 文書の変換 | `backend/src/convert/*.ts` | 文書の読み込みと Markdown 変換（txt・docx・xlsx・pptx・pdf）、Excel の表の取り出し | 業務ルールの判定、データベースを直接書き換える |
| AI の呼び出し | `backend/src/ai.ts` | 埋め込みと LLM の呼び出し（OpenAI／テスト用の `fake`）、トークン数と呼び出し回数の数え上げ、接続の確認 | 回答の指示（プロンプト）の中身を決める（各パイプラインが持つ） |
| ベクトル | `backend/src/vector.ts` | Chroma の接続（`CHROMA_URL`）、コレクションの作成・追加・削除・検索 | 本文を持つ |
| データベース | `backend/src/db.ts` | データベースの接続（`DB_PATH`）、テーブルの作成、SQL、トランザクション | 業務ルールの判定 |
| メッセージ | `backend/src/messages.ts` | エラーの文言（`docs/design-features.md`「メッセージ一覧」） | — |

## 3.3. 処理の流れ

### 投入（FR-02）

読み込み元の行の［登録］は `POST /api/sources/:sourceId/ingest` で、対象をその読み込み元の下の文書に絞る（B-056）。`POST /api/documents/ingest` は、すべての読み込み元の文書が対象。そのほかの流れは同じ。

```mermaid
sequenceDiagram
  participant FE as フロントエンド
  participant API as routes.ts
  participant ST as store.ts
  participant JOB as jobs.ts
  participant ING as ingest.ts
  participant DB as db.ts（rag.db）
  participant V as vector.ts（Chroma）
  participant AI as ai.ts（OpenAI）
  FE->>API: ① POST /api/sources/:sourceId/ingest
  API->>ST: ② 投入の受付
  ST->>DB: ③ 利用状態を求める（読み込み元のファイルの SHA-256 と documents を比べる）
  ST-->>API: ④ 未登録・利用中（要再登録）がなければ 422（MSG-E11）
  ST->>JOB: ⑤ 処理「投入」を待ちで記録（jobId = 最大値 + 1）
  API-->>FE: ⑥ 202 { jobId }（MSG-01）
  JOB->>ING: ⑦ 順番が来たら実行（実行中）
  loop 対象の文書ごと
    ING->>ING: ⑧ 読み込み・Markdown 変換（data/converted/）
    loop 作成済みのコレクションごと
      ING->>DB: ⑨ その文書の古いチャンクの ID を取る（BR-07）
      ING->>AI: ⑩ 分割したチャンクを埋め込む（改善 7・9・10 は LLM も呼ぶ）
      ING->>DB: ⑪ トランザクション：古い nodes を消し、新しい nodes を入れ、documents を「利用中」に
      ING->>V: ⑫ 古いベクトルを消し、新しいベクトルを入れる（失敗したら新しい ID を消して⑪を取り消す）
      ING->>JOB: ⑬ 進み具合 +1
    end
  end
  ING->>ING: ⑭ 文書をまたぐコレクション（raptor_nodes・graph_*）は、すべての登録した文書から作り直す
  JOB->>DB: ⑮ 完了を記録
  FE->>API: ⑯ 2 秒ごとに GET /api/status・/api/documents（完了で MSG-11）
```

### 質問（FR-21）

```mermaid
sequenceDiagram
  participant FE as フロントエンド
  participant API as routes.ts
  participant ST as store.ts
  participant P as pipelines/*.ts
  participant V as vector.ts
  participant DB as db.ts
  participant AI as ai.ts
  FE->>API: ① POST /api/pipelines/md_filter/ask { question, collectionId }
  API->>API: ② 形の検査（1〜1,000 字。400）
  API->>ST: ③ 準備の判定（未作成・条件に合わない → 422）
  ST->>P: ④ 検索と回答
  P->>AI: ⑤ 質問を、コレクションの埋め込みのモデルで埋め込む（BR-02）
  P->>V: ⑥ 施行日・廃止日で絞って上位 5 件（改善 3）
  P->>DB: ⑦ チャンクの本文・見出しのパスを nodes から引く
  P->>AI: ⑧ 根拠だけで答えるよう指示して LLM を呼ぶ（BR-01・BR-08・BR-09）
  P-->>API: ⑨ 回答・根拠・応答時間・呼び出し回数・トークン数
  API-->>FE: ⑩ 200 AskResult（保存しない。質疑の記録 Q3）
```

### 評価の処理（FR-31）

1. ［評価を実行］（SC-02。SC-03 の評価セットの行からも。FR-101）で、選んだ評価セット（省くと既定のもの）を確かめる：確定していなければ断り（MSG-E59）、根拠を照らして要確認の質問があれば断る（MSG-E60。BR-33）。処理「評価」（全体は評価セットの問題数。処理の `questionSetId` に記録）を受け付ける。始めるときに `eval_runs` に実行を「実行中」で作る（`runId` = 最大値 + 1、そのときの文書の組の指紋 `corpusDigest` と `questionSetId` を記録する）
2. 評価セットの質問（`questions`）を読み、1 問ずつ、そのパイプラインとコレクションで質問の処理（上と同じ）を呼ぶ（回答の LLM 1 回〜）
3. 採点の LLM を 1 回呼び、回答が「回答の要点」（`|` で区切った項目）をすべて満たすかを判定し、正答／誤答と採点の理由を得る。K（未記載）は「情報がありません」と答えたら正答【推測：画面イメージの「LLM が採点する正答率」と評価セットの列から推測】
4. 忠実性の LLM を 1 回呼び、回答の主張のうち根拠に書かれているものの割合を得る（ここまでで 1 問あたり約 3 回、corpus_golden_set の 48 問で約 140 回）
5. 根拠の取得率と根拠の順位を計算する（LLM を使わない）。重なりは、同じ文書のチャンクで、正解の根拠の抜き出し文を空白を除いて含むもの【推測：「正解の根拠」の形 `corpus/文書#抜き出し文` から推測】
6. 1 問ごとに `eval_results` に記録し、進み具合を +1。すべての質問が終わったら集計を `eval_runs` に書いて完了にする。途中で失敗したら、その実行を「失敗」にして、集計には使わない（記録は消さない。BR-05）

- 評価の処理は、評価セットの答えを、検索と回答の処理に渡さない（質問の文だけを渡す。BR-12）
- 比べる（前提との差・パイプラインの評価・パイプラインの評価を比較）のは、選んだ評価セットで、今の文書の組（`corpusDigest`）で評価した実行どうし（BR-32）

### 質問の作成の処理（FR-38。B-057）

1. ［作成を受け付ける］で、名前と問題数（24／48。［詳しく設定する］では文書と種類ごとの問題数）を確かめ、処理「質問の作成」（全体は LLM の呼び出しの数：文書を選ぶ 1 ＋ 種類の数 ＋ K 未記載の問題数）を受け付ける。入力は処理の `questionParamsJson` に記録する
2. 文書を選ぶ（自動のときだけ。LLM 1 回）：既定の読み込み元「corpus」以外の登録した文書の、ID と見出し（8 つまで）の一覧を渡し、質問の種類ごとに 1 問あたり 1〜2 本（I・J・L は 2 本）の文書を選ばせる。一覧にない ID は捨て、足りない分は順に割り当てる
3. 下書きを作る（質問の種類ごとに LLM 1 回）：その種類に選んだ文書の本文（今のファイルを Markdown 変換したもの。1 本 8,000 字まで）を渡し、質問・回答の要点・正解の根拠（抜き出し文は本文から写す）を JSON で返させる。選んだ文書にない根拠は捨てる。質問 ID は種類の記号＋番号（A1・A2…）
4. K 未記載の確認（K の質問ごとに LLM 1 回。BR-33）：登録した文書の段落から、質問と 2 文字の重なりが多いものを 5 つ選び、答えが書かれているかを判定させる。答えがありそうなら `kCheckJson` を found にする（要確認）。K の質問を足したとき・文を変えたときも、同じように確かめる
5. 下書きの評価セット（状態「下書き」、使った文書・自動で選んだか）を 1 つのトランザクションで入れる。途中で失敗したら何も入れない
- 処理のログには、件数と評価セットの名前だけを書き、質問・回答・根拠の本文は書かない（`docs/security.md`「個人情報」）

### 更新処理の約束

- 1 つの操作で変わる行（複数の表にまたがる変更）は、1 つのトランザクションで保存する。途中で失敗したら、すべて取り消す
- 業務ルールの判定は、同じトランザクションの中で行う。判定してから保存するまでの間に、データが変わらないようにする
- `better-sqlite3` の API は同期で動くので、更新のリクエストは 1 件ずつ順に処理される。処理（投入など）は、LLM・埋め込み・Chroma の呼び出しを待つあいだに他のリクエストを受けるので、SQLite3 への書き込みは文書 × コレクションの単位の短いトランザクションに分ける
- Chroma はトランザクションを持たない。SQLite3 に書いてから Chroma に書き、Chroma への書き込みが失敗したら、その単位で足したベクトルを消して SQLite3 を取り消す。処理が途中で失敗したら、その処理で入れ替えた文書を、処理の前のチャンクに戻す（投入の前に、対象の文書の古いチャンクを `nodes_backup` に写しておき、失敗したら戻す）
- データベースを開くときに、外部キーの制約を有効にする（`PRAGMA foreign_keys = ON`）
- 起動したときに「実行中」の処理があれば、「失敗」（MSG-E43）にして、その処理の取り消しを行う。「待ち」の処理は受付の順に実行する

### 処理のログ

- 処理（`jobs.ts`）は、受付から終わりまでの記録を `job_logs` に 1 行ずつ書く（FR-73）。書くのは `jobs.ts`（受付・開始・完了・失敗）と、処理の中の段階（`ingest.ts`・`eval.ts`・`questionSets.ts`。`JobCtx.log` を通す）
- 出す行：受付（API のメソッドとパス）・開始／投入は対象の文書の数、文書ごとの変換、文書 × コレクションごとの分割と保存の件数／作成・再計算は登録した文書の数、文書ごとの分割の件数、埋め込みと保存の件数（登録した文書が 0 件なら、その旨）／評価は質問の番号ごとの応答時間・LLM の呼び出し回数・根拠の件数・正誤／完了は件数（チャンク）・かかった秒数・埋め込みと LLM の呼び出し回数（チャンク 0 件は WARN）／失敗は MSG の文、もとのエラーの種類と文、スタックトレース（先頭 20 行）、取り消したこと
- 入れないもの：質問・回答・根拠の抜粋・チャンクの本文（AC-66）。API キーは、`.env` のキーの値と `sk-` で始まる文字列を、書く前に伏せ字（`sk-****`）にする（外部の AI のエラーの文は、キーの一部を含むことがあるため。BR-16）
- バックエンドの標準出力（`console`）は今のまま（番号・種類・件数・時間・エラーの種類だけ）。ログの行は消さない（評価の記録と同じく、失敗の原因を後から確かめるため）

## 3.4. パイプラインの定義

`backend/src/pipelines/index.ts` に定数として持ち、画面の表の文言もここから返す。名前・ID・コレクションは画面イメージのスクリプトと Notion の記事の「9.2. 手法の追加」の表を正とする（質疑の記録 Q1）。番号（基準・改善 1〜12）・並び・前提は、教材の単元「社内文書からの情報検索（RAG の基礎と応用）」「総合演習（RAG システム構築）」の「改善 1〜12」（章を上から読む順）に合わせる。graphrag の前提は、総合演習で比べる相手の hybrid_rerank（改善 5）にする。

| 番号 | ID | 名前 | 前提 | コレクション | 読み込み | 分割 | 索引 | 振り分け | 絞り込み | 候補の取得 | 採点し直し | 渡す文脈 | 主に改善する質問の種類 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 基準 | flat_500 | Flat RAG（500 字） | — | flat_500 | txt のみ | 段落優先・500 字（重なり 50 字） | ベクトル | — | — | ベクトル 上位 5 件 | — | チャンク 5 件 | （基準） |
| 基準 | flat_200 | Flat RAG（200 字） | flat_500 | flat_200 | txt のみ | 段落優先・200 字（重なり 20 字） | ベクトル | — | — | ベクトル 上位 5 件 | — | チャンク 5 件 | 一点の事実 |
| 基準 | flat_1500 | Flat RAG（1,500 字） | flat_500 | flat_1500 | txt のみ | 段落優先・1,500 字（重なり 150 字） | ベクトル | — | — | ベクトル 上位 5 件 | — | チャンク 5 件 | 文脈 |
| 改善 1 | flat_files | パース | flat_500 | files_500 | txt＋Markdown 変換（docx・xlsx・pptx・pdf） | 段落優先・500 字 | ベクトル | — | — | ベクトル 上位 5 件 | — | チャンク 5 件 | 根拠が txt 以外にある質問すべて |
| 改善 2 | flat_md | 見出しで分割 | flat_files | md_500 | 同上 | 見出しで節→500 字＋見出しのパス | ベクトル | — | — | ベクトル 上位 5 件 | — | チャンク 5 件 | B 条件・例外 |
| 改善 3 | md_filter | 版で絞り込み | flat_md | md_500 | 同上 | 同上 | ベクトル＋施行日・廃止日 | — | 今の版に絞る | ベクトル 上位 5 件 | — | チャンク 5 件 | C 版・時点、L 食い違い |
| 改善 4 | hybrid | ハイブリッド検索 | md_filter | md_500・md_500_fts | 同上 | 同上 | ベクトル＋キーワード（FTS5） | — | 今の版に絞る | ベクトル 20＋キーワード 20 を RRF で統合 | — | 上位 5 件 | G 番号・名前 |
| 改善 5 | hybrid_rerank | 再ランキング | hybrid | md_500・md_500_fts | 同上 | 同上 | 同上 | — | 今の版に絞る | ベクトル 20＋キーワード 20 を RRF で統合 | LLM で採点し直し | 上位 5 件 | 全体の順位 |
| 改善 6 | parent_child | Parent–Child 検索 | hybrid_rerank | pc_child・pc_parent | 同上 | 親＝節（〜1,500 字）・子＝200 字 | 子のベクトル＋FTS5／親は文書ストア | — | 今の版に絞る | 子：ベクトル 20＋キーワード 20 を RRF で統合 | LLM で採点し直し | 親の節を最大 4 件 | B 条件・例外 |
| 改善 7 | multi_rep | 多重表現検索 | parent_child | mr_reps・mr_parent_fts | 同上 | 親＝節（〜1,500 字）・子＝200 字 | 要約・想定質問・表の解説のベクトル＋原文の親のキーワード（FTS5）＋施行日・廃止日 | — | 今の版に絞る | 表現 20＋原文の親のキーワード 20 を RRF で統合 | LLM で採点し直し | 親を最大 4 件 | E 言い換え、F 表の読み取り |
| 改善 8 | auto_merging | Auto-Merging 検索 | parent_child | am_leaf・am_leaf_fts | 同上 | 葉 200 字→節→章の 3 階層 | 葉のベクトル＋キーワード（FTS5）＋施行日・廃止日／節・章は文書ストア | — | 今の版に絞る | 葉：ベクトル 20＋キーワード 20 を RRF で統合 | LLM で採点し直し→上位 10 件 | ヒットの多い親に統合（6,000 字まで） | D 広さの違い |
| 改善 9 | raptor | RAPTOR | auto_merging | raptor_nodes・raptor_nodes_fts | 同上 | 葉 200 字→クラスタの要約の木 | 全階層のベクトル＋キーワード（FTS5）＋施行日・廃止日 | — | 今の版に絞る | 全階層：ベクトル 20＋キーワード 20 を RRF で統合 | LLM で採点し直し | 上位 8 件 | I 横断のまとめ |
| 改善 10 | graphrag | GraphRAG | hybrid_rerank | graph_entities・graph_communities | 同上 | 見出しで節 | エンティティと関係のグラフ＋コミュニティの要約＋施行日・廃止日 | LLM で 局所／全体 を判定 | 局所：今の版に絞る | 局所：エンティティから 2 段の関係／全体：コミュニティの要約 | — | エンティティと関係／要約 | J 関係 |
| 改善 11 | routed_sql | 表の質問を SQL へ | multi_rep | xl_tables | 同上＋Excel の表を SQLite3 に | 親＝節（〜1,500 字）・子＝200 字 | 表のテーブル（SQLite3）＋mr_reps（ハイブリッド） | LLM で 表／文書 を判定 | 文書：今の版に絞る | 表：SELECT 文／文書：multi_rep と同じ | 文書：LLM で採点し直し | 表：結果の行／文書：親を最大 4 件 | H 表の条件検索 |
| 改善 12 | router | 質問の種類で振り分け | parent_child | （なし。振り分け先のもの） | 振り分け先による | 振り分け先による | 振り分け先による | LLM で種類を判定→routed_sql／raptor／graphrag／parent_child | 振り分け先による | 振り分け先による | 振り分け先による | 振り分け先による | 全体 |

- コレクションを選べるパイプラインと条件は `docs/design-features.md`「SC-01」の「コレクションを選べる条件」。選んだコレクションで、読み込み・分割の列の文言が変わる
- 回答を作る指示（すべてのパイプラインで共通の部分）：根拠の中身だけで答える／根拠に書かれていないことは「情報がありません」と答える／規程と現場の運用（引継ぎメモ・問い合わせ記録）が食い違うときは規程で答え、違いを添える／旧版と今の版が違うときは今の版で答える（BR-01・BR-08・BR-09）
- 改善 3 の施行日・廃止日：本文の施行日の記載（「施行」「から施行する」など）から施行日を取り出し、同じ名前の規程の次の版の施行日の前日を廃止日にする【推測】。質問の時点は、質問の文の「YYYY年M月」「YYYY年M月D日」「YYYY年度」（年度は 4 月 1 日）から取り、なければ今日にする【推測】。施行日を持たない文書（お知らせ・メモなど）は絞り込みの対象にしない
- 改善 4 の RRF：順位の逆数 `1 / (60 + 順位)` を足して並べる。B-032 で改善 7（multi_rep）・改善 8（auto_merging）・改善 9（raptor）に引き継いだハイブリッド検索も、B-033 で改善 4 と同じく質問の時点で有効な版に絞る（ベクトルは `where`、キーワードは 40 件を取って `validAt` で絞り 20 件）。multi_rep は、表現のヒットを親に引き当ててから、原文の親のキーワード（mr_parent_fts）と親の単位で統合する。キーワード検索用（FTS5）のコレクションは、相手のコレクションが作成済みなら、今ある本文から作る（API を呼ばない）FTS5 は trigram のトークナイザ（日本語を分かち書きせずに部分一致で探すため）
- 改善 8 の統合のしきい値：ある親の子のうち、ヒットした子の割合が 0.5 以上なら親に置き換える（節→章まで繰り返す）
- 改善 9 の木：葉の埋め込みを k-means でクラスタに分け、クラスタごとに LLM で要約し、要約が 1 つになるまで繰り返す（クラスタの数は件数の平方根）。木は、作る日に有効な版の葉だけから作る（旧版と今の版を 1 つの要約に混ぜないため。旧版の葉は葉としてだけ入れ、過去の時点の質問で使う）。要約の施行日・廃止日は、その下のノードの期間の重なりにする（B-033）。新しい版を登録すると、文書をまたぐコレクションはすべて作り直すので、木も今の版で作り直される
- 改善 10 のグラフ：節ごとに LLM でエンティティ（文書・手続き・様式・部署・業者・備品）と関係を抜き出し、Louvain 法でコミュニティに分けて、コミュニティごとに LLM で要約する。局所の検索（B-033）は、エンティティのベクトルを質問の時点で絞り（エンティティの期間は、出てくる節の期間を合わせたもの）、関係はもとの節（`graph_relations.node_id`）が質問の時点で有効なものだけをたどる。エンティティの説明と全体のコミュニティの要約には旧版の内容が残りうるので、回答の指示で今の版を優先させる（版ごとにグラフを作るのは、作る費用が大きく増えるので採らない）
- 改善 11 の SQL：LLM に表のテーブルの名前・列・例の行を渡して SELECT 文を作らせ、SELECT 以外の文と、複数の文は実行しない（MSG-E44）。読み取り専用の接続で実行する
- 改善 12 の振り分け：LLM で質問を「表の条件検索／横断のまとめ／関係／それ以外」に判定し、routed_sql・raptor・graphrag・parent_child に渡す。判定の LLM の呼び出しも回数に数える
- 採らなかった案：段階の手法を自由に組み合わせる（企画書 7.）。前提の手法を引き継いで 1 つずつ足す定義の表にする

### 独自のパイプライン（B-041）

- 既定のパイプラインのうち、基準〜改善 6（flat_500〜parent_child）は、段階の手法を次の設定で表せる。独自のパイプラインは、この設定を複製元から写し、選び直して保存する（`custom_pipelines`。`docs/design-data-model.md`）。改善 7〜12 は索引の構造が別物か、他のパイプラインを束ねるものなので、複製元にできない（B-042）

| 既定のパイプライン | コレクション | 絞り込み（filter） | 候補の取得（retrieve） | 採点し直し（rerank） | 渡す文脈（context） |
|---|---|---|---|---|---|
| flat_500・flat_200・flat_1500 | 同じ名前 | none | vec | なし | chunk |
| flat_files | files_500 | none | vec | なし | chunk |
| flat_md | md_500 | none | vec | なし | chunk |
| md_filter | md_500 | date | vec | なし | chunk |
| hybrid | md_500 | date | hybrid | なし | chunk |
| hybrid_rerank | md_500 | date | hybrid | あり | chunk |
| parent_child | pc_child | date | hybrid | あり | parent |

- 答え方（`pipelines/composed.ts`）：`date` は質問の時点（改善 3）で有効な版だけに絞る（ベクトルは `where`、キーワードは `validAt`）。`vec` は採点し直すなら上位 20 件、しないなら 5 件。`hybrid` はベクトル 20 件とキーワード 20 件を RRF で統合して 20 件（改善 4）。採点し直すときは改善 5 の `rerank` で採点し直す。`chunk` は上位 5 件、`parent` は親の節を重複なく最大 4 件（改善 6）。この組み立てで、上の表の設定はそれぞれの既定のパイプラインと同じ根拠を返す（AC-81）
- 選べる組み合わせ（BR-13）：コレクションは、段落優先・見出しで節・親子のベクトルのコレクションで、作成済みのもの。`date` は施行日のメタデータ、`hybrid` はキーワード検索用（FTS5）、`parent` は親子の分割が要る
- 表の文言：複製元の文言を引き継ぎ、選び直した段階だけ作り直す（読み込み・分割はコレクションを変えたとき、索引はコレクション・絞り込み・候補の取得を変えたとき、候補の取得はコレクション・候補の取得・採点し直しを変えたとき、渡す文脈は渡す文脈を変えたとき）。そのため、採点し直しだけを足すと〔候補の取得〕（上位 20 件になる）と〔採点し直し〕の 2 つに色が付く（AC-78）。文言は画面イメージのスクリプトの `genComp` と同じ
- 前提のパイプラインは複製元。前提との比較（BR-11）は、複製元を複製元のコレクションで評価した最新の結果と比べる
- ID は `custom_` ＋ 2 桁の連番（既存の最大値 + 1。BR-21）。番号は「独自」

- B-035：auto_merging・multi_rep・raptor（routed_sql の文書の側も）は、B-032 のハイブリッドの候補 20 件を、改善 5 と同じ部品（`rerank`）で LLM が採点し直してから絞る（auto_merging は統合の前に上位 10 件、multi_rep は親を 4 件、raptor は 8 件）。ハイブリッドは単独では正答率を下げたので、再ランキングと積み重ねて使う（2026-11-09 の評価。`docs/backlog.md`）

## 3.5. API 設計

### 共通の約束

- パスは `/api/...`。本文は JSON（UTF-8）。キーは camelCase、日付は `YYYY-MM-DD`、日時は `YYYY-MM-DD HH:MM:SS` の文字列（日本時間）
- エラーの本文は `{ "error": "メッセージ", "details": [...] }`（`details` は入力やファイルの形式の誤りを複数返すときだけ）
- パイプラインとコレクションの組み合わせは、`pipelineId` と `collectionId` の 2 つで指定する。`collectionId` を省くと、そのパイプラインの既定のコレクション（表の「コレクション」の先頭）

| ステータス | 意味 |
|---|---|
| 200 / 201 / 202 / 204 | 成功（取得・更新 / 登録 / 処理の受付 / 削除） |
| 400 | リクエストの形の誤り（必須の欠け・型・値の範囲） |
| 404 | 指定した ID のデータがない |
| 409 | 準備ができていない状態での操作（登録した文書が 1 つもないときの質問・評価） |
| 422 | 業務ルールの違反 |
| 500 | 保存の失敗、LLM・埋め込み・Chroma の呼び出しの失敗、その他の想定外のエラー |

（ファイルを受け付けないので、413 は使わない）

### API の一覧

| # | メソッドとパス | 用途 | リクエスト | 成功時の応答 | 主なエラー |
|---|---|---|---|---|---|
| 1 | `GET /api/status` | ヘッダー（埋め込みの設定・LLM のモデル・実行中の処理） | — | 200 `StatusView` | — |
| 2 | `POST /api/connection-check` | 埋め込みと LLM の接続を確かめる（FR-99） | `{ "target": "llm", "provider": "foundry" }`（target は `llm`／`embedding`。省くと両方。provider は接続先〔`openai`／`azure`／`anthropic`／`foundry`〕で、省くと使っている接続先。B-071） | 200 `ConnectionCheckResult` | 400 |
| 3 | `GET /api/documents` | 文書の一覧と件数 | — | 200 `DocumentListView` | — |
| 4 | `POST /api/documents/ingest` | 未登録・利用中（要再登録）の文書の投入を受け付ける | — | 202 `JobAccepted` | 422（MSG-E11） |
| 5 | `DELETE /api/documents/:docId` | 文書のチャンクをすべてのコレクションから消す（`docId` は URL エンコードした「フォルダー名/ファイル名」） | — | 200 `DocumentView` | 404・422（MSG-E07・E13） |
| 5a | `GET /api/fs` | 追加のダイアログで PC のフォルダーをたどる（B-056。`BROWSE_ROOT` の下だけ）。`kind=csv` のときは CSV だけを返す（FR-36） | `?path=&kind=csv`（path を省くと `BROWSE_ROOT`） | 200 `FsListView` | 400（MSG-E56） |
| 5b | `POST /api/sources` | 読み込み元を追加する（FR-06・FR-07） | `{ "kind": "folder", "path": "/Users/…/01_規程" }`（`folder`／`file`） | 201 `DocumentSourceView` | 400（MSG-E02・E56）・403・422（MSG-E53〜E55） |
| 5c | `POST /api/sources/:sourceId/ingest` | その読み込み元の下の未登録・利用中（要再登録）の文書の投入を受け付ける（FR-02） | — | 202 `JobAccepted` | 404・422（MSG-E11） |
| 5d | `DELETE /api/sources/:sourceId` | 読み込み元を解除し、その下の文書のチャンクをすべてのコレクションから消す（FR-08） | — | 200 `{ removedDocs: number }` | 403・404・422（MSG-E07） |
| 6 | `GET /api/pipelines` | 既定のパイプラインの一覧 | — | 200 `PipelineRowView[]` | — |
| 7 | `GET /api/pipelines/:pipelineId` | 明細（既定のパイプラインと独自のパイプライン） | — | 200 `PipelineDetailView` | 404 |
| 8a | `GET /api/settings` | 設定のタブ（使っている接続先・接続先ごとのキーの状態・AOAI のエンドポイントと api-version・接続先ごとのモデルと選べるモデル・処理中か） | — | 200 `SettingsView` | — |
| 8b | `PUT /api/settings/llm-model` | LLM のモデルを切り替える（FR-95） | `{ "llmModel": "claude-sonnet-5-5", "provider"?: "anthropic" }`（provider は `anthropic`／`foundry`。省くと使っている接続先。anthropic は設定に、foundry は `AOAI_DEPLOYMENTS` にあるものを `.env` の `AOAI_DEPLOYMENT` に書く。B-072） | 200 `StatusView`（`llmModel` を含む） | 400（接続先が違う・一覧にないモデル）・403 |
| 8c | `PUT /api/settings/keys` | API キーを `.env` に書く（FR-97。キーの値は返さない） | `{ "openai"?, "anthropic"?, "aoai"? }`（1 つ以上。`aoai` は `AOAI_API_KEY`。ほかの項目は 400 と MSG-E02。Azure のエンドポイントなどは `.env` の `AOAI_*` に手で書く。BR-34・B-072） | 200 `SettingsView` | 400（MSG-E02・E52）・403（MSG-E51）・422（MSG-E50） |
| 8e | `PUT /api/settings/provider` | 使う接続先を切り替えて `.env` の `EMBEDDING_PROVIDER`・`LLM_PROVIDER` に書く（FR-103） | `{ "target": "embedding", "provider": "azure" }`（embedding は `azure`／`openai`、llm は `foundry`／`anthropic`） | 200 `SettingsView` | 400・403・422（MSG-E69。埋め込みは MSG-E50 も） |
| 8d | `PUT /api/settings/embedding-model` | コレクションを追加するときの既定の埋め込みのモデルを切り替えて `.env` に書く（FR-98。作成済みのコレクションは変えない） | `{ "embeddingModel": "text-embedding-3-large" }` | 200 `SettingsView` | 400・403・422（MSG-E50） |
| 9 | `POST /api/pipelines/:pipelineId/ask` | 質問して回答と根拠を得る | `AskInput` | 200 `AskResult` | 400（MSG-E01・E03）・404・409・422・500 |
| 10 | `GET /api/pipelines/:pipelineId/evaluation` | 評価の結果（指標・前提との比較・実行・質問ごとの結果。指標と比較は選んだ評価セット・今の文書の組の実行） | `?collectionId=&questionSetId=` | 200 `EvaluationView` | 404・422 |
| 11 | `POST /api/pipelines/:pipelineId/evaluations` | 選んだ評価セット（省くと既定のもの）で評価を受け付ける | `EvaluationInput` | 202 `JobAccepted` | 404・409・422（MSG-E59・E60） |
| 12 | `GET /api/comparison` | パイプラインの評価（すべて）と、選んだものの「パイプラインの評価を比較」（選んだ評価セット・今の文書の組の実行だけ。BR-32）。比較の表の行ごとに開ける対象の質問（`detail`・`questionIds`）と、質問ごとの結果（`questions`。選んだ組み合わせごとの正誤・回答・根拠の取得率・根拠の順位。FR-102）も返す。SC-03 は 2 つのカードの評価セットを別々に選ぶので、カードごとに呼ぶ（B-069） | `?keys=flat_500:flat_500,parent_child:pc_child&questionSetId=1`（keys は 1〜6 個。省くと既定の選択。評価セットは確定したもの。省くと既定のもの） | 200 `ComparisonView` | 400（MSG-E25）・404 |
| 12a | `GET /api/question-sets` | 評価セットの一覧・件数・評価で選べるもの（FR-35。`options` は確定したものすべてで、`evaluated` が真のものだけを SC-03 のセレクトに出す。B-061） | — | 200 `QuestionSetListView` | — |
| 12b | `POST /api/question-sets/import` | CSV を確定した評価セットとして取り込む（FR-36） | `{ "path": "/Users/…/corpus_golden_set.csv" }`（`BROWSE_ROOT` の下の .csv） | 201 `QuestionSetDetailView` | 400（MSG-E02・E56）・403・422（MSG-E61） |
| 12c | `POST /api/question-sets/generate` | 質問の作成を受け付ける（FR-38） | `GenerateInput` | 202 `JobAccepted` | 400（MSG-E48・E65）・403・404・409（MSG-E66） |
| 12d | `GET /api/question-sets/:id` | 評価セットの明細（FR-39） | — | 200 `QuestionSetDetailView` | 404 |
| 12e | `DELETE /api/question-sets/:id` | 評価に使っていない評価セットを削除する | — | 204 | 403・404・422（MSG-E58・E62） |
| 12f | `POST /api/question-sets/:id/versions` | 確定した評価セットを写して、版を 1 つ上げた下書きを作る（BR-31） | — | 201 `QuestionSetDetailView` | 403・404・422（MSG-E57） |
| 12g | `POST /api/question-sets/:id/confirm` | 下書きを確定する（要確認がないときだけ。BR-33） | — | 200 `QuestionSetDetailView` | 403・404・422（MSG-E57・E60・E64） |
| 12h | `POST /api/question-sets/:id/questions` | 下書きに質問を足す（K 未記載は全文書を検索する。LLM 1 回） | `QuestionInput` | 201 `QuestionSetDetailView` | 400（MSG-E64）・403・404・422（MSG-E57・E63） |
| 12i | `PUT /api/question-sets/:id/questions/:questionId` | 下書きの質問を直す（K 未記載の文を変えたら検索し直す） | `QuestionInput` | 200 `QuestionSetDetailView` | 400（MSG-E64）・403・404・422（MSG-E57・E63） |
| 12j | `DELETE /api/question-sets/:id/questions/:questionId` | 下書きの質問を消す | — | 200 `QuestionSetDetailView` | 403・404・422（MSG-E57） |
| 12k | `POST /api/question-sets/:id/questions/:questionId/k-confirm` | K 未記載の要確認を、担当が「書かれていない」と確かめたものにする | — | 200 `QuestionSetDetailView` | 403・404・422（MSG-E57） |
| 12l | `GET /api/question-sets/:id/questions/:questionId/context` | 正解の根拠（`evidence=0` などの番号）か、K の答えがありそうな箇所（`evidence=k`）の前後を、文書の今の中身から返す | `?evidence=0` | 200 `ContextView` | 404 |
| 12m | `GET /api/question-sets/:id/export` | 評価セットを corpus_golden_set.csv と同じ列・UTF-8（BOM 付き）の CSV で返す（FR-100。`Content-Disposition: attachment`、ファイル名「〈名前〉_v〈版〉.csv」。サーバーのファイルには書かない） | — | 200 `text/csv` | 404 |
| 12n | `POST /api/question-sets/:id/evaluations` | その評価セットで評価を受け付ける（FR-101）。`pipelineIds` に選んだパイプライン（1 つ以上・重ならない）を、それぞれ既定のコレクションで、パイプラインの一覧の順（既定・独自）に 1 件ずつ受け付ける（BR-04）。1 つでも評価できないものがあれば、どれも受け付けない | `{ "pipelineIds": ["flat_500", "parent_child"] }` | 202 `EvaluationsAccepted` | 400（MSG-E02）・403・404・409（MSG-E05）・422（MSG-E21・E22・E12・E59・E60） |
| 12o | `GET /api/question-sets/:id/evaluation-targets` | 評価を実行のダイアログの一覧（FR-101・B-067）。既定と独自のパイプラインごとに、評価できるか（できないときは理由）と、この評価セットでの評価の状態（今の文書の組で評価した最新の実行があれば「評価済み」とその日時・正答率、前の文書の組でだけ評価していれば「文書が変わった後は未評価」、なければ「未評価」）を返す | — | 200 `SetEvaluationTargetView[]` | 404 |
| 13 | `GET /api/jobs` | 処理の一覧 | `?kind=評価&pipelineId=` | 200 `JobView[]` | 400・404 |
| 13b | `GET /api/jobs/:jobId/logs` | 処理のログ（FR-73） | `?after=12`（この番号より後の行だけ。省くと最初から） | 200 `JobLogView[]` | 400・404 |
| 14 | `GET /api/collections` | コレクションの一覧・文書ストアの件数・埋め込みの設定 | — | 200 `CollectionListView` | — |
| 15 | `GET /api/collections/preview` | 追加の設定から名前と作れるかを求める | `?load=&split=&size=&meta=&fts=&model=` | 200 `CollectionPreview` | 400（MSG-E33） |
| 16 | `POST /api/collections` | コレクションを追加し、作成を受け付ける | `CollectionInput` | 202 `JobAccepted` | 400（MSG-E33）・422（MSG-E31・E32） |
| 17 | `POST /api/collections/:collectionId/rebuild` | 作成・再計算を受け付ける | — | 202 `JobAccepted` | 404 |
| 18 | `GET /api/collections/chunk-counts` | 文書 × コレクションのチャンク数 | — | 200 `ChunkCountView` | — |
| 19 | `GET /api/stores` | データ管理のツリー | — | 200 `StoreTreeView` | — |
| 20 | `GET /api/stores/:store/:name` | テーブル・コレクションの中身（先頭 100 行） | — | 200 `StoreContentView` | 404 |
| 21 | `GET /api/custom-pipelines` | 独自のパイプラインの一覧（作った順） | — | 200 `PipelineRowView[]` | — |
| 22 | `GET /api/custom-pipelines/preview` | 作るカードの出来上がり・選択肢と選べない理由・保存できない理由 | `?baseId=&name=&collectionId=&filter=&retrieve=&rerank=&context=`（`baseId` だけなら複製元の手法） | 200 `CustomPipelinePreview` | 400・404 |
| 23 | `POST /api/custom-pipelines` | 独自のパイプラインを保存する | `CustomPipelineInput` | 201 `PipelineDetailView` | 400（MSG-E02）・404・422（MSG-E24・E46） |
| 24 | `DELETE /api/custom-pipelines/:pipelineId` | 未評価の独自のパイプラインを削除する | — | 204 | 404・422（MSG-E45・E47・E49） |

- 読み込み元の API（5a〜5d）の約束（B-056）：受け取ったパスは `path.resolve` と `fs.realpathSync` で解いてから `BROWSE_ROOT` の下にあるかを確かめ、シンボリックリンクは受け付けない。文書のファイルは、`sources` にある読み込み元の場所と、文書の ID のファイル名（「/」「\\」「..」を含まない）からだけ組み立てる（`backend/src/convert/index.ts` の `docPath`）
- データ管理の API は取得だけを置く（BR-16）。評価の記録を消す API は置かない（BR-05）。独自のパイプラインの定義を変える API は置かない（BR-27）
- 質問・評価（9〜11）の `collectionId` は、パイプラインの決まったコレクションだけを受け付ける（省いてよい）。違うものは 422（MSG-E24。FR-13）
- 使用中のパイプラインを切り替える API（`PUT /api/settings/active-pipeline`）はなくした（B-041）
- 設定の API（8b〜8d）の約束（B-053）：API キーを読み出す API は置かない（`SettingsView` はキーの有無だけ）。`.env` は `backend/src/envFile.ts` で読み書きし（`npm run setup` と同じ関数）、書いたらすぐに `process.env` と `CONFIG.embeddingModel`（コレクションを追加するときの既定。埋め込みの呼び出しには使わず、コレクションの `embeddingModel` を渡す。BR-02）に反映して、AI の SDK の接続を作り直す（再起動しない）。キーと埋め込みのモデルは、処理の実行中・待ちには変えない（BR-28）。書き込み（POST・PUT・DELETE）は、`Origin` があって localhost・127.0.0.1 ではないものを 403 で断る（`docs/security.md` 7.1）

### リクエストと応答の例

質問（成功）

```json
POST /api/pipelines/parent_child/ask
{ "question": "ノートPCをなくしたら最初に何をする？", "collectionId": "pc_child" }

200
{
  "pipelineId": "parent_child", "collectionId": "pc_child",
  "answer": "気づいてから1時間以内に、情報システム課に電話します（紛失・盗難・破損時の対応要領 2.1）。…",
  "isNoInfo": false, "route": null,
  "sources": [
    { "rank": 1, "docId": "corpus/紛失・盗難・破損時の対応要領.docx", "docName": "紛失・盗難・破損時の対応要領.docx",
      "headingPath": "紛失・盗難・破損時の対応要領 > 2. すぐにすること > 2.1 届け出の期限",
      "excerpt": "| 起きたこと | 連絡先 | 期限 | …", "score": 0.84 }
  ],
  "latencySec": 7.9, "llmCalls": 2, "tokens": 11240, "headingNote": "見出しのパスは、チャンクと根拠の先頭に付けた [文書の題名 > 見出しのパス] です（txt は見出しがないため題名だけ）。"
}
```

質問（エラー：必要なコレクションが未作成）

```json
422
{ "error": "コレクション「am_leaf」がまだ作成されていません。コレクションのタブで作成してください。" }
```

投入（成功・エラー）

```json
POST /api/documents/ingest
202 { "jobId": 27 }

422 { "error": "投入する文書はありません（未登録・利用中（要再登録）の文書がありません）。" }
```

コレクションの追加（成功・エラー）

```json
POST /api/collections
{ "load": "converted", "split": "heading", "size": 1500, "meta": true, "fts": true, "model": "text-embedding-3-large" }
202 { "jobId": 28, "collectionId": "md_1500_large" }

422 { "error": "「md_500」はすでにあります。" }
400 { "error": "入力の形が正しくありません。", "details": ["大きさは 200・500・1,000・1,500 字のどれかを選んでください。"] }
```

独自のパイプラインの保存（成功・エラー）

```json
POST /api/custom-pipelines
{ "name": "絞り込み＋再ランキング", "baseId": "md_filter", "collectionId": "md_500", "filter": "date", "retrieve": "vec", "rerank": true, "context": "chunk" }
201 { "pipelineId": "custom_01", "no": "独自", "name": "絞り込み＋再ランキング", "baseId": "md_filter", "...": "PipelineDetailView の残り" }

422 { "error": "コレクション「files_500」は、このパイプラインでは使えません（施行日のメタデータがない）。" }
422 { "error": "「版で絞り込み」はすでにあります。別の名前にしてください。" }
```

# 技術スタックと実装方針

## 5.1. 技術スタック

| 区分 | 技術 | 選んだ理由 |
|---|---|---|
| ランタイム | Node.js（LTS 版） | フロントエンドとバックエンドを TypeScript で統一できる。`.env` は Node.js の `process.loadEnvFile()` で読む（ライブラリを足さない） |
| 言語 | TypeScript（`strict: true`） | 型をフロントエンドとバックエンドで共有し、`AIコーディングエージェント` の書き間違いを型の検査で見つける |
| フロントエンド | React + Vite | 画面操作が中心の業務アプリに向く。Vite の proxy で CORS の設定が要らない |
| スタイル | Tailwind CSS v4（`@tailwindcss/vite`） | クラス名だけで見た目を整えられる。他の UI ライブラリは使わない。画面イメージの `<style>` の色・余白は `@theme` の変数に写す |
| バックエンド | Express（TypeScript） | 最小の構成で REST API を作れる |
| 開発時の実行 | `tsx`（`tsx watch`） | TypeScript をビルドせずに実行し、保存のたびに再起動できる |
| データベース | SQLite3（`better-sqlite3`） | データベースのサーバーが要らず、データは 1 つのファイルに入る。API が同期で、トランザクションを短く書ける。FTS5（trigram）が使える（改善 4） |
| テスト | Playwright（`@playwright/test`） | API のテストと画面のテストを 1 つの仕組みで書ける |
| ベクトルのデータベース | Chroma（`chromadb`。`npm run chroma` で `127.0.0.1:46002` に `data/vectordb/` を置いて動かす） | 企画書 4.7 と画面イメージのストアが Chroma。ベクトル・メタデータでの絞り込み（改善 3）・コサイン距離を持つ |
| 埋め込み | OpenAI の公式 SDK（`openai`） | 画面イメージの埋め込みが OpenAI / text-embedding-3-small。Anthropic には埋め込みの API がない（質疑の記録 Q5）。Azure OpenAI も同じ SDK の `AzureOpenAI` で呼ぶ（api-version は 2024-10-21。デプロイ名＝モデル名。B-071） |
| LLM | Anthropic の公式 SDK（`@anthropic-ai/sdk`） | 回答・採点・再ランキング・要約・抜き出しに Claude を使う（質疑の記録 Q5・Q6）。モデルは claude-haiku-5-5／claude-sonnet-5-5／claude-opus-5-5 から選ぶ。thinking は adaptive（既定）、`output_config.effort` は採点・判定・再ランキングで `low`、回答で `medium`。Opus 5.5・Sonnet 5.5 では拒否のときの `fallbacks: "default"` を付ける |
| LLM（Azure） | OpenAI の公式 SDK の `AzureOpenAI`（`openai`。埋め込みと同じクライアント） | 社内のゲートウェイ（AOAI）は、Claude も Azure OpenAI の形（`/openai/deployments/〈デプロイ名〉/chat/completions`）で受けるので、`chat.completions.create({ model: デプロイ名, max_tokens, messages })` で呼ぶ。effort（`output_config`）とサーバー側のフォールバックは使わない。`finish_reason` が `content_filter` なら MSG-E41 にする（B-072） |
| Markdown 変換：Word | `mammoth` ＋ `turndown` | Word の見出しのスタイルと表を HTML にし、Markdown にする（FR-03） |
| Markdown 変換：Excel・表の読み込み | `exceljs` | シートの名前と表を読める。改善 11 の表のテーブルにも使う |
| Markdown 変換：PowerPoint | `jszip` ＋ `fast-xml-parser` | pptx は XML の ZIP で、スライドと発表者のノートを読める専用のライブラリが少ないため |
| Markdown 変換：PDF | `unpdf` | 依存が少なく、ページごとの文字と位置を取れる（ページの上の表題・番号を除く） |
| CSV | `csv-parse` | 評価セットの引用符・改行を含む列を正しく読む |
| グラフ（改善 10） | `graphology` ＋ `graphology-communities-louvain` | エンティティと関係のグラフと、Louvain 法でのコミュニティ分け |

- ライブラリのバージョンは、作成時点の最新の安定版を `package.json` と `package-lock.json` に固定する。独自の判断で上げない
- 上の表にないライブラリ（UI 部品・状態管理・ルーター・日付・バリデーション・ORM・グラフの描画・RAG のフレームワークのライブラリなど）は追加しない。追加が必要なら、理由を説明して確認を得る
- 比較のグラフ（SC-03）は、画面イメージのとおり `div` の棒で描く（グラフのライブラリを使わない）。改善 9 の k-means も自分で書く（数十行で足りる）

**採らなかった技術**

- shadcn/ui などの UI 部品ライブラリ … 依存を増やさず、Tailwind CSS だけで足りるため。部品のコードがプロジェクトに大量に入り、把握する範囲が広がる
- Next.js … 画面とバックエンドを 1 つにまとめる構成で、「フロントエンドとバックエンドを分ける」構成と合わないため
- PostgreSQL などのサーバー型のデータベース … 1 台の PC で使う間は、データベースのサーバーを別に動かす必要がないため
- Prisma などの ORM … 依存を増やさず、SQL を直接書けば足りるため
- Python（FastAPI・LlamaIndex）で作る … RAG の部品は揃っているが、フロントエンドと型を共有できず、このテンプレートの構成（TypeScript で統一）と合わないため。Notion の記事の手順にある `http://127.0.0.1:8100` の 1 つのサーバーの構成も、同じ理由で採らない
- LangChain.js・LlamaIndex.TS などの RAG のフレームワーク … 15 のパイプラインの各段階を、評価で比べられるように自分の手で分けて持ちたい。フレームワークの既定の処理（分割・プロンプト）が隠れると、何が効いたのか分からなくなる
- sqlite-vec（ベクトルも SQLite3 に入れる） … 企画書と画面イメージのストアが Chroma のため
- MarkItDown・Docling などのまとめて Markdown にする道具 … Notion の記事のとおり、どこで何が落ちやすいかを確かめるため、ファイルの種類ごとのライブラリを使う（どちらも Python でもある）
- グラフの描画ライブラリ（Recharts など） … 棒グラフ 2 つだけで、画面イメージが `div` で描いているため

## 5.2. ディレクトリ構成

```markdown
equipment_inventory_rag/
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts               # Express の起動（127.0.0.1:46001）・共通のエラー処理・処理の実行の開始
│       ├── routes.ts              # API の定義
│       ├── store.ts               # 業務ルール・状態と準備の判定・名称の解決・計算で求める値・トランザクションの指示
│       ├── jobs.ts                # 処理の受付と 1 件ずつの実行・取り消し
│       ├── ingest.ts              # 文書をコレクションに入れる・消す
│       ├── eval.ts                # 評価セットの質問での評価・指標の計算
│       ├── questionSets.ts        # 評価セット：CSV のインポート（corpus_golden_set.csv を読むのはここだけ）・照合・前後・質問の作成（B-057）
│       ├── ai.ts                  # 埋め込みと LLM（openai／fake）
│       ├── vector.ts              # Chroma の接続と操作
│       ├── db.ts                  # データベースの接続・テーブルの作成・SQL
│       ├── pipelines/
│       │   ├── index.ts           # 15 のパイプラインの定義の表と、コレクションを選べる条件
│       │   ├── prompts.ts         # 回答を作る指示（共通の部分）
│       │   ├── flat.ts            # flat_500・flat_200・flat_1500・flat_files・flat_md
│       │   ├── mdFilter.ts        # md_filter
│       │   ├── hybrid.ts          # hybrid・hybrid_rerank
│       │   ├── parentChild.ts     # parent_child
│       │   ├── autoMerging.ts     # auto_merging
│       │   ├── multiRep.ts        # multi_rep
│       │   ├── routedSql.ts       # routed_sql
│       │   ├── raptor.ts          # raptor
│       │   ├── graphrag.ts        # graphrag
│       │   └── router.ts          # router
│       ├── convert/
│       │   ├── index.ts           # 形式ごとの振り分けと data/converted/ への書き込み・読み込み元のフォルダーの一覧とパスの検査
│       │   ├── docx.ts
│       │   ├── xlsx.ts            # Markdown 変換と、改善 11 の表の取り出し
│       │   ├── pptx.ts
│       │   └── pdf.ts
│       ├── dates.ts               # 今日・日時の文字列（toISOString を使わない）
│       ├── errors.ts              # エラーの種類（ステータスコードと MSG）
│       └── messages.ts            # エラーの文言
├── data/
│   ├── corpus/                    # 文書（架空。読むだけ。既定の読み込み元「corpus」）
│   ├── business/                  # 架空の業務用データセット（8 フォルダー・60 ファイル。読み込み元の追加の確認用。読むだけ。B-056）
│   ├── eval/corpus_golden_set.csv        # 評価セット（読むだけ）
│   ├── converted/                 # Markdown 変換した文書（アプリが作る）
│   ├── vectordb/                  # Chroma（アプリが作る）
│   └── rag.db                     # SQLite3（アプリが作る）
├── docs/                          # 要件定義書・設計書（8 ドキュメント）と質疑の記録
├── e2e/
│   ├── api.spec.ts
│   ├── ui.spec.ts
│   ├── questionSets.spec.ts       # 評価セット（B-057）
│   ├── llm.spec.ts                # 実際の LLM で確かめる（LLM_E2E=1 のときだけ）
│   └── helpers.ts                 # 一時のデータの用意・文書の書き換え・大量のデータの生成
├── frontend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts             # React・Tailwind のプラグイン、/api の proxy（→ 46001）
│   ├── index.html
│   └── src/
│       ├── main.tsx
│       ├── index.css              # @import "tailwindcss"; と @theme（画面イメージの色）
│       ├── App.tsx
│       ├── api.ts                 # API の呼び出しと ApiError
│       ├── format.ts              # 割合・件数・秒・日時の表示の整形
│       ├── components/            # Header・MismatchBanner・Footer・ConfirmDialog・SourcePicker（読み込み元の追加のダイアログ）・Pill・Segment・BarChart など
│       └── screens/               # DataScreen・PipelineScreen・PipelineViewScreen・CompareScreen・JobsScreen・StoreScreen・CollectionScreen
├── prototype/                     # 企画書・画面イメージ（UI/Main.dc.html）。変えない
├── shared/
│   └── types.ts                   # 画面と API の共通の型
├── package.json                   # Playwright・chromadb（chroma run）と、まとめて動かすスクリプト
├── chroma.mjs                     # Chroma の起動の入口（`npm run chroma`・テストから呼ぶ。下記「起動とスクリプト」）
├── playwright.config.ts
├── .env.example                   # キーの名前だけ（値は書かない）
├── .gitignore                     # node_modules/ dist/ .env data/rag.db data/vectordb/ data/converted/ data/backup/ test-results/ playwright-report/ .canvas-tmp/
├── README.md
└── CLAUDE.md
```

- `shared/types.ts` は、フロントエンドとバックエンドから相対パス（`../../shared/types`）の `import type` で読む。型だけなので、ビルドの設定は増やさない
- `shared/ports.ts` は、ポートの決め方（下記「ポート」）を 1 か所に書いたもの。バックエンドの設定・`frontend/vite.config.ts`・`playwright.config.ts`・`e2e/` から読む（`package.json` の `npm run chroma` だけは JSON なので 46002 を直接書く）
- `backend/tsconfig.json` と `frontend/tsconfig.json` の `include` に `../shared` を加える
- `.env` のキー：`ANTHROPIC_API_KEY`・`OPENAI_API_KEY`・`EMBEDDING_PROVIDER`（azure／openai。既定 azure〔AOAI〕）・`LLM_PROVIDER`（foundry／anthropic。既定 foundry〔AOAI〕）・`AOAI_ENDPOINT`・`AOAI_API_KEY`・`AOAI_API_VERSION`（未指定なら 2024-10-21）・`AOAI_DEPLOYMENTS`（LLM のデプロイ。コンマ区切り）・`AOAI_DEPLOYMENT`（使う LLM のデプロイ。SC-08 で選ぶと書き換える）（Azure の 5 つは埋め込みと LLM で共通。`.env` に手で書き、バックエンドを起動し直して読む。`AOAI_API_KEY` は SC-08 からも保存でき、すぐに使う。BR-34・B-072）・`EMBEDDING_MODEL`（text-embedding-3-small）・`AI_PROVIDER`（real／fake。既定 real）。値は `.env` だけに書き、`.env.example` にはキーの名前だけを書く。`.env` は `npm run setup`（`backend/src/setup.ts`）で対話的に作る（FR-96）。LLM のモデルは画面で選ぶ（Anthropic は設定に、Azure は `.env` の `AOAI_DEPLOYMENT` に書く。FR-95）

## 5.3. 起動とスクリプト

| 場所 | スクリプト | 中身 |
|---|---|---|
| プロジェクト直下 | `npm run setup` | `node backend/node_modules/tsx/dist/cli.mjs backend/src/setup.ts`（`node_modules/.bin/tsx` と書くと、Windows の cmd.exe が `/` を区切りと読めず止まるため）。API キーを対話で尋ねて `.env` に書き、接続を確かめる（FR-96）。画面からは SC-08 で入れられる（FR-97） |
| プロジェクト直下 | `npm run chroma` | `node chroma.mjs run --host 127.0.0.1 --port 46002 --path data/vectordb`。`chroma.mjs` は、Windows の x64 では部品 `chromadb-js-bindings-win32-x64-msvc` を直接呼び、それ以外は chromadb の `chroma` コマンド（`node_modules/chromadb/dist/cli.mjs`）に任せる。chromadb 3.5.0 の `chroma` コマンドは、x64 の部品が入っていても Windows では ARM64 しか通さず「Only ARM64 is supported」で止まるため（3.4.3・3.3.3 も同じで、版を変えても直らない） |
| backend/ | `npm run dev` | `tsx watch src/index.ts`（`http://127.0.0.1:46001`）。環境変数 `PORT`（既定 46001）・`DB_PATH`（既定 `../data/rag.db`）・`CHROMA_URL`（既定 `http://127.0.0.1:46002`）・`CORPUS_DIR`（既定 `../data/corpus`）・`EVAL_PATH`（既定 `../data/eval/corpus_golden_set.csv`）・`CONVERTED_DIR`（既定 `../data/converted`）・`BROWSE_ROOT`（既定はホームフォルダー。読み込み元にできる範囲）・`AI_PROVIDER` |
| backend/ | `npm run build` | `tsc` |
| frontend/ | `npm run dev` | `vite`（`http://localhost:46000`、`strictPort: true`） |
| frontend/ | `npm run build` | `tsc --noEmit && vite build` |
| プロジェクト直下 | `npx playwright test` | `webServer` で、一時のディレクトリ（`DB_PATH`・`CONVERTED_DIR`・Chroma の `--path`）と文書・評価セットの複製（`CORPUS_DIR`・`EVAL_PATH`）、`AI_PROVIDER=fake` を使う Chroma・バックエンド・フロントエンドを、アプリ本体と別のポート（系統 1：46010〜46012）で起動し、`e2e/` のテストを実行して止める |

### ポート

ポートは `shared/ports.ts` の法則で決め、番号をコードに直接書かない。

- ポート = 46000 + 系統 × 10 + 役割。5 桁を「46・系統 2 桁・役割 1 桁」と読む
- 系統：00 = アプリ本体、01 = テストの主の構成（`playwright.config.ts`）、02〜 = テストで別に立てる構成（`e2e/helpers.ts` の `Stack`。テストごとに別の番号）
- 役割：0 = フロントエンド、1 = バックエンド、2 = Chroma

| 系統 | フロントエンド | バックエンド | Chroma |
|---|---|---|---|
| 00 アプリ本体 | 46000 | 46001 | 46002 |
| 01 テストの主の構成 | 46010 | 46011 | 46012 |
| 02〜13 テストで別に立てる構成 | 460x0 | 460x1 | 460x2 |

- 選んだ理由：このアプリは他の業務アプリから使われるので、業務アプリがよく使う既定の番号（3000 番台・5173・8000 番台）を避ける。OS が一時的に割り当てる番号（macOS・Windows は 49152 以上）と、Windows の WinRM が使う 47001 も避けて 46000 番台にした。テストを本体と別の系統にするのは、動作確認のためにアプリを動かしたままでも `npx playwright test` を実行できるようにするため
- 46000 番台を他のアプリが使っていて起動できないときは、`PORT`・`CHROMA_URL`・`VITE_PORT`・`API_TARGET` で変えられるが、まず `shared/ports.ts` の `PORT_BASE` を変えて法則ごとずらす（`package.json` の `npm run chroma` の番号も合わせて直す）

- ポートが使われているときは、別のポートで起動せず、使っているプロセスを止めてから起動する
- 「アプリを起動」「アプリを停止」のひと言で操作できるよう、手順は `CLAUDE.md` の「実行・動作確認」に書く
- `AI_PROVIDER=fake` は、テストのための仮の AI。埋め込みは文字の 3-gram のハッシュから決まったベクトル（1536 次元）を作り、LLM は決まった規則の応答（回答は根拠の先頭の文、採点は「正答」、判定は質問の語から決める）を返す。呼び出しの失敗を起こす指定（環境変数 `FAKE_FAIL_AFTER`）と、1 回の呼び出しに待ち時間を入れる指定（`FAKE_DELAY_MS`。実行中の画面の動きを見るテスト用。AC-86）も持つ

## 5.4. 最初の 1 回り（1→10）と、その後の進め方（10→100）

- 1→10 … 最初の依頼で、PRD の機能要件をすべて備えた初版を作り、動かす。15 のパイプライン（基準の Flat RAG 3 つと改善 1〜12）も初版で作る（`docs/質疑の記録.md` Q1・Q4）。作る順は次の区切りとし、区切りごとに動かして確かめてからコミットする
  1. 型とデータベース（テーブルの作成と読み書き）、Chroma の接続、仮の AI
  2. 文書の読み込み・Markdown 変換・投入・削除と、基準の Flat RAG 3 つ、処理の実行、SC-00・SC-04・SC-06 と共通のレイアウト
  3. 質問・評価・比較と SC-01〜SC-03、SC-05
  4. 改善 1〜6 を 1 つずつ（パイプラインの定義・蓄積・検索・テスト）
  5. 改善 7〜12 を 1 つずつ
  6. 受け入れ条件のテストをすべて通す
- 区切り 4・5 では、Notion の記事の BML ループにならい、パイプラインを 1 つ足すたびに、`.env` の接続情報があれば実際の LLM でそのパイプラインを評価し、前提のパイプラインとの正答率・根拠の取得率・応答時間・LLM の呼び出し回数の差を報告する（使うかどうかは利用者が決める。BR-20）。評価には費用がかかるので、実行の前に利用者に確かめる（BR-26）
- 10→100 … `docs/backlog.md` の「機能の拡張」の項目を 1 つずつ進める。1 つの項目で、要件（PRD に FR・BR・AC を書き足す案を示して利用者の確認を得る）→ 設計（該当するドキュメントを先に直す）→ 実装とテスト → 利用者の受け入れ → バックログから削除してコミット、を 1 周する。次の項目は新しい会話で始める
- 要件・設計を変えるとき … 初版（1→10）を作っている間は、範囲外のアイデアを `docs/backlog.md` に足すだけにする。初版の後（10→100）は、ドキュメントをいきなり直さず、まず `docs/backlog.md` に項目を起票してから、その項目として直す

## 5.5. テストの方針

- テストは Playwright で書き、`e2e/` に置く。`playwright.config.ts` は、`baseURL` を `http://localhost:46010`（系統 1 のフロントエンド）、ブラウザを chromium だけにし、`webServer` で Chroma・バックエンド・フロントエンドを起動する
- テストは一時のデータベース（`DB_PATH`）と一時の Chroma で行い、テストの初めに `data/corpus/` と `data/eval/corpus_golden_set.csv` の複製を入れる。読み込み元の追加を確かめるテスト（B-056）は、一時のディレクトリに `data/business/` の一部を写して使い、フォルダーをたどれる範囲（`BROWSE_ROOT`）をその一時のディレクトリにする。`data/rag.db`・`data/vectordb/` とサンプルを変えない
- テストは仮の AI（`AI_PROVIDER=fake`）で行い、外部の AI を呼ばない。実際の LLM の答えの中身で決まる受け入れ条件だけを `e2e/llm.spec.ts` に置き、`LLM_E2E=1` と `.env` の接続情報があるときだけ実行する（費用がかかるため、ふだんの `npx playwright test` では飛ばす）
- 形式の誤った入力データ・書き換えた文書・大量のデータ（チャンク約 2,000 件・評価の実行 50 回）は、テストの中でサンプルから作る（`e2e/helpers.ts`）
- テストは Mac と Windows（x64）のどちらでも動かす（B-070）。そのために、パスは `fileURLToPath`・`path.join` で作り、`node -e` のスクリプトに埋めるパスは `JSON.stringify` で埋める。子のプロセスは `node_modules/.bin/` を使わず `node` でパッケージの入口（`tsx/dist/cli.mjs`・`vite/bin/vite.js`・`chroma.mjs`）を直接動かし、止めるときは Mac・Linux はプロセスグループ、Windows は `taskkill /T /F` で子孫ごと止める（`e2e/helpers.ts`）。`playwright.config.ts` のコマンドは sh と cmd.exe のどちらでも通るよう、環境変数を `env` で渡し、パスを二重引用符で囲む。読み込み元の外へのリンクは junction で作る（Windows で管理者の権限が要らない）

| テストのファイル | 確かめる受け入れ条件 |
|---|---|
| `e2e/api.spec.ts` | AC-02・AC-122・AC-123・AC-124・AC-125・AC-126・AC-113・AC-03・AC-04・AC-05・AC-06・AC-07・AC-08・AC-10・AC-12・AC-14・AC-15・AC-16・AC-17・AC-18・AC-19・AC-20・AC-21・AC-23・AC-24・AC-25・AC-27・AC-38・AC-39・AC-40・AC-41・AC-42・AC-43・AC-44・AC-45・AC-46・AC-47・AC-48・AC-49・AC-50・AC-53・AC-56・AC-63・AC-64・AC-65・AC-66・AC-72・AC-73・AC-74・AC-75・AC-77・AC-84・AC-85・AC-87・AC-89・AC-90・AC-92・AC-93・AC-94・AC-95・AC-96・AC-97・AC-99・AC-111・AC-112・AC-128 |
| `e2e/questionSets.spec.ts` | AC-100・AC-101・AC-102・AC-103・AC-104・AC-105・AC-106・AC-108・AC-109・AC-110・AC-116・AC-119・AC-127（評価セット。別の組のデータ〔Stack〕で、API と画面を確かめる。B-057・B-060・B-061・B-067） |
| `e2e/ui.spec.ts` | AC-22・AC-122・AC-125・AC-126・AC-107・AC-91・AC-98・AC-26・AC-28・AC-29・AC-30・AC-32・AC-33・AC-117・AC-118・AC-34・AC-35・AC-36・AC-37・AC-120・AC-121・AC-51・AC-52・AC-54・AC-55・AC-57・AC-58・AC-114・AC-115・AC-59・AC-60・AC-61・AC-62・AC-68・AC-71・AC-76・AC-11・AC-13・AC-78・AC-79・AC-80・AC-81・AC-82・AC-83・AC-86・AC-88・AC-129（独自のパイプラインは、1 つもない状態から上から順に作るので、画面のテストにまとめる） |
| `e2e/llm.spec.ts`（`LLM_E2E=1` のときだけ） | AC-01・AC-09・AC-69 |
| `tsc --noEmit` / `npm run build` | AC-67 |

- AC-12 は、テストの中で `backend/src/` のファイルを読み、`corpus_golden_set.csv` を含むのが `questionSets.ts` だけで、評価セットの表を参照するのが `db.ts`・`eval.ts`・`questionSets.ts`・`store.ts` だけ（`pipelines/` は参照しない）であることを確かめる
- AC-65 は、テストの中でバックエンドと Chroma の待ち受けのアドレスを、PC の `127.0.0.1` 以外のアドレスに接続して断られることで確かめる
- AC-66 は、テストの中でバックエンドの標準出力を集め、質問の文・根拠の抜粋・`.env` のキーの値が含まれないことを確かめる

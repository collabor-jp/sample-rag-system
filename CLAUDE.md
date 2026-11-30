# 1. プロジェクト概要

本プロジェクトは、総務課の備品管理担当が、社員からの備品の問い合わせに社内文書の根拠を添えて答えるための Web アプリ（備品管理 RAG）である。あわせて、このシステムを作り、改善する人が、パイプラインを評価セットで評価して比べられるようにする。
ここには要点だけを書き、詳細は docs/PRD.md を正本とする。

## 目的

備品管理担当が質問すると、社内文書の該当箇所を根拠に添えた答えがすぐに返り、その答えの確かさを、同じ評価セット（既定は corpus_golden_set の 48 問。業務データの一部から作った評価セットも使える）で測りながらパイプラインを育てられるようにする。

詳細：docs/PRD.md「背景と課題」「目的」

## 想定ユーザー

- 備品管理担当（総務課。担当の PC 1 台、Google Chrome、1 人で使う）
- このシステムを作り、改善する人（開発者。パイプライン・コレクションを足して評価し、データ管理で誤答の原因を調べる）

詳細：docs/PRD.md「想定ユーザーと利用場面」。用語は docs/PRD.md「用語」のとおりに使い、言い換えない

## 重要なビジネスルール

業務ルールの全量は docs/PRD.md「業務ルール（ガードレール）」、機能要件・非機能要件と受け入れ条件は同じファイルの「機能要件」「非機能要件」「受け入れ条件（完成の条件）」を正本とする。業務ルールは、すべての機能に先行するガードレールとして、特に次を守る。

- 業務ルールの判定はすべてバックエンドで行い、画面側には書かない
- 回答は根拠の中身だけで作り、根拠に書かれていないことは「情報がありません」と答える。必ず根拠を添える（BR-01・BR-03）
- 規程を正とし、今の版で答える。旧版は削除せずに残す。規程と現場の運用が食い違うときは規程で答え、違いも示す（BR-08・BR-09）
- `data/corpus/` の文書と評価セット（`data/eval/corpus_golden_set.csv`）は書き換えない。評価セットの答えを仕組みに埋め込まない。評価の記録は消さない（BR-05・BR-06・BR-12）
- 埋め込みのモデルが違うコレクション（モデル不一致）は使わない。処理（投入・作成・再計算・評価）は 1 件ずつ順に実行する（BR-02・BR-04）

# 2. システム構成

技術と選んだ理由の正本は docs/implementation.md「技術スタック」。

- フロントエンド：React + TypeScript（Vite）、Tailwind CSS v4（`@tailwindcss/vite`）。他の UI ライブラリは使わない
- バックエンド：Node.js + TypeScript（Express）、REST API（`/api/...`）、開発時の実行は `tsx watch`
- ベクトルのデータベース：Chroma（`chromadb`。`127.0.0.1:46002`、データは `data/vectordb/`）
- 埋め込み：OpenAI（`openai`。text-embedding-3-small。Azure OpenAI も同じ SDK）。LLM：Anthropic の Claude（`@anthropic-ai/sdk`。Haiku 5.5・Sonnet 5.5・Opus 5.5 を画面で切り替える。Azure 上の Claude は `openai` の `AzureOpenAI` で社内のゲートウェイ〔AOAI〕に接続し、接続先は `.env` の `AOAI_*` に手で書く。API キーは設定のタブからも入れられる）。接続先は設定のタブで切り替える（B-071・B-072）。テストは仮の AI（`AI_PROVIDER=fake`）
- Markdown 変換：`mammoth`＋`turndown`（Word）・`exceljs`（Excel）・`jszip`＋`fast-xml-parser`（PowerPoint）・`unpdf`（PDF）。評価セットは `csv-parse`、GraphRAG は `graphology`＋`graphology-communities-louvain`
- データベース：SQLite3（`better-sqlite3`）。データは `data/rag.db` の 1 ファイル（画面イメージのデータ管理の表示に合わせた名前）
- テスト：Playwright（`@playwright/test`）
- 実行環境：担当の PC 1 台、Google Chrome 最新版（幅 1280px 以上）。フロントエンド 46000・バックエンド 46001（`127.0.0.1` で待ち受け）・Chroma 46002（`127.0.0.1` で待ち受け）。テストは別のポート（46010〜）で動かすので、アプリを起動したままでも実行できる（決め方は shared/ports.ts と docs/implementation.md「ポート」）

## 技術選定上の制約

- docs/implementation.md「技術スタック」の表にないライブラリを追加しない。必要な場合は、追加前に理由を説明して確認を得る
- ライブラリのバージョンは package.json と package-lock.json に固定し、独自の判断で上げない

# 3. ディレクトリ構成と要件定義書・設計書

## ディレクトリ構成

トップレベルの区分のみを示す。
それ以上の内訳はここに書き足さず、docs/implementation.md「ディレクトリ構成」を読みに行く。

```
equipment_inventory_rag/
├── backend/     # Express + TypeScript
├── data/        # 文書（corpus/）・評価セット（eval/）・Markdown 変換（converted/）・データベース（rag.db）・Chroma（vectordb/）
├── docs/        # 要件定義・設計・バックログ・質疑の記録 → 内訳は「要件定義書・設計書」
├── e2e/         # Playwright のテスト
├── frontend/    # React + TypeScript
├── prototype/   # 企画書・素案メモ・画面イメージ（UI/Main.dc.html）。変えない（UI/ だけは見た目を変えるときに直す。4 章「画面イメージとキャンバスの同期」）
└── shared/      # フロントエンドとバックエンドの共通の型
```

## 要件定義書・設計書

情報の種類ごとの置き場所を定める。
情報を参照する時も、新しい情報を書く時も、この配置に従う。
同じ情報が複数の場所にある場合は、この表の配置場所を正本とし、他方はそこへのリンクに置き換える（内容が食い違う場合は利用者に確認する）。

| 情報の種類 | 配置場所 |
|---|---|
| 要件定義（目的・スコープ・用語・業務ルール・受け入れ条件） | docs/PRD.md |
| 画面と機能の仕様（画面の項目・動き・メッセージ） | docs/design-features.md |
| 画面レイアウト（見た目の正） | prototype/UI/Main.dc.html（`docs/画面イメージ/` と読み替える。docs/質疑の記録.md Q2） |
| デザイントークン（色・文字・余白の値） | prototype/UI/Main.dc.html の `<style>`（13〜104 行）と各要素の `style` |
| アーキテクチャ設計（全体構成・処理の流れ・パイプラインの定義・API） | docs/design-architecture.md |
| データモデル設計（テーブル・列・型・取り込みと書き出しの規則） | docs/design-data-model.md |
| 技術スタックと実装方針 | docs/implementation.md |
| コーディング規約 | docs/coding-conventions.md |
| セキュリティ設計（接続・入力・個人情報の扱い） | docs/security.md |
| データの型 | shared/types.ts |
| 未対応の作業（バックログ） | docs/backlog.md |
| 利用者に確かめたことの記録 | docs/質疑の記録.md |
| 業務の企画（入力情報） | prototype/備品管理アプリ_企画書.md |
| 開発手順・実行コマンド | 本ファイル「9. 実行・動作確認」 |
| 利用者向けの導入方法・使い方 | README.md |

# 4. 作業ルール

## 開発の原則

- SSOT (Single Source of Truth)、KISS の原則、YAGNI の原則、DRY を遵守する
- docs/ の要件・設計を優先する。設計にないものを作らない
- 変更は目的達成に必要な最小範囲とする
- 既存機能への影響を確認してから変更する

## 判断の原則

- 仕様や情報が不明確な場合はその旨を明確に表明して、ユーザーに確認を促す
- docs/ のドキュメントどうし、またはドキュメントと依頼が食い違う場合は、実装する前に確認する
- 見た目は prototype/UI/Main.dc.html、動作と機能は企画書と docs/ を正とする。画面イメージのスクリプトと企画書が違うときは企画書に合わせる（違うところは docs/design-features.md の各画面に書いてある）
- 複数の実装方法がある場合、既存設計と整合する最も単純な方法を選択する
- データ損失を伴う操作（`data/rag.db`・`data/vectordb/` の削除・上書き、評価の記録の削除、`data/corpus/`・`data/eval/` の変更）は、実行前に確認する
- 実際の LLM・埋め込みを呼ぶ操作（評価・コレクションの作成と再計算・`e2e/llm.spec.ts`）は費用がかかるので、実行前に確認する

## 要件・設計を変えるとき

- 初版（1→10）を作っている間は、PRD の範囲外のアイデアや後回しにする改善を見つけても作らず、docs/backlog.md の「機能の拡張」に項目として足すだけにする
- 初版の後（10→100）は、docs/PRD.md や設計のドキュメントをいきなり直さない。変えたいことは、まず docs/backlog.md に項目として起票し、その項目に着手したときにドキュメントを直す
- 画面の見た目を変えるときは、先に prototype/UI/Main.dc.html と docs/design-features.md を直してから実装する。色・文字・余白の値は prototype/UI/Main.dc.html の `<style>` だけを直す

## 画面イメージとキャンバスの同期

- 画面イメージは、claude.ai のキャンバス（Design の Artifact。URL はスキル canvas-sync に書く）と、`prototype/UI/`（`Main.dc.html`・`canvas.json`）の 2 か所にある。自動では同期しない
- 正は `prototype/UI/`（Git で差分と履歴を残せるため）。キャンバスは見た目を試す場所とし、試した結果は `prototype/UI/` に取り込んで初めて正になる
- `prototype/` のうち直してよいのは `UI/` だけで、見た目を変えるときに限る。企画書・素案メモは変えない
- 写す手順はスキル `/canvas-sync pull`（キャンバス → プロジェクト）・`/canvas-sync push`（プロジェクト → キャンバス）。手順の正本は `.claude/skills/canvas-sync/SKILL.md`
- `frontend/` だけを直して見た目を変えない（React から `.dc.html` への変換はないため）。キャンバスと `prototype/UI/` の両方を同時に直さない（手でマージすることになるため）

## 禁止事項

- 依頼されていない大規模なリファクタリングを行わない
- docs/ の仕様を独自の判断で変更しない（変える場合は、先にドキュメントを直す案を示して確認を得る）
- 不要な機能・抽象化・依存関係を追加しない
- 無関係なファイルを変更・コミットしない
- API キー・パスワード・プロキシの設定値を、コードやドキュメントに書かない
- 履歴の書き換え（rebase、force push）と、リモートへの push をしない

# 5. 開発の進め方

## 1→10：初版を作る

- docs/implementation.md「最初の 1 回り（1→10）と、その後の進め方（10→100）」に従い、docs/PRD.md の機能要件をすべて備えた初版を作る。15 のパイプライン（初版の Flat RAG 3 つと B-01〜B-12）も初版で作る
- 区切りごとにテストを通してコミットし、区切りを 1 つ終えるたびに確かめた結果を報告する。パイプラインを 1 つ足したときは、評価の結果（前提との差）も報告する（実際の LLM で評価する前に確認する）
- 最後に、受け入れ条件 AC のそれぞれを満たしているか・どのテストで確かめたかを表にして報告し、利用者の確認を待つ

## 10→100：バックログから 1 項目ずつ足す

1. docs/backlog.md の「機能の拡張」から、利用者が指定した項目（指定がなければ先頭の項目）を 1 つ選ぶ。1 回の依頼で 1 項目だけにする
2. 項目の要件を docs/PRD.md に FR・BR・AC として書き足す案を示し、利用者の承認を得る
3. 画面・API・データの形が変わる場合は、docs/ の該当する設計のドキュメントを先に直す
4. 実装し、受け入れ条件のテストを e2e/ に足して、`npx playwright test` をすべて通す
5. 確かめた結果を報告し、利用者が受け入れたら、項目を docs/backlog.md から削除して `feat: 〈項目〉` でコミットする
6. 次の項目は、新しい会話（`/clear` の後）で始める

## バックログ

- docs/backlog.md は「機能の拡張」と「要件の確認」に分け、1 項目 1 行で `- **B-XXX** 内容 — 状態` と書く
- 番号は既存の最大番号の次にする。完了した項目は削除する（履歴は Git に残る）
- パイプラインの番号（B-01〜B-12）と、バックログの項目の番号（B-001〜）は別のもの

# 6. 作業手順

## 基本手順

1. `git status` で状態を確認し、要求内容を理解する
2. docs/ の関係するドキュメントと、関連するコードを読む（コードを書くときは docs/coding-conventions.md も読む）
3. 変更する場所を特定し、実装方針を決める
4. 必要最小限の変更を行う
5. 「8. テスト」の該当するテストを実行する
6. 問題があれば原因を調査して修正し、もう一度テストする
7. 区切りごとにコミットする（下記「コミット」）

## コミット

- main ブランチでの作業を許可する
- 初版（1→10）は docs/implementation.md の区切りごとに、拡張（10→100）はバックログの項目を 1 つ終えるごとにコミットする
- コミットメッセージは Conventional Commits 形式に従う：`<type>: <何をしたかを日本語で>`。type は feat / fix / docs / refactor / test / chore のいずれか

## 完了条件

以下をすべて満たした場合にタスクを完了とする。

- 要求された機能が実装されている
- これまで動いていた機能が、そのまま動く
- `npx tsc --noEmit` が frontend・backend ともに成功する
- 関係するテストが追加され、成功している
- 不要な変更がない
- 仕様を変えた場合、docs/ の該当するドキュメントが更新されている
- これから常に守る決定が増えた場合、本ファイルの該当する章か docs/ の該当するドキュメントに、選んだ理由とともに書き足している

## うまくいかないとき

- 同じ不具合の修正を 2 回試してもうまくいかないときは、直前のコミットの状態に戻してから、原因と別の直し方を報告する

## 完了時の報告

- 変更内容を記載する
- テストの結果を記載する
- 未解決事項があれば明示する
- 検討して採らなかった案があれば、その理由とともに記載する

# 7. コーディング規約

- コードを書く前に docs/coding-conventions.md を読み、それに従う
- 型の検査（`npx tsc --noEmit`）とビルドで確かめられることは、それで確かめる

# 8. テスト

- テストは Playwright で書き、e2e/ に置く。受け入れ条件（AC）とテストの対応は docs/implementation.md「テストの方針」
- テストは一時のデータベース（環境変数 `DB_PATH`）と一時の Chroma で行い、`data/corpus/` と `data/eval/corpus_golden_set.csv` の複製を入れてから始める。`data/rag.db`・`data/vectordb/` とサンプルを変えない
- テストは仮の AI（`AI_PROVIDER=fake`）で行い、外部の AI を呼ばない。実際の LLM で確かめる `e2e/llm.spec.ts` は `LLM_E2E=1` のときだけ動かす（費用がかかるので、実行前に確認する）
- 業務ルール（BR）を変更した場合は、そのルールのテストを追加・更新する
- テストが失敗したときは、テストを書き換えて通さない。原因を報告してから直す

## 実行コマンド

- すべてのテスト：プロジェクト直下で `npx playwright test`
- 実際の LLM のテスト：プロジェクト直下で `LLM_E2E=1 npx playwright test e2e/llm.spec.ts`
- 型の検査：backend/ と frontend/ で `npx tsc --noEmit`
- ビルド：backend/ と frontend/ で `npm run build`

# 9. 実行・動作確認

## 環境準備

- 依存関係のインストール：プロジェクト直下と frontend/ で `npm install`、backend/ で `npm install --ignore-scripts`
- 社内ネットワークでは npm のプロキシ設定が必要（設定済みの前提。値をファイルに書かない）
- backend/ で `--ignore-scripts` を付ける理由：`better-sqlite3` は全 OS 向けのビルド済みファイル（`prebuilds/`）を同梱していてビルドは要らないが、npm は `binding.gyp` があるだけで `node-gyp rebuild` を走らせ、C++ のビルド環境がない PC（Windows で Visual Studio がないなど）で失敗する。インストールで `backend/package-lock.json` に `"hasInstallScript": true` が足されたら、余計な差分なので元に戻す
- Chroma は `chroma.mjs` で起動する。chromadb 3.5.0 の `chroma` コマンドが Windows の x64 で止まるため（docs/implementation.md「起動とスクリプト」）
- `curl` でローカル（127.0.0.1）に繋ぐときは `--noproxy ''` を付ける（社内プロキシを通すと、プロキシのエラー画面に認証情報が出るため）
- 接続情報：プロジェクト直下で `npm run setup` を実行し、Anthropic と OpenAI の API キーを対話で入れる（`.env` ができる。会話の中で頼まれたら、利用者に `! npm run setup` と入力してもらう。キーを会話に貼ってもらわない・表示しない）

## 起動と停止

- Chroma：プロジェクト直下で `npm run chroma`（http://127.0.0.1:46002、データは `data/vectordb/`）
- バックエンド：backend/ で `npm run dev`（http://127.0.0.1:46001）。Chroma を先に起動する
- フロントエンド：frontend/ で `npm run dev`（http://localhost:46000）
- 停止：それぞれ起動したターミナルで Ctrl + C
- ポートが使用中の場合は別のポートで起動せず、使用中のプロセスを停止してから起動する
- 「アプリを起動」と言われたら：46000・46001・46002 番ポートを使用中のプロセスがあれば停止し、`npm run chroma`・backend/ と frontend/ の `npm run dev` をこの順にバックグラウンドで起動する。3 つが応答することを確認してから、http://localhost:46000 を案内する
- 「アプリを停止」と言われたら：46000・46001・46002 番ポートで動いているプロセス（npm の子プロセスを含む）を停止し、ポートが解放されたことを確認する

## データ

- データの正：`data/rag.db`（SQLite3）と `data/vectordb/`（Chroma）。2 つは対になっている。バックエンドは環境変数 `DB_PATH`・`CHROMA_URL` があればそれを使う
- 文書は `data/corpus/`、評価セットは `data/eval/corpus_golden_set.csv`（どちらも架空のサンプルで、読むだけ）。初めて起動すると、テーブルと既定のコレクションの記録（未作成）ができる。SC-06 で使うコレクションを［作成］し、SC-00 で読み込み元（初めは `data/corpus/` の「corpus」が入っている。`data/business/` の架空の業務用データセットも［フォルダーを追加］で足せる）の［登録］を押すと、文書が入る（どちらも実際の埋め込みを呼ぶので、費用がかかる）
- 初期の状態に戻す：アプリを止めて `data/rag.db`・`data/vectordb/`・`data/converted/` を消し、起動し直す（評価の記録も消えるので、実行前に確認する）
- 控え・引き継ぎ：控えの機能は持たない。必要なときは、アプリを止めてから `data/rag.db` と `data/vectordb/` を一緒に写す（docs/design-data-model.md「書き出し・控え・引き継ぎ」）

## ログ

- バックエンドのログ：`npm run dev` を実行したターミナルの出力（質問・回答・根拠の抜粋・API キーは出さない）
- Chroma のログ：`npm run chroma` を実行したターミナルの出力
- 画面のエラー：ブラウザの開発者ツールの Console
- エラー発生時は、ログの最初のエラー行を特定してから修正する

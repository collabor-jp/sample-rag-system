---
name: run-equipment-inventory-rag
description: 備品管理 RAG（Chroma・バックエンド・フロントエンド）を起動・停止し、画面を操作してスクリーンショットを撮る・API を叩いて動作を確かめる。「アプリを動かして確かめる」「画面を見る」「スクリーンショット」「run」「start」「screenshot」「動作確認」と言われたときに使う。
---

備品管理 RAG を、アプリ本体（46000〜46002）とは別の系統 20（画面 46200・API 46201・Chroma 46202）で、一時データ・仮の AI（`AI_PROVIDER=fake`。費用なし）で立てて、`.claude/skills/run-equipment-inventory-rag/driver.mjs`（Playwright の chromium）で操作する。`data/rag.db`・`data/vectordb/`・`.env` は変えないので、利用者が動かしているアプリと並べて使える。

パスはプロジェクト直下からの相対パス。以下では `D=.claude/skills/run-equipment-inventory-rag/driver.mjs` とする。

## 準備（最初の 1 回）

```bash
npm install
(cd backend && npm install --ignore-scripts)
(cd frontend && npm install)
```

Playwright の chromium は `npx playwright test` が使うものをそのまま使う（`~/Library/Caches/ms-playwright`）。

## 動かす（エージェントの手順）

```bash
D=.claude/skills/run-equipment-inventory-rag/driver.mjs
node $D up --seed          # 3 つを起動し、文書を登録して flat_500 を作る（仮の AI で約 3 秒）
node $D shot conn          # 設定のタブを開いてスクリーンショット
node $D run .claude/skills/run-equipment-inventory-rag/flows/ask.mjs   # 質問のタブで質問して回答と根拠を出す
node $D status             # URL・ポートの状態・/api/status
node $D down               # 3 つを止める（ポートが空く）
```

- スクリーンショットは `$TMPDIR/eir-run/screenshots/`（`os.tmpdir()/eir-run`）に出る。撮ったら Read で中身を見る
- `shot <tab>` のタブ：`data`・`method`（パイプライン）・`coll`（コレクション）・`compare`（パイプラインの評価）・`ask`（質問）・`jobs`（処理）・`db`（データ管理）・`conn`（設定）
- `run <script.mjs>`：`export default async ({ page, shot, api, webUrl, apiUrl }) => { ... }` を書いて渡すと、画面を開いた状態で実行する。`api('POST', '/api/...', body)` で API も呼べる。セレクターは `data-testid`（`page.getByTestId(...)`）。`flows/ask.mjs` が見本
- ブラウザーのコンソールのエラーは、終わりに「ブラウザーのエラー：」として出る
- ログ：`$TMPDIR/eir-run/{chroma,backend,frontend}.log`

API だけを確かめるなら curl（`--noproxy ''` を付ける）：

```bash
curl -s --noproxy '' http://127.0.0.1:46201/api/status
curl -s --noproxy '' -X POST -H 'content-type: application/json' -d '{"question":"社用車を借りられる期間は？"}' http://127.0.0.1:46201/api/pipelines/flat_500/ask
```

## 動かす（人の手順）

アプリ本体（46000〜46002、`data/` を使う）は CLAUDE.md「9. 実行・動作確認」のとおり。実際の LLM・埋め込みを呼ぶので費用がかかる。エージェントは、利用者に頼まれない限りドライバーの系統 20 を使う。

## テスト

```bash
npx playwright test                       # 全体（約 4 分。系統 1〜15 を使う）
npx playwright test -g "AC-122|AC-59"     # 一部
```

## 落とし穴

- **Chroma は SIGTERM で止まらない。** `chroma.mjs`（chromadb の cli）は SIGINT（Ctrl + C）でだけ正常に終わる。SIGTERM を送ると CPU を使ったまま残る（状態 R）。`down` は SIGINT を送り、5 秒で止まらなければ SIGKILL する
- **Vite は localhost で待ち受ける。** `127.0.0.1:46200` に繋いでも応答しないことがある（IPv6 の `::1`）。画面は `http://localhost:46200` で開く
- **ポートの確かめで fetch が止まることがある。** 終わりかけのプロセスに繋ぐと返ってこないので、タイムアウト（1 秒）を付けている
- **仮の AI の回答は、根拠の最初の文をそのまま返す。** 回答の中身で正しさは確かめられない。画面の流れと根拠の出方を見る。中身を見るなら `e2e/llm.spec.ts`（費用がかかる。実行前に利用者に確かめる）
- **`fullPage` でも画面の高さ（900px）までしか写らない。** 画面は 100vh の中で、内側の要素がスクロールする作り。下を撮るときは、その要素を `scrollIntoView` してから撮る
- **`shot` の直前にタブにマウスが載っていると、ツールチップが写る。** ドライバーはマウスを (0, 0) に動かしてから撮る
- **社内プロキシ。** curl でローカルに繋ぐときは `--noproxy ''` を付ける（付けないと、プロキシのエラー画面に認証情報が出る）

## うまくいかないとき

- `ポート 4620x が使用中です` → `node $D down`。それでも残るなら `lsof -nP -iTCP:46202 -sTCP:LISTEN` で PID を見て `kill -9`
- `down` の後も `chroma.mjs run --port 46202` のプロセスが残る → SIGTERM を送った後の状態。`kill -9 <pid>`
- `http://127.0.0.1:4620x/... が起動しません` → `$TMPDIR/eir-run/` のログの最初のエラー行を見る

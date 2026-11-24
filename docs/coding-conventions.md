# コーディング規約

コードの書き方をそろえるための規約。型の検査（`strict`）やビルドで確かめられないことを中心に書く。

## 6.1. 命名規則

- React コンポーネント：PascalCase
- 関数・変数：camelCase
- 定数：UPPER_SNAKE_CASE
- 型：PascalCase。API でやり取りするキーは camelCase
- 業務の用語は `docs/PRD.md`「用語」に合わせて英語にし、別の名前で呼ばない（処理＝`job`、コレクション＝`collection`、チャンク＝`chunk`／`node`〔文書ストアの行〕、根拠＝`source`、評価の実行＝`evalRun`、使用中のパイプライン＝`activePipeline`、モデル不一致＝`mismatch`）。`index`（インデックス）はコレクションの意味で使わない
- パイプラインの ID とコレクションの名前は、`docs/design-architecture.md`「パイプラインの定義」の文字列をそのまま使う（`flat_500`・`md_filter` など）

## 6.2. TypeScript

- `strict: true` とし、`any` は使わない
- データの型は `shared/types.ts` に定義し、`import type` で共有する。同じ型を別の場所に定義しない
- 画面に出す固定の文（利用状態の名前「登録済み」・処理の種類「投入」など）は、`shared/types.ts` の文字列リテラルの型にし、値として日本語のまま使う（画面で英語から言い換えない）

## 6.3. 責務の分け方

構成要素と責務の正本は `docs/design-architecture.md` の「構成要素と責務」。コードを書くときは、特に次を守る。

- 業務ルール・状態と準備の判定・名称の解決・計算で求める値は `backend/src/store.ts` に集約する
- SQL とトランザクションは `backend/src/db.ts` に集約する。SQL の値は必ずプレースホルダ（`?`）で渡し、文字列をつないで SQL を作らない。テーブル名を変えて使う FTS5・表のテーブル（`xl_NN`）は、`collections`・`xl_tables` にある名前だけを、決まった形（英小文字・数字・`_`）を確かめてから使う
- B-09 で LLM が作った SELECT 文は、`routedSql.ts` で 1 つの SELECT 文であることを確かめ、読み取り専用の接続で実行する（`docs/security.md`「受け付ける入力」）
- ファイルの取り込み・Markdown 変換・形式の検査は `backend/src/convert/*.ts` に、評価の質問セットの読み込みは `backend/src/eval.ts` に集約する
- `routes.ts` は URL と業務ロジックの対応、入力の形の検査、ステータスコードへの変換だけを行う
- LLM・埋め込みは `backend/src/ai.ts` を通して呼ぶ（呼び出し回数・トークン数を数えるため、仮の AI に差し替えるため）。Chroma は `backend/src/vector.ts` を通す
- 評価の質問セットの答え（正解の根拠・回答の要点）を、パイプラインのコードやプロンプトに書かない（BR-12）。質問の例（SC-02）は画面の定数として持つ
- 画面は `frontend/src/api.ts` を通して API を呼ぶ。画面側で ID から名称を引かず、指標や差・いちばん良い値を計算しない
- エラーの文言は `backend/src/messages.ts` にまとめる

## 6.4. 日付

- アプリの中では、日付を `YYYY-MM-DD`、日時を `YYYY-MM-DD HH:MM:SS` の文字列で扱う（`backend/src/dates.ts` の関数で作る）
- `toISOString()` で日付の文字列を作らない（1 日ずれる）
- データベースには `YYYY-MM-DD`・`YYYY-MM-DD HH:MM:SS` の文字列で入れる。Chroma のメタデータの施行日・廃止日は、範囲で絞れるように `YYYYMMDD` の整数でも持つ（廃止日がないものは `99991231`）

## 6.5. エラー処理

- エラーを握りつぶさない。API は `{ error: メッセージ }` と適切なステータスコードを返す
- ファイルの読み書きは `fs/promises` と try/catch で行う
- 処理（`jobs.ts`）の中のエラーは、処理を「失敗」にして `message` に MSG の文を入れ、その処理で変えたデータを戻す。外部の AI のエラーは、種類とステータス（例：`RateLimitError: 429 Too Many Requests`）だけを MSG-E41・E42 に入れ、リクエストの中身（文書の本文・API キー）を入れない
- ログ（`console`）には、処理の番号・種類・件数・かかった時間・エラーの種類だけを出す。質問・回答・根拠の抜粋・チャンクの本文・API キーを出さない（`docs/security.md`「個人情報」）

## 6.6. コメント

- コードから明らかな内容をコメントしない
- 実装理由を説明するコメントを優先する（例：パイプラインの手法のしきい値の理由、Chroma の取り消しの順番）

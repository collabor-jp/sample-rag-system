---
name: canvas-sync
description: 画面イメージを、claude.ai のキャンバス（Design の Artifact）と prototype/UI/Main.dc.html のあいだで写す。pull はキャンバスで試した見た目をプロジェクトに取り込み、push は prototype/UI/Main.dc.html の変更をキャンバスに反映する。
argument-hint: pull | push
disable-model-invocation: true
---

# canvas-sync

画面イメージとキャンバスの同期のルール（正の置き場所・禁止事項）は CLAUDE.md 4 章「画面イメージとキャンバスの同期」にある。ここには手順だけを書く。

- キャンバス：https://claude.ai/artifact/AKQ6dUVjbCmneemzDv4VKE
- 写すのは `project/Main.dc.html` ⇔ `prototype/UI/Main.dc.html` の 1 ファイルだけ。`canvas.json` はどちらの向きにも写さない（キャンバス上の枠の位置などを持つだけで、ローカルの内容と違うため。上書きするとキャンバスの配置が崩れる）
- キャンバスに `Main.dc.html` 以外の artboard が増えていたら、扱いを利用者に確かめる

引数が `pull` でも `push` でもなければ、どちらかを利用者に確かめる。

## 始める前に

1. `git status` で `prototype/UI/Main.dc.html` に未コミットの変更がないか確かめる。あれば、どう扱うか利用者に確かめる
2. Artifact の read（`url` にキャンバス、`paths: ["project/canvas.json", "project/Main.dc.html"]`）でキャンバスの今の版を取る。保存先は結果に出る（スクラッチパッドの `artifact-files/<id>/project/Main.dc.html`）。`canvas.json` は写さないが、一緒に読む（`Main.dc.html` だけを読むと、キャンバスの配置だけが変わった版のときに「最新の版を見ていない」として push を断られるため）
3. 取ったファイルと `git show HEAD:prototype/UI/Main.dc.html` を比べる
   - 同じ：キャンバスは、前に写したときから変わっていない
   - 違う：キャンバスで誰かが直している

## pull：キャンバス → プロジェクト

1. 「始める前に」の 3 で違いがなければ、取り込むものはないと報告して終わる
2. 差分（`diff -u prototype/UI/Main.dc.html <取ったファイル>`）を、変わったところ（色・文字・余白・レイアウト・項目）にまとめて利用者に示し、取り込んでよいか確かめる
3. 承認されたら、取ったファイルで `prototype/UI/Main.dc.html` を上書きする
4. 画面イメージの行番号の参照を直す。`grep -n "Main.dc.html\|〜.*行" CLAUDE.md docs/*.md` で参照を探し、新しいファイルの行番号に合わせる（CLAUDE.md の `<style>` の行、docs/design-features.md の各画面の行、画面イメージのスクリプトの行）
5. docs/design-features.md の、見た目の使い方・項目・動きの記述を、変わったところに合わせて直す
6. ここから先は通常の実装の手順（CLAUDE.md 5 章・6 章）に従う：`frontend/` に実装 → `npx tsc --noEmit` → `npx playwright test`。見た目の変更はバックログの項目として扱う（10→100 の手順）

## push：プロジェクト → キャンバス

見た目の変更は、`prototype/UI/Main.dc.html` を直す → push → `frontend/` に実装、の順で行う。`frontend/` だけを直したものは push しない（React から `.dc.html` への変換はないので、先に `prototype/UI/Main.dc.html` を手で直す）。

1. 「始める前に」の 3 で違いがあれば push しない。キャンバス側の変更を上書きしてしまうので、先に pull するか、利用者に確かめる
2. 下の「`.dc.html` の決まり」を、変えたところについて確かめる
3. スクラッチパッドに 1 つのフォルダ（例：`<scratchpad>/canvas-push`）を作り、`prototype/UI/Main.dc.html` を `<そのフォルダ>/project/Main.dc.html` に写す
4. Artifact の publish で送る：`url` にキャンバス、`root` にそのフォルダ、`file_path` に写したファイルの絶対パス。`files` と `canvas.json` は送らない
5. 読んだ後にキャンバスが直されていて publish を断られたら、断りの結果が示す新しい版を読み、ローカルの変更をその上にマージして送り直す。マージした内容は `prototype/UI/Main.dc.html` にも戻す。3 回断られたら止めて報告する
6. 送れたら、キャンバスを開いて見た目を確かめるよう利用者に伝える（崩れていないかの確認は利用者が画面で行う）

## `.dc.html` の決まり（破ると、エラーにならずに崩れる）

- `<head>` の `<script src="./support.js"></script>` の行を変えない
- 空要素以外のタグはすべて閉じ、属性はすべて引用符で囲む
- 画面はすべて `<x-dc>` の中のマークアップで書く。`innerHTML`・`appendChild` などスクリプトで組み立てない
- `{{name}}` には、`renderVals()` が返す値の名前だけを書く（式は書かない）
- `<script type="text/x-dc" data-dc-script>` のブロックを残す。中身は `class Component extends DCLogic` の素の JavaScript（`import` を使わない）
- `data-props` は、シングルクォートで囲んだ正しい JSON にする
- 外部から読み込めるのは、`<helmet>` の中の Google Fonts の `css2` の `<link>` と、キャンバスにアップロードした `/_blob/<id>` だけ。新しい画像やフォントは、ファイル名ではなくアップロードした URL で参照する
- `<iframe>`・`<object>`・`<embed>`・全体の keydown ハンドラーは使わない

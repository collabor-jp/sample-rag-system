import fs from 'node:fs';
import path from 'node:path';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import type { AskResult, CollectionListView, ComparisonView, CustomPipelinePreview, EvaluationView, JobLogView, JobView, PipelineDetailView, PipelineRowView, StatusView, StoreContentView } from '../shared/types';
import { portOf, TEST_SYSTEM } from '../shared/ports';
import { AOAI_ENV_NO_KEY } from './env';
import { buildAll, documents, job, sleep, Stack, waitIdle } from './helpers';

// 画面のテストは 1 つの一時のデータを、上から順に使う
test.describe.configure({ mode: 'default' });

let api: APIRequestContext;
const footer = (page: Page) => page.getByTestId('footer-message');
const tab = (page: Page, k: string) => page.getByTestId(`tab-${k}`).click();
/** データのタブで、読み込み元の行を開く（2 段めの文書の行を出す。B-056） */
const openSource = async (page: Page, label = 'corpus') => {
  const t = page.locator(`[data-testid="source-row"][data-source="${label}"]`).getByTestId('source-toggle');
  if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click();
};

async function evaluateApi(pipelineId: string, collectionId?: string) {
  const r = await api.post(`/api/pipelines/${pipelineId}/evaluations`, { data: collectionId ? { collectionId } : {} });
  expect(r.status(), await r.text()).toBe(202);
  await waitIdle(api);
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${portOf(TEST_SYSTEM, 'backend')}` });
  // ui.spec だけを動かしたときにも、文書とコレクションがそろっているようにする
  const d = await documents(api);
  if (d.summary.registered + d.summary.stale < 30) {
    await api.post('/api/documents/ingest');
    await waitIdle(api);
  }
  await buildAll(api);
  // 比べるパイプラインを 7 つ以上にする（AC-37）
  const cmp = (await (await api.get('/api/comparison')).json()) as ComparisonView;
  const have = new Set(cmp.all.map((r) => `${r.pipelineId}:${r.collectionId}`));
  for (const [p, c] of [['flat_500', 'flat_500'], ['flat_200', 'flat_200'], ['flat_1500', 'flat_1500'], ['flat_files', 'files_500'], ['flat_md', 'md_500'], ['md_filter', 'md_500'], ['parent_child', 'pc_child']]) {
    if (!have.has(`${p}:${c}`)) await evaluateApi(p);
  }
});
test.afterAll(async () => { await api.dispose(); });

test('ページを読み込み直しても、開いていたタブのまま', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'coll');
  await page.reload();
  await expect(page.getByTestId('tab-coll')).toHaveClass(/tab-on/);
  await expect(page.getByTestId('tab-data')).not.toHaveClass(/tab-on/);
});

test('AC-22 読み込み元「corpus」の 30 文書が一覧に出て、件数のピルの合計が「文書」と一致する', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('tab-data')).toHaveClass(/tab-on/);
  await openSource(page);
  await expect(page.getByTestId('doc-row')).toHaveCount(30);
  const n = async (l: string) => Number(await page.getByTestId(`summary-${l}`).innerText());
  expect(await n('文書')).toBe(30);
  expect((await n('利用中')) + (await n('利用中（要再登録）')) + (await n('未登録'))).toBe(30);
  const first = page.getByTestId('doc-row').first();
  await expect(first).toContainText('txt');
  await expect(first).toContainText('不要');
  // 見出しの行のボタンは、表の明細のボタンと同じ大きさ
  const h = async (id: string) => (await page.getByTestId(id).first().boundingBox())?.height;
  expect(await h('add-folder')).toBe(await h('source-ingest'));
  expect(await h('add-file')).toBe(await h('source-ingest'));
});

test('AC-91 データの一覧の列が「読み込み元・文書・形式・Markdown変換・利用状態・投入日時」の順に並び、利用状態が利用中・利用中（要再登録）・未登録のどれかになる／AC-98 読み込み元の名前で文書の行が開き、閉じる', async ({ page }) => {
  await page.goto('/');
  // AC-98 初めは閉じていて、名前を押すと開き、もう一度押すと閉じる
  const toggle = page.locator('[data-testid="source-row"][data-source="corpus"]').getByTestId('source-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('doc-row')).toHaveCount(0);
  await toggle.click();
  await expect(page.getByTestId('doc-row')).toHaveCount(30);
  await toggle.click();
  await expect(page.getByTestId('doc-row')).toHaveCount(0);
  await toggle.click();
  await expect(page.getByTestId('doc-row')).toHaveCount(30);
  const heads = await page.locator('table.tbl thead th').allInnerTexts();
  expect(heads.slice(0, 5)).toEqual(['読み込み元・文書', '形式', 'Markdown変換', '利用状態', '投入日時']);
  const pills = await page.getByTestId('doc-status').allInnerTexts();
  expect(pills).toHaveLength(30);
  for (const p of pills) expect(['利用中', '利用中（要再登録）', '未登録']).toContain(p);
  // 利用状態のピルは 4 列目
  await expect(page.getByTestId('doc-row').first().locator('td').nth(3).getByTestId('doc-status')).toHaveCount(1);
});

test('データ・コレクション・パイプラインの評価・処理の表は、下にスクロールしても見出しが本文の上端に残り、表は枠の幅に収まる', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await openSource(page);
  // 本文の枠（縦に送る領域）をいちばん下まで送ると、見出しは枠の上端に残る
  const th = page.locator('.sticky-head > .tbl > thead th').first();
  const top = await th.evaluate((el) => {
    let p = el.parentElement;
    while (p && getComputedStyle(p).overflowY !== 'auto') p = p.parentElement;
    p!.scrollTop = p!.scrollHeight;
    return p!.getBoundingClientRect().top;
  });
  expect(Math.abs((await th.boundingBox())!.y - top)).toBeLessThan(3);
  // 対象のタブの表はすべて見出しが固定され、横にはみ出さない（はみ出しは見えなくなるため）
  for (const k of ['data', 'coll', 'compare', 'jobs']) {
    await tab(page, k);
    const boxes = page.locator('.tblbox.sticky-head');
    await expect(boxes.first()).toBeVisible();
    for (const b of await boxes.all()) {
      expect(await b.locator(':scope > .tbl > thead th').first().evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
      expect(await b.evaluate((el) => el.querySelector(':scope > .tbl')!.getBoundingClientRect().width <= el.clientWidth + 1)).toBe(true);
    }
  }
});

test('AC-26 ［削除する］でチャンクが消えて「未登録」になり、［キャンセル］では何も変わらず、未登録の［削除］は押せない／AC-61 投入の受付と完了のメッセージがフッターに 1 件だけ出る', async ({ page }) => {
  const name = 'お知らせ_購入の承認権限の変更.txt';
  await page.goto('/');
  await openSource(page);
  const row = page.locator(`[data-testid="doc-row"][data-doc="${name}"]`);
  await expect(row.getByTestId('doc-status')).toHaveText('利用中');
  await row.getByTestId('doc-delete').click();
  await expect(page.getByRole('dialog')).toContainText(`「${name}」のチャンクを、すべてのコレクションから削除します。元のファイルは消えません。`);
  await page.getByTestId('cancel-delete').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row.getByTestId('doc-status')).toHaveText('利用中');
  await row.getByTestId('doc-delete').click();
  await page.getByTestId('confirm-delete').click();
  await expect(footer(page)).toHaveText(`「${name}」を、すべてのコレクションから削除しました。`);
  await expect(footer(page)).toHaveAttribute('data-kind', 'ok');
  await expect(page.locator('footer')).toHaveCSS('background-color', 'rgb(231, 235, 216)');
  await expect(row).toContainText('未登録');
  await expect(row.getByTestId('doc-delete')).toBeDisabled();
  const cc = await (await api.get('/api/collections/chunk-counts')).json() as { rows: { name: string; counts: (number | null)[] }[] };
  expect(cc.rows.find((r) => r.name === name)?.counts.every((c) => !c)).toBe(true);
  // AC-61：投入を受け付けると MSG-01、完了すると MSG-11
  await page.locator('[data-testid="source-row"][data-source="corpus"]').getByTestId('source-ingest').click();
  await expect(footer(page)).toHaveText('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
  await expect(footer(page)).toHaveText('投入が完了しました（1 件 × すべてのコレクション）。', { timeout: 120_000 });
  await expect(row.getByTestId('doc-status')).toHaveText('利用中');
  await expect(footer(page)).toHaveCount(1);
});

test('AC-92 追加のダイアログでフォルダーを開いて追加すると、その下の文書が未登録で出る／AC-107 次は前の場所の 1 つ上から開く／AC-97 ［解除する］で一覧から外れる', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('add-folder').click();
  const dlg = page.getByTestId('source-picker');
  await expect(dlg).toContainText('フォルダーを追加');
  await expect(page.getByTestId('picker-up')).toBeDisabled();
  await dlg.locator('[data-testid="picker-dir"][data-name="docs"]').click();
  await dlg.locator('[data-testid="picker-dir"][data-name="05_お知らせ"]').click();
  await expect(page.getByTestId('picker-selection')).toHaveText('追加するフォルダー：05_お知らせ（直下のファイル 8 件）');
  await expect(dlg.getByTestId('picker-file').first()).toBeDisabled();
  await page.getByTestId('picker-ok').click();
  await expect(dlg).toHaveCount(0);
  await expect(footer(page)).toHaveText('「05_お知らせ」を読み込み元に追加しました（文書 8 件・未登録）。［登録］で投入します。');
  const src = page.locator('[data-testid="source-row"][data-source="05_お知らせ"]');
  await expect(src.getByTestId('source-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(src).toContainText('未登録 8');
  await expect(src.getByTestId('source-ingest')).toBeEnabled();
  // AC-107：次に開くと、前に追加したフォルダーの親のフォルダーから表示される
  // 同じフォルダーをもう一度追加しようとすると、ダイアログの中にエラーが出る
  await page.getByTestId('add-folder').click();
  await expect(page.getByTestId('picker-path')).toHaveText(/[\\/]docs$/);
  await expect(page.getByTestId('picker-up')).toBeEnabled();
  await dlg.locator('[data-testid="picker-dir"][data-name="05_お知らせ"]').click();
  await page.getByTestId('picker-ok').click();
  await expect(page.getByTestId('picker-error')).toHaveText('「05_お知らせ」は、すでに読み込み元に入っています。');
  await page.getByTestId('picker-cancel').click();
  // AC-107：［ファイルを追加］も同じ場所から開き、ページを読み込み直すとホームフォルダーから開く
  await page.getByTestId('add-file').click();
  await expect(page.getByTestId('picker-path')).toHaveText(/[\\/]docs$/);
  await page.getByTestId('picker-cancel').click();
  await page.reload();
  await page.getByTestId('add-folder').click();
  await expect(page.getByTestId('picker-up')).toBeDisabled();
  await page.getByTestId('picker-cancel').click();
  // 解除
  await src.getByTestId('source-remove').click();
  await expect(page.getByRole('dialog')).toContainText('「05_お知らせ」の読み込み元を解除し、その下の文書 8 件のチャンクを、すべてのコレクションから削除します。元のファイルは消えません。');
  await page.getByTestId('confirm-delete').click();
  await expect(footer(page)).toHaveText('「05_お知らせ」の読み込み元を解除し、文書 8 件のチャンクを、すべてのコレクションから削除しました。');
  await expect(src).toHaveCount(0);
  expect(Number(await page.getByTestId('summary-文書').innerText())).toBe(30);
});

test('AC-52 コレクションを追加すると名前が「md_1500（＋md_1500_fts）」と出て、作成の完了後に、md_filter を複製して作るときに選べる', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'coll');
  await page.getByTestId('coll-add-load').selectOption('converted');
  await page.getByTestId('coll-add-split').selectOption('heading');
  await page.getByTestId('coll-add-size').selectOption('1500');
  await expect(page.getByTestId('coll-add-meta')).toBeChecked();
  await expect(page.getByTestId('coll-add-fts')).toBeChecked();
  await expect(page.getByTestId('coll-add-name')).toHaveText('md_1500（＋md_1500_fts）');
  await page.getByTestId('coll-create').click();
  await expect(footer(page)).toHaveText('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
  await expect(footer(page)).toHaveText('コレクション「md_1500」の作成が完了しました。', { timeout: 120_000 });
  await tab(page, 'method');
  await page.getByTestId('open-build').click();
  await page.getByTestId('bd-base').selectOption('md_filter');
  await expect(page.getByTestId('bd-coll').locator('option[value="md_1500"]')).toBeEnabled();
  await page.getByTestId('build-cancel').click();
  // 同じ設定はもう作れない（画面の表示）
  await tab(page, 'coll');
  await page.getByTestId('coll-add-size').selectOption('1500');
  await expect(page.getByTestId('coll-add-error')).toHaveText('「md_1500」はすでにあります。');
  await expect(page.getByTestId('coll-create')).toBeDisabled();
  // 入力エラーは、見出しの行の［作成する］の左に出る
  const err = await page.getByTestId('coll-add-error').boundingBox();
  const btn = await page.getByTestId('coll-create').boundingBox();
  const title = await page.getByRole('heading', { name: 'コレクションを追加' }).boundingBox();
  expect(err!.x + err!.width).toBeLessThanOrEqual(btn!.x);
  expect(Math.abs((err!.y + err!.height / 2) - (btn!.y + btn!.height / 2))).toBeLessThan(4);
  expect(Math.abs((title!.y + title!.height / 2) - (btn!.y + btn!.height / 2))).toBeLessThan(4);
});

test('AC-28 15 行が出て、前提と違うセルに色が付き、ステータスと正答率が出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  const rows = page.locator('[data-testid^="pipeline-row-"]');
  await expect(rows).toHaveCount(15);
  const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')?.replace('pipeline-row-', '')));
  expect(ids).toEqual(['flat_500', 'flat_200', 'flat_1500', 'flat_files', 'flat_md', 'md_filter', 'hybrid', 'hybrid_rerank', 'parent_child', 'multi_rep', 'auto_merging', 'raptor', 'graphrag', 'routed_sql', 'router']);
  await expect(page.locator('thead')).toContainText('蓄積フェーズ');
  await expect(page.locator('thead')).toContainText('推論フェーズ');
  for (const h of ['番号', 'パイプライン名', 'コレクション', '読み込み', '分割', '索引', '振り分け', '絞り込み', '候補の取得', '採点し直し', '渡す文脈', 'ステータス', '正答率']) await expect(page.locator('thead')).toContainText(h);
  // 前提のパイプラインは列にせず、明細のピルに出す
  await expect(page.locator('thead')).not.toContainText('前提のパイプライン');
  // flat_200 は分割だけが前提（flat_500）と違う
  await expect(page.getByTestId('pipeline-row-flat_200').locator('.comp-chg')).toHaveCount(1);
  await expect(page.getByTestId('pipeline-row-flat_200').locator('.comp-chg')).toHaveText(/^段落優先・200 字/);
  await expect(page.getByTestId('pipeline-row-flat_500').locator('.comp-chg')).toHaveCount(0);
  // 番号と前提は教材の「改善 1〜12」の順（auto_merging は改善 6 の別の改善、graphrag は改善 5 と比べる）
  for (const [id, no] of [['flat_500', '基準'], ['multi_rep', '改善 7'], ['auto_merging', '改善 8'], ['graphrag', '改善 10'], ['routed_sql', '改善 11'], ['router', '改善 12']]) await expect(page.getByTestId(`pipeline-row-${id}`).locator('td').first()).toHaveText(no);
  for (const [id, base] of [['auto_merging', 'parent_child'], ['graphrag', 'hybrid_rerank']]) {
    await page.getByTestId(`pipeline-toggle-${id}`).click();
    await expect(page.getByTestId('pipeline-detail').getByTestId('base-pill')).toHaveText(`前提 ${base}`);
    await page.getByTestId(`pipeline-toggle-${id}`).click();
  }
  for (const id of ids) {
    await expect(page.getByTestId(`pipeline-row-${id}`).getByTestId('pipeline-ready')).toHaveText(/^(利用可|コレクション未作成)$/);
    await expect(page.getByTestId(`pipeline-row-${id}`).getByTestId('pipeline-accuracy')).toHaveText(/^(\d+\.\d%|未評価)$/);
  }
  await expect(page.getByTestId('pipeline-row-flat_500').getByTestId('pipeline-accuracy')).toHaveText(/^\d+\.\d%$/);
});

test('AC-76 推論フェーズが 5 列になり、auto_merging・multi_rep・raptor にキーワード検索のステップが出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  const heads = await page.locator('thead tr').nth(1).locator('th').allInnerTexts();
  expect(heads.map((h) => h.trim())).toEqual(['読み込み', '分割', '索引', 'コレクション', '振り分け', '絞り込み', '候補の取得', '採点し直し', '渡す文脈']);
  for (const id of ['auto_merging', 'multi_rep', 'raptor']) {
    const cells = await page.getByTestId(`pipeline-row-${id}`).locator('td').allInnerTexts();
    // 番号・名前の後の 8 列（読み込み〜索引と、コレクションの後の振り分け〜渡す文脈）
    const steps = [...cells.slice(2, 5), ...cells.slice(6, 11)];
    expect(steps[2], id).toContain('キーワード（FTS5）');
    expect(steps[5], id).toContain('キーワード 20 を RRF で統合');
  }
  // parent_child は改善 3〜6 の手法をすべて持つ
  const pcCells = await page.getByTestId('pipeline-row-parent_child').locator('td').allInnerTexts();
  const pc = [...pcCells.slice(2, 5), ...pcCells.slice(6, 11)];
  expect(pc.slice(4)).toEqual(['今の版に絞る', '子：ベクトル 20＋キーワード 20 を RRF で統合', 'LLM で採点し直し', '親の節を最大 4 件']);
});

test('パイプラインの表を下・右にスクロールしても、見出しと番号・パイプライン名の列が固定されて見える', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await tab(page, 'method');
  const box = page.getByTestId('pipeline-table-box');
  await expect(page.getByTestId('pipeline-row-router')).toBeVisible();
  // 表の中だけで縦横にスクロールできる（中身が枠より大きい）
  const size = await box.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth }));
  expect(size.sh).toBeGreaterThan(size.ch);
  expect(size.sw).toBeGreaterThan(size.cw);
  await box.evaluate((el) => { el.scrollTop = el.scrollHeight; el.scrollLeft = el.scrollWidth; });
  const b = (await box.boundingBox())!;
  const head = (await page.locator('thead th', { hasText: 'パイプライン名' }).boundingBox())!;
  const no = (await page.locator('thead th', { hasText: '番号' }).boundingBox())!;
  // 見出しは枠の上端、番号・パイプライン名は枠の左端に残る
  expect(Math.abs(head.y - b.y)).toBeLessThan(3);
  expect(Math.abs(no.x - b.x)).toBeLessThan(3);
  expect(head.x).toBeLessThan(b.x + 80);
  // 既定のパイプラインの段のいちばん下の行の名前の列も左に残る
  const last = page.getByTestId('pipeline-toggle-router');
  const lb = (await last.boundingBox())!;
  expect(lb.x).toBeLessThan(b.x + 120);
  expect(lb.y).toBeGreaterThan(head.y);
  expect(lb.y + lb.height).toBeLessThanOrEqual(b.y + b.height + 1);
});

test('AC-29 パイプライン名で明細が開閉し、準備ができていないと理由が出る／AC-82 既定のパイプラインの明細は［評価の結果］だけ', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  await page.getByTestId('pipeline-toggle-md_filter').click();
  const detail = page.getByTestId('pipeline-detail');
  await expect(detail).toHaveCount(1);
  await expect(detail).toContainText('文書の施行日・廃止日');
  await expect(detail.getByTestId('base-pill')).toHaveText('前提 flat_md');
  await expect(detail.locator('button')).toHaveText(['評価の結果']);
  for (const t of ['use-pipeline', 'open-jobs', 'open-coll', 'delete-pipeline', 'needed-collections']) await expect(detail.getByTestId(t)).toHaveCount(0);
  await expect(detail).not.toContainText('前提までの積み上げ');
  await expect(detail).not.toContainText('必要なコレクション');
  await page.getByTestId('pipeline-toggle-md_filter').click();
  await expect(page.getByTestId('pipeline-detail')).toHaveCount(0);
  // 前提のない flat_500 にはピルが出ない
  await page.getByTestId('pipeline-toggle-flat_500').click();
  await expect(page.getByTestId('pipeline-detail').getByTestId('base-pill')).toHaveCount(0);
});

test('AC-30 既定のパイプラインの行にコレクションのセレクトが出ない', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  await expect(page.getByTestId('pipeline-table-box').locator('select')).toHaveCount(0);
  await expect(page.getByTestId('pipeline-row-md_filter').getByTestId('pipeline-collection')).toHaveText('md_500');
});

// ===== 独自のパイプライン（B-041。SC-07）。上から順に、同じデータで作っていく =====
const errorOf = async (r: Awaited<ReturnType<APIRequestContext['get']>>) => ((await r.json()) as { error: string }).error;
const customs = async () => (await (await api.get('/api/custom-pipelines')).json()) as PipelineRowView[];
const SETTINGS = {
  md_filter: { collectionId: 'md_500', filter: 'date', retrieve: 'vec', rerank: false, context: 'chunk' },
  parent_child: { collectionId: 'pc_child', filter: 'date', retrieve: 'hybrid', rerank: true, context: 'parent' },
} as const;
async function createApi(name: string, baseId: string, set: Record<string, unknown>): Promise<PipelineDetailView> {
  const r = await api.post('/api/custom-pipelines', { data: { name, baseId, ...set } });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as PipelineDetailView;
}

test('AC-83 パイプラインのタブの 1 つの表に、既定のパイプラインの段・独自のパイプラインの段の順に出て、独自のパイプラインが 1 つもないときは「まだ独自のパイプラインはありません」と出る', async ({ page }) => {
  expect(await customs()).toEqual([]);
  await page.goto('/');
  await tab(page, 'method');
  await expect(page.getByTestId('tab-method')).toHaveText('パイプライン');
  const box = page.getByTestId('pipeline-table-box');
  await expect(box.locator('[data-testid^="pipeline-group-"]')).toHaveText([/^既定のパイプライン/, /^独自のパイプライン/]);
  await expect(box.locator('[data-testid^="pipeline-row-"]')).toHaveCount(15);
  await expect(box.getByTestId('custom-empty')).toContainText('まだ独自のパイプラインはありません');
  await expect(page.getByTestId('open-build')).toBeVisible();
});

test('AC-78 md_filter を複製して〔採点し直し〕を足すと行が足され、前提が md_filter、〔候補の取得〕〔採点し直し〕だけに色が付き MSG-24 が出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  await page.getByTestId('open-build').click();
  await page.getByTestId('bd-base').selectOption('md_filter');
  await expect(page.getByTestId('bd-filter')).toHaveValue('date');
  await expect(page.getByTestId('bd-coll')).toHaveValue('md_500');
  await expect(page.getByTestId('build-preview').locator('[data-changed="1"]')).toHaveCount(0);
  // 名前が空・既存の名前と重なるときは保存できない
  await expect(page.getByTestId('build-save')).toBeDisabled();
  await page.getByTestId('bd-name').fill('版で絞り込み');
  await expect(page.getByTestId('build-error')).toHaveText('「版で絞り込み」はすでにあります。別の名前にしてください。');
  await expect(page.getByTestId('build-save')).toBeDisabled();
  // 条件に合わない選択肢は理由付きで選べない（BR-13）
  await expect(page.getByTestId('bd-coll').locator('option[value="files_500"]')).toBeDisabled();
  await expect(page.getByTestId('bd-coll').locator('option[value="files_500"]')).toHaveText('files_500（施行日のメタデータがない）');
  await expect(page.getByTestId('bd-context').locator('option[value="parent"]')).toHaveText('親の節を最大 4 件（親子の分割ではない）');
  await page.getByTestId('bd-name').fill('絞り込み＋再ランキング');
  await page.getByTestId('bd-rerank').selectOption('yes');
  await expect(page.getByTestId('build-preview').locator('[data-changed="1"]')).toHaveText(['ベクトル 上位 20 件', 'LLM で採点し直し']);
  await page.getByTestId('build-save').click();
  await expect(footer(page)).toHaveText('独自のパイプライン「絞り込み＋再ランキング」を保存しました。');
  // 同じ表の、既定のパイプラインの 15 行の後（独自のパイプラインの段）に足される
  const rows = page.getByTestId('pipeline-table-box').locator('[data-testid^="pipeline-row-"]');
  await expect(rows).toHaveCount(16);
  await expect(rows.last()).toContainText('独自');
  await expect(rows.last().locator('.comp-chg')).toHaveText(['ベクトル 上位 20 件', 'LLM で採点し直し']);
  await expect(page.getByTestId('custom-empty')).toHaveCount(0);
  const detail = page.getByTestId('pipeline-detail');
  await expect(detail.getByTestId('base-pill')).toHaveText('前提 md_filter');
  await expect(detail).toContainText('「版で絞り込み」を複製し、採点し直しを選び直した独自のパイプライン。');
  await expect(detail.getByTestId('needed-collections')).toContainText('md_500');
  await expect(detail.getByTestId('delete-pipeline')).toBeVisible();
});

test('AC-13 独自のパイプラインで「ベクトル＋キーワード」を選ぶと、FTS5 のないコレクションは理由付きで選べず、API でも 422 と MSG-E24／AC-30 既定のパイプラインに既定以外のコレクションを指定すると 422', async () => {
  const pv = (await (await api.get('/api/custom-pipelines/preview?baseId=hybrid&filter=none&retrieve=hybrid')).json()) as CustomPipelinePreview;
  const opt = pv.options.collectionId.find((o) => o.value === 'files_500');
  expect(opt?.disabled).toBe(true);
  expect(opt?.label).toBe('files_500（キーワード検索用（FTS5）がない）');
  let r = await api.post('/api/custom-pipelines', { data: { name: 'FTS なし', baseId: 'hybrid', collectionId: 'files_500', filter: 'none', retrieve: 'hybrid', rerank: false, context: 'chunk' } });
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('コレクション「files_500」は、このパイプラインでは使えません（キーワード検索用（FTS5）がない）。');
  // 複製元にできるのは基準〜改善 6 と独自のパイプラインだけ
  r = await api.post('/api/custom-pipelines', { data: { name: 'RAPTOR から', baseId: 'raptor', ...SETTINGS.md_filter } });
  expect(r.status()).toBe(400);
  // AC-30：既定のパイプラインのコレクションは決まっている
  r = await api.post('/api/pipelines/md_filter/ask', { data: { question: '貸出期間は？', collectionId: 'flat_500' } });
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('コレクション「flat_500」は、このパイプラインでは使えません（このパイプラインでは選べない）。');
});

test('AC-79 独自のパイプラインを評価すると、前提（md_filter）との差が出て、比較のタブに並ぶ', async ({ page }) => {
  const c = (await customs()).find((x) => x.name === '絞り込み＋再ランキング') as PipelineRowView;
  await evaluateApi(c.pipelineId);
  const v = (await (await api.get(`/api/pipelines/${c.pipelineId}/evaluation`)).json()) as EvaluationView;
  expect(v.baseKey).toEqual({ pipelineId: 'md_filter', collectionId: 'md_500' });
  expect(v.baseState).toBe('評価済み');
  expect(v.kpis[1].delta?.text).toMatch(/^前提との差 /);
  const cmp = (await (await api.get('/api/comparison')).json()) as ComparisonView;
  expect(cmp.all.at(-1)).toMatchObject({ pipelineId: c.pipelineId, no: '独自', name: '絞り込み＋再ランキング' });
  // 比較のタブから開くと、パイプラインのタブの評価の画面になる
  await page.goto('/');
  await tab(page, 'compare');
  await page.getByTestId('compare-all-row').last().locator('button').first().click();
  await expect(page.getByTestId('tab-method')).toHaveClass(/tab-on/);
  await expect(page.getByTestId('breadcrumb-pipelines')).toHaveText('パイプライン');
});

test('AC-11 md_filter を複製してコレクションを md_1500 にすると、前提は md_filter（md_500）。前提が未評価なら「前提が未評価」', async () => {
  const a = await createApi('md_filter を 1,500 字で', 'md_filter', { ...SETTINGS.md_filter, collectionId: 'md_1500' });
  expect(a.collectionChanged).toBe(true);
  expect(a.split).toEqual({ value: '見出しで節→1,500 字＋見出しのパス', changed: true });
  await evaluateApi(a.pipelineId);
  const v = (await (await api.get(`/api/pipelines/${a.pipelineId}/evaluation`)).json()) as EvaluationView;
  expect(v.baseKey).toEqual({ pipelineId: 'md_filter', collectionId: 'md_500' });
  expect(v.baseState).toBe('評価済み');
  // 未評価の独自のパイプラインを複製元にすると、前提が未評価
  const b = await createApi('1,500 字＋再ランキング', a.pipelineId, { ...SETTINGS.md_filter, collectionId: 'md_1500', rerank: true });
  const c = await createApi('1,500 字＋再ランキング＋ハイブリッド', b.pipelineId, { ...SETTINGS.md_filter, collectionId: 'md_1500', rerank: true, retrieve: 'hybrid' });
  await evaluateApi(c.pipelineId);
  const w = (await (await api.get(`/api/pipelines/${c.pipelineId}/evaluation`)).json()) as EvaluationView;
  expect(w.baseKey).toEqual({ pipelineId: b.pipelineId, collectionId: 'md_1500' });
  expect(w.baseState).toBe('未評価');
  expect(w.kpis.slice(1).every((k) => k.note === '前提が未評価' && k.delta === null)).toBe(true);
});

test('AC-80 評価した独自のパイプラインは削除できず（MSG-E45）、複製元になっているものも削除できず（MSG-E49）、未評価のものは確認の後に削除できる（MSG-25）', async ({ page }) => {
  const list = await customs();
  const evaluated = list.find((x) => x.name === '絞り込み＋再ランキング') as PipelineRowView;
  let r = await api.delete(`/api/custom-pipelines/${evaluated.pipelineId}`);
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('評価した独自のパイプラインは削除できません。評価の記録が残るためです。');
  const base = list.find((x) => x.name === '1,500 字＋再ランキング') as PipelineRowView;
  r = await api.delete(`/api/custom-pipelines/${base.pipelineId}`);
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('ほかの独自のパイプラインの複製元になっているので、削除できません。');
  const tmp = await createApi('消してよいもの', 'md_filter', SETTINGS.md_filter);
  await page.goto('/');
  await tab(page, 'method');
  await page.getByTestId(`pipeline-toggle-${evaluated.pipelineId}`).click();
  await expect(page.getByTestId('pipeline-detail').getByTestId('delete-pipeline')).toHaveCount(0);
  await expect(page.getByTestId('pipeline-detail').getByTestId('evaluated-note')).toHaveText('評価したので削除できません。');
  await page.getByTestId(`pipeline-toggle-${tmp.pipelineId}`).click();
  await page.getByTestId('pipeline-detail').getByTestId('delete-pipeline').click();
  await expect(page.getByRole('dialog')).toContainText('「消してよいもの」を一覧から削除します。');
  await page.getByTestId('confirm-delete').click();
  await expect(footer(page)).toHaveText('独自のパイプライン「消してよいもの」を削除しました。');
  await expect(page.getByTestId(`pipeline-row-${tmp.pipelineId}`)).toHaveCount(0);
  // 定義を変える API はない（BR-27）
  expect((await api.put(`/api/custom-pipelines/${evaluated.pipelineId}`, { data: { name: '変える' } })).status()).toBe(404);
});

test('AC-81 parent_child を複製して何も変えずに保存すると、仮の AI で parent_child と同じ根拠を返す', async () => {
  const c = await createApi('親子そのまま', 'parent_child', SETTINGS.parent_child);
  expect(c.description).toBe('「Parent–Child 検索」を複製し、手法を変えずに保存した独自のパイプライン。');
  for (const k of ['load', 'split', 'index', 'route', 'filter', 'retrieve', 'rerank', 'context'] as const) expect(c[k].changed, k).toBe(false);
  const q = 'ノートPCをなくしたら最初に何をする？';
  const ask = async (id: string) => {
    const r = await api.post(`/api/pipelines/${id}/ask`, { data: { question: q } });
    expect(r.status(), await r.text()).toBe(200);
    return ((await r.json()) as AskResult).sources.map((s) => [s.docName, s.headingPath, s.excerpt, s.score]);
  };
  expect(await ask(c.pipelineId)).toEqual(await ask('parent_child'));
});

test('AC-71（再起動）LLM のモデルは、バックエンドを再起動しても残る', async () => {
  const s = await new Stack('restart-ui', 5).start();
  try {
    expect((await s.api.put('/api/settings/llm-model', { data: { llmModel: 'claude-sonnet-5-5' } })).status()).toBe(200);
    await s.restartBackend();
    const st = (await (await s.api.get('/api/status')).json()) as StatusView;
    expect(st.llmModel).toBe('claude-sonnet-5-5');
  } finally {
    await s.stop();
  }
});

/** 質問のタブで、選んだパイプラインだけで答えるようにする（AC-117） */
async function pickPipelines(page: Page, ids: string[]) {
  await page.getByTestId('ask-mode-pick').click();
  for (const id of ids) await page.locator(`[data-testid="ask-pipe"][data-id="${id}"] input`).check();
}

test('AC-32 質問タブで質問すると、パイプラインごとの行に回答・応答時間・呼び出し回数が出て、根拠は開いたときだけ出る。空なら MSG-E01', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'ask');
  await expect(page.getByTestId('ask-screen')).toBeVisible();
  await pickPipelines(page, ['flat_md', 'flat_500']);
  await page.getByTestId('ask-button').click();
  await expect(page.getByTestId('ask-input-error')).toHaveText('質問を入力してください。');
  await expect(page.getByTestId('answer-row')).toHaveCount(0);
  await page.getByTestId('ask-input').fill('東京工場のハンディターミナルも、12月は3日までしか借りられませんか。');
  await page.getByTestId('ask-button').click();
  const rows = page.getByTestId('answer-row');
  await expect(rows).toHaveCount(2);
  // 並び順はパイプラインのタブと同じ（flat_500 が flat_md より先）
  await expect(rows.nth(0)).toHaveAttribute('data-id', 'flat_500');
  for (const id of ['flat_500', 'flat_md']) {
    const row = page.locator(`[data-testid="answer-row"][data-id="${id}"]`);
    await expect(row.getByTestId('answer')).not.toBeEmpty();
    await expect(row.getByTestId('answer-latency')).toHaveText(/^\d+\.\d 秒$/);
    await expect(row.getByTestId('answer-calls')).toHaveText(/^\d+ 回$/);
    await expect(row.getByTestId('source-toggle')).toHaveText(/^根拠 \d+ 件$/);
  }
  // 根拠は初めは閉じていて、開くと根拠の数だけ行が出て、閉じると消える
  const md = page.locator('[data-testid="answer-row"][data-id="flat_md"]');
  await expect(md.getByTestId('source-row')).toHaveCount(0);
  await expect(md.getByTestId('source-docs')).not.toBeEmpty();
  const n = Number((await md.getByTestId('source-toggle').textContent())!.match(/\d+/)![0]);
  expect(n).toBeGreaterThan(0);
  await md.getByTestId('source-toggle').click();
  await expect(md.getByTestId('source-row')).toHaveCount(n);
  await expect(md.getByTestId('source-toggle')).toHaveAttribute('aria-expanded', 'true');
  await md.getByTestId('source-toggle').click();
  await expect(md.getByTestId('source-row')).toHaveCount(0);
  // ［すべての根拠を開く］でまとめて開く
  await page.getByTestId('ask-toggle-all').click();
  await expect(page.locator('[data-testid="answer-row"][data-id="flat_500"]').getByTestId('source-row').first()).toBeVisible();
  await expect(page.getByTestId('ask-toggle-all')).toHaveText('すべての根拠を閉じる');
  await expect(page.locator('thead').filter({ hasText: '根拠（開くと、順位・文書と見出しのパス・抜粋・スコア）' })).toHaveCount(1);
});

test('AC-33 「質問の例」を押すとその質問が欄に入り、選んだパイプラインの回答が表に出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'ask');
  await pickPipelines(page, ['flat_500']);
  const preset = page.getByTestId('ask-preset').filter({ hasText: '社用車を借りられる期間は？' });
  await preset.click();
  await expect(page.getByTestId('ask-input')).toHaveValue('社用車を借りられる期間は？');
  await expect(page.getByTestId('answer-row')).toHaveCount(1);
  await expect(page.getByTestId('answer-row').getByTestId('answer')).not.toBeEmpty();
  await expect(page.getByTestId('ask-preset')).toHaveCount(4);
});

test('AC-117 ［すべて］は準備のできたパイプラインがすべて行になり、［選ぶ］は選んだものだけ。準備ができていないものは選べず、0 件では質問できない', async ({ page }) => {
  const all = [
    ...((await (await api.get('/api/pipelines')).json()) as PipelineRowView[]),
    ...((await (await api.get('/api/custom-pipelines')).json()) as PipelineRowView[]),
  ];
  const ready = all.filter((p) => p.readiness === '利用可');
  await page.goto('/');
  await tab(page, 'ask');
  await expect(page.getByTestId('ask-mode-all')).toHaveText(`すべて（${ready.length} 件）`);
  await expect(page.getByTestId('ask-button')).toHaveText(`質問する（${ready.length} 件）`);
  await page.getByTestId('ask-input').fill('社用車を借りられる期間は？');
  await page.getByTestId('ask-button').click();
  await expect(page.getByTestId('answer-row')).toHaveCount(ready.length);
  await expect(page.getByTestId('answer-wait')).toHaveCount(0, { timeout: 60_000 });
  // ［選ぶ］に切り替えた直後は何も選んでいないので、質問できない
  await page.getByTestId('ask-mode-pick').click();
  await expect(page.getByTestId('ask-sel-count')).toHaveText('0 件を選択中');
  await expect(page.getByTestId('ask-button')).toBeDisabled();
  await expect(page.getByTestId('ask-note')).toContainText('回答するパイプラインを 1 つ以上選んでください。');
  for (const p of all.filter((x) => x.readiness !== '利用可')) await expect(page.locator(`[data-testid="ask-pipe"][data-id="${p.pipelineId}"] input`)).toBeDisabled();
  await page.locator('[data-testid="ask-pipe"][data-id="flat_500"] input').check();
  await page.locator('[data-testid="ask-pipe"][data-id="flat_md"] input').check();
  await expect(page.getByTestId('ask-button')).toHaveText('質問する（2 件）');
  await page.getByTestId('ask-button').click();
  await expect(page.getByTestId('answer-row')).toHaveCount(2);
});

test('AC-118 回答した後にピルで表に出す行を切り替え、［すべて隠す］で案内の文が出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'ask');
  await pickPipelines(page, ['flat_500', 'flat_md']);
  await page.getByTestId('ask-input').fill('社用車を借りられる期間は？');
  await page.getByTestId('ask-button').click();
  await expect(page.getByTestId('answer-row')).toHaveCount(2);
  await expect(page.getByTestId('ask-shown-count')).toHaveText('表示するパイプライン（2 / 2 件）');
  const pill = page.locator('[data-testid="ask-pill"][data-id="flat_md"] input');
  await pill.uncheck();
  await expect(page.getByTestId('answer-row')).toHaveCount(1);
  await expect(page.locator('[data-testid="answer-row"][data-id="flat_md"]')).toHaveCount(0);
  await expect(page.getByTestId('ask-shown-count')).toHaveText('表示するパイプライン（1 / 2 件）');
  await pill.check();
  await expect(page.getByTestId('answer-row')).toHaveCount(2);
  await page.getByTestId('ask-hide-all').click();
  await expect(page.getByTestId('answer-row')).toHaveCount(0);
  await expect(page.getByTestId('ask-none-shown')).toBeVisible();
  await page.getByTestId('ask-show-all').click();
  await expect(page.getByTestId('answer-row')).toHaveCount(2);
});

test('AC-34 ［評価を実行］で受け付けられ、完了すると実行が足されて MSG-22 が出る／AC-60 実行中はヘッダーに「処理中: 評価 … n/48」', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  await page.getByTestId('pipeline-toggle-flat_200').click();
  await page.getByTestId('open-eval').click();
  const before = ((await (await api.get('/api/pipelines/flat_200/evaluation')).json()) as EvaluationView).runs.length;
  await expect(page.getByTestId('run-row')).toHaveCount(before);
  await page.getByTestId('run-eval').click();
  await expect(footer(page)).toHaveText('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
  await expect(page.getByTestId('running-job').first()).toHaveText(/処理中: 評価 flat_200 \d+\/48/);
  await expect(footer(page)).toHaveText(/^評価が完了しました（実行 #\d+・Flat RAG（200 字））。$/, { timeout: 120_000 });
  await expect(page.getByTestId('running-job')).toHaveCount(0);
  await expect(page.getByTestId('run-row')).toHaveCount(before + 1);
});

test('AC-35 指標 8 つ・前提との比較・実行の一覧・質問ごとの結果が出て、前提がないと「前提のパイプラインなし」、未評価だと「前提が未評価」', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'method');
  await page.getByTestId('pipeline-toggle-flat_200').click();
  await page.getByTestId('open-eval').click();
  await expect(page.getByTestId('kpi')).toHaveCount(8);
  await expect(page.getByTestId('type-compare')).toBeVisible();
  await expect(page.getByTestId('type-compare')).toContainText('L 食い違い');
  expect(await page.getByTestId('run-row').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('only-changed')).toBeChecked();
  await page.getByTestId('only-changed').uncheck();
  await expect(page.getByTestId('question-row')).toHaveCount(48);
  // 前提がないパイプライン
  await page.getByTestId('breadcrumb-pipelines').click();
  await page.getByTestId('pipeline-toggle-flat_500').click();
  await page.getByTestId('open-eval').click();
  await expect(page.getByTestId('kpi').nth(1)).toContainText('前提のパイプラインなし');
  await expect(page.getByTestId('no-compare')).toBeVisible();
  // 前提が未評価：raptor の前提 auto_merging は、このテストでは評価しない
  const base = (await (await api.get('/api/pipelines/auto_merging/evaluation')).json()) as EvaluationView;
  expect(base.runs.length).toBe(0);
  const v = (await (await api.get('/api/pipelines/raptor/evaluation')).json()) as EvaluationView;
  if (!v.runs.length) await evaluateApi('raptor');
  await page.getByTestId('breadcrumb-pipelines').click();
  await page.getByTestId('pipeline-toggle-raptor').click();
  await page.getByTestId('open-eval').click();
  await expect(page.getByTestId('kpi').nth(1)).toContainText('前提が未評価');
});

test('AC-36 評価したパイプラインが表に出て、グラフで正答率の棒に切り替わる', async ({ page }) => {
  const cmp = (await (await api.get('/api/comparison')).json()) as ComparisonView;
  await page.goto('/');
  await tab(page, 'compare');
  await expect(page.getByTestId('compare-all-row')).toHaveCount(cmp.all.length);
  await expect(page.getByTestId('compare-all-row').first().getByTestId('compare-accuracy')).toHaveText(/^\d+\.\d%$/);
  await page.getByTestId('ev-view-chart').click();
  await expect(page.getByTestId('ev-chart')).toBeVisible();
  await expect(page.getByTestId('ev-bar')).toHaveCount(cmp.all.length);
  // 使用中のパイプラインはなくしたので、すべての棒が同じ色（B-041）
  const colors = await page.getByTestId('ev-bar').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
  expect(new Set(colors)).toEqual(new Set(['rgb(47, 91, 87)']));
});

test('AC-37 6 つ選ぶと 7 つ目は選べず、各行のいちばん良い値に色が付き、1 つだけのときは外せない', async ({ page }) => {
  const cmp = (await (await api.get('/api/comparison')).json()) as ComparisonView;
  expect(cmp.all.length).toBeGreaterThanOrEqual(7);
  await page.goto('/');
  await tab(page, 'compare');
  const choices = page.locator('[data-testid^="compare-choice-"]');
  // いったん 1 つにする
  for (let i = 0; i < 10; i++) {
    const checked = choices.and(page.locator(':checked'));
    const n0 = await checked.count();
    if (n0 <= 1) break;
    // 選択はバックエンドの応答で決まるので、押した後に件数が変わるのを待つ
    await checked.last().click();
    await expect(page.getByTestId('cmp-count')).toHaveText(String(n0 - 1));
  }
  await expect(page.getByTestId('cmp-count')).toHaveText('1');
  await expect(choices.and(page.locator(':checked'))).toBeDisabled();
  const n = await choices.count();
  for (let i = 0; i < n && Number(await page.getByTestId('cmp-count').innerText()) < 6; i++) {
    const c = choices.nth(i);
    if (!(await c.isChecked())) {
      const n0 = Number(await page.getByTestId('cmp-count').innerText());
      await c.click();
      await expect(page.getByTestId('cmp-count')).toHaveText(String(n0 + 1));
    }
  }
  await expect(page.getByTestId('cmp-count')).toHaveText('6');
  const unchecked = choices.and(page.locator(':not(:checked)'));
  expect(await unchecked.count()).toBeGreaterThan(0);
  for (let i = 0; i < (await unchecked.count()); i++) await expect(unchecked.nth(i)).toBeDisabled();
  await expect(page.locator('[data-testid="compare-table-row"]').first().locator('th, td').nth(0)).toBeVisible();
  // 質問の種類の行と全体の指標の行のあいだにだけ仕切りの線がある（B-061）
  await expect(page.locator('[data-testid="compare-table-row"][data-separator="1"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="compare-table-row"][data-separator="1"]')).toHaveAttribute('data-label', '全体（正答率）');
  const best = page.locator('[data-testid="compare-cell"][data-best="1"]');
  expect(await best.count()).toBeGreaterThan(0);
  await expect(best.first()).toHaveClass(/cell-hi/);
  // 応答時間の行は、少ないほど良い値に色が付く
  const lat = page.locator('[data-testid="compare-table-row"][data-label="平均の応答時間"] [data-testid="compare-cell"]');
  const vals = (await lat.allInnerTexts()).map((t) => parseFloat(t));
  const bestIdx = await lat.evaluateAll((els) => els.map((e) => e.getAttribute('data-best')));
  if (new Set(vals).size > 1) bestIdx.forEach((b, i) => expect(b === '1').toBe(vals[i] === Math.min(...vals)));
  await page.getByTestId('cmp-view-chart').click();
  await expect(page.getByTestId('cmp-chart')).toBeVisible();
});

test('AC-120 指標の行を開くと、対象の質問ごとに質問・想定回答・正誤と回答文が出て、誤答のセルにだけ背景色が付く／AC-121 根拠の取得率・MRR は K を除いて取得・順位を出し、応答時間などの行は開けない', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'compare');
  const choices = page.locator('[data-testid^="compare-choice-"]');
  // 2 つ選ぶ
  await expect(page.getByTestId('cmp-count')).toHaveText('1');
  await choices.and(page.locator(':not(:checked)')).first().click();
  await expect(page.getByTestId('cmp-count')).toHaveText('2');
  const keys = await choices.and(page.locator(':checked')).evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').replace('compare-choice-', '')));
  const cv = (await (await api.get(`/api/comparison?keys=${keys.join(',')}`)).json()) as ComparisonView;
  expect(cv.selected.map((x) => `${x.pipelineId}:${x.collectionId}`).sort()).toEqual(keys.slice().sort());
  const qById = new Map(cv.questions.map((q) => [q.questionId, q]));
  const row = (label: string) => page.locator(`[data-testid="compare-table-row"][data-label="${label}"]`);
  const qRows = page.getByTestId('compare-q-row');
  const open = async (label: string) => { await row(label).getByTestId('compare-row-toggle').click(); await expect(row(label).getByTestId('compare-row-toggle')).toHaveAttribute('aria-expanded', 'true'); };
  const close = async (label: string) => { await row(label).getByTestId('compare-row-toggle').click(); await expect(qRows).toHaveCount(0); };
  const ids = (label: string) => cv.table.find((r) => r.label === label)!.questionIds;

  // AC-120 質問の種類の行：その種類の質問だけが、評価セットの順に出る
  const aIds = ids('A 手順');
  expect(aIds.length).toBeGreaterThan(0);
  expect(aIds.every((id) => qById.get(id)!.category === 'A 手順')).toBe(true);
  await open('A 手順');
  await expect(row('A 手順').getByTestId('compare-row-toggle')).toContainText(`（${aIds.length} 問）`);
  await expect(qRows).toHaveCount(aIds.length);
  expect(await qRows.evaluateAll((els) => els.map((e) => e.getAttribute('data-qid')))).toEqual(aIds);
  for (const [i, id] of aIds.entries()) {
    const q = qById.get(id)!;
    const r = qRows.nth(i);
    await expect(r).toContainText(q.question);
    await expect(r).toContainText(`想定回答：${q.points.join('／')}`);
    const cells = r.getByTestId('compare-q-cell');
    await expect(cells).toHaveCount(2);
    for (const [j, c] of q.cells.entries()) {
      const cell = cells.nth(j);
      await expect(cell.locator('.badge')).toHaveText(c.correct ? '正答' : '誤答');
      await expect(cell.getByTestId('compare-q-answer')).toHaveText(c.answer);
      await expect(cell).toHaveAttribute('data-ng', c.correct ? '0' : '1');
      if (c.correct) await expect(cell).not.toHaveClass(/cell-ng/); else await expect(cell).toHaveClass(/cell-ng/);
    }
  }
  // 誤答のセルは薄い背景色、正答のセルは開いた行の地の色
  const ng = page.locator('[data-testid="compare-q-cell"][data-ng="1"]');
  if (await ng.count()) expect(await ng.first().evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(251, 239, 234)');
  const okCell = page.locator('[data-testid="compare-q-cell"][data-ng="0"]');
  if (await okCell.count()) expect(await okCell.first().evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(244, 247, 245)');
  await close('A 手順');

  // 全体は全問、基礎の問は基礎の問だけ
  await open('全体（正答率）');
  await expect(qRows).toHaveCount(cv.questions.length);
  await close('全体（正答率）');
  await open('基礎の問（正答率）');
  await expect(qRows).toHaveCount(cv.questions.filter((q) => q.isBasic).length);
  expect(await qRows.evaluateAll((els) => els.map((e) => e.getAttribute('data-qid')))).toEqual(cv.questions.filter((q) => q.isBasic).map((q) => q.questionId));
  await close('基礎の問（正答率）');

  // AC-121 根拠の取得率・MRR は K 未記載を除き、回答文は出さない
  const withEv = cv.questions.filter((q) => q.category !== 'K 未記載');
  await open('根拠の取得率');
  await expect(qRows).toHaveCount(withEv.length);
  const recallLabel = (p: number | null) => (p === null ? '—' : p >= 100 ? '取得' : p <= 0 ? '取れず' : `一部 ${p}%`);
  expect(await page.locator('[data-testid="compare-q-cell"] .badge').allInnerTexts()).toEqual(withEv.flatMap((q) => q.cells.map((c) => recallLabel(c.recallPct))));
  await expect(page.getByTestId('compare-q-answer')).toHaveCount(0);
  await close('根拠の取得率');
  await open('根拠の順位（MRR）');
  await expect(qRows).toHaveCount(withEv.length);
  expect(await page.locator('[data-testid="compare-q-cell"] .badge').allInnerTexts()).toEqual(withEv.flatMap((q) => q.cells.map((c) => (c.rank === null ? '圏外' : `${c.rank} 位`))));
  await close('根拠の順位（MRR）');
  for (const label of ['平均の応答時間', '平均の LLM 呼び出し', '平均のトークン数']) await expect(row(label).getByTestId('compare-row-toggle')).toHaveCount(0);
});

test('AC-51 コレクションの一覧と、文書ストアの chunk の件数がベクトルのコレクションの合計と一致する', async ({ page }) => {
  const list = (await (await api.get('/api/collections')).json()) as CollectionListView;
  await page.goto('/');
  await tab(page, 'coll');
  for (const id of ['flat_200', 'flat_500', 'md_500', 'md_500_fts', 'pc_parent', 'am_leaf', 'xl_tables', 'graph_entities']) await expect(page.getByTestId(`coll-row-${id}`)).toBeVisible();
  await expect(page.locator('thead').first()).toContainText('コレクション');
  await expect(page.locator('thead').first()).not.toContainText('保存先');
  const chunkSum = list.collections.filter((c) => c.kindLabel === 'Chroma' && /^(flat_|files_|md_|pc_child)/.test(c.collectionId)).reduce((n, c) => n + (c.count ?? 0), 0);
  const shown = Number((await page.getByTestId('node-kind-chunk').innerText()).replace(/[^\d]/g, ''));
  expect(shown).toBe(chunkSum);
  await expect(page.getByText('OpenAI / text-embedding-3-small · 1536 次元')).toBeVisible();
  // 埋め込みのモデルと［再計算］の説明は、表の上の注ではなくツールチップで出す
  await expect(page.getByText('同じモデルで中身を作り直します')).toHaveCount(0);
  await expect(page.locator('th', { hasText: '埋め込みのモデル' })).toHaveAttribute('title', /設定のタブで変えても変わりません/);
  await expect(page.getByTestId('coll-rebuild-flat_500')).toHaveAttribute('title', '同じモデルで中身を作り直します');
});

test('AC-54 チャンク数の合計の行が一覧の保存件数と一致し、flat_500 の列で txt 以外は「—」', async ({ page }) => {
  const list = (await (await api.get('/api/collections')).json()) as CollectionListView;
  await page.goto('/');
  await tab(page, 'coll');
  await page.getByTestId('coll-seg-chunks').click();
  await expect(page.getByTestId('chunk-row').first()).toBeVisible();
  const heads = await page.getByTestId('chunk-table').locator('thead th').allInnerTexts();
  const totals = await page.getByTestId('chunk-total').locator('td').allInnerTexts();
  for (const id of ['flat_500', 'md_500', 'pc_child']) {
    const i = heads.indexOf(id);
    expect(i).toBeGreaterThan(1);
    expect(Number(totals[i].replace(/,/g, ''))).toBe(list.collections.find((c) => c.collectionId === id)?.count);
  }
  const i500 = heads.indexOf('flat_500');
  const docxRow = page.locator('[data-testid="chunk-row"][data-doc="備品管理規程（第4版）.docx"] td');
  await expect(docxRow.nth(i500)).toHaveText('—');
});

test('AC-55 種類で絞ると評価の処理だけが出る（実行中の進み具合が自動で増えることは AC-86 のテストで確かめる）', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'jobs');
  await page.getByTestId('job-kind-filter').selectOption('評価');
  await expect(page.getByTestId('jobs-row').first()).toBeVisible();
  // 絞り込みが一覧に反映されるまで待つ（選んだ直後は、前の一覧が残っていることがある）
  await expect.poll(async () => [...new Set(await page.getByTestId('jobs-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind'))))]).toEqual(['評価']);
  await page.getByTestId('job-kind-filter').selectOption('');
  // 実行中の進み具合が自動で増えることは、仮の AI を遅くした構成で確かめる（AC-86 のテスト。同じ組の作成を重ねて積めなくなり〔BR-35〕、主の構成では処理が一瞬で終わるため）
});

test('AC-57 4 つのストアと、その下のテーブル・コレクションが件数付きで出る／AC-58 md_500 の中身は先頭 100 行まで、ベクトルなし、200 字で切る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'db');
  for (const s of ['ファイル', 'SQLite3', 'Chroma', '環境変数']) await expect(page.getByTestId(`store-tab-${s}`)).toBeVisible();
  // ストアのタブは、左のツリーと右の表の両方より上にあり、両方を横に覆う
  const tabsBox = (await page.getByRole('tablist', { name: 'ストア' }).boundingBox())!;
  const treeBox = (await page.getByTestId('store-tree').boundingBox())!;
  const tableBox = (await page.getByTestId('store-table-box').boundingBox())!;
  expect(tabsBox.y + tabsBox.height).toBeLessThanOrEqual(Math.min(treeBox.y, tableBox.y));
  expect(tabsBox.x).toBeLessThanOrEqual(treeBox.x);
  expect(tabsBox.x + tabsBox.width).toBeGreaterThanOrEqual(tableBox.x + tableBox.width);
  await expect(page.getByTestId('store-item-SQLite3/documents')).toContainText('30');
  // ストアはタブで切り替え、選んだストアの分だけ出す。タブを押すと最初のものを開く
  await expect(page.getByTestId('store-item-Chroma/md_500')).toBeHidden();
  await page.getByTestId('store-tab-Chroma').click();
  await expect(page.getByTestId('store-tab-Chroma')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('store-item-Chroma/md_500')).toBeVisible();
  await expect(page.getByTestId('store-item-SQLite3/documents')).toBeHidden();
  const firstChroma = (await page.locator('[data-testid^="store-item-Chroma/"]:not([disabled])').first().getAttribute('data-testid'))!.replace('store-item-Chroma/', '');
  await expect(page.getByTestId('store-name')).toHaveText(firstChroma);
  await page.getByTestId('store-tab-SQLite3').click();
  // SQLite3 › nodes の本文は 200 字で切る
  await page.getByTestId('store-item-SQLite3/nodes').click();
  await expect(page.getByTestId('store-name')).toHaveText('nodes');
  expect(await page.getByTestId('store-row').count()).toBeLessThanOrEqual(100);
  const cells = await page.getByTestId('store-table').locator('td').allInnerTexts();
  expect(cells.some((c) => c.endsWith('…') && c.length === 201)).toBe(true);
  expect(cells.every((c) => c.length <= 201)).toBe(true);
  // 右の表は中だけがスクロールし、名前と列名は見えたまま
  const box = page.getByTestId('store-table-box');
  expect(await box.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  await box.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect(page.getByTestId('store-name')).toBeInViewport();
  await expect(page.getByTestId('store-table').locator('th').first()).toBeInViewport();
  await expect(page.getByTestId('store-tab-SQLite3')).toBeInViewport();
  // コレクションの一覧の［データ参照］から開く
  await tab(page, 'coll');
  await page.getByTestId('coll-view-md_500').click();
  await expect(page.getByTestId('tab-db')).toHaveClass(/tab-on/);
  await expect(page.getByTestId('store-name')).toHaveText('md_500');
  await expect(page.getByTestId('store-tab-Chroma')).toHaveAttribute('aria-selected', 'true');
  const heads = await page.getByTestId('store-table').locator('th').allInnerTexts();
  expect(heads[0]).toBe('id');
  expect(heads.some((h) => /embedding|vector/i.test(h))).toBe(false);
  expect(await page.getByTestId('store-row').count()).toBeLessThanOrEqual(100);
  // メタデータは［詳細情報］を押すと出る（B-066）
  await page.getByTestId('store-meta-toggle').click();
  await expect(page.getByTestId('store-meta')).toContainText('text-embedding-3-small');
  // .env は伏せ字
  await page.getByTestId('store-tab-環境変数').click();
  await page.getByTestId('store-item-環境変数/.env').click();
  await expect(page.getByTestId('store-table')).not.toContainText('DO-NOT-LEAK');
});

test('AC-114 Chroma のコレクションと nodes の表で、行を押すとすぐ下にチャンクの本文を切らずに開き、もう一度押すと閉じる', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'db');
  const sp = (t: string) => t.replace(/\s+/g, ' ').trim();
  // SQLite3 › nodes：開いた本文は全文で、表の text の欄（200 字で切る）はその先頭
  await page.getByTestId('store-item-SQLite3/nodes').click();
  await expect(page.getByTestId('store-name')).toHaveText('nodes');
  const cols = await page.getByTestId('store-table').locator('th').allInnerTexts();
  const ti = cols.indexOf('text');
  const rows = page.getByTestId('store-row');
  const n = await rows.count();
  expect(n).toBeGreaterThan(0);
  // 200 字で切られている行を探して開く
  let cutAt = -1;
  for (let i = 0; i < n && cutAt < 0; i++) if ((await rows.nth(i).locator('td').nth(ti).innerText()).endsWith('…')) cutAt = i;
  expect(cutAt).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < n; i++) expect(await rows.nth(i).getAttribute('title')).toBeNull();
  const row = rows.nth(cutAt);
  const cell = await row.locator('td').nth(ti).innerText();
  await expect(page.getByTestId('store-row-text')).toHaveCount(0);
  await row.locator('td').nth(ti).click();
  await expect(row).toHaveAttribute('data-open', 'true');
  await expect(page.getByTestId('store-row-text')).toHaveCount(1);
  const body = await page.getByTestId('store-row-body').innerText();
  expect(body.length).toBeGreaterThan(200);
  expect(sp(body).startsWith(sp(cell.replace(/…$/, '')))).toBe(true);
  // 開いた本文は、押した行のすぐ下の行に出る
  expect(await row.evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.querySelector('[data-testid="store-row-body"]') !== null)).toBe(true);
  // いくつでも開ける。もう一度押すと閉じる（キーボードのボタンでも開け閉めできる）
  const other = cutAt === 0 ? 1 : 0;
  await rows.nth(other).getByTestId('store-row-toggle').click();
  await expect(page.getByTestId('store-row-text')).toHaveCount(2);
  await row.click();
  await expect(row).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('store-row-text')).toHaveCount(1);
  await rows.nth(other).getByTestId('store-row-toggle').press('Enter');
  await expect(page.getByTestId('store-row-text')).toHaveCount(0);
  // Chroma › flat_200：行を開くと、その行の ID と同じ node_id の本文が出る
  await page.getByTestId('store-tab-Chroma').click();
  await page.getByTestId('store-item-Chroma/flat_200').click();
  await expect(page.getByTestId('store-name')).toHaveText('flat_200');
  const crow = page.getByTestId('store-row');
  expect(await crow.count()).toBeGreaterThan(0);
  expect(await crow.first().getAttribute('title')).toBeNull();
  const flat = (await (await api.get('/api/stores/Chroma/flat_200')).json()) as StoreContentView;
  await crow.first().click();
  const cbody = await page.getByTestId('store-row-body').innerText();
  expect(cbody.length).toBeGreaterThan(0);
  expect(sp(cbody)).toBe(sp(flat.rowTexts?.[0] ?? ''));
  // 他の表の行は押しても開かない
  await page.getByTestId('store-tab-SQLite3').click();
  await page.getByTestId('store-item-SQLite3/documents').click();
  await expect(page.getByTestId('store-name')).toHaveText('documents');
  await page.getByTestId('store-row').first().click();
  await expect(page.getByTestId('store-row-text')).toHaveCount(0);
  await expect(page.getByTestId('store-row').first()).not.toHaveAttribute('data-open', /.*/);
  expect(await page.getByTestId('store-row-toggle').count()).toBe(0);
});

test('AC-115 Chroma のコレクションは説明を出さず、メタデータは［詳細情報］を押したときだけ出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'db');
  await page.getByTestId('store-tab-Chroma').click();
  await page.getByTestId('store-item-Chroma/flat_200').click();
  await expect(page.getByTestId('store-name')).toHaveText('flat_200');
  await expect(page.getByTestId('store-desc')).toHaveCount(0);
  await expect(page.getByText('ID（= nodes.node_id）')).toHaveCount(0);
  // ［詳細情報］は題名と件数の行の右端にあり、初めはメタデータを出さない
  const toggle = page.getByTestId('store-meta-toggle');
  await expect(toggle).toHaveText('詳細情報');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const nameBox = (await page.getByTestId('store-name').boundingBox())!;
  const tBox = (await toggle.boundingBox())!;
  expect(Math.abs(tBox.y + tBox.height / 2 - (nameBox.y + nameBox.height / 2))).toBeLessThan(nameBox.height);
  expect(tBox.x).toBeGreaterThan(nameBox.x + nameBox.width);
  await expect(page.getByTestId('store-meta')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  for (const k of ['embedding_provider', 'embedding_model', 'dimensions', 'hnsw:space']) await expect(page.getByTestId('store-meta')).toContainText(k);
  await expect(page.getByTestId('store-meta')).toContainText('text-embedding-3-small');
  await toggle.click();
  await expect(page.getByTestId('store-meta')).toHaveCount(0);
  // メタデータのない SQLite3 の表は、［詳細情報］を出さず、説明を出す
  await page.getByTestId('store-tab-SQLite3').click();
  await page.getByTestId('store-item-SQLite3/documents').click();
  await expect(page.getByTestId('store-name')).toHaveText('documents');
  await expect(page.getByTestId('store-meta-toggle')).toHaveCount(0);
  await expect(page.getByTestId('store-desc')).toBeVisible();
});

test('タブの説明はタブにマウスを載せたときのツールチップに出し、各画面にタブ名と同じ見出しと説明を出さない', async ({ page }) => {
  await page.goto('/');
  const tabs: [string, string, string][] = [
    ['data', 'データ', '文書とコレクションは、すべてのパイプラインで共有します'],
    ['method', 'パイプライン', '上段の既定のパイプラインは RAG の手法の見本で、変えられません'],
    ['compare', 'パイプラインの評価', '選んだパイプラインどうしを質問の種類ごとに比べます'],
    ['jobs', '処理', 'すべてのパイプラインを通して 1 件ずつ順に実行します'],
    ['db', 'データ管理（開発者向け）', '読み取りだけで参照します'],
    ['coll', 'コレクション', '文書を分割・埋め込みして入れておく先'],
    ['conn', '設定', '埋め込みと LLM のそれぞれで、接続先ごとにキーを入れ（Azure のエンドポイントなどは .env の AOAI_* に書く）、使う接続先とモデルを選び、接続を確かめます'],
  ];
  for (const [k, name, desc] of tabs) {
    await tab(page, k);
    await page.getByTestId(`tab-${k}`).hover();
    await expect(page.getByTestId('tooltip')).toBeVisible();
    await expect(page.getByTestId('tooltip')).toContainText(desc);
    await page.mouse.move(0, 800);
    await expect(page.getByTestId('tooltip')).toHaveCount(0);
    await expect(page.locator('main h2', { hasText: name })).toHaveCount(0);
    await expect(page.locator('main').getByText(desc)).toHaveCount(0);
  }
  await tab(page, 'coll');
  await page.getByTestId('coll-seg-chunks').click();
  await page.getByTestId('coll-seg-chunks').hover();
  await expect(page.getByTestId('tooltip')).toContainText('文書ごと・コレクションごとのチャンク数');
  await expect(page.locator('main h2', { hasText: 'チャンク数' })).toHaveCount(0);
});

test('AC-59 設定のタブの［接続を確かめる］で API キーごとに OK になり MSG-02、ヘッダーは表示だけ、［折りたたむ］で 1 段になる', async ({ page }) => {
  await page.goto('/');
  // ヘッダーにはモデルのセレクトと［接続を確かめる］がない
  await expect(page.getByTestId('header-llm-model')).toHaveText('Anthropic / claude-haiku-5-5');
  await expect(page.locator('header select')).toHaveCount(0);
  await expect(page.locator('header button', { hasText: '接続を確かめる' })).toHaveCount(0);
  await expect(page.getByTestId('conn-embedding')).toHaveText('未確認');
  await tab(page, 'conn');
  await page.getByTestId('conn-check-embedding').click();
  await expect(page.getByTestId('conn-state-embedding')).toHaveText('OK');
  await expect(page.getByTestId('conn-message-embedding')).toHaveText('1536 次元のベクトルが返りました。');
  await expect(page.getByTestId('conn-embedding')).toHaveText('OK');
  await expect(page.getByTestId('conn-llm')).toHaveText('未確認');
  await expect(footer(page)).toHaveText('埋め込みの接続を確かめました（OK）。');
  await page.getByTestId('conn-check-llm').click();
  await expect(page.getByTestId('conn-state-llm')).toHaveText('OK');
  await expect(page.getByTestId('conn-llm')).toHaveText('OK');
  await expect(footer(page)).toHaveText('LLM の接続を確かめました（OK）。');
  await page.getByTestId('head-toggle').click();
  await expect(page.getByTestId('conn-embedding')).toHaveCount(0);
  await expect(page.getByTestId('tab-data')).toBeVisible();
  await expect(page.getByTestId('head-toggle')).toContainText('展開');
  await page.getByTestId('head-toggle').click();
  await expect(page.getByTestId('conn-embedding')).toBeVisible();
});

test('AC-87 設定のタブで API キーを保存すると「設定済み」になって欄が空に戻り、キーの値は画面に出ない／形の違うキーは保存できない', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'conn');
  await expect(page.getByTestId('key-state-openai')).toHaveText('設定済み');
  await expect(page.getByTestId('key-save-openai')).toBeDisabled();
  await page.getByTestId('key-input-openai').fill('bad key!');
  await expect(page.getByTestId('settings-card-openai')).toContainText('API キーの形が正しくありません');
  await expect(page.getByTestId('key-save-openai')).toBeDisabled();
  // 今と同じ値を入れ直す（テストの .env を変えない）
  const same = 'sk-openai-test-DO-NOT-LEAK-9a2c';
  await page.getByTestId('key-input-openai').fill(same);
  await expect(page.getByTestId('key-input-openai')).toHaveAttribute('type', 'password');
  await page.getByTestId('key-save-openai').click();
  await expect(footer(page)).toHaveText('OpenAI の接続情報を保存しました。接続を確かめてください。');
  await expect(page.getByTestId('key-input-openai')).toHaveValue('');
  await expect(page.getByTestId('key-state-openai')).toHaveText('設定済み');
  await expect(page.locator('body')).not.toContainText('DO-NOT-LEAK');
});

test('AC-71 設定のタブで claude-sonnet-5-5 を選ぶと MSG-23 が出て、それ以降の評価がそのモデルで行われる', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'conn');
  await expect(page.getByTestId('settings-llm-model')).toHaveValue('claude-haiku-5-5');
  await page.getByTestId('settings-llm-model').selectOption('claude-sonnet-5-5');
  await expect(footer(page)).toHaveText('LLM のモデルを「claude-sonnet-5-5」に切り替えました。');
  await expect(page.getByTestId('header-llm-model')).toHaveText('Anthropic / claude-sonnet-5-5');
  try {
    await tab(page, 'method');
    await page.getByTestId('pipeline-toggle-flat_1500').click();
    await page.getByTestId('open-eval').click();
    await page.getByTestId('run-eval').click();
    await expect(footer(page)).toHaveText(/^評価が完了しました/, { timeout: 120_000 });
    await expect(page.getByTestId('run-row').first().getByTestId('run-model')).toHaveText('claude-sonnet-5-5');
    const cmp = (await (await api.get('/api/comparison')).json()) as ComparisonView;
    expect(cmp.all.find((r) => r.pipelineId === 'flat_1500')?.llmModel).toBe('claude-sonnet-5-5');
  } finally {
    await tab(page, 'conn');
    await page.getByTestId('settings-llm-model').selectOption('claude-haiku-5-5');
    await expect(footer(page)).toHaveText('LLM のモデルを「claude-haiku-5-5」に切り替えました。');
  }
});

test('AC-88 埋め込みのモデルを変えても確認ダイアログは出ず、作成済みのコレクションは変わらない／AC-51 コレクションのモデルと、使うパイプラインの列が出る', async ({ page }) => {
  await page.goto('/');
  await tab(page, 'coll');
  await expect(page.getByTestId('coll-row-flat_500').getByTestId('coll-recorded')).toHaveText('text-embedding-3-small · 1536 次元');
  await expect(page.getByTestId('coll-row-md_500_fts').getByTestId('coll-recorded')).toHaveText('—（ベクトルなし）');
  // 使うパイプラインは、既定と独自を分けずに「パイプライン」の 1 列に出す
  await expect(page.locator('thead').first().locator('th', { hasText: /^パイプライン$/ })).toHaveCount(1);
  await expect(page.locator('thead').first()).not.toContainText('既定のパイプライン');
  await expect(page.getByTestId('coll-row-flat_500').getByTestId('coll-used')).toContainText('flat_500');
  // 追加するときの既定の埋め込みのモデルは、「一覧｜チャンク数」のセグメントと同じ 1 行の右に出る（「一覧」のときだけ）
  const segBox = (await page.getByTestId('coll-seg').boundingBox())!;
  const embBox = (await page.getByTestId('coll-embedding').boundingBox())!;
  expect(Math.abs((segBox.y + segBox.height / 2) - (embBox.y + embBox.height / 2))).toBeLessThan(segBox.height / 2);
  expect(embBox.x).toBeGreaterThan(segBox.x + segBox.width);
  await page.getByTestId('coll-seg-chunks').click();
  await expect(page.getByTestId('coll-embedding')).toHaveCount(0);
  await page.getByTestId('coll-seg-coll').click();
  await expect(page.getByTestId('coll-add-model')).toHaveValue('text-embedding-3-small');
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('settings-embedding-model')).toHaveValue('text-embedding-3-small');
  try {
    // 確認ダイアログを出さずに切り替わる
    await page.getByTestId('settings-embedding-model').selectOption('text-embedding-3-large');
    await expect(footer(page)).toHaveText('コレクションを追加するときの埋め込みのモデルを「text-embedding-3-large」にしました。作成済みのコレクションは変わりません。');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await tab(page, 'coll');
    await expect(page.getByTestId('coll-row-flat_500')).toHaveAttribute('data-ready', '準備済み');
    await expect(page.getByTestId('coll-row-flat_500').getByTestId('coll-recorded')).toHaveText('text-embedding-3-small · 1536 次元');
    await expect(page.getByTestId('coll-embedding')).toContainText('text-embedding-3-large · 3072 次元');
    // 追加の既定が large になり、名前の末尾に _large が付く
    await expect(page.getByTestId('coll-add-model')).toHaveValue('text-embedding-3-large');
    await expect(page.getByTestId('coll-add-name')).toHaveText('md_1500_large（＋md_1500_large_fts）');
    await page.getByTestId('coll-add-model').selectOption('text-embedding-3-small');
    await expect(page.getByTestId('coll-add-name')).toHaveText('md_1500（＋md_1500_fts）');
  } finally {
    await tab(page, 'conn');
    await page.getByTestId('settings-embedding-model').selectOption('text-embedding-3-small');
    await expect(footer(page)).toHaveText('コレクションを追加するときの埋め込みのモデルを「text-embedding-3-small」にしました。作成済みのコレクションは変わりません。');
  }
});

test('AC-62 幅 1280px で、各画面の一覧・入力欄が横にはみ出さない', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  for (const k of ['data', 'method', 'compare', 'ask', 'jobs', 'db', 'coll', 'conn']) {
    await tab(page, k);
    await sleep(400);
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(w, k).toBeLessThanOrEqual(1280);
  }
  await tab(page, 'method');
  await page.getByTestId('pipeline-toggle-hybrid').click();
  await page.getByTestId('open-eval').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  // 質問タブの回答の表は、根拠を開いても表の中で横に送り、画面ははみ出さない
  await tab(page, 'ask');
  await pickPipelines(page, ['hybrid']);
  await page.getByTestId('ask-input').fill('社用車を借りられる期間は？');
  await page.getByTestId('ask-button').click();
  await page.getByTestId('source-toggle').click();
  await expect(page.getByTestId('source-row').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test('AC-68 日時は YYYY-MM-DD HH:MM、割合は「22.9%」、件数は「2,140」、応答時間は「3.4 秒」の形', async ({ page }) => {
  await page.goto('/');
  await openSource(page);
  const at = await page.locator('[data-testid="doc-row"] td').nth(4).innerText();
  expect(at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await tab(page, 'compare');
  const row = page.getByTestId('compare-all-row').first();
  await expect(row.getByTestId('compare-accuracy')).toHaveText(/^\d{1,3}\.\d%$/);
  await expect(row).toContainText(/\d+\.\d 秒/);
  await tab(page, 'coll');
  const counts = await page.getByTestId('coll-count').allInnerTexts();
  await expect(page.getByTestId('node-kind-chunk')).toContainText(/\d{1,3}(,\d{3})+/);
  expect(counts.every((c) => c === '—' || /^\d{1,3}(,\d{3})*(（親の節）)?$/.test(c))).toBe(true);
});

test.describe('別の構成の画面', () => {
  test('AC-86 タブの名前が「処理」で、実行中の処理の行を開いておくと、画面を操作しなくてもログの行が増える／AC-55 実行中の進み具合が自動で増える', async ({ browser }) => {
    const s = await new Stack('log-ui', 7, true).start();
    try {
      await s.api.post('/api/documents/ingest');
      await waitIdle(s.api);
      await s.api.post('/api/collections/flat_500/rebuild');
      await waitIdle(s.api);
      // 仮の AI の呼び出しを遅くして、評価が実行中のあいだに画面を見る
      await s.restartBackend({ FAKE_DELAY_MS: '100' });
      const page = await browser.newPage({ baseURL: s.webUrl, viewport: { width: 1280, height: 900 } });
      await page.goto('/');
      await expect(page.getByTestId('tab-jobs')).toHaveText('処理');
      await tab(page, 'jobs');
      const { jobId } = await (await s.api.post('/api/pipelines/flat_500/evaluations', { data: {} })).json();
      const row = page.locator(`[data-testid="jobs-row"][data-job-id="${jobId}"]`);
      await row.getByTestId('job-toggle').click();
      await expect(row.getByTestId('job-toggle')).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByTestId('job-log-line').first()).toContainText('受付 POST /api/pipelines/flat_500/evaluations');
      expect((await job(s.api, jobId)).status).not.toBe('完了');
      // AC-55 画面を操作しなくても、実行中の行の状態と進み具合が変わっていく
      const progress = new Set<string>();
      for (let i = 0; i < 300 && progress.size < 3; i++) { progress.add(`${await row.getAttribute('data-status')}:${await row.getByTestId('job-progress').innerText()}`); await sleep(200); }
      expect(progress.size).toBeGreaterThanOrEqual(3);
      expect([...progress].some((v) => v.startsWith('実行中'))).toBe(true);
      const count = page.getByTestId('job-log-count');
      const seen = new Set<string>();
      for (let i = 0; i < 600 && seen.size < 3; i++) { seen.add(await count.innerText()); await sleep(200); }
      expect(seen.size).toBeGreaterThanOrEqual(3);
      // 終わると、ログの全部の行がそろい、最後に「完了」の行が出る
      await waitIdle(s.api);
      const total = ((await (await s.api.get(`/api/jobs/${jobId}/logs`)).json()) as JobLogView[]).length;
      await expect(count).toHaveText(String(total), { timeout: 10_000 });
      await expect(page.getByTestId('job-log-line').last()).toContainText(/完了 \d+ 秒/);
      await expect(page.getByTestId('job-log')).toContainText('[48/48] ');
      // もう一度押すと閉じる
      await row.getByTestId('job-toggle').click();
      await expect(page.getByTestId('job-log')).toHaveCount(0);
      await page.close();
    } finally {
      await s.stop();
    }
  });

  test('AC-122 設定のタブで埋め込み・LLM の接続先をタブで見て、AOAI のキーを画面で保存し .env の AOAI_* を書いて起動し直すと AOAI に切り替えられる／AC-125 未設定の接続先は押せない／AC-126 AOAI のデプロイを選ぶ', async ({ browser }) => {
    const s = await new Stack('settings-azure-ui', 15, true).start();
    try {
      const page = await browser.newPage({ baseURL: s.webUrl, viewport: { width: 1280, height: 900 } });
      await page.goto('/');
      await expect(page.getByTestId('header-embedding')).toHaveText('OpenAI / text-embedding-3-small');
      await tab(page, 'conn');
      // 埋め込みと LLM の枠が横に並び、使っている接続先のタブを開いている
      const emb = (await page.getByTestId('settings-frame-embedding').boundingBox())!;
      const llm = (await page.getByTestId('settings-frame-llm').boundingBox())!;
      expect(Math.abs(emb.y - llm.y)).toBeLessThan(2);
      expect(llm.x).toBeGreaterThan(emb.x + emb.width - 1);
      await expect(page.getByTestId('settings-active-embedding')).toHaveText('使用中：OpenAI');
      await expect(page.getByTestId('settings-tab-embedding-openai')).toHaveText('OpenAI（使用中）');
      await expect(page.getByTestId('settings-card-openai')).toContainText('この接続先を使っています。');
      // Azure のタブの名前は、埋め込みも LLM も「AOAI」
      await expect(page.getByTestId('settings-tab-embedding-azure')).toHaveText('AOAI');
      await expect(page.getByTestId('settings-tab-llm-foundry')).toHaveText('AOAI');
      // AOAI のタブは OpenAI・Anthropic より左にある
      expect((await page.getByTestId('settings-tab-embedding-azure').boundingBox())!.x).toBeLessThan((await page.getByTestId('settings-tab-embedding-openai').boundingBox())!.x);
      expect((await page.getByTestId('settings-tab-llm-foundry').boundingBox())!.x).toBeLessThan((await page.getByTestId('settings-tab-llm-anthropic').boundingBox())!.x);
      // タブは表示を切り替えるだけ。AOAI のタブのエンドポイント・api-version は表示だけで、入力欄は API キーだけ
      await page.getByTestId('settings-tab-embedding-azure').click();
      await expect(page.getByTestId('settings-active-embedding')).toHaveText('使用中：OpenAI');
      await expect(page.getByTestId('azure-info-azure').locator('input')).toHaveCount(0);
      await expect(page.getByTestId('settings-card-azure').locator('input')).toHaveCount(1);
      await expect(page.getByTestId('endpoint-state-azure')).toHaveText('未設定');
      await expect(page.getByTestId('api-version-azure')).toHaveText('未設定');
      await expect(page.getByTestId('key-state-azure')).toHaveText('未設定');
      await expect(page.getByTestId('azure-info-azure')).toContainText('エンドポイント・api-version・デプロイは .env の AOAI_* に書き、バックエンドを起動し直すと反映します。画面からは変えられません。');
      // AC-125 未設定の接続先は押せない。［この接続先を使う］は［接続を確かめる］より下にある
      await expect(page.getByTestId('use-azure')).toBeDisabled();
      await expect(page.getByTestId('settings-card-azure')).toContainText('.env に AOAI_ENDPOINT を書き、キーを保存すると使えます。');
      const useBox = (await page.getByTestId('use-azure').boundingBox())!;
      const checkBox = (await page.getByTestId('conn-check-embedding').boundingBox())!;
      expect(useBox.y).toBeGreaterThan(checkBox.y + checkBox.height);
      // AOAI の API キーを画面で保存すると、埋め込みと LLM の AOAI のタブの両方が「設定済み」になる。エンドポイントがないので、まだ押せない
      await page.getByTestId('key-input-azure').fill('aoai-ui-SECRET-0123456789');
      await page.getByTestId('key-save-azure').click();
      await expect(footer(page)).toHaveText('AOAI の接続情報を保存しました。接続を確かめてください。');
      await expect(page.getByTestId('key-state-azure')).toHaveText('設定済み');
      await expect(page.getByTestId('key-input-azure')).toHaveValue('');
      expect(fs.readFileSync(path.join(s.dir, '.env'), 'utf8')).toMatch(/^AOAI_API_KEY=aoai-ui-SECRET-0123456789$/m);
      await expect(page.getByTestId('use-azure')).toBeDisabled();
      await expect(page.getByTestId('settings-card-azure')).toContainText('.env に AOAI_ENDPOINT を書くと使えます。');
      await page.getByTestId('settings-tab-llm-foundry').click();
      await expect(page.getByTestId('key-state-foundry')).toHaveText('設定済み');
      await expect(page.getByTestId('use-foundry')).toBeDisabled();
      await expect(page.getByTestId('settings-card-foundry')).toContainText('Azure ではサーバー側のフォールバックが使えません。');
      await expect(page.getByTestId('settings-llm-model')).toBeDisabled();

      // .env にエンドポイントなど（キーを除く AOAI_*）を書いて起動し直すと、値が出て使える
      fs.appendFileSync(path.join(s.dir, '.env'), AOAI_ENV_NO_KEY);
      await s.restartBackend();
      await page.reload();
      await tab(page, 'conn');
      await page.getByTestId('settings-tab-embedding-azure').click();
      await expect(page.getByTestId('endpoint-state-azure')).toHaveText('https://aoai-gw.example.com');
      await expect(page.getByTestId('api-version-azure')).toHaveText('2024-02-01');
      await expect(page.getByTestId('key-state-azure')).toHaveText('設定済み');
      // 使う前に、AOAI の接続を確かめられる（ヘッダーは使っている OpenAI の状態のまま）
      await page.getByTestId('conn-check-embedding').click();
      await expect(page.getByTestId('conn-state-embedding')).toHaveText('OK');
      await expect(page.getByTestId('conn-embedding')).toHaveText('未確認');
      await page.getByTestId('use-azure').click();
      await expect(footer(page)).toHaveText('埋め込みの接続先を「AOAI」に切り替えました。接続を確かめてください。');
      await expect(page.getByTestId('settings-active-embedding')).toHaveText('使用中：AOAI');
      await expect(page.getByTestId('settings-tab-embedding-azure')).toHaveText('AOAI（使用中）');
      await expect(page.getByTestId('header-embedding')).toHaveText('AOAI / text-embedding-3-small');
      await expect(page.getByTestId('conn-embedding')).toHaveText('OK');

      // AC-126 LLM の AOAI のタブでは、セレクトに AOAI_DEPLOYMENTS のデプロイが並ぶ
      await page.getByTestId('settings-tab-llm-foundry').click();
      await expect(page.getByTestId('settings-llm-model').locator('option')).toHaveText(['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5']);
      await expect(page.getByTestId('settings-llm-model')).toHaveValue('claude-opus-5');
      await expect(page.getByTestId('settings-frame-llm')).toContainText('AOAI_DEPLOYMENTS のデプロイから選びます。');
      await page.getByTestId('use-foundry').click();
      await expect(footer(page)).toHaveText('LLMの接続先を「AOAI」に切り替えました。接続を確かめてください。');
      await expect(page.getByTestId('settings-tab-llm-foundry')).toHaveText('AOAI（使用中）');
      await expect(page.getByTestId('header-llm-model')).toHaveText('AOAI / claude-opus-5');
      await page.getByTestId('settings-llm-model').selectOption('claude-sonnet-5');
      await expect(footer(page)).toHaveText('LLM のモデルを「claude-sonnet-5」に切り替えました。');
      await expect(page.getByTestId('header-llm-model')).toHaveText('AOAI / claude-sonnet-5');
      expect(fs.readFileSync(path.join(s.dir, '.env'), 'utf8')).toMatch(/^AOAI_DEPLOYMENT=claude-sonnet-5$/m);
      // Anthropic のタブでは Claude の 3 つが並ぶ
      await page.getByTestId('settings-tab-llm-anthropic').click();
      await expect(page.getByTestId('settings-llm-model').locator('option')).toHaveText(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
      await expect(page.locator('body')).not.toContainText('SECRET');
      await page.close();
    } finally {
      await s.stop();
    }
  });

  test('AC-51・AC-57 の未作成の表示／AC-59 接続できないときは「失敗」', async ({ browser }) => {
    const s = await new Stack('unbuilt-ui', 6, true).start();
    try {
      await s.api.post('/api/documents/ingest');
      await waitIdle(s.api);
      await s.api.post('/api/collections/flat_500/rebuild');
      await waitIdle(s.api);
      // 2 回目の呼び出しで失敗させる（接続の確認：埋め込みは通り、LLM が失敗する）
      await s.restartBackend({ FAKE_FAIL_AFTER: '1' });
      const page = await browser.newPage({ baseURL: s.webUrl, viewport: { width: 1280, height: 900 } });
      await page.goto('/');
      // コレクションの一覧：コレクションのモデルが出て、未作成は灰色
      await tab(page, 'coll');
      await expect(page.getByTestId('coll-row-flat_500')).toContainText('準備済み');
      await expect(page.getByTestId('coll-row-flat_500').getByTestId('coll-recorded')).toHaveText('text-embedding-3-small · 1536 次元');
      await expect(page.getByTestId('coll-row-am_leaf')).toHaveClass(/row-mute/);
      await expect(page.getByTestId('coll-row-am_leaf')).toContainText('未作成');
      // パイプラインの明細に理由
      await tab(page, 'method');
      await page.getByTestId('pipeline-toggle-flat_200').click();
      await expect(page.getByTestId('blocked-reason')).toHaveText('コレクション「flat_200」がまだ作成されていません。コレクションのタブで作成してください。');
      // データ管理：未作成は押せない
      await tab(page, 'db');
      await page.getByTestId('store-tab-Chroma').click();
      await expect(page.getByTestId('store-item-Chroma/am_leaf')).toBeDisabled();
      // 接続の確認の失敗（1 回目の埋め込みは通り、2 回目の LLM が失敗する）
      await tab(page, 'conn');
      await page.getByTestId('conn-check-embedding').click();
      await expect(page.getByTestId('conn-state-embedding')).toHaveText('OK');
      await page.getByTestId('conn-check-llm').click();
      await expect(page.getByTestId('conn-state-llm')).toHaveText('失敗');
      await expect(page.getByTestId('conn-message-llm')).toHaveText('LLM の呼び出しに失敗しました（FakeError: 500）。.env の接続情報を確かめてください。');
      await expect(page.getByTestId('conn-llm')).toHaveText('失敗');
      await expect(footer(page)).toHaveText('LLM の呼び出しに失敗しました（FakeError: 500）。.env の接続情報を確かめてください。');
      await expect(footer(page)).toHaveAttribute('data-kind', 'err');
      await expect(page.locator('footer')).toHaveCSS('background-color', 'rgb(246, 225, 217)');
      await page.close();
    } finally {
      await s.stop();
    }
  });

  test('AC-129 組に入る行には［作成］がなく「〈主〉と一緒に作成」が出る／AC-128 押した組の処理が待ちか実行中のあいだは、主の［作成］が押せない', async ({ browser }) => {
    const s = await new Stack('group-ui', 18, true).start();
    try {
      await s.api.post('/api/documents/ingest');
      await waitIdle(s.api);
      await s.api.post('/api/collections/md_500/rebuild');
      await waitIdle(s.api);
      await s.restartBackend({ FAKE_DELAY_MS: '100' });
      const page = await browser.newPage({ baseURL: s.webUrl, viewport: { width: 1280, height: 900 } });
      await page.goto('/');
      await tab(page, 'coll');
      for (const [c, primary] of [['am_leaf_fts', 'am_leaf'], ['am_nodes', 'am_leaf'], ['mr_parent', 'mr_reps']]) {
        await expect(page.getByTestId(`coll-with-${c}`)).toHaveText(`${primary} と一緒に作成`);
        await expect(page.getByTestId(`coll-rebuild-${c}`)).toHaveCount(0);
      }
      // FTS5 は主が作成済みなら単独で作れる
      await expect(page.getByTestId('coll-rebuild-md_500_fts')).toBeVisible();
      await expect(page.getByTestId('coll-with-md_500_fts')).toHaveCount(0);
      const btn = page.getByTestId('coll-rebuild-am_leaf');
      await btn.click();
      await expect(btn).toBeDisabled();
      await expect(btn).toHaveAttribute('title', '「am_leaf」の組は、すでに作成・再計算を受け付けています。処理のタブで終わるのを待ってください。');
      await expect(page.getByTestId('coll-rebuild-mr_reps')).toBeEnabled();
      await waitIdle(s.api);
      await expect(btn).toBeEnabled({ timeout: 10_000 });
      await expect(btn).toHaveText('再計算');
    } finally {
      await s.stop();
    }
  });
});

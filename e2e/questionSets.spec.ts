import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import type {
  ComparisonView, ContextView, EvaluationView, FsListView, JobLogView, JobView, QuestionSetDetailView, QuestionSetListView,
} from '../shared/types';
import { SQLITE } from './env';
import { hashDir, job, Stack, waitIdle } from './helpers';

// 評価セット（B-057）。別の組のデータ（Stack）で確かめ、ほかのテストの評価の記録を変えない
test.describe.configure({ mode: 'default' });

const errorOf = async (r: { json(): Promise<unknown> }) => ((await r.json()) as { error: string }).error;
const list = async (s: Stack) => (await (await s.api.get('/api/question-sets')).json()) as QuestionSetListView;
const detail = async (s: Stack, id: number) => (await (await s.api.get(`/api/question-sets/${id}`)).json()) as QuestionSetDetailView;
const byLabel = async (s: Stack, label: string) => (await list(s)).sets.find((x) => x.label === label);
/** 業務データ（BROWSE_ROOT/docs の 01_規程・05_お知らせ）を読み込み元に足して、corpus と一緒に登録する */
async function prepare(s: Stack): Promise<void> {
  for (const f of ['01_規程', '05_お知らせ']) expect((await s.api.post('/api/sources', { data: { kind: 'folder', path: path.join(s.dir, 'browse', 'docs', f) } })).status()).toBe(201);
  await s.api.post('/api/documents/ingest');
  await waitIdle(s.api);
  expect((await s.api.post('/api/collections/flat_500/rebuild')).status()).toBe(202);
  await waitIdle(s.api);
}
async function generate(s: Stack, body: Record<string, unknown>): Promise<JobView> {
  const r = await s.api.post('/api/question-sets/generate', { data: body });
  expect(r.status(), await r.text()).toBe(202);
  const { jobId } = await r.json();
  await waitIdle(s.api);
  return job(s.api, jobId);
}
async function evaluate(s: Stack, data: Record<string, unknown>) {
  const r = await s.api.post('/api/pipelines/flat_500/evaluations', { data });
  expect(r.status(), await r.text()).toBe(202);
  await waitIdle(s.api);
}

test.describe('評価セット', () => {
  test('AC-103 既定の評価セット／AC-104 CSV のインポート／AC-105 質問の作成／AC-100・AC-102 確定・新しい版・要確認／AC-101 同じ評価セット・文書の組だけを比べる／AC-106 直す・前後／AC-108 エクスポート', async () => {
    const s = await new Stack('qs-api', 10).start();
    const B = path.join(s.dir, 'browse');
    try {
      // AC-103 初めて起動すると corpus_golden_set 版 1（CSV・確定・48 問）がある
      let l = await list(s);
      expect(l.sets.map((x) => [x.label, x.origin, x.status, x.questionCount])).toEqual([['corpus_golden_set 版 1', 'CSV', '確定', 48]]);
      await prepare(s);
      l = await list(s);
      expect(l.sets[0].checkCount).toBe(0);
      const golden = l.sets[0].questionSetId;

      // 根拠の前後：PowerPoint の表の中の文も、文書の今の中身から見つかる（F3）
      const g = await detail(s, golden);
      const f3 = g.questions.find((q) => q.questionId === 'F3');
      expect(f3?.check).toBe('照合済み');
      const cx = (await (await s.api.get(`/api/question-sets/${golden}/questions/F3/context?evidence=0`)).json()) as ContextView;
      expect(cx.found).toBe(true);
      expect(cx.match).toBe('5 万円以上 10 万円未満');

      // 評価の実行には評価セットと文書の組が記録される
      await evaluate(s, {});
      let ev = (await (await s.api.get('/api/pipelines/flat_500/evaluation')).json()) as EvaluationView;
      expect(ev.runs[0].questionSetLabel).toBe('corpus_golden_set 版 1');
      expect(ev.runs[0].isCurrentCorpus).toBe(true);
      expect(ev.questions).toHaveLength(48);

      // AC-104 CSV のインポート。列が足りない CSV は断り、同じ名前は次の版。CSV は変わらない
      fs.writeFileSync(path.join(B, '列が足りない.csv'), '質問ID,質問の種類,質問\nA1,A 手順,どうする？\n');
      fs.copyFileSync(path.join(s.dir, 'eval', 'corpus_golden_set.csv'), path.join(B, 'corpus_golden_set.csv'));
      const before = hashDir(B)['corpus_golden_set.csv'];
      const fsv = (await (await s.api.get(`/api/fs?kind=csv&path=${encodeURIComponent(B)}`)).json()) as FsListView;
      expect(fsv.files.map((f) => f.name).sort()).toEqual(['corpus_golden_set.csv', '列が足りない.csv']);
      let r = await s.api.post('/api/question-sets/import', { data: { path: path.join(B, '列が足りない.csv') } });
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toBe('CSV をインポートできません：列「基礎の単元で答えられるか」がありません／列「正解の根拠」がありません／列「回答の要点」がありません／列「備考」がありません');
      r = await s.api.post('/api/question-sets/import', { data: { path: path.join(B, 'corpus_golden_set.csv') } });
      expect(r.status(), await r.text()).toBe(201);
      const g2 = (await r.json()) as QuestionSetDetailView;
      expect([g2.label, g2.status, g2.questionCount]).toEqual(['corpus_golden_set 版 2', '確定', 48]);
      expect(hashDir(B)['corpus_golden_set.csv']).toBe(before);

      // AC-105 質問の作成：名前が空は断る。24 問で 12 の種類が 2 問ずつ、使った文書に corpus が入らない
      r = await s.api.post('/api/question-sets/generate', { data: { name: ' ', total: 24 } });
      expect(r.status()).toBe(400);
      expect(await errorOf(r)).toBe('名前を入力してください。');
      const gj = await generate(s, { name: '下期', total: 24 });
      expect(gj.status, gj.message).toBe('完了');
      const logs = ((await (await s.api.get(`/api/jobs/${gj.jobId}/logs`)).json()) as JobLogView[]).map((x) => x.text).join('\n');
      expect(logs).toContain('下書きの評価セット「下期 版 1」 24 問');
      expect(logs).not.toContain('私用に使ってもよいですか');
      let d = await detail(s, (await byLabel(s, '下期 版 1'))!.questionSetId);
      expect([d.status, d.origin, d.autoDocs, d.questionCount]).toEqual(['下書き', 'LLM', true, 24]);
      expect(d.categories.every((c) => c.count === 2)).toBe(true);
      expect(d.docs.length).toBeGreaterThan(0);
      expect(d.docs.some((x) => x.startsWith('corpus/'))).toBe(false);
      // 下書きの根拠は、文書の今の中身で照らせる
      expect(d.questions.filter((q) => !q.category.startsWith('K')).every((q) => q.check === '照合済み')).toBe(true);

      // AC-102 K 未記載で答えがありそうなものは要確認。確定は断られ、［書かれていないと確かめた］で外れる
      const k1 = d.questions.find((q) => q.questionId === 'K1');
      expect(k1?.check).toBe('要確認');
      expect(k1?.kFound?.docId).toMatch(/^(01_規程|05_お知らせ|corpus)\//);
      expect(d.questions.find((q) => q.questionId === 'K2')?.check).toBe('答えなし（検索）');
      const id = d.questionSetId;
      r = await s.api.post(`/api/question-sets/${id}/confirm`);
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toContain('要確認の質問が 1 問あります（K1）');
      expect((await (await s.api.get(`/api/question-sets/${id}/questions/K1/context?evidence=k`)).json() as ContextView).found).toBe(true);
      d = (await (await s.api.post(`/api/question-sets/${id}/questions/K1/k-confirm`)).json()) as QuestionSetDetailView;
      expect(d.questions.find((q) => q.questionId === 'K1')?.check).toBe('確かめ済み');

      // AC-106 下書きの質問を直す・足す・消す。形の違う入力と重なる ID は断る
      const a1 = d.questions.find((q) => q.questionId === 'A1')!;
      r = await s.api.put(`/api/question-sets/${id}/questions/A1`, { data: { ...a1, evidence: [{ docId: a1.evidence[0].docId, quote: '' }] } });
      expect(r.status()).toBe(400);
      r = await s.api.post(`/api/question-sets/${id}/questions`, { data: { ...a1, questionId: 'A2' } });
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toBe('質問ID「A2」は、この評価セットにすでにあります。');
      r = await s.api.put(`/api/question-sets/${id}/questions/A1`, { data: { ...a1, question: '直した質問ですか。' } });
      expect(r.status()).toBe(200);
      r = await s.api.post(`/api/question-sets/${id}/questions`, { data: { ...a1, questionId: 'A9', evidence: [{ docId: a1.evidence[0].docId, quote: 'この文は文書にない' }] } });
      d = (await r.json()) as QuestionSetDetailView;
      expect(d.questions.find((q) => q.questionId === 'A9')?.check).toBe('要確認');
      expect(d.canConfirm).toBe(false);
      d = (await (await s.api.delete(`/api/question-sets/${id}/questions/A9`)).json()) as QuestionSetDetailView;
      expect(d.questions.find((q) => q.questionId === 'A1')?.question).toBe('直した質問ですか。');
      expect(d.canConfirm).toBe(true);

      // AC-100 下書きでは評価できない。確定すると変えられない。新しい版は版 2 の下書きで、版 1 は変わらない
      r = await s.api.post('/api/pipelines/flat_500/evaluations', { data: { questionSetId: id } });
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toBe('下書きの評価セットでは評価できません。［確定する］で確定してください。');
      d = (await (await s.api.post(`/api/question-sets/${id}/confirm`)).json()) as QuestionSetDetailView;
      expect(d.status).toBe('確定');
      r = await s.api.put(`/api/question-sets/${id}/questions/A1`, { data: { ...a1 } });
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toBe('確定した評価セットは変えられません。直すときは［編集］で下書きを作ってください。');
      r = await s.api.post(`/api/question-sets/${id}/versions`);
      expect(r.status()).toBe(201);
      const v2 = (await r.json()) as QuestionSetDetailView;
      expect([v2.label, v2.status, v2.questionCount]).toEqual(['下期 版 2', '下書き', 24]);
      expect((await detail(s, id)).status).toBe('確定');
      // 評価に使った評価セットは削除できない。使っていない下書きは削除できる
      r = await s.api.delete(`/api/question-sets/${golden}`);
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toBe('評価に使った評価セットは削除できません。評価の記録が残るためです。');
      expect((await s.api.delete(`/api/question-sets/${v2.questionSetId}`)).status()).toBe(204);

      // AC-101 比べるのは同じ評価セット・今の文書の組の実行だけ
      let cv = (await (await s.api.get(`/api/comparison?questionSetId=${id}`)).json()) as ComparisonView;
      expect(cv.all).toHaveLength(0);
      await evaluate(s, { questionSetId: id });
      cv = (await (await s.api.get(`/api/comparison?questionSetId=${id}`)).json()) as ComparisonView;
      expect(cv.all.map((x) => x.pipelineId)).toEqual(['flat_500']);
      expect(cv.questionSet?.label).toBe('下期 版 1');
      ev = (await (await s.api.get(`/api/pipelines/flat_500/evaluation?questionSetId=${id}`)).json()) as EvaluationView;
      expect(ev.questions).toHaveLength(24);
      expect(ev.runs.map((x) => x.questionSetLabel)).toEqual(['下期 版 1', 'corpus_golden_set 版 1']);

      // AC-102 正解の根拠の文書を削除すると要確認になり、その評価セットでは評価できない。文書の組も変わる
      expect((await s.api.delete(`/api/documents/${encodeURIComponent('corpus/様式集.pdf')}`)).status()).toBe(200);
      const gd = await detail(s, golden);
      expect(gd.questions.filter((q) => q.check === '要確認').map((q) => q.questionId)).toEqual(['A2', 'G2']);
      r = await s.api.post('/api/pipelines/flat_500/evaluations', { data: { questionSetId: golden } });
      expect(r.status()).toBe(422);
      expect(await errorOf(r)).toContain('評価セット「corpus_golden_set 版 1」に、要確認の質問が 2 問あります（A2・G2）');
      cv = (await (await s.api.get(`/api/comparison?questionSetId=${golden}`)).json()) as ComparisonView;
      expect(cv.all).toHaveLength(0);
      // 入れ直すと文書の組が戻り、前の実行がまた比べられる
      await s.api.post('/api/documents/ingest');
      await waitIdle(s.api);
      cv = (await (await s.api.get(`/api/comparison?questionSetId=${golden}`)).json()) as ComparisonView;
      expect(cv.all.map((x) => x.pipelineId)).toEqual(['flat_500']);

      // 詳しく設定する：選んだ文書と種類ごとの問題数で作る
      const pick = (await detail(s, id)).docs.slice(0, 2);
      const aj = await generate(s, { name: '手動', docIds: pick, counts: { 'A 手順': 1, 'K 未記載': 1 } });
      expect(aj.status, aj.message).toBe('完了');
      const m = await detail(s, (await byLabel(s, '手動 版 1'))!.questionSetId);
      expect([m.autoDocs, m.questionCount]).toEqual([false, 2]);
      r = await s.api.post('/api/question-sets/generate', { data: { name: 'x', docIds: [], counts: { 'A 手順': 1 } } });
      expect(r.status()).toBe(400);

      // AC-108 エクスポート：corpus_golden_set.csv と同じ列の CSV がダウンロードで返り、それをインポートすると同じ 48 問ができる。下書きもエクスポートできる
      r = await s.api.get(`/api/question-sets/${golden}/export`);
      expect(r.status()).toBe(200);
      expect(r.headers()['content-type']).toContain('text/csv');
      expect(r.headers()['content-disposition']).toBe("attachment; filename*=UTF-8''corpus_golden_set_v1.csv");
      const out = await r.body();
      expect([...out.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const lines = out.toString('utf8').slice(1).trim().split('\r\n');
      expect(lines[0]).toBe('質問ID,質問の種類,基礎の単元で答えられるか,質問,正解の根拠,回答の要点,備考');
      expect(lines).toHaveLength(49);
      fs.writeFileSync(path.join(B, 'corpus_golden_set_v1.csv'), out);
      r = await s.api.post('/api/question-sets/import', { data: { path: path.join(B, 'corpus_golden_set_v1.csv') } });
      expect(r.status(), await r.text()).toBe(201);
      const rt = (await r.json()) as QuestionSetDetailView;
      expect([rt.label, rt.status, rt.questionCount]).toEqual(['corpus_golden_set_v1 版 1', '確定', 48]);
      const cols = (x: QuestionSetDetailView) => x.questions.map((q) => [q.questionId, q.category, q.isBasic, q.question, q.points, q.evidence, q.note]);
      expect(cols(rt)).toEqual(cols(await detail(s, golden)));
      expect((await s.api.get(`/api/question-sets/${m.questionSetId}/export`)).status()).toBe(200);
      expect((await s.api.get('/api/question-sets/99999/export')).status()).toBe(404);
    } finally {
      await s.stop();
    }
  });

  test('AC-103 B-057 より前のデータベースでは、評価の実行が既定の評価セットに結び付く', async () => {
    const s = await new Stack('qs-migrate', 12).start();
    try {
      await s.api.post('/api/documents/ingest');
      await waitIdle(s.api);
      await s.api.post('/api/collections/flat_500/rebuild');
      await waitIdle(s.api);
      await evaluate(s, {});
      await s.stopBackend();
      // 評価セットの表を消し、評価の実行の評価セットを空にして、B-057 より前の形に近づける
      const db = path.join(s.dir, 'rag.db');
      const out = spawnSync(process.execPath, ['-e', `
        const D = require(${JSON.stringify(SQLITE)});
        const d = new D(${JSON.stringify(db)});
        d.pragma('foreign_keys = OFF');
        d.exec('UPDATE eval_runs SET question_set_id = NULL; DROP TABLE questions; DROP TABLE question_sets;');
      `], { encoding: 'utf8' });
      expect(out.status, out.stderr).toBe(0);
      await s.startBackend();
      const l = await list(s);
      expect(l.sets.map((x) => [x.label, x.runCount])).toEqual([['corpus_golden_set 版 1', 1]]);
      const ev = (await (await s.api.get('/api/pipelines/flat_500/evaluation')).json()) as EvaluationView;
      expect(ev.runs[0].questionSetLabel).toBe('corpus_golden_set 版 1');
      expect(ev.questions).toHaveLength(48);
    } finally {
      await s.stop();
    }
  });

  test('AC-127 基礎の問がない評価セットでは、基礎の問の正答率を「0.0%」ではなく「—」にする（記録済みの 0 も）', async () => {
    const s = await new Stack('qs-nobasic', 16).start();
    const B = path.join(s.dir, 'browse');
    try {
      await s.api.post('/api/documents/ingest');
      await waitIdle(s.api);
      await s.api.post('/api/collections/flat_500/rebuild');
      await waitIdle(s.api);
      // corpus_golden_set の「基礎の単元で答えられるか」をすべて「いいえ」にした評価セットを取り込む
      const csv = fs.readFileSync(path.join(s.dir, 'eval', 'corpus_golden_set.csv'), 'utf8').split('\n').map((l) => l.replace(/^([^,]*,[^,]*,)はい,/, '$1いいえ,')).join('\n');
      fs.writeFileSync(path.join(B, '基礎なし.csv'), csv);
      const r = await s.api.post('/api/question-sets/import', { data: { path: path.join(B, '基礎なし.csv') } });
      expect(r.status(), await r.text()).toBe(201);
      const id = ((await r.json()) as QuestionSetDetailView).questionSetId;
      await evaluate(s, { questionSetId: id });
      await evaluate(s, {});
      const check = async () => {
        const cmp = (await (await s.api.get(`/api/comparison?questionSetId=${id}`)).json()) as ComparisonView;
        expect(cmp.all[0].basicAccuracy).toBeNull();
        const row = cmp.table.find((t) => t.label === '基礎の問（正答率）');
        expect([row?.cells[0].value, row?.questionIds]).toEqual(['—', []]);
        const ev = (await (await s.api.get(`/api/pipelines/flat_500/evaluation?questionSetId=${id}`)).json()) as EvaluationView;
        expect(ev.kpis.find((k) => k.label === '正答率（基礎の問）')?.value).toBe('—');
        // 実行の一覧は新しい順。基礎の問がある既定の評価セットの実行は数値のまま
        expect(ev.runs.map((x) => x.basicAccuracy === null)).toEqual([false, true]);
      };
      await check();
      // B-073 より前に 0 で記録した評価も、表示は「—」
      await s.stopBackend();
      const out = spawnSync(process.execPath, ['-e', `
        const D = require(${JSON.stringify(SQLITE)});
        new D(${JSON.stringify(path.join(s.dir, 'rag.db'))}).prepare('UPDATE eval_runs SET basic_accuracy = 0 WHERE basic_accuracy IS NULL').run();
      `], { encoding: 'utf8' });
      expect(out.status, out.stderr).toBe(0);
      await s.startBackend();
      await check();
    } finally {
      await s.stop();
    }
  });
});

test.describe('評価セットの画面', () => {
  const tab = (page: Page, k: string) => page.getByTestId(`tab-${k}`).click();
  test('FR-35・FR-38・FR-39 パイプラインの評価のタブで質問を作り、K を確かめて確定し、根拠の前後を見る／FR-36 CSV をインポートする／FR-100 エクスポート／FR-31 評価セットを選ぶ／AC-109・AC-110・AC-116 評価セットの行から評価を実行し、評価した評価セットだけを比べる／AC-119 比較の評価セットを別に選ぶ', async ({ browser }) => {
    const s = await new Stack('qs-ui', 11, true).start();
    try {
      await prepare(s);
      // AC-116 で評価できるパイプラインを 2 つ以上にする（flat_500 と flat_200）
      expect((await s.api.post('/api/collections/flat_200/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      fs.copyFileSync(path.join(s.dir, 'eval', 'corpus_golden_set.csv'), path.join(s.dir, 'browse', '追加.csv'));
      const page = await browser.newPage({ baseURL: s.webUrl, viewport: { width: 1280, height: 900 } });
      await page.goto('/');
      await expect(page.getByTestId('tab-compare')).toHaveText('パイプラインの評価');
      await tab(page, 'compare');
      await expect(page.getByTestId('qs-row')).toHaveCount(1);
      await expect(page.getByTestId('qs-row').first()).toHaveAttribute('data-label', 'corpus_golden_set 版 1');
      await expect(page.getByTestId('cmp-qs')).toBeVisible();

      // 質問を作る：名前を入れると受け付けられ、LLM の呼び出しの目安が出る
      await page.getByTestId('qs-generate').click();
      await expect(page.getByTestId('qg-ok')).toBeDisabled();
      await expect(page.getByTestId('qg-calls')).toHaveText('15');
      await page.getByTestId('qg-name').fill('下期');
      await page.getByTestId('qg-ok').click();
      await expect(page.getByTestId('footer-message')).toContainText('処理を受け付けました');
      await waitIdle(s.api);
      const row = page.locator('[data-testid="qs-row"][data-label="下期 版 1"]');
      await expect(row.getByTestId('qs-status')).toHaveText('下書き');
      await expect(row.getByTestId('qs-check')).toHaveText('要確認 1');
      // AC-109 下書きの行の［評価を実行］は押せず、API でも断られる
      await expect(row.getByTestId('qs-run')).toBeDisabled();
      const draftId = (await byLabel(s, '下期 版 1'))!.questionSetId;
      expect((await s.api.post(`/api/question-sets/${draftId}/evaluations`, { data: { pipelineIds: ['flat_500'] } })).status()).toBe(422);
      await row.getByTestId('qs-open').click();
      await expect(page.getByTestId('qs-detail')).toBeVisible();
      await expect(page.getByTestId('qs-docs')).toContainText('自動で選んだ文書');
      await expect(page.getByTestId('qs-confirm')).toBeDisabled();
      await page.getByTestId('qs-k-confirm').click();
      await expect(page.locator('[data-testid="qs-question"][data-qid="K1"]').getByTestId('qs-question-check')).toHaveText('確かめ済み');
      await page.getByTestId('qs-confirm').click();
      await expect(page.getByTestId('qs-detail-status')).toHaveText('確定');
      await expect(page.getByTestId('qs-edit')).toHaveCount(0);
      // 根拠の前後：抜き出し文を含む段落が出る
      await page.getByTestId('qs-context').first().click();
      await expect(page.getByTestId('qs-context-dialog')).toBeVisible();
      await expect(page.getByTestId('qs-context-line').locator('mark')).not.toBeEmpty();
      await page.getByTestId('qs-context-dialog').getByRole('button', { name: '閉じる' }).click();
      await page.getByTestId('qs-back').click();

      // CSV をインポートする（フォルダーをたどるダイアログに CSV だけが出る）
      await page.getByTestId('qs-import').click();
      await page.locator('[data-testid="picker-file"][data-name="追加.csv"]').click();
      await expect(page.getByTestId('picker-selection')).toContainText('評価セット「追加」');
      await page.getByTestId('picker-ok').click();
      await expect(page.locator('[data-testid="qs-row"][data-label="追加 版 1"]')).toBeVisible();
      await expect(page.getByTestId('footer-message')).toContainText('（48 問・確定）としてインポートしました');
      // AC-108 エクスポート：行の［エクスポート］で、ダウンロードに「〈名前〉_v〈版〉.csv」が保存される
      const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="qs-row"][data-label="追加 版 1"]').getByTestId('qs-export').click()]);
      expect(dl.suggestedFilename()).toBe('追加_v1.csv');
      expect(fs.readFileSync((await dl.path())!, 'utf8').split('\r\n')[0]).toBe('\uFEFF質問ID,質問の種類,基礎の単元で答えられるか,質問,正解の根拠,回答の要点,備考');
      await expect(page.getByTestId('footer-message')).toContainText('評価セット「追加」版 1（48 問）を「追加_v1.csv」にエクスポートしました');

      // AC-110 まだ評価していない評価セットは、パイプラインの評価のセレクトに出ない
      const cmpQs = page.getByTestId('cmp-qs');
      await expect(cmpQs.locator('option:not([disabled])')).toHaveCount(0);
      await expect(cmpQs.locator('option')).toHaveText(['— 評価した評価セットがありません —']);
      await expect(page.getByTestId('compare-empty')).toBeVisible();
      // 評価セットの行の［評価を実行］で、選んだパイプラインを評価する
      const sid = (await byLabel(s, '下期 版 1'))!.questionSetId;
      expect((await s.api.post(`/api/question-sets/${sid}/evaluations`, { data: {} })).status()).toBe(400);
      expect((await s.api.post(`/api/question-sets/${sid}/evaluations`, { data: { pipelineIds: [] } })).status()).toBe(400);
      expect((await s.api.post(`/api/question-sets/${sid}/evaluations`, { data: { pipelineIds: ['flat_500', 'flat_500'] } })).status()).toBe(400);
      expect((await s.api.post(`/api/question-sets/${sid}/evaluations`, { data: { pipelineIds: ['flat_500', 'no_such'] } })).status()).toBe(404);
      const qsRow = page.locator('[data-testid="qs-row"][data-label="下期 版 1"]');
      const runRow = (id: string) => page.locator(`[data-testid="qs-run-row"][data-pipeline="${id}"]`);
      await qsRow.getByTestId('qs-run').click();
      await expect(page.getByTestId('qs-run-dialog')).toContainText('評価セット「下期」版 1（24 問）で評価します');
      // まだ評価していないので、評価できるものはすべて「未評価」で選ばれている
      await expect(runRow('flat_500').getByTestId('qs-run-state')).toHaveText('未評価');
      await expect(runRow('flat_500').locator('input')).toBeChecked();
      await page.getByTestId('qs-run-pick-none').click();
      await expect(page.getByTestId('qs-run-submit')).toBeDisabled();
      await runRow('flat_500').locator('input').check();
      await expect(page.getByTestId('qs-run-submit')).toHaveText('選んだ 1 件を評価');
      await page.getByTestId('qs-run-submit').click();
      await expect(page.getByTestId('footer-message')).toContainText('処理を受け付けました');
      await waitIdle(s.api);
      await expect(cmpQs.locator('option:not([disabled])')).toHaveText(['下期（版 1・24 問）']);
      await expect(cmpQs).toHaveValue(String(sid));
      await expect(page.locator('[data-testid="compare-all-row"][data-key="flat_500:flat_500"]')).toBeVisible();
      // AC-116 評価した後に開くと、その行は「評価済み」で選ばれておらず、ほかの評価できる行は「未評価」で選ばれている
      await qsRow.getByTestId('qs-run').click();
      await expect(runRow('flat_500').getByTestId('qs-run-state')).toHaveText(/^評価済み \d{4}-\d{2}-\d{2} \d{2}:\d{2}・\d+\.\d%$/);
      await expect(runRow('flat_500').locator('input')).not.toBeChecked();
      const enabled = page.locator('[data-testid="qs-run-row"]:has(input:not([disabled]))');
      await expect(runRow('flat_200').locator('input')).toBeEnabled();
      const readyN = await enabled.count();
      expect(readyN).toBeGreaterThan(1);
      await expect(page.getByTestId('qs-run-count')).toHaveText(`評価するパイプライン（${readyN - 1} 件を選択中）`);
      const other = (await enabled.evaluateAll((els) => els.map((e) => e.getAttribute('data-pipeline')))).find((id) => id !== 'flat_500')!;
      await expect(runRow(other).getByTestId('qs-run-state')).toHaveText('未評価');
      await expect(runRow(other).locator('input')).toBeChecked();
      // 評価済みの行と未評価の行を 1 つずつ選ぶと、2 件だけ受け付けられ、どちらも完了する（再評価でも前の記録は残る）
      await page.getByTestId('qs-run-pick-none').click();
      await runRow('flat_500').locator('input').check();
      await runRow(other).locator('input').check();
      await expect(page.getByTestId('qs-run-dialog')).toContainText('うち 1 件は評価済みで、再評価になります');
      await page.getByTestId('qs-run-submit').click();
      await expect(page.getByTestId('footer-message')).toContainText('「下期 版 1」で 2 件のパイプラインの評価を受け付けました');
      await waitIdle(s.api);
      const allJobs = async () => (await (await s.api.get(`/api/jobs?kind=${encodeURIComponent('評価')}`)).json()) as JobView[];
      expect((await allJobs()).filter((j) => j.questionSetId === sid).map((j) => j.status)).toEqual(Array(3).fill('完了'));
      expect((await byLabel(s, '下期 版 1'))!.runCount).toBe(3);
      // AC-109 ［すべて選ぶ］→［選んだ n 件を評価］は、評価できるパイプラインの数だけ処理を受け付け、すべて完了する
      const goldenRow = page.locator('[data-testid="qs-row"][data-label="corpus_golden_set 版 1"]');
      await goldenRow.getByTestId('qs-run').click();
      // パイプラインの一覧を読み終えてから選ぶ
      await expect(enabled).toHaveCount(readyN);
      // まだ評価していないので、開いたときにすべて選ばれていて［すべて選ぶ］は押せない。解除してから選び直す
      await expect(page.getByTestId('qs-run-pick-all')).toBeDisabled();
      await page.getByTestId('qs-run-pick-none').click();
      await page.getByTestId('qs-run-pick-all').click();
      const submit = page.getByTestId('qs-run-submit');
      await expect(submit).toHaveText(`選んだ ${readyN} 件を評価`);
      const ready = readyN;
      const before = (await byLabel(s, 'corpus_golden_set 版 1'))!.runCount;
      await submit.click();
      await expect(page.getByTestId('footer-message')).toContainText(`「corpus_golden_set 版 1」で ${ready} 件のパイプラインの評価を受け付けました`);
      await waitIdle(s.api);
      const goldenId = (await byLabel(s, 'corpus_golden_set 版 1'))!.questionSetId;
      expect((await allJobs()).filter((j) => j.questionSetId === goldenId).map((j) => j.status)).toEqual(Array(ready).fill('完了'));
      expect((await byLabel(s, 'corpus_golden_set 版 1'))!.runCount).toBe(before + ready);
      await expect(cmpQs.locator('option:not([disabled])')).toHaveText(['corpus_golden_set（版 1・48 問）', '下期（版 1・24 問）']);
      await cmpQs.selectOption({ label: '下期（版 1・24 問）' });
      // AC-119 比較の評価セットは、パイプラインの評価のセレクトとは別に選ぶ（評価を実行した後は、どちらもその評価セットになる）
      const cmp2Qs = page.getByTestId('cmp2-qs');
      const choices = page.locator('[data-testid^="compare-choice-"]');
      await expect(cmp2Qs).toHaveValue(String(goldenId));
      await expect(cmp2Qs.locator('option:not([disabled])')).toHaveText(['corpus_golden_set（版 1・48 問）', '下期（版 1・24 問）']);
      await expect(page.getByTestId('compare-all-row')).toHaveCount(2);
      await expect(choices).toHaveCount(ready);
      await cmp2Qs.selectOption({ label: '下期（版 1・24 問）' });
      await expect(choices).toHaveCount(2);
      await expect(page.getByTestId('compare-all-row')).toHaveCount(2);
      await expect(cmpQs).toHaveValue(String(sid));
      await cmpQs.selectOption({ label: 'corpus_golden_set（版 1・48 問）' });
      await expect(page.getByTestId('compare-all-row')).toHaveCount(ready);
      await expect(choices).toHaveCount(2);
      await expect(cmp2Qs).toHaveValue(String(sid));
      await cmpQs.selectOption({ label: '下期（版 1・24 問）' });
      await tab(page, 'method');
      await page.getByTestId('pipeline-toggle-flat_500').click();
      await page.getByTestId('open-eval').click();
      await expect(page.getByTestId('ev-qs')).toHaveValue(String((await byLabel(s, '下期 版 1'))!.questionSetId));
      await expect(page.getByTestId('eval-lead')).toContainText('「下期 版 1」の 24 問すべてで測り');
      await page.getByTestId('run-eval').click();
      await waitIdle(s.api);
      await expect(page.getByTestId('run-qs').first()).toHaveText('下期 版 1');
      await page.close();
    } finally {
      await s.stop();
    }
  });
});

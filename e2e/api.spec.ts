import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type APIRequestContext, expect, test } from '@playwright/test';
import type {
  AskResult, ChunkCountView, CollectionListView, CollectionPreview, ComparisonView, ConnectionCheckResult, DocumentSourceView, EvaluationView, FsListView, JobLogView, JobView,
  PipelineDetailView, PipelineRowView, SettingsView, StatusView, StoreContentView, StoreTreeView,
} from '../shared/types';
import { APP_SYSTEM, portOf, TEST_SYSTEM } from '../shared/ports';
import { AOAI_ENV, AOAI_ENV_NO_KEY, AOAI_SECRET, FAKE_SECRET, MAIN, ROOT, SQLITE } from './env';
import { buildAll, chunkCount, documents, hashDir, job, sleep, Stack, waitIdle } from './helpers';

// 1 つの一時のデータを、上から順に使う（処理は 1 件ずつのため並べて動かさない）
test.describe.configure({ mode: 'default' });

const BASE = `http://127.0.0.1:${portOf(TEST_SYSTEM, 'backend')}`;
let api: APIRequestContext;
let corpusHashes: Record<string, string>;
let evalHash: string;

const ask = async (pipelineId: string, question: string, collectionId?: string) =>
  api.post(`/api/pipelines/${pipelineId}/ask`, { data: { question, ...(collectionId ? { collectionId } : {}) } });
const askOk = async (pipelineId: string, question: string, collectionId?: string): Promise<AskResult> => {
  const r = await ask(pipelineId, question, collectionId);
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
};
const errorOf = async (r: Awaited<ReturnType<APIRequestContext['get']>>) => ((await r.json()) as { error: string }).error;
const evaluate = async (pipelineId: string, collectionId?: string): Promise<number> => {
  const r = await api.post(`/api/pipelines/${pipelineId}/evaluations`, { data: collectionId ? { collectionId } : {} });
  expect(r.status(), await r.text()).toBe(202);
  const { jobId } = await r.json();
  await waitIdle(api);
  expect((await job(api, jobId)).status).toBe('完了');
  return jobId;
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ baseURL: BASE });
  corpusHashes = hashDir(MAIN.corpus);
  evalHash = hashDir(path.dirname(MAIN.evalPath))['corpus_golden_set.csv'];
});
test.afterAll(async () => { await api.dispose(); });

test('準備：文書を投入する（コレクションはまだ作らない）', async () => {
  const r = await api.post('/api/documents/ingest');
  expect(r.status()).toBe(202);
  await waitIdle(api);
  const d = await documents(api);
  expect(d.summary.registered).toBe(30);
});

test('AC-10 必要なコレクションが未作成のパイプラインでは、質問・評価が 422 と MSG-E22 で断られる', async () => {
  const msg = 'コレクション「am_leaf」がまだ作成されていません。コレクションのタブで作成してください。';
  let r = await ask('auto_merging', '棚卸しの流れは？');
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe(msg);
  r = await api.post('/api/pipelines/auto_merging/evaluations', { data: {} });
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe(msg);
  // 使用中のパイプラインを切り替える API はなくした（B-041）
  r = await api.put('/api/settings/active-pipeline', { data: { pipelineId: 'flat_500', collectionId: 'flat_500' } });
  expect(r.status()).toBe(404);
});

test('AC-50（前半）振り分け先の準備ができていないとき、router の準備は「コレクション未作成」', async () => {
  const rows = (await (await api.get('/api/pipelines')).json()) as PipelineRowView[];
  expect(rows.find((x) => x.pipelineId === 'router')?.readiness).toBe('コレクション未作成');
});

test('準備：すべてのコレクションを作る', async () => {
  await buildAll(api);
  const list = (await (await api.get('/api/collections')).json()) as CollectionListView;
  expect(list.collections.filter((c) => c.readiness !== '準備済み').map((c) => c.collectionId)).toEqual([]);
});

test('AC-03 質問の応答に根拠が 1 件以上あり、各根拠に順位・文書・見出しのパス・抜粋（200 字まで）・スコアがある', async () => {
  const a = await askOk('flat_500', 'ノートPCをなくしたら最初に何をする？');
  expect(a.sources.length).toBeGreaterThan(0);
  a.sources.forEach((s, i) => {
    expect(s.rank).toBe(i + 1);
    expect(s.docName).not.toBe('');
    expect(typeof s.headingPath).toBe('string');
    expect(s.excerpt.length).toBeGreaterThan(0);
    expect(s.excerpt.replace(/…$/, '').length).toBeLessThanOrEqual(200);
    expect(typeof s.score).toBe('number');
  });
});

test('AC-38 flat_500 には txt の 8 文書だけが入り、根拠が 5 件で見出しのパスが「—」', async () => {
  const v = (await (await api.get('/api/collections/chunk-counts')).json()) as ChunkCountView;
  const i = v.columns.indexOf('flat_500');
  const withChunks = v.rows.filter((r) => (r.counts[i] ?? 0) > 0);
  expect(withChunks.length).toBe(8);
  expect(withChunks.every((r) => r.docType === 'txt')).toBe(true);
  const a = await askOk('flat_500', '共用のノートPCはいつまでに申請しますか。');
  expect(a.sources.length).toBe(5);
  expect(a.sources.every((s) => s.headingPath === '—')).toBe(true);
});

test('AC-39 files_500 に 30 文書のチャンクが入る', async () => {
  const v = (await (await api.get('/api/collections/chunk-counts')).json()) as ChunkCountView;
  const i = v.columns.indexOf('files_500');
  expect(v.rows.filter((r) => (r.counts[i] ?? 0) > 0).length).toBe(30);
});

test('AC-40 md_500 のチャンクの先頭に [文書の題名 > 見出しのパス] が付き、根拠の「見出しのパス」に出る。txt は題名だけ', async () => {
  const a = await askOk('flat_md', '備品貸出規程の繁忙期の例外は？');
  // 根拠の見出しのパスは「題名」か「題名 > 見出し…」
  for (const src of a.sources) expect(src.headingPath.startsWith(src.docName.replace(/\.[a-z]+$/, '')), src.headingPath).toBe(true);
  const txt = a.sources.find((x) => x.docName.endsWith('.txt'));
  if (txt) expect(txt.headingPath).toBe(txt.docName.replace(/\.txt$/, ''));
  const nodes = (await (await api.get(`/api/stores/SQLite3/nodes`)).json()) as StoreContentView;
  expect(nodes.columns).toContain('text');
  const db = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    const rows = d.prepare("select n.text, d.doc_type, d.title from nodes n join documents d on d.doc_id = n.doc_id where n.collection_id = 'md_500'").all();
    const bad = rows.filter(r => !r.text.startsWith('[' + r.title + (r.doc_type === 'txt' ? ']' : '')));
    const txtBad = rows.filter(r => r.doc_type === 'txt' && !r.text.startsWith('[' + r.title + ']'));
    const docx = d.prepare("select count(*) c, sum(n.heading_path like '%>%' or n.heading_path <> '') h from nodes n join documents d on d.doc_id = n.doc_id where n.collection_id = 'md_500' and d.doc_type = 'docx'").get();
    const deep = d.prepare("select count(*) c from nodes n join documents d on d.doc_id = n.doc_id where n.collection_id = 'md_500' and d.doc_type = 'docx' and n.text like '%' || d.title || ' > %'").get();
    console.log(JSON.stringify({ n: rows.length, bad: bad.length, txtBad: txtBad.length, docx: docx.c, withHeading: docx.h, deep: deep.c }));
  `], { encoding: 'utf8' });
  const res = JSON.parse(db.stdout.trim().split('\n').pop() as string);
  expect(res.n).toBeGreaterThan(0);
  expect(res.bad).toBe(0);
  expect(res.txtBad).toBe(0);
  // Word のチャンクの大半に見出しのパスが付く
  expect(res.withHeading / res.docx).toBeGreaterThan(0.8);
  expect(res.deep / res.docx).toBeGreaterThan(0.8);
});

test('AC-08 第 2 版と第 3 版がともに利用中のとき、md_filter で今日の時点の質問をすると、根拠に第 2 版が出ない', async () => {
  const d = await documents(api);
  expect(d.documents.find((x) => x.name === '備品貸出規程（第2版）.pdf')?.status).toBe('利用中');
  expect(d.documents.find((x) => x.name === '備品貸出規程（第3版）.docx')?.status).toBe('利用中');
  for (const q of ['ノートPCの貸出期間の上限は何日ですか。', '共用備品の貸出期間は、何回まで延長できますか。', '備品貸出規程の貸出期間の上限は？']) {
    const a = await askOk('md_filter', q);
    expect(a.sources.some((s) => s.docName === '備品貸出規程（第2版）.pdf')).toBe(false);
  }
});

test('AC-41 時点を含む質問では、その時点で有効な備品貸出規程（第 2 版）だけが根拠に出る', async () => {
  const a = await askOk('md_filter', '2025年10月時点の、ノートPCの貸出期間の上限は？');
  const kitei = a.sources.filter((s) => s.docName.startsWith('備品貸出規程'));
  expect(kitei.length).toBeGreaterThan(0);
  expect(kitei.every((s) => s.docName === '備品貸出規程（第2版）.pdf')).toBe(true);
});

test('AC-42 管理番号「NG-LG-0017」を含む質問で、その番号を含むチャンクが根拠の 5 件に入る（hybrid）', async () => {
  const a = await askOk('hybrid', '備品に貼ってある管理番号が NG-LG-0017 でした。どこの何の備品ですか。');
  expect(a.sources.length).toBe(5);
  expect(a.sources.some((s) => s.excerpt.includes('NG-LG-0017'))).toBe(true);
});

test('AC-43 hybrid_rerank は LLM の呼び出しが 2 回で、根拠が採点の順に 5 件並ぶ', async () => {
  const a = await askOk('hybrid_rerank', '貸出期間の延長ができないのは、どんなときですか。');
  expect(a.llmCalls).toBe(2);
  expect(a.sources.length).toBe(5);
  const scores = a.sources.map((s) => s.score);
  expect([...scores].sort((x, y) => y - x)).toEqual(scores);
});

test('AC-44 parent_child の根拠は親の節で、同じ親は 1 回だけ、最大 4 件', async () => {
  const a = await askOk('parent_child', '情報機器を社外に持ち出すとき、持ち出しの申請を省いてよいのはどんなときですか。');
  expect(a.sources.length).toBeGreaterThan(0);
  expect(a.sources.length).toBeLessThanOrEqual(4);
  const keys = a.sources.map((s) => `${s.docName}|${s.headingPath}|${s.excerpt}`);
  expect(new Set(keys).size).toBe(keys.length);
});

test('AC-45 auto_merging は、半分以上ヒットした節の葉を節（章）にまとめ、根拠の合計が 6,000 字を超えない', async () => {
  const a = await askOk('auto_merging', '棚卸しは、準備から報告まで、どのような流れで行いますか。');
  expect(a.sources.length).toBeGreaterThan(0);
  // 根拠に節以上（見出しのパスを持つ親）が含まれ、元の葉 20 件より少なくなっている
  expect(a.sources.length).toBeLessThan(20);
  const full = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    console.log(JSON.stringify(d.prepare("select kind, count(*) c from nodes where collection_id in ('am_leaf','am_nodes') group by kind").all()));
  `], { encoding: 'utf8' });
  const kinds = JSON.parse(full.stdout.trim().split('\n').pop() as string) as { kind: string; c: number }[];
  expect(kinds.map((k) => k.kind).sort()).toEqual(expect.arrayContaining(['chapter', 'leaf', 'section']));
  expect(a.tokens).toBeGreaterThan(0);
  // 回答に渡した根拠（抜粋は 200 字に切っている）の件数と長さの上限
  expect(a.sources.reduce((n, s) => n + s.excerpt.length, 0)).toBeLessThanOrEqual(6000);
});

test('AC-46 mr_reps に要約と想定質問（表のある親には表の解説）が入り、根拠は原文の親が出る', async () => {
  const q = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    console.log(JSON.stringify(d.prepare("select rep_kind k, count(*) c from nodes where collection_id = 'mr_reps' group by rep_kind").all()));
  `], { encoding: 'utf8' });
  const kinds = Object.fromEntries((JSON.parse(q.stdout.trim().split('\n').pop() as string) as { k: string; c: number }[]).map((x) => [x.k, x.c]));
  expect(kinds.summary).toBeGreaterThan(0);
  expect(kinds.question).toBeGreaterThan(0);
  expect(kinds.table).toBeGreaterThan(0);
  const a = await askOk('multi_rep', '家で使うヘッドセットを、ずっと借りっぱなしにできますか。');
  expect(a.sources.length).toBeGreaterThan(0);
  expect(a.sources.every((s) => s.docName.match(/\.(txt|docx|xlsx|pptx|pdf)$/))).toBe(true);
  expect(a.sources.some((s) => /とは？$/.test(s.excerpt))).toBe(false);
});

test('AC-47 表のテーブルの行数が Excel と一致し、表の質問は SELECT 文と結果の行が根拠に出る', async () => {
  const xl = (await (await api.get('/api/stores/SQLite3/xl_tables')).json()) as StoreContentView;
  const sheetCol = xl.columns.indexOf('sheet_name');
  const countCol = xl.columns.indexOf('row_count');
  const row = xl.data.find((r) => r[sheetCol] === '更新基準');
  expect(row, JSON.stringify(xl.data.map((r) => r[sheetCol]))).toBeTruthy();
  expect(Number(row?.[countCol])).toBe(19);
  const a = await askOk('routed_sql', 'データの消去が要る備品をすべて挙げてください。');
  expect(a.route).toContain('表');
  expect(a.sources.some((s) => /SELECT/i.test(s.excerpt))).toBe(true);
});

test('AC-48 raptor_nodes に葉と要約の階層が入り、根拠に階層が出る', async () => {
  const q = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    console.log(JSON.stringify(d.prepare("select max(level) m, sum(kind = 'summary') s, sum(kind = 'leaf') l from nodes where collection_id = 'raptor_nodes'").get()));
  `], { encoding: 'utf8' });
  const r = JSON.parse(q.stdout.trim().split('\n').pop() as string);
  expect(r.m).toBeGreaterThan(0);
  expect(r.s).toBeGreaterThan(0);
  expect(r.l).toBeGreaterThan(0);
  const a = await askOk('raptor', 'ノートPCを購入してから廃棄するまでに必要な手続きを、順に挙げてください。');
  expect(a.sources.length).toBeGreaterThan(0);
  expect(a.sources.length).toBeLessThanOrEqual(8);
  expect(a.sources.every((s) => s.headingPath.length > 0)).toBe(true);
});

// B-032：改善 7 以降に引き継いだハイブリッド検索
const sqlJson = (sql: string) => {
  const r = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    console.log(JSON.stringify(d.prepare(${JSON.stringify(sql)}).all()));
  `], { encoding: 'utf8' });
  return JSON.parse(r.stdout.trim().split('\n').pop() as string) as Record<string, unknown>[];
};
const docsWith = (collectionId: string, code: string) =>
  sqlJson(`select distinct doc_id d from nodes where collection_id = '${collectionId}' and text like '%${code}%'`).map((x) => String(x.d).replace(/^corpus\//, ''));
const ftsHits = (fts: string, code: string) => sqlJson(`select count(*) n from ${fts} where ${fts} match '"${code}"'`)[0].n as number;

test('AC-73 型番「QL-820NWB」を含む質問（G4）で、その型番を含む葉がキーワード検索の候補に入り、根拠に出る（auto_merging）', async () => {
  expect(ftsHits('am_leaf_fts', 'QL-820NWB')).toBeGreaterThan(0);
  const docs = docsWith('am_leaf', 'QL-820NWB');
  expect(docs.length).toBeGreaterThan(0);
  const a = await askOk('auto_merging', 'QL-820NWB を廃棄するとき、廃棄方法の区分はどれですか。');
  expect(a.sources.some((s) => docs.includes(s.docName)), JSON.stringify(a.sources.map((s) => s.docName))).toBe(true);
});

test('AC-74 管理番号「NG-LG-0017」を含む質問（G1）で、その番号を含む親が根拠に出る（multi_rep）', async () => {
  expect(ftsHits('mr_parent_fts', 'NG-LG-0017')).toBeGreaterThan(0);
  const docs = docsWith('mr_parent', 'NG-LG-0017');
  expect(docs.length).toBeGreaterThan(0);
  const a = await askOk('multi_rep', '備品に貼ってある管理番号が NG-LG-0017 でした。どこの何の備品ですか。');
  expect(a.sources.length).toBeLessThanOrEqual(4);
  expect(a.sources.some((s) => docs.includes(s.docName)), JSON.stringify(a.sources.map((s) => s.docName))).toBe(true);
});

test('AC-75 契約番号「C-2025-03」を含む質問（G3）で、その番号を含む葉が根拠に出る（raptor）', async () => {
  expect(ftsHits('raptor_nodes_fts', 'C-2025-03')).toBeGreaterThan(0);
  const a = await askOk('raptor', '契約番号 C-2025-03 は、どの業者との、何の契約ですか。');
  expect(a.sources.length).toBeLessThanOrEqual(8);
  expect(a.sources.some((s) => s.excerpt.includes('C-2025-03')), JSON.stringify(a.sources.map((s) => s.excerpt.slice(0, 40)))).toBe(true);
});

test('AC-77 auto_merging・multi_rep・raptor は LLM の呼び出しが 2 回で、根拠が採点の順に並ぶ', async () => {
  for (const id of ['auto_merging', 'multi_rep', 'raptor']) {
    const a = await askOk(id, '貸出期間の延長ができないのは、どんなときですか。');
    expect(a.llmCalls, id).toBe(2);
    expect(a.sources.length, id).toBeGreaterThan(0);
    const scores = a.sources.map((s) => s.score);
    expect([...scores].sort((x, y) => y - x), id).toEqual(scores);
  }
});

// B-033：改善 7 以降も、質問の時点で有効な版に絞る
const V2 = '備品貸出規程（第2版）.pdf';
const kiteiOf = (a: AskResult) => a.sources.filter((s) => s.docName.startsWith('備品貸出規程'));

test('AC-111 auto_merging・multi_rep・raptor で今日の時点の質問をすると、根拠に第 2 版が出ず、2025年10月時点の質問では第 2 版だけが出る', async () => {
  // 第 2 版の葉・表現は、廃止日を持って残っている（旧版を消さない。BR-08）
  for (const c of ['am_leaf', 'mr_reps', 'raptor_nodes']) {
    const r = sqlJson(`select count(*) n, sum(effective_to is not null) t from nodes where collection_id = '${c}' and doc_id = 'corpus/${V2}'`)[0];
    expect(Number(r.n), c).toBeGreaterThan(0);
    expect(Number(r.t), c).toBe(Number(r.n));
  }
  // raptor の要約は、今の版の葉だけから作る
  expect(sqlJson(`select count(*) n from nodes s join nodes l on l.parent_id = s.node_id where s.collection_id = 'raptor_nodes' and l.doc_id = 'corpus/${V2}'`)[0].n).toBe(0);
  let pastKitei = 0;
  for (const id of ['auto_merging', 'multi_rep', 'raptor']) {
    for (const q of ['ノートPCの貸出期間の上限は何日ですか。', '共用備品の貸出期間は、何回まで延長できますか。', '備品貸出規程の貸出期間の上限は？']) {
      const a = await askOk(id, q);
      expect(a.sources.some((s) => s.docName === V2), `${id}：${q}`).toBe(false);
    }
    const past = await askOk(id, '2025年10月時点の、ノートPCの貸出期間の上限は？');
    expect(kiteiOf(past).every((s) => s.docName === V2), `${id}：${JSON.stringify(kiteiOf(past).map((s) => s.docName))}`).toBe(true);
    pastKitei += kiteiOf(past).length;
  }
  // 根拠に規程が出るかは検索の当たり外れ（仮の AI の multi_rep は、キーワードの候補との RRF で押し出されうる）なので、どれかで第 2 版が出ればよい
  expect(pastKitei).toBeGreaterThan(0);
});

test('AC-112 graphrag の局所の質問の根拠に、第 2 版の節から抜き出した関係が出ない', async () => {
  // 第 2 版の節から抜き出した関係は、グラフに残っている
  expect(Number(sqlJson(`select count(*) n from graph_relations r join nodes n on n.node_id = r.node_id where n.doc_id = 'corpus/${V2}'`)[0].n)).toBeGreaterThan(0);
  for (const q of ['ノートPCの貸出期間の上限は何日ですか。', '共用備品の貸出期間は、何回まで延長できますか。']) {
    const a = await askOk('graphrag', q);
    expect(a.route).toContain('局所');
    expect(a.sources.some((s) => s.docName === V2), q).toBe(false);
  }
  const past = await askOk('graphrag', '2025年10月時点の、ノートPCの貸出期間の上限は？');
  expect(kiteiOf(past).every((s) => s.docName === V2), JSON.stringify(kiteiOf(past).map((s) => s.docName))).toBe(true);
});

test('AC-49 エンティティ・関係・コミュニティの要約が作られ、判定と根拠が出る', async () => {
  for (const t of ['graph_entities', 'graph_relations', 'graph_communities']) {
    const v = (await (await api.get(`/api/stores/SQLite3/${t}`)).json()) as StoreContentView;
    expect(v.rows, t).toBeGreaterThan(0);
  }
  const local = await askOk('graphrag', '紛失報告書はどこに出し、その後、経理部は何をしますか。');
  expect(local.route).toContain('局所');
  expect(local.sources.length).toBeGreaterThan(0);
  const global = await askOk('graphrag', '備品管理の全体の流れをまとめてください。');
  expect(global.route).toContain('全体');
  expect(global.sources.length).toBeGreaterThan(0);
});

test('AC-50（後半）router は回答に振り分け先のパイプラインを出す', async () => {
  const rows = (await (await api.get('/api/pipelines')).json()) as PipelineRowView[];
  expect(rows.find((x) => x.pipelineId === 'router')?.readiness).toBe('利用可');
  const a = await askOk('router', 'データの消去が要る備品をすべて挙げてください。');
  expect(a.route).toContain('routed_sql');
  const b = await askOk('router', '会社のノートPCをなくしたとき、最初に何をしますか。');
  expect(b.route).toContain('parent_child');
});

test('AC-14 md_500 と同じ設定では「「md_500」はすでにあります。」で断られる', async () => {
  const r = await api.post('/api/collections', { data: { load: 'converted', split: 'heading', size: 500, meta: true, fts: true } });
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('「md_500」はすでにあります。');
});

test('AC-15 txt のみ・見出しで節では MSG-E31 で断られる', async () => {
  const r = await api.post('/api/collections', { data: { load: 'txt', split: 'heading', size: 1000, meta: false, fts: false } });
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('見出しで分割するには、txt 以外の文書を読み込む必要があります。');
});

test('AC-20 大きさ 300 字・空の質問・1,001 字の質問は 400 で断られる', async () => {
  expect((await api.post('/api/collections', { data: { load: 'converted', split: 'para', size: 300, meta: false, fts: false } })).status()).toBe(400);
  expect((await api.get('/api/collections/preview?load=converted&split=para&size=300&meta=false&fts=false')).status()).toBe(400);
  let r = await ask('flat_500', '   ');
  expect(r.status()).toBe(400);
  expect(await errorOf(r)).toBe('質問を入力してください。');
  r = await ask('flat_500', 'あ'.repeat(1001));
  expect(r.status()).toBe(400);
  expect(await errorOf(r)).toBe('質問は 1,000 字までで入力してください。');
  expect((await ask('flat_500', 'あ'.repeat(1000))).status()).toBe(200);
});

test('AC-21 存在しないパイプライン・コレクション・文書・処理の指定は 404 と MSG-E06', async () => {
  const msg = '対象のデータが見つかりません。画面を再読み込みしてください。';
  for (const r of [
    await ask('no_such', '質問'),
    await api.post('/api/collections/no_such/rebuild'),
    await api.delete(`/api/documents/${encodeURIComponent('corpus/ない.txt')}`),
    await api.get('/api/jobs?pipelineId=no_such'),
    await api.get('/api/pipelines/no_such'),
  ]) {
    expect(r.status()).toBe(404);
    expect(await errorOf(r)).toBe(msg);
  }
});

test('AC-12 corpus_golden_set.csv を読むのは questionSets.ts だけで、評価セットの表は評価・評価セットの処理だけが参照し、pipelines/ は参照しない', async () => {
  const files: { rel: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.ts$/.test(f)) files.push({ rel: path.relative(path.join(ROOT, 'backend/src'), p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(path.join(ROOT, 'backend/src'));
  expect(files.filter((f) => f.text.includes('corpus_golden_set.csv')).map((f) => f.rel)).toEqual(['questionSets.ts']);
  const tables = files.filter((f) => /question_sets|questionsOf|evidenceJson|pointsJson/.test(f.text)).map((f) => f.rel).sort();
  expect(tables).toEqual(['db.ts', 'eval.ts', 'questionSets.ts', 'store.ts']);
  expect(files.filter((f) => f.rel.startsWith('pipelines/') && /questionSets|question_sets|questionsOf/.test(f.text))).toEqual([]);
});

test('AC-16 データ管理の API は取得だけで、API キーの値が応答に含まれない', async () => {
  const tree = (await (await api.get('/api/stores')).json()) as StoreTreeView;
  expect(tree.stores.map((s) => s.store)).toEqual(['ファイル', 'SQLite3', 'Chroma', '環境変数']);
  const env = await (await api.get(`/api/stores/${encodeURIComponent('環境変数')}/.env`)).text();
  expect(env).not.toContain(FAKE_SECRET);
  expect(env).not.toContain('DO-NOT-LEAK');
  expect(env).toContain('ANTHROPIC_API_KEY');
  for (const m of ['post', 'put', 'delete'] as const) {
    expect((await api[m]('/api/stores/SQLite3/documents')).status()).toBe(404);
  }
  const all = JSON.stringify(await (await api.get('/api/status')).json()) + JSON.stringify(tree);
  expect(all).not.toContain('DO-NOT-LEAK');
});

test('AC-24 未登録・利用中（要再登録）の文書がないとき、投入は MSG-E11 で断られ、処理を受け付けない', async () => {
  const before = ((await (await api.get('/api/jobs')).json()) as JobView[]).length;
  const r = await api.post('/api/documents/ingest');
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('投入する文書はありません（未登録・利用中（要再登録）の文書がありません）。');
  expect(((await (await api.get('/api/jobs')).json()) as JobView[]).length).toBe(before);
});

test('AC-23 未登録・利用中（要再登録）の文書だけが作成済みのすべてのコレクションに入り「利用中」になる。利用中の文書のチャンクは変わらない', async () => {
  const target = '引継ぎメモ_東京工場.txt';
  const other = 'よくある問い合わせと回答.txt';
  const beforeT = await chunkCount(api, 'md_500', target);
  const beforeO = await chunkCount(api, 'md_500', other);
  const otherIds = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    console.log(JSON.stringify(d.prepare("select node_id from nodes where doc_id = ? order by node_id").all('corpus/${other}').map(r => r.node_id).filter(id => !/^(raptor_nodes|graph_)/.test(id))));
  `], { encoding: 'utf8' }).stdout.trim().split('\n').pop();
  expect((await api.delete(`/api/documents/${encodeURIComponent(`corpus/${target}`)}`)).status()).toBe(200);
  expect(await chunkCount(api, 'md_500', target)).toBeNull();
  expect((await api.post('/api/documents/ingest')).status()).toBe(202);
  await waitIdle(api);
  const d = await documents(api);
  expect(d.documents.find((x) => x.name === target)?.status).toBe('利用中');
  const v = (await (await api.get('/api/collections/chunk-counts')).json()) as ChunkCountView;
  const row = v.rows.find((r) => r.name === target);
  // txt の文書は、作成済みのすべてのコレクション（文書をまたぐもの以外）に入る
  for (const c of ['flat_200', 'flat_500', 'flat_1500', 'files_500', 'md_500', 'pc_child']) expect(row?.counts[v.columns.indexOf(c)] ?? 0, c).toBeGreaterThan(0);
  expect(await chunkCount(api, 'md_500', target)).toBe(beforeT);
  expect(await chunkCount(api, 'md_500', other)).toBe(beforeO);
  const otherIdsAfter = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)}, { readonly: true });
    console.log(JSON.stringify(d.prepare("select node_id from nodes where doc_id = ? order by node_id").all('corpus/${other}').map(r => r.node_id).filter(id => !/^(raptor_nodes|graph_)/.test(id))));
  `], { encoding: 'utf8' }).stdout.trim().split('\n').pop();
  // 文書をまたぐコレクション（raptor_nodes・graph_*）は作り直すので比べない（docs/design-architecture.md 3.3 ⑭）
  expect(otherIdsAfter).toBe(otherIds);
});

test('AC-27 投入した文書の中身を変えると「利用中（要再登録）」になり、入れ直すと「利用中」に戻る／AC-07 同じ文書を 2 回投入してもチャンク数が同じ', async () => {
  const name = 'お知らせ_年次棚卸の実施日程.txt';
  const file = path.join(MAIN.corpus, name);
  const original = fs.readFileSync(file);
  const counts = async () => Object.fromEntries(await Promise.all(['flat_500', 'md_500', 'pc_child', 'files_500'].map(async (c) => [c, await chunkCount(api, c, name)])));
  const before = await counts();
  try {
    fs.writeFileSync(file, Buffer.concat([original, Buffer.from('\n追記：テストで書き足した行。\n')]));
    expect((await documents(api)).documents.find((x) => x.name === name)?.status).toBe('利用中（要再登録）');
    expect((await api.post('/api/documents/ingest')).status()).toBe(202);
    await waitIdle(api);
    expect((await documents(api)).documents.find((x) => x.name === name)?.status).toBe('利用中');
  } finally {
    fs.writeFileSync(file, original);
  }
  // 元の中身に戻すと「利用中（要再登録）」になり、入れ直しても（2 回目の投入）チャンクが重ならない
  expect((await documents(api)).documents.find((x) => x.name === name)?.status).toBe('利用中（要再登録）');
  expect((await api.post('/api/documents/ingest')).status()).toBe(202);
  await waitIdle(api);
  expect(await counts()).toEqual(before);
});

test('AC-25 txt 以外の 22 文書の Markdown ができ、見出し・表・シート名・発表者のノートが残り、PDF のページ番号が混ざらない', async () => {
  // 読み込み元のフォルダー名の下に置く（B-056）
  const files = fs.readdirSync(path.join(MAIN.converted, 'corpus')).filter((f) => f.endsWith('.md'));
  expect(files.length).toBe(22);
  const read = (n: string) => fs.readFileSync(path.join(MAIN.converted, 'corpus', `${n}.md`), 'utf8');
  const docx = read('備品貸出規程（第3版）.docx');
  expect(docx).toMatch(/^#{1,4} .*第3章/m);
  expect(docx).toMatch(/^#{1,4} .*第8条/m);
  expect(read('紛失・盗難・破損時の対応要領.docx')).toMatch(/^\|.*\|$/m);
  const xlsx = read('備品区分・耐用年数・更新基準表.xlsx');
  expect(xlsx).toMatch(/^## 更新基準/m);
  expect(xlsx).toMatch(/^\|.*\|$/m);
  const pptx = read('新任の備品管理担当向け研修資料.pptx');
  expect(pptx).toMatch(/^## スライド 1/m);
  expect(pptx).toMatch(/^> ノート:/m);
  // スライドの表（graphicFrame の中）も Markdown の表になる
  expect(read('全社説明会_2026年度からの変更点.pptx')).toMatch(/^\| 5 万円以上 10 万円未満 \| 管理部長 \| 総務課長 \|$/m);
  for (const pdf of ['備品貸出規程（第2版）.pdf', '様式集.pdf', 'データ消去サービス 利用案内.pdf']) {
    const t = read(pdf);
    expect(t.length, pdf).toBeGreaterThan(200);
    // ページ番号だけの行（「1」「- 1 -」「1 / 7」「1 ページ」）が残っていない
    expect(t.split('\n').filter((l) => /^\s*(-\s*)?\d{1,3}(\s*-)?\s*(\/\s*\d{1,3})?\s*(ページ)?\s*$/.test(l)).length, pdf).toBe(0);
  }
});

test('AC-05 評価が完了すると質問ごとの結果が 48 行記録され、もう一度評価しても前の実行が残る', async () => {
  await evaluate('flat_500');
  const v1 = (await (await api.get('/api/pipelines/flat_500/evaluation')).json()) as EvaluationView;
  expect(v1.questions.length).toBe(48);
  const n1 = v1.runs.length;
  await evaluate('flat_500');
  const v2 = (await (await api.get('/api/pipelines/flat_500/evaluation')).json()) as EvaluationView;
  expect(v2.runs.length).toBe(n1 + 1);
  expect(v2.runs[1].runId).toBe(v1.runs[0].runId);
  const results = (await (await api.get('/api/stores/SQLite3/eval_results')).json()) as StoreContentView;
  expect(results.rows).toBe(48 * v2.runs.length);
  for (const m of ['delete'] as const) expect((await api[m](`/api/pipelines/flat_500/evaluations`)).status()).toBe(404);
});

test('AC-18 処理の番号と評価の実行の番号は、既存の最大値 + 1 になる', async () => {
  const jobs = (await (await api.get('/api/jobs')).json()) as JobView[];
  const maxJob = Math.max(...jobs.map((j) => j.jobId));
  const r = await api.post('/api/pipelines/flat_200/evaluations', { data: {} });
  expect((await r.json()).jobId).toBe(maxJob + 1);
  const r2 = await api.post('/api/collections/flat_200/rebuild');
  expect((await r2.json()).jobId).toBe(maxJob + 2);
  await waitIdle(api);
  const runs = (await (await api.get('/api/stores/SQLite3/eval_runs')).json()) as StoreContentView;
  const ids = runs.data.map((r) => Number(r[runs.columns.indexOf('run_id')])).sort((a, b) => a - b);
  ids.forEach((id, i) => expect(id).toBe(i + 1));
});

test('AC-04 続けて受け付けた処理は、実行中が常に 1 件だけで、受付の順に実行される', async () => {
  const ids: number[] = [];
  ids.push((await (await api.post('/api/collections/flat_1500/rebuild')).json()).jobId);
  ids.push((await (await api.post('/api/pipelines/flat_500/evaluations', { data: {} })).json()).jobId);
  ids.push((await (await api.post('/api/collections/flat_200/rebuild')).json()).jobId);
  let sawWaiting = false;
  for (;;) {
    const jobs = ((await (await api.get('/api/jobs')).json()) as JobView[]).filter((j) => ids.includes(j.jobId));
    expect(jobs.filter((j) => j.status === '実行中').length).toBeLessThanOrEqual(1);
    if (jobs.some((j) => j.status === '待ち')) sawWaiting = true;
    if (jobs.every((j) => j.status === '完了' || j.status === '失敗')) {
      const byStart = [...jobs].sort((a, b) => (a.startedAt as string).localeCompare(b.startedAt as string) || a.jobId - b.jobId);
      expect(byStart.map((j) => j.jobId)).toEqual(ids);
      for (let i = 1; i < byStart.length; i++) expect((byStart[i - 1].finishedAt as string) <= (byStart[i].startedAt as string)).toBe(true);
      break;
    }
    await sleep(100);
  }
  expect(sawWaiting).toBe(true);
});

test('AC-19 完了・失敗した処理の受付・開始・終了の日時が、この順に並ぶ', async () => {
  const jobs = (await (await api.get('/api/jobs')).json()) as JobView[];
  const done = jobs.filter((j) => j.status === '完了' || j.status === '失敗');
  expect(done.length).toBeGreaterThan(5);
  for (const j of done) {
    expect(j.createdAt <= (j.startedAt as string), `${j.jobId}`).toBe(true);
    expect((j.startedAt as string) <= (j.finishedAt as string), `${j.jobId}`).toBe(true);
  }
});

test('AC-17 評価の実行中に質問すると回答が返り、文書の削除は 422 と MSG-E07 で断られる', async () => {
  const { jobId } = await (await api.post('/api/pipelines/flat_md/evaluations', { data: {} })).json();
  for (let i = 0; i < 100 && (await job(api, jobId)).status !== '実行中'; i++) await sleep(50);
  expect((await job(api, jobId)).status).toBe('実行中');
  const a = await askOk('flat_500', '社用車を借りられる期間は？');
  expect(a.answer.length).toBeGreaterThan(0);
  const r = await api.delete(`/api/documents/${encodeURIComponent('corpus/引継ぎメモ_東京工場.txt')}`);
  expect(r.status()).toBe(422);
  expect(await errorOf(r)).toBe('処理の実行中・待ちがあるあいだは、文書の削除と読み込み元の解除ができません。処理のタブで終わるのを待ってください。');
  await waitIdle(api);
});

test('AC-63 チャンク約 2,000 件・評価の実行 50 回のデータで、一覧の表示と処理の受付がそれぞれ 1 秒以内', async () => {
  // 評価の実行を 50 回分に増やす（大量のデータはテストの中で作る。docs/implementation.md 5.5）
  const add = spawnSync(process.execPath, ['-e', `
    const D = require(${JSON.stringify(SQLITE)});
    const d = new D(${JSON.stringify(MAIN.db)});
    const n = d.prepare('select count(*) c from eval_runs').get().c;
    const src = d.prepare("select * from eval_runs where status = '完了' order by run_id desc limit 1").get();
    const results = d.prepare('select * from eval_results where run_id = ?').all(src.run_id);
    const jobMax = () => d.prepare('select max(job_id) m from jobs').get().m;
    d.transaction(() => {
      for (let i = n; i < 50; i++) {
        const jid = jobMax() + 1;
        d.prepare("insert into jobs (job_id, kind, target, pipeline_id, collection_id, status, done, total, message, created_at, started_at, finished_at) values (?, '評価', ?, ?, ?, '完了', 48, 48, '', ?, ?, ?)").run(jid, src.pipeline_id, src.pipeline_id, src.collection_id, src.started_at, src.started_at, src.finished_at);
        const rid = d.prepare('select max(run_id) m from eval_runs').get().m + 1;
        d.prepare('insert into eval_runs (run_id, pipeline_id, collection_id, job_id, status, corpus_digest, llm_model, started_at, finished_at, accuracy, basic_accuracy, recall, mrr, faithfulness, avg_latency_sec, avg_llm_calls, avg_tokens, question_set_id) select ? as run_id, pipeline_id, collection_id, ? as job_id, status, corpus_digest, llm_model, started_at, finished_at, accuracy, basic_accuracy, recall, mrr, faithfulness, avg_latency_sec, avg_llm_calls, avg_tokens, question_set_id from eval_runs where run_id = ?').run(rid, jid, src.run_id);
        const ins = d.prepare('insert into eval_results select ? as run_id, question_id, category, is_basic, correct, reason, recall, reciprocal_rank, faithfulness, latency_sec, llm_calls, tokens, answer, sources_json from eval_results where run_id = ? and question_id = ?');
        for (const r of results) ins.run(rid, src.run_id, r.question_id);
      }
    })();
    console.log(JSON.stringify({ runs: d.prepare('select count(*) c from eval_runs').get().c, chunks: d.prepare("select count(*) c from nodes").get().c }));
  `], { encoding: 'utf8' });
  expect(add.status, add.stderr).toBe(0);
  const info = JSON.parse(add.stdout.trim().split('\n').pop() as string);
  expect(info.runs).toBeGreaterThanOrEqual(50);
  expect(info.chunks).toBeGreaterThanOrEqual(2000);
  const timed = async (f: () => Promise<{ status(): number }>, okStatus: number) => {
    const t = Date.now();
    const r = await f();
    const ms = Date.now() - t;
    expect(r.status()).toBe(okStatus);
    return ms;
  };
  const gets = ['/api/status', '/api/documents', '/api/pipelines', '/api/pipelines/flat_500', '/api/pipelines/flat_500/evaluation', '/api/comparison', '/api/jobs', '/api/collections', '/api/collections/chunk-counts', '/api/stores', '/api/stores/SQLite3/nodes'];
  for (const g of gets) expect(await timed(() => api.get(g), 200), g).toBeLessThan(1000);
  expect(await timed(() => api.post('/api/pipelines/flat_500/evaluations', { data: {} }), 202)).toBeLessThan(1000);
  expect(await timed(() => api.post('/api/collections/flat_200/rebuild'), 202)).toBeLessThan(1000);
  await waitIdle(api);
});

test('AC-06 投入・削除・評価の前後で、文書と評価セットの内容が変わらない', async () => {
  expect(hashDir(MAIN.corpus)).toEqual(corpusHashes);
  expect(hashDir(path.dirname(MAIN.evalPath))['corpus_golden_set.csv']).toBe(evalHash);
  // data/ 本体とも一致する
  expect(hashDir(path.join(ROOT, 'data', 'corpus'))).toEqual(corpusHashes);
});

test('AC-65 バックエンドと Chroma は 127.0.0.1 でだけ待ち受けている', async () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => (i as os.NetworkInterfaceInfo).address);
  test.skip(ips.length === 0, '127.0.0.1 以外の IPv4 アドレスがないため確かめられない');
  expect((await fetch(`${BASE}/api/status`)).ok).toBe(true);
  for (const ip of ips) {
    for (const port of [portOf(TEST_SYSTEM, 'backend'), portOf(TEST_SYSTEM, 'chroma')]) {
      const ok = await fetch(`http://${ip}:${port}/`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
      expect(ok, `${ip}:${port}`).toBe(false);
    }
  }
});

test('AC-66 投入・質問・評価を行っても、ログに質問の文・根拠の抜粋・API キーが出ない', async () => {
  const log = fs.readFileSync(MAIN.log, 'utf8');
  expect(log.length).toBeGreaterThan(0);
  expect(log).toContain('/api/pipelines/flat_500/ask');
  for (const s of ['ノートPCをなくしたら最初に何をする', '社用車を借りられる期間', 'NG-LG-0017', FAKE_SECRET, 'DO-NOT-LEAK', '高橋美咲', '情報システム課に電話']) {
    expect(log, s).not.toContain(s);
  }
});

test.describe('別の構成で起動するもの', () => {
  test('AC-02 埋め込みのモデルはコレクションごとで、設定を変えても準備・質問・投入は変わらない／AC-52 large は名前に _large／AC-53 再計算でもモデルは変わらない／AC-113 評価に埋め込みのモデルが記録される', async () => {
    const s = await new Stack('model-api', 2).start();
    try {
      expect((await s.api.post('/api/documents/ingest')).status()).toBe(202);
      await waitIdle(s.api);
      // AC-52 large を選ぶと、名前の末尾に _large が付く
      const pv = (await (await s.api.get('/api/collections/preview?load=converted&split=heading&size=500&meta=true&fts=true&model=text-embedding-3-large')).json()) as CollectionPreview;
      expect([pv.name, pv.ftsName, pv.error]).toEqual(['md_500_large', 'md_500_large_fts', null]);
      expect((await s.api.get('/api/collections/preview?load=converted&split=heading&size=500&meta=true&fts=true&model=ada')).status()).toBe(400);
      const cr = await s.api.post('/api/collections', { data: { load: 'converted', split: 'heading', size: 500, meta: true, fts: true, model: 'text-embedding-3-large' } });
      expect(cr.status(), await cr.text()).toBe(202);
      expect((await cr.json()).collectionId).toBe('md_500_large');
      expect((await s.api.post('/api/collections/md_500/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      const byId = async (id: string) => ((await (await s.api.get('/api/collections')).json()) as CollectionListView).collections.find((c) => c.collectionId === id);
      let lg = await byId('md_500_large');
      expect([lg?.readiness, lg?.embeddingModel, lg?.dimensions]).toEqual(['準備済み', 'text-embedding-3-large', 3072]);
      expect([(await byId('md_500'))?.embeddingModel, (await byId('md_500'))?.dimensions]).toEqual(['text-embedding-3-small', 1536]);
      expect((await byId('md_500_large_fts'))?.embeddingModel).toBeNull();
      // 未作成の既定のコレクションにも、作るときのモデルが出る
      expect([(await byId('flat_200'))?.readiness, (await byId('flat_200'))?.embeddingModel]).toEqual(['未作成', 'text-embedding-3-small']);
      const chroma = (await (await s.api.get('/api/stores/Chroma/md_500_large')).json()) as StoreContentView;
      expect(chroma.meta?.find((m) => m.key === 'embedding_model')?.value).toBe('text-embedding-3-large');

      // small と large のコレクションで、独自のパイプラインを 1 つずつ作る
      const mk = async (name: string, collectionId: string) => {
        const r = await s.api.post('/api/custom-pipelines', { data: { name, baseId: 'md_filter', collectionId, filter: 'date', retrieve: 'vec', rerank: false, context: 'chunk' } });
        expect(r.status(), await r.text()).toBe(201);
        return ((await r.json()) as PipelineDetailView).pipelineId;
      };
      const small = await mk('small で絞り込み', 'md_500');
      const large = await mk('large で絞り込み', 'md_500_large');
      // 使うパイプラインは既定と独自に分かれ、追加したコレクションは既定のパイプラインが空になる
      lg = await byId('md_500_large');
      expect([lg?.usedByBuiltin, lg?.usedByCustom]).toEqual([[], [large]]);
      const md = await byId('md_500');
      expect(md?.usedByBuiltin).toContain('md_filter');
      expect(md?.usedByCustom).toEqual([small]);

      // 質問のベクトルは、コレクションのモデルで作る（large は 3072 次元のコレクションを探せる）
      const askOn = async (pid: string) => {
        const r = await s.api.post(`/api/pipelines/${pid}/ask`, { data: { question: 'ノートPCの貸出期間の上限は？' } });
        expect(r.status(), await r.text()).toBe(200);
        return (await r.json()) as AskResult;
      };
      expect((await askOn(large)).sources.length).toBeGreaterThan(0);
      // 設定を large にしても、作成済みのコレクションは変わらず、準備済みのまま質問・投入ができる
      expect((await s.api.put('/api/settings/embedding-model', { data: { embeddingModel: 'text-embedding-3-large' } })).status()).toBe(200);
      const st = (await (await s.api.get('/api/status')).json()) as StatusView;
      expect([st.embeddingModel, st.embeddingDimensions]).toEqual(['text-embedding-3-large', 3072]);
      expect(st).not.toHaveProperty('mismatches');
      const rows = (await (await s.api.get('/api/pipelines')).json()) as PipelineRowView[];
      expect(rows.find((r) => r.pipelineId === 'md_filter')?.readiness).toBe('利用可');
      expect((await askOn(small)).sources.length).toBeGreaterThan(0);
      expect((await askOn(large)).sources.length).toBeGreaterThan(0);
      fs.writeFileSync(path.join(s.dir, 'corpus', '新しいお知らせ.txt'), '新しいお知らせ\n総務課\n\nテストで足した文書です。\n');
      const ing = await s.api.post('/api/documents/ingest');
      expect(ing.status(), await ing.text()).toBe(202);
      await waitIdle(s.api);
      expect((await job(s.api, (await ing.json()).jobId)).status).toBe('完了');
      expect((await byId('md_500'))?.embeddingModel).toBe('text-embedding-3-small');
      expect((await byId('md_500_large'))?.embeddingModel).toBe('text-embedding-3-large');
      // AC-53 再計算しても、設定のモデルではなく、そのコレクションのモデルで作り直す
      const builtAtFull = async () => { const t = (await (await s.api.get('/api/stores/SQLite3/collections')).json()) as StoreContentView; return t.data.find((r) => r[t.columns.indexOf('collection_id')] === 'md_500')?.[t.columns.indexOf('built_at')]; };
      const fullBefore = await builtAtFull();
      await sleep(1100);
      expect((await s.api.post('/api/collections/md_500/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      const after = await byId('md_500');
      expect([after?.readiness, after?.embeddingModel]).toEqual(['準備済み', 'text-embedding-3-small']);
      expect(after?.count).toBeGreaterThan(0);
      expect(await builtAtFull()).not.toBe(fullBefore);
      // 既定のコレクションは、設定が large でも small で作る（名前で決まる）
      expect((await s.api.post('/api/collections/flat_200/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      expect([(await byId('flat_200'))?.readiness, (await byId('flat_200'))?.embeddingModel]).toEqual(['準備済み', 'text-embedding-3-small']);

      // AC-113 評価に埋め込みのモデルが記録され、パイプラインの評価と比較に出る
      for (const pid of [small, large]) {
        const r = await s.api.post(`/api/pipelines/${pid}/evaluations`, { data: {} });
        expect(r.status(), await r.text()).toBe(202);
        await waitIdle(s.api);
        expect((await job(s.api, (await r.json()).jobId)).status).toBe('完了');
      }
      const cmp = (await (await s.api.get(`/api/comparison?keys=${small}:md_500,${large}:md_500_large`)).json()) as ComparisonView;
      expect(cmp.all.filter((r) => r.pipelineId === small || r.pipelineId === large).map((r) => [r.pipelineId, r.embeddingModel]))
        .toEqual([[small, 'text-embedding-3-small'], [large, 'text-embedding-3-large']]);
      expect(cmp.selected.map((c) => c.embeddingModel)).toEqual(['text-embedding-3-small', 'text-embedding-3-large']);
    } finally {
      await s.stop();
    }
  });

  test('AC-56 LLM の呼び出しが失敗した処理は「失敗」になり、エラーに MSG-E41 の文が出る／AC-64 投入の途中で失敗すると、投入の前のままになる／AC-85 ログにエラーとスタックトレースが出て、キーが出ない', async () => {
    const s = await new Stack('fail-api', 3).start();
    try {
      expect((await s.api.post('/api/documents/ingest')).status()).toBe(202);
      await waitIdle(s.api);
      for (const c of ['flat_500', 'files_500']) expect((await s.api.post(`/api/collections/${c}/rebuild`)).status()).toBe(202);
      await waitIdle(s.api);
      // corpus_golden_set の正解の根拠に使われていない文書を消す（使われている文書を消すと、評価が要確認で断られるため。BR-33）
      const del = ['引継ぎメモ_東京工場.txt', 'お知らせ_年次棚卸の実施日程.txt'];
      for (const n of del) expect((await s.api.delete(`/api/documents/${encodeURIComponent(`corpus/${n}`)}`)).status()).toBe(200);
      const countsBefore = await (await s.api.get('/api/collections/chunk-counts')).json();
      const collBefore = ((await (await s.api.get('/api/collections')).json()) as CollectionListView).collections.map((c) => [c.collectionId, c.count]);

      // 3 回目までの呼び出しは通し、その後を失敗させる（2 文書 × 2 コレクションの途中で失敗する）
      await s.restartBackend({ FAKE_FAIL_AFTER: '3' });
      const { jobId } = await (await s.api.post('/api/documents/ingest')).json();
      await waitIdle(s.api);
      const j = await job(s.api, jobId);
      expect(j.status).toBe('失敗');
      expect(j.message).toBe('埋め込みの呼び出しに失敗しました（FakeError: 500）。.env の接続情報を確かめてください。');
      // AC-85 ログの終わりに、エラーの文とスタックトレース、取り消したことが出る。キーの値は出ない
      const logs = (await (await s.api.get(`/api/jobs/${jobId}/logs`)).json()) as JobLogView[];
      expect(logs[0].text).toBe(`受付 POST /api/documents/ingest（処理 ${jobId}・投入・未登録・利用中（要再登録）の文書（2 件））`);
      expect(logs.some((l) => l.level === 'ERROR' && l.text === `失敗 ${j.message}`)).toBe(true);
      expect(logs.filter((l) => l.level === 'STACK').length).toBeGreaterThan(0);
      expect(logs[logs.length - 1].text).toBe('取り消し この処理で変えたデータを、処理の前に戻しました');
      expect(logs.map((l) => l.seq)).toEqual(logs.map((_, i) => i + 1));
      const logText = JSON.stringify(logs);
      for (const x of [FAKE_SECRET, 'DO-NOT-LEAK']) expect(logText).not.toContain(x);
      // 続きの行だけを取れる。形の違う after は 400、ない処理は 404
      expect(((await (await s.api.get(`/api/jobs/${jobId}/logs?after=${logs.length - 1}`)).json()) as JobLogView[]).map((l) => l.seq)).toEqual([logs.length]);
      expect((await s.api.get(`/api/jobs/${jobId}/logs?after=x`)).status()).toBe(400);
      expect((await s.api.get('/api/jobs/99999/logs')).status()).toBe(404);
      const d = await documents(s.api);
      for (const n of del) expect(d.documents.find((x) => x.name === n)?.status).toBe('未登録');
      expect(await (await s.api.get('/api/collections/chunk-counts')).json()).toEqual(countsBefore);
      expect(((await (await s.api.get('/api/collections')).json()) as CollectionListView).collections.map((c) => [c.collectionId, c.count])).toEqual(collBefore);

      // 埋め込み 1 回（質問）は通り、次の LLM の呼び出し（回答）で失敗する
      await s.restartBackend({ FAKE_FAIL_AFTER: '1' });
      const ev = await (await s.api.post('/api/pipelines/flat_500/evaluations', { data: {} })).json();
      await waitIdle(s.api);
      const e = await job(s.api, ev.jobId);
      expect(e.status).toBe('失敗');
      expect(e.message).toBe('LLM の呼び出しに失敗しました（FakeError: 500）。.env の接続情報を確かめてください。');
      const jobsView = (await (await s.api.get(`/api/jobs?kind=${encodeURIComponent('評価')}`)).json()) as JobView[];
      expect(jobsView.map((x) => x.jobId)).toEqual([ev.jobId]);
    } finally {
      await s.stop();
    }
  });

  test('AC-84 登録した文書が 0 件のまま再計算すると「完了」になり、ログに受け付けた API と「チャンク 0 件」の警告が出る', async () => {
    const s = await new Stack('nodocs-api', 4).start();
    try {
      const { jobId } = await (await s.api.post('/api/collections/flat_200/rebuild')).json();
      await waitIdle(s.api);
      expect((await job(s.api, jobId)).status).toBe('完了');
      const logs = (await (await s.api.get(`/api/jobs/${jobId}/logs`)).json()) as JobLogView[];
      expect(logs[0]).toMatchObject({ seq: 1, level: 'INFO', text: `受付 POST /api/collections/flat_200/rebuild（処理 ${jobId}・作成・flat_200）` });
      expect(logs.some((l) => l.level === 'WARN' && l.text.startsWith('登録した文書がありません'))).toBe(true);
      expect(logs[logs.length - 1]).toMatchObject({ level: 'WARN' });
      expect(logs[logs.length - 1].text).toMatch(/^完了 チャンク 0 件・\d+ 秒・埋め込み 0 回・LLM 0 回$/);
      // データ管理に処理のログの表が出る
      const tree = (await (await s.api.get('/api/stores')).json()) as StoreTreeView;
      expect(JSON.stringify(tree)).toContain('"name":"job_logs"');
    } finally {
      await s.stop();
    }
  });

  test('AC-87 API キーを保存すると .env に書かれ、値は応答・ログに出ない／AC-89 処理の実行中は断る／AC-90 別のサイトからの書き込みは 403／埋め込みのモデルの切り替え', async () => {
    const s = await new Stack('settings-api', 8).start();
    const envPath = path.join(s.dir, '.env');
    const newKey = 'sk-openai-NEWKEY-SECRET-5150';
    try {
      // 設定の取得はキーの有無だけ
      const v0 = (await (await s.api.get('/api/settings')).json()) as SettingsView;
      expect(v0.keys).toEqual({ openai: true, azure: false, anthropic: true, foundry: false });
      expect(v0.providers).toEqual({ embedding: 'openai', llm: 'anthropic' });
      expect(v0.azure).toEqual({ endpoint: null, apiVersion: null });
      expect(v0.embeddingModel).toBe('text-embedding-3-small');
      expect(JSON.stringify(v0)).not.toContain('DO-NOT-LEAK');
      // AC-87 保存すると .env の行が置き換わり、ほかの行は残る。応答にキーの値は出ない
      const r = await s.api.put('/api/settings/keys', { data: { openai: newKey } });
      expect(r.status()).toBe(200);
      expect(await r.text()).not.toContain(newKey);
      const env = fs.readFileSync(envPath, 'utf8');
      expect(env).toMatch(new RegExp(`^OPENAI_API_KEY=${newKey}$`, 'm'));
      expect(env).toMatch(new RegExp(`^ANTHROPIC_API_KEY=${FAKE_SECRET}$`, 'm'));
      expect(env).toMatch(/^EMBEDDING_MODEL=text-embedding-3-small$/m);
      // 形の違うキー・知らない項目・空は 400
      for (const data of [{ openai: 'bad key\nAI_PROVIDER=real' }, { openai: 'short' }, { other: 'sk-0123456789' }, {}]) {
        const b = await s.api.put('/api/settings/keys', { data });
        expect(b.status(), JSON.stringify(data)).toBe(400);
      }
      expect(await errorOf(await s.api.put('/api/settings/keys', { data: { openai: 'bad key!' } }))).toBe('API キーの形が正しくありません（英数字と「-」「_」だけで、10〜300 字）。');
      expect(fs.readFileSync(envPath, 'utf8')).not.toContain('AI_PROVIDER=real');
      // 接続の確認は片方だけ
      const c = (await (await s.api.post('/api/connection-check', { data: { target: 'llm' } })).json()) as ConnectionCheckResult;
      expect(c.llm).toBe('OK');
      expect(c.embedding).toBeNull();
      expect((await s.api.post('/api/connection-check', { data: { target: 'x' } })).status()).toBe(400);

      // 埋め込みのモデルを切り替えると .env に書かれ、作成済みのコレクションのモデルは変わらない（BR-02）
      expect((await s.api.post('/api/documents/ingest')).status()).toBe(202);
      await waitIdle(s.api);
      expect((await s.api.post('/api/collections/flat_500/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      const large = (await (await s.api.put('/api/settings/embedding-model', { data: { embeddingModel: 'text-embedding-3-large' } })).json()) as SettingsView;
      expect(large.embeddingModel).toBe('text-embedding-3-large');
      expect(fs.readFileSync(envPath, 'utf8')).toMatch(/^EMBEDDING_MODEL=text-embedding-3-large$/m);
      const st = (await (await s.api.get('/api/status')).json()) as StatusView;
      expect(st.embeddingDimensions).toBe(3072);
      const coll = ((await (await s.api.get('/api/collections')).json()) as CollectionListView).collections.find((x) => x.collectionId === 'flat_500');
      expect([coll?.readiness, coll?.embeddingModel, coll?.dimensions]).toEqual(['準備済み', 'text-embedding-3-small', 1536]);
      expect((await s.api.put('/api/settings/embedding-model', { data: { embeddingModel: 'text-embedding-3-small' } })).status()).toBe(200);
      expect((await s.api.put('/api/settings/embedding-model', { data: { embeddingModel: 'ada' } })).status()).toBe(400);

      // AC-90 Origin が localhost・127.0.0.1 でない書き込みは 403。GET と、ローカルの Origin は通る
      const evil = { Origin: 'https://evil.example.com' };
      const f = await s.api.put('/api/settings/keys', { data: { openai: 'sk-EVIL-0123456789' }, headers: evil });
      expect(f.status()).toBe(403);
      expect(await errorOf(f)).toBe('別のサイトからの変更は受け付けません。');
      expect((await s.api.post('/api/documents/ingest', { headers: evil })).status()).toBe(403);
      expect((await s.api.get('/api/settings', { headers: evil })).status()).toBe(200);
      expect(fs.readFileSync(envPath, 'utf8')).not.toContain('EVIL');
      expect((await s.api.put('/api/settings/llm-model', { data: { llmModel: 'claude-haiku-5-5' }, headers: { Origin: `http://localhost:${portOf(APP_SYSTEM, 'frontend')}` } })).status()).toBe(200);

      // AC-89・AC-124 処理の実行中・待ちは、キー・エンドポイントと、埋め込みの接続先・モデルを変えられない（切り替えられる状態にしてから確かめる）
      fs.appendFileSync(envPath, AOAI_ENV);
      await s.restartBackend({ FAKE_DELAY_MS: '100' });
      expect((await s.api.post('/api/collections/flat_500/rebuild')).status()).toBe(202);
      expect(((await (await s.api.get('/api/settings')).json()) as SettingsView).busy).toBe(true);
      const before = fs.readFileSync(envPath, 'utf8');
      for (const b of [
        await s.api.put('/api/settings/keys', { data: { openai: 'sk-openai-BUSY-0123456789' } }),
        await s.api.put('/api/settings/embedding-model', { data: { embeddingModel: 'text-embedding-3-large' } }),
        await s.api.put('/api/settings/provider', { data: { target: 'embedding', provider: 'azure' } }),
      ]) {
        expect(b.status()).toBe(422);
        expect(await errorOf(b)).toBe('処理の実行中・待ちがあるあいだは、API キー・エンドポイントと、埋め込みの接続先・モデルを変えられません。処理のタブで終わるのを待ってください。');
      }
      // LLM のモデルは処理中でも変えられる（BR-28）
      expect((await s.api.put('/api/settings/llm-model', { data: { llmModel: 'claude-haiku-5-5' } })).status()).toBe(200);
      expect(fs.readFileSync(envPath, 'utf8')).toBe(before);
      await waitIdle(s.api);
      // バックエンドのログにキーの値が出ない
      expect(s.log).not.toContain(newKey);
      expect(s.log).not.toContain('DO-NOT-LEAK');
    } finally {
      await s.stop();
    }
  });

  test('AC-122 AOAI の Azure OpenAI に切り替えても作成済みのコレクションはそのまま使える／AC-123 Azure の宛先は API から書けず、キーだけは書ける／AC-125 未設定の接続先には切り替えられない／AC-126 LLM の AOAI はデプロイ名で選ぶ', async () => {
    const s = await new Stack('settings-azure-api', 14).start();
    const envPath = path.join(s.dir, '.env');
    try {
      // .env に EMBEDDING_PROVIDER・LLM_PROVIDER がなければ、既定は AOAI（azure・foundry）
      const orig = fs.readFileSync(envPath, 'utf8');
      fs.writeFileSync(envPath, orig.replace(/^(EMBEDDING|LLM)_PROVIDER=.*\n/gm, ''));
      await s.restartBackend();
      expect(((await (await s.api.get('/api/settings')).json()) as SettingsView).providers).toEqual({ embedding: 'azure', llm: 'foundry' });
      fs.writeFileSync(envPath, orig);
      await s.restartBackend();
      expect((await s.api.post('/api/documents/ingest')).status()).toBe(202);
      await waitIdle(s.api);
      expect((await s.api.post('/api/collections/flat_500/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      // AC-125 AOAI_* がない接続先には切り替えられない（422）
      for (const [target, provider, label] of [['embedding', 'azure', 'AOAI'], ['llm', 'foundry', 'AOAI']]) {
        const r = await s.api.put('/api/settings/provider', { data: { target, provider } });
        expect(r.status()).toBe(422);
        expect(await errorOf(r)).toBe(`「${label}」は、API キー（Azure はさらに .env の AOAI_ENDPOINT）を設定してから使ってください。`);
      }
      expect((await s.api.put('/api/settings/provider', { data: { target: 'embedding', provider: 'foundry' } })).status()).toBe(400);
      // AC-123 Azure の項目は 400 と MSG-E02。.env は変わらない
      const before = fs.readFileSync(envPath, 'utf8');
      for (const data of [{ azureOpenai: 'aoai-key-0123456789' }, { azureOpenaiEndpoint: 'https://res.openai.azure.com' }, { foundry: 'aoai-key-0123456789' }, { foundryEndpoint: 'https://res.services.ai.azure.com' }]) {
        const r = await s.api.put('/api/settings/keys', { data });
        expect(r.status(), JSON.stringify(data)).toBe(400);
        expect(await errorOf(r)).toBe('入力の形が正しくありません。');
      }
      expect(fs.readFileSync(envPath, 'utf8')).toBe(before);
      // .env に AOAI_* （キーを除く）を書いて起動し直すと、エンドポイント・api-version・デプロイが出る。キーがないので、まだ切り替えられない
      fs.appendFileSync(envPath, AOAI_ENV_NO_KEY);
      await s.restartBackend();
      const v0 = (await (await s.api.get('/api/settings')).json()) as SettingsView;
      expect(v0.keys).toEqual({ openai: true, azure: false, anthropic: true, foundry: false });
      expect((await s.api.put('/api/settings/provider', { data: { target: 'embedding', provider: 'azure' } })).status()).toBe(422);
      // AC-123 AOAI のキーは aoai で保存でき、.env の AOAI_API_KEY に書かれる。応答にキーの値は出ず、起動し直さずに使える
      const saved = await s.api.put('/api/settings/keys', { data: { aoai: AOAI_SECRET } });
      expect(saved.status()).toBe(200);
      expect(await saved.text()).not.toContain(AOAI_SECRET);
      expect(fs.readFileSync(envPath, 'utf8')).toMatch(new RegExp(`^AOAI_API_KEY=${AOAI_SECRET}$`, 'm'));
      expect((await s.api.put('/api/settings/keys', { data: { aoai: 'bad key!' } })).status()).toBe(400);
      const v = (await (await s.api.get('/api/settings')).json()) as SettingsView;
      expect(v.azure).toEqual({ endpoint: 'https://aoai-gw.example.com', apiVersion: '2024-02-01' });
      expect(v.keys).toEqual({ openai: true, azure: true, anthropic: true, foundry: true });
      expect(v.llm.foundry).toEqual({ model: 'claude-opus-5', models: ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5'] });
      expect(JSON.stringify(v)).not.toContain(AOAI_SECRET);
      // AC-122 埋め込みを azure に切り替えると .env に書かれ、ステータスの接続先が変わる。作成済みのコレクションとパイプラインはそのまま
      const sw = (await (await s.api.put('/api/settings/provider', { data: { target: 'embedding', provider: 'azure' } })).json()) as SettingsView;
      expect(sw.providers).toEqual({ embedding: 'azure', llm: 'anthropic' });
      expect(fs.readFileSync(envPath, 'utf8')).toMatch(/^EMBEDDING_PROVIDER=azure$/m);
      expect(((await (await s.api.get('/api/status')).json()) as StatusView).embeddingProvider).toBe('azure');
      const coll = ((await (await s.api.get('/api/collections')).json()) as CollectionListView).collections.find((x) => x.collectionId === 'flat_500');
      expect([coll?.readiness, coll?.embeddingModel]).toEqual(['準備済み', 'text-embedding-3-small']);
      expect((await s.api.post('/api/pipelines/flat_500/ask', { data: { question: 'ノートPCの貸出期間は？' } })).status()).toBe(200);
      // 接続先を指定して確かめられる（使っていない接続先も）。provider と target の組み合わせが違えば 400
      const c = (await (await s.api.post('/api/connection-check', { data: { target: 'embedding', provider: 'openai' } })).json()) as ConnectionCheckResult;
      expect(c.embedding).toBe('OK');
      expect((await s.api.post('/api/connection-check', { data: { target: 'llm', provider: 'azure' } })).status()).toBe(400);
      // LLM の AOAI の接続の確認は、使っていなくてもデプロイ名で答える
      const cf = (await (await s.api.post('/api/connection-check', { data: { target: 'llm', provider: 'foundry' } })).json()) as ConnectionCheckResult;
      expect([cf.llm, cf.messages.llm]).toEqual(['OK', 'AOAI の claude-opus-5 から応答が返りました。']);
      // AC-126 LLM を foundry にすると、ステータスの LLM のモデルがデプロイ名になる
      expect((await s.api.put('/api/settings/provider', { data: { target: 'llm', provider: 'foundry' } })).status()).toBe(200);
      const st = (await (await s.api.get('/api/status')).json()) as StatusView;
      expect([st.llmProvider, st.llmModel, st.llmModels]).toEqual(['foundry', 'claude-opus-5', ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5']]);
      // デプロイを選ぶと .env の AOAI_DEPLOYMENT が書き換わる。一覧にないもの・接続先が違うものは 400
      const sel = (await (await s.api.put('/api/settings/llm-model', { data: { llmModel: 'claude-sonnet-5' } })).json()) as StatusView;
      expect(sel.llmModel).toBe('claude-sonnet-5');
      expect(fs.readFileSync(envPath, 'utf8')).toMatch(/^AOAI_DEPLOYMENT=claude-sonnet-5$/m);
      for (const data of [{ llmModel: 'claude-opus-5-5' }, { llmModel: 'claude-sonnet-5', provider: 'anthropic' }, { llmModel: 'claude-sonnet-5', provider: 'azure' }]) {
        expect((await s.api.put('/api/settings/llm-model', { data })).status(), JSON.stringify(data)).toBe(400);
      }
      // provider を指定すると、使っていない Anthropic のモデルも選べる（使っている接続先のモデルは変わらない）
      const an = (await (await s.api.put('/api/settings/llm-model', { data: { llmModel: 'claude-sonnet-5-5', provider: 'anthropic' } })).json()) as StatusView;
      expect(an.llmModel).toBe('claude-sonnet-5');
      expect(((await (await s.api.get('/api/settings')).json()) as SettingsView).llm.anthropic.model).toBe('claude-sonnet-5-5');
      // 再起動しても接続先とモデルは残る
      await s.restartBackend();
      const after = (await (await s.api.get('/api/settings')).json()) as SettingsView;
      expect(after.providers).toEqual({ embedding: 'azure', llm: 'foundry' });
      expect([after.llm.foundry.model, after.llm.anthropic.model]).toEqual(['claude-sonnet-5', 'claude-sonnet-5-5']);
      expect(s.log).not.toContain(AOAI_SECRET);
    } finally {
      await s.stop();
    }
  });

  test('AC-72 npm run setup に標準入力で 2 つのキーを渡すと .env に書かれ、出力にキーの値が出ない', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eir-setup-'));
    const envPath = path.join(dir, '.env');
    const keyA = 'sk-ant-setup-SECRET-1111';
    const keyO = 'sk-openai-setup-SECRET-2222';
    const r = spawnSync('npm', ['run', '--silent', 'setup'], { shell: process.platform === 'win32', cwd: ROOT, input: `${keyA}\n${keyO}\n`, encoding: 'utf8', env: { ...process.env, ENV_PATH: envPath, SETUP_SKIP_CHECK: '1' } });
    expect(r.status, r.stderr).toBe(0);
    const env = fs.readFileSync(envPath, 'utf8');
    expect(env).toMatch(new RegExp(`^ANTHROPIC_API_KEY=${keyA}$`, 'm'));
    expect(env).toMatch(new RegExp(`^OPENAI_API_KEY=${keyO}$`, 'm'));
    expect(r.stdout + r.stderr).not.toContain('SECRET');
    // 2 回目に Enter だけを渡すと、前の値をそのまま使う
    const r2 = spawnSync('npm', ['run', '--silent', 'setup'], { shell: process.platform === 'win32', cwd: ROOT, input: '\n\n', encoding: 'utf8', env: { ...process.env, ENV_PATH: envPath, SETUP_SKIP_CHECK: '1' } });
    expect(r2.status).toBe(0);
    expect(fs.readFileSync(envPath, 'utf8')).toContain(`ANTHROPIC_API_KEY=${keyA}`);
    expect(r2.stdout + r2.stderr).not.toContain('SECRET');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('AC-128 同じ組の作成が待ちか実行中のあいだは、組のどのコレクションを作成しようとしても 422 と MSG-E70 で断られる（BR-35）', async () => {
    const s = await new Stack('group-api', 17).start();
    try {
      expect((await s.api.post('/api/documents/ingest')).status()).toBe(202);
      await waitIdle(s.api);
      expect((await s.api.post('/api/collections/md_500/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      // 仮の AI を遅くして、作成が終わる前に次を押す
      await s.restartBackend({ FAKE_DELAY_MS: '100' });
      const byId = async (id: string) => ((await (await s.api.get('/api/collections')).json()) as CollectionListView).collections.find((c) => c.collectionId === id);
      // 組に入る行は主と一緒に作る。FTS5 は主が作成済みなら単独で作れる
      expect([(await byId('am_leaf'))?.action, (await byId('am_leaf_fts'))?.withPrimary, (await byId('am_nodes'))?.withPrimary]).toEqual(['作成', 'am_leaf', 'am_leaf']);
      expect([(await byId('md_500_fts'))?.action, (await byId('md_500_fts'))?.withPrimary]).toEqual(['再計算', null]);
      const first = await s.api.post('/api/collections/am_leaf/rebuild');
      expect(first.status()).toBe(202);
      const msg = '「am_leaf」の組は、すでに作成・再計算を受け付けています。処理のタブで終わるのを待ってください。';
      for (const c of ['am_leaf', 'am_leaf_fts', 'am_nodes']) {
        const r = await s.api.post(`/api/collections/${c}/rebuild`);
        expect(r.status(), c).toBe(422);
        expect(await errorOf(r)).toBe(msg);
      }
      expect((await byId('am_nodes'))?.blockedReason).toBe(msg);
      // ほかの組は受け付ける
      expect((await byId('mr_reps'))?.blockedReason).toBeNull();
      const jobs = ((await (await s.api.get('/api/jobs')).json()) as JobView[]).filter((j) => j.target === 'am_leaf');
      expect(jobs).toHaveLength(1);
      await waitIdle(s.api);
      // 終わると、また受け付ける
      expect((await byId('am_leaf'))?.blockedReason).toBeNull();
      expect((await byId('am_leaf'))?.action).toBe('再計算');
    } finally {
      await s.stop();
    }
  });
});

// ===== 読み込み元（B-056）。別の組のデータで確かめ、ほかのテストの文書の件数を変えない =====
test.describe('読み込み元', () => {
  test('AC-99 既定の読み込み元「corpus」／AC-92・AC-93 フォルダー・ファイルの追加／AC-94 断る追加／AC-96 読み込み元ごとの投入／AC-95・AC-97 解除', async () => {
    const s = await new Stack('sources-api', 9).start();
    const B = path.join(s.dir, 'browse');
    const docsView = async () => (await documents(s.api));
    const add = (kind: string, p: string) => s.api.post('/api/sources', { data: { kind, path: p } });
    try {
      // AC-99 初めて起動すると、読み込み元「corpus」の下に corpus/〇〇 の 30 文書がある
      let d = await docsView();
      expect(d.sources.map((x) => x.label)).toEqual(['corpus']);
      expect(d.sources[0].documents).toHaveLength(30);
      expect(d.documents.every((x) => x.docId.startsWith('corpus/'))).toBe(true);

      // フォルダーをたどる API：BROWSE_ROOT から始まり、上はない。リンク・隠しは出さない
      const root = (await (await s.api.get('/api/fs')).json()) as FsListView;
      expect(root.parent).toBeNull();
      expect(root.dirs.map((x) => x.name).sort()).toEqual(['docs', 'empty', 'other']);
      const kitei = (await (await s.api.get(`/api/fs?path=${encodeURIComponent(path.join(B, 'docs', '01_規程'))}`)).json()) as FsListView;
      expect(kitei.dirs.map((x) => x.name)).toEqual(['サブフォルダー']);
      expect(kitei.files).toHaveLength(8);
      expect(kitei.files.some((f) => f.name.endsWith('.png'))).toBe(false);
      for (const p of ['/', os.tmpdir(), path.join(B, 'link'), path.join(B, 'ない')]) {
        const r = await s.api.get(`/api/fs?path=${encodeURIComponent(p)}`);
        expect(r.status(), p).toBe(400);
        expect(await errorOf(r)).toBe('その場所は読み込み元にできません（ホームフォルダーの下にある、フォルダーか読み込めるファイルを選んでください）。');
      }

      // AC-92 フォルダーを追加すると、直下の読み込める 8 文書だけが「01_規程/〇〇」で未登録として出る
      const r1 = await add('folder', path.join(B, 'docs', '01_規程'));
      expect(r1.status(), await r1.text()).toBe(201);
      const kiteiSrc = (await r1.json()) as DocumentSourceView;
      expect(kiteiSrc.label).toBe('01_規程');
      expect(kiteiSrc.documents).toHaveLength(8);
      expect(kiteiSrc.documents.every((x) => x.docId.startsWith('01_規程/') && x.status === '未登録')).toBe(true);
      expect(kiteiSrc.documents.some((x) => x.name === '読まない.txt' || x.name === '配置図.png')).toBe(false);

      // AC-93 ファイルを追加すると、その文書だけが「親のフォルダー名/ファイル名」で出る
      const notice = fs.readdirSync(path.join(B, 'docs', '05_お知らせ')).find((f) => f.endsWith('.txt')) as string;
      const r2 = await add('file', path.join(B, 'docs', '05_お知らせ', notice));
      expect(r2.status(), await r2.text()).toBe(201);
      const fileSrc = (await r2.json()) as DocumentSourceView;
      expect(fileSrc.label).toBe(`05_お知らせ/${notice}`);
      expect(fileSrc.documents.map((x) => x.docId)).toEqual([`05_お知らせ/${notice}`]);

      // AC-94 断る追加
      const reject = async (r: Awaited<ReturnType<APIRequestContext['post']>>, status: number, msg: string) => {
        expect(r.status()).toBe(status);
        expect(await errorOf(r)).toBe(msg);
      };
      await reject(await add('folder', path.join(B, 'other', '01_規程')), 422,
        `同じ名前のフォルダー「01_規程」が、別の場所（${fs.realpathSync(path.join(B, 'docs', '01_規程'))}）から読み込み元に入っています。文書の ID（フォルダー名/ファイル名）が重なるので、追加できません。`);
      await reject(await add('folder', path.join(B, 'docs', '01_規程')), 422, '「01_規程」は、すでに読み込み元に入っています。');
      const oneKitei = kitei.files[0].name;
      await reject(await add('file', path.join(B, 'docs', '01_規程', oneKitei)), 422, `「01_規程/${oneKitei}」は、すでに読み込み元に入っています。`);
      await reject(await add('folder', path.join(B, 'docs', '05_お知らせ')), 422, '「05_お知らせ」は、すでに読み込み元に入っています。');
      await reject(await add('folder', path.join(B, 'empty')), 422, 'このフォルダーの直下には、読み込めるファイル（txt・docx・xlsx・pptx・pdf）がありません。');
      for (const [k, p] of [['folder', os.tmpdir()], ['folder', path.join(B, 'link')], ['folder', path.join(B, 'ない')], ['file', path.join(B, 'docs', '01_規程', '配置図.png')]]) {
        await reject(await add(k, p), 400, 'その場所は読み込み元にできません（ホームフォルダーの下にある、フォルダーか読み込めるファイルを選んでください）。');
      }
      expect((await add('drive', path.join(B, 'docs'))).status()).toBe(400);
      expect((await docsView()).sources).toHaveLength(3);

      // AC-96 01_規程 の［登録］で、その下の文書だけが利用中になる。ほかの読み込み元は未登録のまま
      const ing = await s.api.post(`/api/sources/${kiteiSrc.sourceId}/ingest`);
      expect(ing.status(), await ing.text()).toBe(202);
      const ingJob = (await ing.json()) as { jobId: number };
      await waitIdle(s.api);
      expect((await job(s.api, ingJob.jobId)).target).toBe('01_規程（8 件）');
      d = await docsView();
      const byLabel = (l: string) => d.sources.find((x) => x.label === l) as DocumentSourceView;
      expect(byLabel('01_規程').documents.every((x) => x.status === '利用中')).toBe(true);
      expect(byLabel('01_規程').canIngest).toBe(false);
      expect(byLabel(`05_お知らせ/${notice}`).documents[0].status).toBe('未登録');
      expect(byLabel('corpus').documents.every((x) => x.status === '未登録')).toBe(true);
      expect(fs.readdirSync(path.join(s.dir, 'converted', '01_規程')).length).toBe(8);
      // AC-24 投入する文書がない読み込み元は 422（MSG-E11）
      const none = await s.api.post(`/api/sources/${kiteiSrc.sourceId}/ingest`);
      expect(none.status()).toBe(422);
      expect(await errorOf(none)).toBe('投入する文書はありません（未登録・利用中（要再登録）の文書がありません）。');
      expect((await s.api.post('/api/sources/999/ingest')).status()).toBe(404);

      // 01_規程 のチャンクを files_500 に入れる
      expect((await s.api.post('/api/collections/files_500/rebuild')).status()).toBe(202);
      await waitIdle(s.api);
      const counted = async () => {
        const v = (await (await s.api.get('/api/collections/chunk-counts')).json()) as ChunkCountView;
        const i = v.columns.indexOf('files_500');
        return v.rows.filter((r) => r.docId.startsWith('01_規程/')).map((r) => r.counts[i] ?? 0);
      };
      expect(await counted()).toHaveLength(8);
      expect((await counted()).every((n) => n > 0)).toBe(true);

      // AC-95 処理の実行中は解除できない
      await s.restartBackend({ FAKE_DELAY_MS: '100' });
      expect((await s.api.post(`/api/sources/${byLabel('corpus').sourceId}/ingest`)).status()).toBe(202);
      await reject(await s.api.delete(`/api/sources/${kiteiSrc.sourceId}`), 422, '処理の実行中・待ちがあるあいだは、文書の削除と読み込み元の解除ができません。処理のタブで終わるのを待ってください。');
      await waitIdle(s.api);
      expect((await docsView()).sources).toHaveLength(3);

      // AC-97 解除すると、その下の文書のチャンクが消え、一覧から外れ、元のファイルは残る
      const before = hashDir(path.join(B, 'docs', '01_規程'));
      const rm = await s.api.delete(`/api/sources/${kiteiSrc.sourceId}`);
      expect(rm.status(), await rm.text()).toBe(200);
      expect(await rm.json()).toEqual({ removedDocs: 8 });
      expect((await counted()).length).toBe(0);
      const nodes = (await (await s.api.get('/api/stores/SQLite3/nodes')).json()) as StoreContentView;
      expect(JSON.stringify(nodes.data)).not.toContain('01_規程/');
      d = await docsView();
      expect(d.sources.map((x) => x.label).sort()).toEqual(['corpus', `05_お知らせ/${notice}`].sort());
      expect(d.documents.some((x) => x.docId.startsWith('01_規程/'))).toBe(false);
      expect(hashDir(path.join(B, 'docs', '01_規程'))).toEqual(before);
      expect((await s.api.delete(`/api/sources/${kiteiSrc.sourceId}`)).status()).toBe(404);

      // AC-99 すべて解除して起動し直しても、「corpus」は戻らない
      for (const x of d.sources) expect((await s.api.delete(`/api/sources/${x.sourceId}`)).status()).toBe(200);
      await s.restartBackend();
      expect((await docsView()).sources).toEqual([]);
      expect(fs.readdirSync(path.join(s.dir, 'corpus')).length).toBe(30);
    } finally {
      await s.stop();
    }
  });
});

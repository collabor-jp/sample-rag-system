import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivePipelineInput, AskInput, AskResult, ChunkCountView, CollectionInput, CollectionListView, CollectionPreview, CollectionRecord,
  CollectionView, ComparisonView, CompareTableRow, ConnectionCheckResult, Delta, DocumentListView, DocumentView, EvalResultRecord,
  EvalRunRecord, EvaluationView, JobAccepted, JobKind, JobRecord, JobView, KpiView, LlmModel, MismatchView, NeededCollectionView, NodeKind,
  PipelineDetailView, PipelineKey, PipelineRowView, QuestionCategory, QuestionResultView, Readiness, StatusView, StoreContentView,
  StoreItemView, StoreTreeView, TypeCompareRow,
} from '../../shared/types.js';
import { checkConnection, getLlmModel, LLM_MODELS } from './ai.js';
import { CONFIG, EMBEDDING_DIMS, ENV_PATH } from './config.js';
import { today } from './dates.js';
import * as D from './db.js';
import { AppError, badRequest, notFound, notReady, ruleViolation } from './errors.js';
import { CATEGORIES, evalFileName, questionList, toSourceView } from './eval.js';
import { deleteDocument, hasVectors, inUseDocs, membersOf, primaryOf, scanCorpus, ownerOfFts } from './ingest.js';
import { enqueue, hasActiveJobs } from './jobs.js';
import { MSG } from './messages.js';
import {
  baseKeyOf, compatReason, compOf, defaultCollection, displayName, neededFor, type PipelineDef, pipelineOf, PIPELINES, runAsk,
  selectableCollections,
} from './pipelines/index.js';
import * as V from './vector.js';

// 業務ルールの判定・状態と準備の判定・名称の解決・計算で求める値（docs/design-architecture.md「構成要素と責務」）

// ===== コレクションの準備 =====
const KIND_LABEL: Record<CollectionRecord['kind'], string> = {
  chroma: 'Chroma', fts5: 'SQLite3 FTS5', docstore: '文書ストア（nodes）', chroma_docstore: 'Chroma＋文書ストア',
  sqlite_tables: 'SQLite3 のテーブル', chroma_sqlite: 'Chroma＋SQLite3',
};
const isMismatch = (c: CollectionRecord) => hasVectors(c) && !!c.builtAt && (c.embeddingModel !== CONFIG.embeddingModel || c.dimensions !== EMBEDDING_DIMS);
const collReady = (c: CollectionRecord | undefined): '準備済み' | '未作成' | 'モデル不一致' => (!c || !c.builtAt ? '未作成' : isMismatch(c) ? 'モデル不一致' : '準備済み');
const mismatchMsg = (c: CollectionRecord) => MSG.E12(c.collectionId, c.embeddingModel ?? '', CONFIG.embeddingModel);

function readinessOf(p: PipelineDef, collectionId: string): { readiness: Readiness; reason: string | null } {
  const needed = neededFor(p, collectionId).map((id) => ({ id, c: D.getCollection(id) }));
  const bad = needed.find((n) => n.c && isMismatch(n.c));
  if (bad?.c) return { readiness: 'モデル不一致', reason: mismatchMsg(bad.c) };
  const missing = needed.filter((n) => collReady(n.c) === '未作成');
  if (missing.length) {
    return { readiness: 'コレクション未作成', reason: p.id === 'router' ? MSG.E21(p.name, missing.map((m) => m.id).join('・')) : MSG.E22(missing[0].id) };
  }
  return { readiness: '準備済み', reason: null };
}

/** パイプラインとコレクションの組み合わせを確かめる（BR-13・BR-24） */
function resolveKey(pipelineId: string, collectionId?: string): { p: PipelineDef; cid: string } {
  const p = pipelineOf(pipelineId);
  if (!p) throw notFound();
  const cid = collectionId || defaultCollection(p);
  if (p.id === 'router') return { p, cid: '' };
  const c = D.getCollection(cid);
  if (!c) throw notFound();
  const why = compatReason(p, c);
  if (why) throw ruleViolation(MSG.E24(cid, why));
  return { p, cid };
}

// ===== 使用中のパイプラインと LLM のモデル =====
function activeKey(): PipelineKey {
  const [pipelineId, collectionId] = (D.getSetting('active_pipeline') ?? 'flat_500@flat_500').split('@');
  // 初めて起動したときは flat_500【推測：docs/PRD.md 未決事項】
  return pipelineOf(pipelineId) ? { pipelineId, collectionId: collectionId ?? '' } : { pipelineId: 'flat_500', collectionId: 'flat_500' };
}
const sameKey = (a: PipelineKey, b: PipelineKey) => a.pipelineId === b.pipelineId && a.collectionId === b.collectionId;

const toJobView = (j: JobRecord): JobView => ({ ...j, progressPct: Math.round((j.done / Math.max(1, j.total)) * 100) });

export function statusView(): StatusView {
  const a = activeKey();
  const p = pipelineOf(a.pipelineId) as PipelineDef;
  const running = D.jobsWithStatus('実行中')[0];
  const mismatches: MismatchView[] = D.listCollections().filter(isMismatch).map((c) => ({
    collectionId: c.collectionId, recordedModel: c.embeddingModel ?? '', recordedDimensions: c.dimensions ?? 0, message: mismatchMsg(c),
  }));
  return {
    llmModel: getLlmModel(), llmModels: LLM_MODELS,
    activePipeline: { ...a, name: displayName(p, a.collectionId) },
    embeddingProvider: CONFIG.embeddingProvider, embeddingModel: CONFIG.embeddingModel, embeddingDimensions: EMBEDDING_DIMS,
    mismatches, runningJob: running ? toJobView(running) : null, hasPendingJobs: hasActiveJobs(),
  };
}

export function setLlmModel(model: unknown): StatusView {
  if (typeof model !== 'string' || !LLM_MODELS.includes(model as LlmModel)) throw badRequest(MSG.E02, ['llmModel は claude-haiku-5-5・claude-sonnet-5-5・claude-opus-5-5 のどれか']);
  D.setSetting('llm_model', model);
  return statusView();
}

export function setActive(input: Partial<ActivePipelineInput>): StatusView {
  if (typeof input.pipelineId !== 'string') throw badRequest(MSG.E02, ['pipelineId']);
  const { p, cid } = resolveKey(input.pipelineId, typeof input.collectionId === 'string' ? input.collectionId : undefined);
  if (sameKey(activeKey(), { pipelineId: p.id, collectionId: cid })) throw ruleViolation(MSG.E26);
  const r = readinessOf(p, cid);
  if (r.reason) throw ruleViolation(r.reason);
  D.setSetting('active_pipeline', `${p.id}@${cid}`);
  return statusView();
}

export const connectionCheck = (): Promise<ConnectionCheckResult> => checkConnection();

// ===== 文書 =====
function docView(s: ReturnType<typeof scanCorpus>[number]): DocumentView {
  const d = s.record;
  return {
    docId: d.docId, name: d.docId.replace(/^corpus\//, ''), docType: d.docType, status: s.status,
    markdown: d.docType === 'txt' ? '不要' : d.convertedPath ? '変換済み' : '—', ingestedAt: d.ingestedAt ? d.ingestedAt.slice(0, 16) : null,
    canDelete: s.status !== '未利用',
  };
}
const TYPE_ORDER = ['txt', 'docx', 'xlsx', 'pptx', 'pdf'];

export function documentsView(): DocumentListView {
  const docs = scanCorpus().sort((a, b) => TYPE_ORDER.indexOf(a.record.docType) - TYPE_ORDER.indexOf(b.record.docType) || a.record.docId.localeCompare(b.record.docId, 'ja'));
  return {
    summary: {
      total: docs.length, inUse: docs.filter((d) => d.status === '使用中').length,
      updated: docs.filter((d) => d.status === '更新あり').length, unused: docs.filter((d) => d.status === '未利用').length,
    },
    documents: docs.map(docView),
  };
}

export function startIngest(): JobAccepted {
  const targets = scanCorpus().filter((s) => s.status !== '使用中');
  if (!targets.length) throw ruleViolation(MSG.E11);
  const bad = D.listCollections().find(isMismatch);
  if (bad) throw ruleViolation(mismatchMsg(bad));
  const target = targets.length === 1 ? targets[0].record.docId.replace(/^corpus\//, '') : `未利用・更新ありの文書（${targets.length} 件）`;
  return { jobId: enqueue('投入', target, null, null, targets.length).jobId };
}

export async function removeDocument(docId: string): Promise<DocumentView> {
  const s = scanCorpus().find((x) => x.record.docId === docId);
  if (!s) throw notFound();
  if (s.status === '未利用') throw ruleViolation(MSG.E13);
  // 処理の実行中・待ちがあるあいだは削除しない【推測：BR-19】
  if (hasActiveJobs()) throw ruleViolation(MSG.E07);
  await deleteDocument(s.record);
  const after = scanCorpus().find((x) => x.record.docId === docId);
  return after ? docView(after) : { ...docView(s), status: '未利用', ingestedAt: null, canDelete: false };
}

// ===== パイプライン =====
const latestRun = (k: PipelineKey): EvalRunRecord | undefined => D.runsOf(k.pipelineId, k.collectionId)[0];

export function parseKeys(raw: unknown): PipelineKey[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [pipelineId, collectionId = ''] = x.split(':');
    return { pipelineId, collectionId };
  });
}

function pipelineRow(p: PipelineDef, cid: string): PipelineRowView {
  const comp = compOf(p, cid);
  const bk = baseKeyOf(p, cid);
  const bcomp = bk ? compOf(pipelineOf(bk.pipelineId) as PipelineDef, bk.collectionId) : null;
  const cell = (k: keyof typeof comp) => ({ value: comp[k], changed: !!bcomp && bcomp[k] !== comp[k] });
  const r = readinessOf(p, cid);
  const run = latestRun({ pipelineId: p.id, collectionId: cid });
  return {
    pipelineId: p.id, collectionId: cid, no: p.no, name: p.name, isActive: sameKey(activeKey(), { pipelineId: p.id, collectionId: cid }),
    canSelectCollection: !!p.select,
    collectionOptions: p.select ? selectableCollections().map((c) => {
      const reason = compatReason(p, c) || (c.builtAt ? '' : '未作成');
      return { collectionId: c.collectionId, label: reason ? `${c.collectionId}（${reason}）` : c.collectionId, disabled: !!reason, reason: reason || null };
    }) : [],
    load: cell('load'), split: cell('split'), index: cell('index'), route: cell('route'),
    filter: cell('filter'), retrieve: cell('retrieve'), rerank: cell('rerank'), context: cell('context'),
    baseId: p.base, readiness: r.readiness, accuracy: run?.accuracy ?? null,
  };
}

export function pipelineRows(selections: unknown): PipelineRowView[] {
  const sel = new Map(parseKeys(selections).map((k) => [k.pipelineId, k.collectionId]));
  return PIPELINES.map((p) => {
    const { cid } = sel.has(p.id) ? resolveKey(p.id, sel.get(p.id)) : { cid: p.id === 'router' ? '' : defaultCollection(p) };
    return pipelineRow(p, cid);
  });
}

export function pipelineDetail(pipelineId: string, collectionId?: string): PipelineDetailView {
  const { p, cid } = resolveKey(pipelineId, collectionId);
  const row = pipelineRow(p, cid);
  const chain: string[] = [];
  for (let b = p.base ? pipelineOf(p.base) : undefined; b; b = b.base ? pipelineOf(b.base) : undefined) chain.unshift(b.id);
  const needed: NeededCollectionView[] = p.id === 'router' ? [] : neededFor(p, cid).map((id) => {
    const c = D.getCollection(id);
    return { collectionId: id, kindLabel: c ? KIND_LABEL[c.kind] : '', readiness: collReady(c) };
  });
  const r = readinessOf(p, cid);
  return { ...row, description: p.desc, ancestors: chain.slice(0, -1), neededCollections: needed, canUse: !row.isActive && !r.reason, blockedReason: row.isActive ? null : r.reason };
}

function validateQuestion(q: unknown): string {
  if (typeof q !== 'string' || !q.trim()) throw badRequest(MSG.E01);
  if (q.trim().length > 1000) throw badRequest(MSG.E03);
  return q.trim();
}
function ensureRunnable(p: PipelineDef, cid: string): void {
  if (!inUseDocs().length) throw notReady(MSG.E05);
  const r = readinessOf(p, cid);
  if (r.reason) throw ruleViolation(r.reason);
}

export async function ask(pipelineId: string, input: Partial<AskInput>): Promise<AskResult> {
  const question = validateQuestion(input.question);
  const { p, cid } = resolveKey(pipelineId, input.collectionId);
  ensureRunnable(p, cid);
  const out = await runAsk(p, cid, question, today());
  return {
    pipelineId: p.id, collectionId: cid, answer: out.answer, isNoInfo: out.isNoInfo, route: out.route,
    sources: out.sources.map(toSourceView), latencySec: out.latencySec, llmCalls: out.llmCalls, tokens: out.tokens, headingNote: out.headingNote,
  };
}

// ===== 評価 =====
export function startEvaluation(pipelineId: string, input: { collectionId?: string }): JobAccepted {
  const { p, cid } = resolveKey(pipelineId, input.collectionId);
  ensureRunnable(p, cid);
  return { jobId: enqueue('評価', cid && cid !== defaultCollection(p) ? `${p.id}（${cid}）` : p.id, p.id, cid || null, 48).jobId };
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toFixed(1)}%`);
function delta(d: number, unit: 'pt' | '' | ' 秒' | ' 回' | 'tok', lowerIsBetter = false): Delta {
  const r = unit === '' ? Math.round(d * 100) / 100 : Math.round(d * 10) / 10;
  if (r === 0) return { text: unit === 'tok' ? '±0' : `±0${unit === 'pt' ? 'pt' : unit}`, tone: 'none' };
  const good = lowerIsBetter ? r < 0 : r > 0;
  const txt = unit === 'tok' ? Math.round(r).toLocaleString('en-US') : unit === '' ? r.toFixed(2) : r.toFixed(1);
  return { text: `${r > 0 ? '+' : ''}${txt}${unit === 'tok' ? '' : unit}`, tone: good ? 'good' : 'bad' };
}

function categoryStats(results: EvalResultRecord[]): Map<QuestionCategory, { acc: number; rec: number | null }> {
  const m = new Map<QuestionCategory, { acc: number; rec: number | null }>();
  for (const c of CATEGORIES) {
    const rs = results.filter((r) => r.category === c);
    const recs = rs.map((r) => r.recall).filter((x): x is number => x !== null);
    m.set(c, { acc: rs.length ? Math.round((rs.filter((r) => r.correct).length / rs.length) * 100) : 0, rec: recs.length ? Math.round((recs.reduce((a, b) => a + b, 0) / recs.length) * 100) : null });
  }
  return m;
}

export function evaluationView(pipelineId: string, collectionId?: string): EvaluationView {
  const { p, cid } = resolveKey(pipelineId, collectionId);
  const runs = D.runsOf(p.id, cid);
  const cur = runs[0];
  const bk = baseKeyOf(p, cid);
  const base = bk ? latestRun(bk) : undefined;
  const baseState: EvaluationView['baseState'] = !bk ? 'なし' : base ? '評価済み' : '未評価';
  const hasCmp = !!cur && !!base;
  const noCmpNote = !cur ? 'まだ評価していません' : !bk ? '前提のパイプラインなし' : '前提が未評価';
  const kpi = (label: string, v: number | null | undefined, bv: number | null | undefined, fmt: (x: number) => string, unit: Parameters<typeof delta>[1], lower = false): KpiView => ({
    label, value: v === null || v === undefined ? '—' : fmt(v),
    delta: hasCmp && v !== null && v !== undefined && bv !== null && bv !== undefined ? { ...delta(v - bv, unit, lower), text: `前提との差 ${delta(v - bv, unit, lower).text}` } : null,
    note: hasCmp ? '' : noCmpNote,
  });
  const f1 = (x: number) => `${x.toFixed(1)}%`;
  const kpis: KpiView[] = [
    { label: '正答率（全体）の前提との差', value: hasCmp ? delta((cur.accuracy ?? 0) - (base.accuracy ?? 0), 'pt').text : '—',
      delta: null, note: hasCmp ? `前提 ${pct(base.accuracy)}` : noCmpNote },
    kpi('正答率（基礎 12 問）', cur?.basicAccuracy, base?.basicAccuracy, f1, 'pt'),
    kpi('根拠の取得率', cur?.recall, base?.recall, f1, 'pt'),
    kpi('根拠の順位（MRR）', cur?.mrr, base?.mrr, (x) => x.toFixed(2), ''),
    kpi('忠実性', cur?.faithfulness, base?.faithfulness, (x) => x.toFixed(2), ''),
    kpi('平均の応答時間', cur?.avgLatencySec, base?.avgLatencySec, (x) => `${x.toFixed(1)} 秒`, ' 秒', true),
    kpi('平均の LLM 呼び出し', cur?.avgLlmCalls, base?.avgLlmCalls, (x) => `${x.toFixed(1)} 回`, ' 回', true),
    kpi('平均のトークン数', cur?.avgTokens, base?.avgTokens, (x) => Math.round(x).toLocaleString('en-US'), 'tok', true),
  ];
  const curRes = cur ? D.resultsOf(cur.runId) : [];
  const baseRes = base ? D.resultsOf(base.runId) : [];
  const typeCompare: TypeCompareRow[] = [];
  if (hasCmp) {
    const a = categoryStats(baseRes);
    const b = categoryStats(curRes);
    for (const c of CATEGORIES) {
      const av = a.get(c)?.acc ?? 0;
      const bv = b.get(c)?.acc ?? 0;
      typeCompare.push({ category: c, base: `${av}%`, current: `${bv}%`, currentHigher: bv > av, delta: delta(bv - av, 'pt') });
    }
    typeCompare.push({ category: '全体（根拠の取得率）', base: pct(base.recall), current: pct(cur.recall), currentHigher: (cur.recall ?? 0) > (base.recall ?? 0), delta: delta((cur.recall ?? 0) - (base.recall ?? 0), 'pt') });
  }
  const qtext = new Map(questionList().map((q) => [q.id, q.question]));
  const baseMap = new Map(baseRes.map((r) => [r.questionId, r.correct]));
  const questions: QuestionResultView[] = curRes
    .sort((x, y) => CATEGORIES.indexOf(x.category) - CATEGORIES.indexOf(y.category) || x.questionId.localeCompare(y.questionId))
    .map((r) => {
      const bc = baseMap.has(r.questionId) ? (baseMap.get(r.questionId) as boolean) : null;
      return {
        questionId: r.questionId, category: r.category, question: qtext.get(r.questionId) ?? '', correct: r.correct, baseCorrect: bc,
        change: bc === null ? '—' : bc === r.correct ? '変化なし' : r.correct ? '改善' : '悪化', reason: r.reason,
      };
    });
  return {
    pipelineId: p.id, collectionId: cid, name: displayName(p, cid), baseKey: bk, baseState, kpis, typeCompare,
    runs: runs.map((r) => ({ runId: r.runId, at: (r.finishedAt ?? r.startedAt).slice(0, 16), llmModel: r.llmModel, accuracy: r.accuracy ?? 0,
      basicAccuracy: r.basicAccuracy ?? 0, recall: r.recall ?? 0, mrr: r.mrr ?? 0, faithfulness: r.faithfulness ?? 0 })),
    questions,
  };
}

// ===== 比較 =====
const order = (k: PipelineKey) => PIPELINES.findIndex((p) => p.id === k.pipelineId);

export function comparisonView(keysRaw: unknown): ComparisonView {
  const latest = D.latestRuns().filter((r) => pipelineOf(r.pipelineId))
    .sort((a, b) => order(a) - order(b) || a.collectionId.localeCompare(b.collectionId));
  const active = activeKey();
  const all = latest.map((r) => {
    const p = pipelineOf(r.pipelineId) as PipelineDef;
    return {
      pipelineId: r.pipelineId, collectionId: r.collectionId, no: p.no, name: displayName(p, r.collectionId), isActive: sameKey(active, r),
      accuracy: r.accuracy ?? 0, basicAccuracy: r.basicAccuracy ?? 0, recall: r.recall ?? 0, mrr: r.mrr ?? 0, faithfulness: r.faithfulness ?? 0,
      avgLatencySec: r.avgLatencySec ?? 0, avgLlmCalls: r.avgLlmCalls ?? 0, avgTokens: r.avgTokens ?? 0, llmModel: r.llmModel,
    };
  });
  let keys = parseKeys(keysRaw);
  if (typeof keysRaw === 'string' && keysRaw.trim() && (keys.length < 1 || keys.length > 6)) throw badRequest(MSG.E25);
  if (keys.length > 6) throw badRequest(MSG.E25);
  if (!keys.length) {
    const act = latest.find((r) => sameKey(r, active));
    const p = pipelineOf(active.pipelineId) as PipelineDef;
    const bk = baseKeyOf(p, active.collectionId);
    const b = bk ? latest.find((r) => sameKey(r, bk)) : undefined;
    keys = [b, act].filter((x): x is EvalRunRecord => !!x).map((x) => ({ pipelineId: x.pipelineId, collectionId: x.collectionId }));
    if (!keys.length && latest[0]) keys = [{ pipelineId: latest[0].pipelineId, collectionId: latest[0].collectionId }];
  }
  const runs = keys.map((k) => {
    const r = latest.find((x) => sameKey(x, k));
    if (!r) throw notFound();
    return r;
  });
  const stats = runs.map((r) => categoryStats(D.resultsOf(r.runId)));
  const best = (vals: number[], higher: boolean) => {
    if (vals.length < 2 || vals.every((v) => v === vals[0])) return null;
    return higher ? Math.max(...vals) : Math.min(...vals);
  };
  const table: CompareTableRow[] = CATEGORIES.map((c, ) => {
    const vals = stats.map((s) => s.get(c)?.acc ?? 0);
    const b = best(vals, true);
    return { label: c, isTotal: false, cells: stats.map((s, i) => ({ value: `${vals[i]}% / ${s.get(c)?.rec ?? '—'}${s.get(c)?.rec === null ? '' : '%'}`, best: b !== null && vals[i] === b })) };
  });
  const add = (label: string, get: (r: EvalRunRecord) => number, fmt: (x: number) => string, higher: boolean) => {
    const vals = runs.map(get);
    const b = best(vals, higher);
    table.push({ label, isTotal: true, cells: vals.map((v) => ({ value: fmt(v), best: b !== null && v === b })) });
  };
  add('全体（正答率）', (r) => r.accuracy ?? 0, (x) => `${x.toFixed(1)}%`, true);
  add('基礎 12 問（正答率）', (r) => r.basicAccuracy ?? 0, (x) => `${x.toFixed(1)}%`, true);
  add('根拠の取得率', (r) => r.recall ?? 0, (x) => `${x.toFixed(1)}%`, true);
  add('根拠の順位（MRR）', (r) => r.mrr ?? 0, (x) => x.toFixed(2), true);
  add('平均の応答時間', (r) => r.avgLatencySec ?? 0, (x) => `${x.toFixed(1)} 秒`, false);
  add('平均の LLM 呼び出し', (r) => r.avgLlmCalls ?? 0, (x) => `${x.toFixed(1)} 回`, false);
  add('平均のトークン数', (r) => r.avgTokens ?? 0, (x) => Math.round(x).toLocaleString('en-US'), false);
  return {
    all,
    selected: runs.map((r, i) => ({ pipelineId: r.pipelineId, collectionId: r.collectionId, name: displayName(pipelineOf(r.pipelineId) as PipelineDef, r.collectionId), colorIndex: i })),
    table,
    chart: CATEGORIES.map((c) => ({ category: c, values: stats.map((s) => s.get(c)?.acc ?? 0) })),
  };
}

// ===== 処理 =====
const JOB_KINDS: JobKind[] = ['投入', '作成', '再計算', '評価'];
export function jobsView(kind: unknown, pipelineId: unknown): JobView[] {
  if (kind !== undefined && kind !== '' && !JOB_KINDS.includes(kind as JobKind)) throw badRequest(MSG.E02, ['kind']);
  let rel: Set<string> | null = null;
  let pid: string | null = null;
  if (typeof pipelineId === 'string' && pipelineId) {
    const p = pipelineOf(pipelineId);
    if (!p) throw notFound();
    pid = p.id;
    rel = new Set(neededFor(p, defaultCollection(p)));
  }
  return D.listJobs()
    .filter((j) => !kind || j.kind === kind)
    .filter((j) => !rel || j.pipelineId === pid || (j.collectionId && rel.has(j.collectionId) && j.kind !== '評価') || j.kind === '投入')
    .map(toJobView);
}

// ===== コレクション =====
const COLL_ORDER = ['flat_200', 'flat_500', 'flat_1500', 'files_500', 'md_500', 'md_500_fts', 'pc_child', 'pc_parent', 'pc_child_fts',
  '*', 'am_leaf', 'am_nodes', 'mr_reps', 'mr_parent', 'xl_tables', 'raptor_nodes', 'graph_entities', 'graph_communities', 'graph_relations'];
function orderedCollections(): CollectionRecord[] {
  const list = D.listCollections();
  const rank = (c: CollectionRecord) => {
    const i = COLL_ORDER.indexOf(c.collectionId);
    if (i >= 0) return i;
    const base = c.baseCollectionId ? COLL_ORDER.indexOf(c.baseCollectionId) : -1;
    return base >= 0 ? base + 0.5 : COLL_ORDER.indexOf('*');
  };
  return [...list].sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.collectionId.localeCompare(b.collectionId));
}

function countOf(c: CollectionRecord): number {
  if (c.kind === 'fts5') return D.ftsCount(c.collectionId);
  if (c.collectionId === 'xl_tables') return D.xlRowTotal();
  if (c.collectionId === 'graph_relations') return D.graphCount('graph_relations');
  return D.countNodes(c.collectionId);
}

export function collectionsView(): CollectionListView {
  const used = (id: string) => PIPELINES.filter((p) => neededFor(p, defaultCollection(p)).includes(id) && p.id !== 'router').map((p) => p.id);
  const collections: CollectionView[] = orderedCollections().map((c) => {
    const ready = collReady(c);
    return {
      collectionId: c.collectionId, kindLabel: KIND_LABEL[c.kind], usedBy: used(c.collectionId), count: c.builtAt ? countOf(c) : null,
      countNote: c.collectionId === 'pc_parent' ? '（親の節）' : '', readiness: ready,
      recordedModel: ready === 'モデル不一致' ? c.embeddingModel : null, recordedDimensions: ready === 'モデル不一致' ? c.dimensions : null,
      builtAt: c.builtAt ? c.builtAt.slice(0, 16) : null, canView: !!c.builtAt,
    };
  });
  return {
    embedding: { provider: CONFIG.embeddingProvider, model: CONFIG.embeddingModel, dimensions: EMBEDDING_DIMS },
    collections, nodeKinds: D.nodeKindCounts().map((k) => ({ kind: k.kind as NodeKind, count: k.count })),
  };
}

function previewOf(input: Partial<CollectionInput>): { name: string; ftsName: string | null; error: string | null; status: number } {
  const size = Number(input.size);
  if (![200, 500, 1000, 1500].includes(size)) return { name: '', ftsName: null, error: MSG.E33, status: 400 };
  if (input.load !== 'txt' && input.load !== 'converted') return { name: '', ftsName: null, error: MSG.E02, status: 400 };
  if (input.split !== 'para' && input.split !== 'heading') return { name: '', ftsName: null, error: MSG.E02, status: 400 };
  const heading = input.split === 'heading';
  const name = heading ? `md_${size}` : `${input.load === 'txt' ? 'flat' : 'files'}_${size}`;
  const ftsName = heading && input.fts ? `${name}_fts` : null;
  if (heading && input.load === 'txt') return { name, ftsName, error: MSG.E31, status: 422 };
  if (D.getCollection(name)) return { name, ftsName, error: MSG.E32(name), status: 422 };
  return { name, ftsName, error: null, status: 200 };
}
const toBool = (v: unknown) => v === true || v === 'true' || v === '1';

export function collectionPreview(q: Record<string, unknown>): CollectionPreview {
  const r = previewOf({ load: q.load as CollectionInput['load'], split: q.split as CollectionInput['split'], size: Number(q.size) as CollectionInput['size'], meta: toBool(q.meta), fts: toBool(q.fts) });
  if (r.status === 400) throw badRequest(r.error as string);
  return { name: r.name, ftsName: r.ftsName, error: r.error };
}

export function createCollection(input: Partial<CollectionInput>): JobAccepted {
  const r = previewOf(input);
  if (r.status === 400) throw badRequest(r.error === MSG.E33 ? MSG.E02 : (r.error as string), r.error === MSG.E33 ? [MSG.E33] : undefined);
  if (r.error) throw ruleViolation(r.error);
  const heading = input.split === 'heading';
  D.tx(() => {
    D.db.pragma('defer_foreign_keys = ON');
    D.insertCollection({ collectionId: r.name, kind: 'chroma', loadMode: input.load as CollectionInput['load'], splitMode: input.split as CollectionInput['split'],
      chunkSize: Number(input.size) as CollectionInput['size'], hasMeta: heading && !!input.meta, ftsCollectionId: r.ftsName, baseCollectionId: null }, false);
    if (r.ftsName) D.insertCollection({ collectionId: r.ftsName, kind: 'fts5', loadMode: 'converted', splitMode: 'heading', chunkSize: Number(input.size) as CollectionInput['size'],
      hasMeta: false, ftsCollectionId: null, baseCollectionId: r.name }, false);
  });
  return { jobId: enqueue('作成', r.name, null, r.name, Math.max(1, inUseDocs().length)).jobId, collectionId: r.name };
}

export function startRebuild(collectionId: string): JobAccepted {
  const c = D.getCollection(collectionId);
  if (!c) throw notFound();
  const owner = c.kind === 'fts5' ? ownerOfFts(c.collectionId) : undefined;
  if (owner?.builtAt) return { jobId: enqueue(c.builtAt ? '再計算' : '作成', c.collectionId, null, c.collectionId, 1).jobId, collectionId: c.collectionId };
  const primary = primaryOf(c);
  const made = membersOf(primary).every((m) => !!m.builtAt) && !!primary.builtAt;
  return { jobId: enqueue(made ? '再計算' : '作成', primary.collectionId, null, primary.collectionId, Math.max(1, inUseDocs().length)).jobId, collectionId: primary.collectionId };
}

export function chunkCounts(): ChunkCountView {
  const cols = orderedCollections().filter((c) => c.builtAt && c.kind !== 'sqlite_tables' && !['graph_entities', 'graph_communities'].includes(c.collectionId));
  const counts = cols.map((c) => D.countNodesByDoc(c.kind === 'fts5' ? (ownerOfFts(c.collectionId)?.collectionId ?? (c.baseCollectionId as string)) : c.collectionId));
  const docs = scanCorpus().map((s) => s.record).sort((a, b) => TYPE_ORDER.indexOf(a.docType) - TYPE_ORDER.indexOf(b.docType) || a.docId.localeCompare(b.docId, 'ja'));
  return {
    columns: cols.map((c) => c.collectionId),
    totals: cols.map((c, i) => (c.collectionId === 'raptor_nodes' ? D.countNodes(c.collectionId) : [...counts[i].values()].reduce((a, b) => a + b, 0))),
    rows: docs.map((d) => ({ docId: d.docId, name: d.docId.replace(/^corpus\//, ''), docType: d.docType, counts: counts.map((m) => m.get(d.docId) ?? null) })),
  };
}

// ===== データ管理（読み取りだけ。BR-16） =====
const SQLITE_DESC: Record<string, [string, string]> = {
  documents: ['文書', '文書の台帳。形式・ハッシュ・投入日時・施行日と廃止日。状態はこの表とファイルから求める。'],
  nodes: ['文書ストア', 'すべてのコレクションのチャンクの本文と位置（開始・終了・見出しのパス・親）。Chroma は本文を持たず、ここから引く。'],
  collections: ['コレクションの記録', 'コレクションごとの設定と、作ったときの埋め込みのモデル・次元数・作成日時（BR-02）。'],
  jobs: ['処理', '投入・作成・再計算・評価の状態と進み具合（BR-04）。'],
  eval_runs: ['評価', '評価の実行と、その集計（BR-05）。'],
  eval_results: ['評価', '質問ごとの結果（回答・根拠・採点の理由）。'],
  settings: ['設定', '使用中のパイプラインと LLM のモデル。'],
  xl_tables: ['検索用', 'Excel の表を読み込んだテーブルの台帳（B-09）。'],
  graph_entities: ['検索用', 'エンティティ（B-11）。'],
  graph_relations: ['検索用', 'エンティティの間の関係と、抜き出したもとの節（B-11）。'],
  graph_communities: ['検索用', 'コミュニティとその要約（B-11）。'],
};
const SQLITE_GROUPS = ['文書', '文書ストア', 'コレクションの記録', '処理', '評価', '設定', '検索用'];
const FILE_ITEMS = () => [
  { kind: '文書', name: 'corpus/' }, { kind: '評価の質問セット', name: evalFileName() }, { kind: 'Markdown 変換した文書', name: 'converted/' },
];
const listDir = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith('.')) : []);
const envRows = (): [string, string][] => (fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/) : [])
  .map((l) => l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)).filter((m): m is RegExpMatchArray => !!m)
  .map((m) => [m[1], /KEY|TOKEN|SECRET|PASSWORD/i.test(m[1]) ? '••••••••（画面には出さない）' : m[2]]);

function sqliteItems(): { kind: string; name: string; rows: number | null; disabled: boolean }[] {
  const items: { kind: string; name: string; rows: number | null; disabled: boolean }[] = [];
  for (const name of ['documents', 'nodes', 'collections', 'jobs', 'eval_runs', 'eval_results', 'settings']) items.push({ kind: SQLITE_DESC[name][0], name, rows: D.tableCount(name), disabled: false });
  for (const c of orderedCollections().filter((x) => x.kind === 'fts5')) items.push({ kind: '検索用', name: c.collectionId, rows: c.builtAt ? D.ftsCount(c.collectionId) : null, disabled: !c.builtAt });
  const xl = D.getCollection('xl_tables');
  items.push({ kind: '検索用', name: 'xl_tables', rows: xl?.builtAt ? D.tableCount('xl_tables') : null, disabled: !xl?.builtAt });
  for (const t of D.listXlTables()) items.push({ kind: '検索用', name: t.tableName, rows: t.rowCount, disabled: false });
  const g = D.getCollection('graph_entities');
  for (const name of ['graph_entities', 'graph_relations', 'graph_communities']) items.push({ kind: '検索用', name, rows: g?.builtAt ? D.tableCount(name) : null, disabled: !g?.builtAt });
  return items;
}

export function storeTree(): StoreTreeView {
  const group = (store: string, items: { kind: string; name: string; rows: number | null; disabled: boolean }[], kinds: string[]) =>
    kinds.map((label) => ({ label, items: items.filter((i) => i.kind === label).map((i): StoreItemView => ({ store, ...i })) })).filter((g) => g.items.length);
  const files = FILE_ITEMS().map((f) => ({
    ...f, disabled: false,
    rows: f.name === 'corpus/' ? listDir(CONFIG.corpusDir).length : f.name === 'converted/' ? listDir(CONFIG.convertedDir).length : questionList().length,
  }));
  const chroma = orderedCollections().filter(hasVectors).map((c) => ({ kind: 'コレクション', name: c.collectionId, rows: c.builtAt ? D.countNodes(c.collectionId) : null, disabled: !c.builtAt }));
  return {
    stores: [
      { store: 'ファイル', path: 'data/', groups: group('ファイル', files, ['文書', '評価の質問セット', 'Markdown 変換した文書']) },
      { store: 'SQLite3', path: 'data/rag.db', groups: group('SQLite3', sqliteItems(), SQLITE_GROUPS) },
      { store: 'Chroma', path: 'data/vectordb/', groups: group('Chroma', chroma, ['コレクション']) },
      { store: '環境変数', path: '.env', groups: [{ label: '接続の設定', items: [{ store: '環境変数', kind: '接続の設定', name: '.env', rows: envRows().length, disabled: false }] }] },
    ],
  };
}

const cut = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
};

export async function storeContent(store: string, name: string): Promise<StoreContentView> {
  const base = { store, name, meta: [] as { key: string; value: string }[] };
  if (store === 'ファイル') {
    if (name === 'corpus/') {
      const files = listDir(CONFIG.corpusDir);
      return { ...base, kind: '文書', rows: files.length, description: '規程・要領・表・お知らせなどのもとの文書。アプリからは書き換えない（BR-06）。',
        columns: ['ファイル', '形式'], data: files.slice(0, 100).map((f) => [`corpus/${f}`, path.extname(f).slice(1)]) };
    }
    if (name === evalFileName()) {
      const qs = questionList();
      return { ...base, kind: '評価の質問セット', rows: qs.length, description: '評価に使う 48 問。正解の根拠と回答の要点の列は、ここでは省略。アプリからは書き換えない（BR-06）。',
        columns: ['質問ID', '質問の種類', '基礎の単元で答えられるか', '質問'], data: qs.map((q) => [q.id, q.category, q.isBasic ? 'はい' : 'いいえ', cut(q.question)]) };
    }
    if (name === 'converted/') {
      const files = listDir(CONFIG.convertedDir);
      return { ...base, kind: 'Markdown 変換した文書', rows: files.length, description: 'txt 以外の文書を Markdown 変換したもの（B-01）。アプリが作る。',
        columns: ['ファイル', '元の文書', '作成日時'],
        data: files.slice(0, 100).map((f) => { const st = fs.statSync(path.join(CONFIG.convertedDir, f)); return [`converted/${f}`, `corpus/${f.replace(/\.md$/, '')}`, today(st.mtime)]; }) };
    }
    throw notFound();
  }
  if (store === 'SQLite3') {
    const item = sqliteItems().find((i) => i.name === name && !i.disabled);
    if (!item || !D.tableExists(name)) throw notFound();
    const head = D.tableHead(name, 100);
    const desc = SQLITE_DESC[name]?.[1] ?? (name.startsWith('xl_') ? `Excel の表（${D.listXlTables().find((t) => t.tableName === name)?.sheetName ?? ''}）。列 c1… の見出しは xl_tables にある。` : 'キーワード検索用の表（FTS5・trigram、B-04）。');
    return { ...base, kind: item.kind, rows: D.tableCount(name), description: desc, columns: head.columns, data: head.rows.map((r) => r.map(cut)) };
  }
  if (store === 'Chroma') {
    const c = D.getCollection(name);
    if (!c || !hasVectors(c) || !c.builtAt) throw notFound();
    const res = await V.headVectors(name, 100);
    const keys = Array.from(new Set(res.metadatas.flatMap((m) => Object.keys(m ?? {}))));
    return {
      ...base, kind: 'コレクション', rows: D.countNodes(name),
      description: 'ID（= nodes.node_id）・メタデータ。ベクトルは表示しない。本文は nodes に。',
      meta: [{ key: 'embedding_provider', value: c.embeddingProvider ?? '' }, { key: 'embedding_model', value: c.embeddingModel ?? '' },
        { key: 'dimensions', value: String(c.dimensions ?? '') }, { key: 'hnsw:space', value: 'cosine' }],
      columns: ['id', ...keys], data: res.ids.map((id, i) => [id, ...keys.map((k) => cut((res.metadatas[i] ?? {})[k]))]),
    };
  }
  if (store === '環境変数' && name === '.env') {
    const rows = envRows();
    return { ...base, kind: '接続の設定', rows: rows.length, description: '埋め込みと LLM の接続情報。API キーは画面にもログにも出さない（BR-16）。', columns: ['キー', '値'], data: rows };
  }
  throw notFound();
}

export { AppError };

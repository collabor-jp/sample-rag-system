import fs from 'node:fs';
import path from 'node:path';
import type {
  AskInput, ChoiceOption, CustomPipelineInput, CustomPipelinePreview, CustomPipelineSettings, AskResult, ChunkCountView, CollectionInput, CollectionListView, CollectionPreview, CollectionRecord,
  CollectionView, CompareDetail, ComparisonView, CompareTableRow, ConnectionCheckResult, ConnectionTarget, Delta, DocumentListView, DocumentSourceView, DocumentView, EvalResultRecord,
  EvalRunRecord, EvaluationsAccepted, EvaluationView, JobAccepted, JobKind, JobLogView, JobRecord, JobView, KpiView, NeededCollectionView, NodeKind,
  PipelineDetailView, PipelineKey, PipelineRowView, QuestionCategory, QuestionRecord, QuestionResultView, Readiness, SetEvaluationTargetView, SettingsView, StatusView, StoreContentView,
  SourceKind, SourceRecord, StoreItemView, StoreTreeView, FsListView, TypeCompareRow, EmbeddingProvider, LlmProvider, Provider,
} from '../../shared/types.js';
import { PROVIDER_LABEL, PROVIDERS } from '../../shared/types.js';
import { aoaiConfigured, aoaiDeployments, checkConnection, getLlmModel, llmModelsOf, resetClients } from './ai.js';
import { CONFIG, dimsOf, EMBEDDING_MODELS, ENV_PATH, modelOfCollection } from './config.js';
import { updateEnvFile } from './envFile.js';
import { today } from './dates.js';
import * as D from './db.js';
import { AppError, badRequest, notFound, notReady, ruleViolation } from './errors.js';
import { CATEGORIES, corpusDigest, evalFileName, toSourceView } from './eval.js';
import { csvQuestionList, defaultSet, optionOf, setForEvaluation, setLabel } from './questionSets.js';
import { fileNameOf, isFolder, isReadable, isSymlink, listFolder, readableFilesIn, resolveUnderRoot } from './convert/index.js';
import { deleteDocument, filesOf, hasVectors, ingestedDocs, membersOf, primaryOf, scanDocuments, sourceHas, ownerOfFts, type ScannedDoc } from './ingest.js';
import { enqueue, hasActiveJobs } from './jobs.js';
import { MSG } from './messages.js';
import {
  baseKeyOf, choice, compatReason, customDef, customReason, defaultCollection, displayName, genComp, neededFor, type PipelineDef, pipelineOf,
  PIPELINES, runAsk, SAMPLE_SETTINGS, selectableCollections, settingsOf,
} from './pipelines/index.js';
import * as V from './vector.js';

// 業務ルールの判定・状態と準備の判定・名称の解決・計算で求める値（docs/design-architecture.md「構成要素と責務」）

// ===== コレクションの準備 =====
const KIND_LABEL: Record<CollectionRecord['kind'], string> = {
  chroma: 'Chroma', fts5: 'SQLite3 FTS5', docstore: '文書ストア（nodes）', chroma_docstore: 'Chroma＋文書ストア',
  sqlite_tables: 'SQLite3 のテーブル', chroma_sqlite: 'Chroma＋SQLite3',
};
// 質問・投入はコレクションのモデルで埋め込むので、設定のモデルと違っても準備済み（BR-02。モデル不一致はなくした。B-063）
const collReady = (c: CollectionRecord | undefined): '準備済み' | '未作成' => (!c || !c.builtAt ? '未作成' : '準備済み');

function readinessOf(p: PipelineDef): { readiness: Readiness; reason: string | null } {
  const needed = neededFor(p).map((id) => ({ id, c: D.getCollection(id) }));
  const missing = needed.filter((n) => collReady(n.c) === '未作成');
  if (missing.length) {
    return { readiness: 'コレクション未作成', reason: p.id === 'router' ? MSG.E21(p.name, missing.map((m) => m.id).join('・')) : MSG.E22(missing[0].id) };
  }
  return { readiness: '利用可', reason: null };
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

/** 基礎の問の正答率。基礎の問がない評価の実行は null（記録済みの 0 も表示では「—」にする。B-073） */
const basicOf = (r: EvalRunRecord): number | null => (r.basicAccuracy !== null && D.hasBasic(r.runId) ? r.basicAccuracy : null);

// ===== LLM のモデル =====
const sameKey = (a: PipelineKey, b: PipelineKey) => a.pipelineId === b.pipelineId && a.collectionId === b.collectionId;

const toJobView = (j: JobRecord): JobView => ({ ...j, progressPct: Math.round((j.done / Math.max(1, j.total)) * 100) });

export function statusView(): StatusView {
  const running = D.jobsWithStatus('実行中')[0];
  return {
    llmModel: getLlmModel(), llmModels: llmModelsOf(CONFIG.llmProvider),
    embeddingProvider: CONFIG.embeddingProvider, embeddingModel: CONFIG.embeddingModel, embeddingDimensions: dimsOf(CONFIG.embeddingModel), llmProvider: CONFIG.llmProvider,
    runningJob: running ? toJobView(running) : null, hasPendingJobs: hasActiveJobs(),
  };
}

/** LLM のモデルを切り替える（FR-95）。provider を省くと使っている接続先。Azure は AOAI_DEPLOYMENTS から選び、.env の AOAI_DEPLOYMENT に書く（B-072） */
export function setLlmModel(model: unknown, provider?: unknown): StatusView {
  const p = (provider ?? CONFIG.llmProvider) as LlmProvider;
  if (p !== 'anthropic' && p !== 'foundry') throw badRequest(MSG.E02, ['provider は anthropic・foundry のどれか']);
  const models = llmModelsOf(p);
  if (typeof model !== 'string' || !models.includes(model)) throw badRequest(MSG.E02, [`llmModel は ${models.join('・') || '（選べるモデルがありません）'} のどれか`]);
  if (p === 'foundry') updateEnvFile({ AOAI_DEPLOYMENT: model });
  else D.setSetting('llm_model', model);
  return statusView();
}


export function connectionCheck(target: unknown, provider: unknown): Promise<ConnectionCheckResult> {
  if (target !== undefined && target !== 'llm' && target !== 'embedding') throw badRequest(MSG.E02, ['target は llm・embedding のどれか']);
  if (provider !== undefined && (target === undefined || !PROVIDERS[target as ConnectionTarget].includes(provider as Provider))) {
    throw badRequest(MSG.E02, ['provider は、target が embedding なら openai・azure、llm なら anthropic・foundry のどれか']);
  }
  return checkConnection(target as ConnectionTarget | undefined, provider as Provider | undefined);
}

// ===== 設定（SC-08。B-053） =====
export function settingsView(): SettingsView {
  return {
    providers: { embedding: CONFIG.embeddingProvider, llm: CONFIG.llmProvider },
    keys: { openai: !!process.env.OPENAI_API_KEY, azure: !!process.env.AOAI_API_KEY, anthropic: !!process.env.ANTHROPIC_API_KEY, foundry: !!process.env.AOAI_API_KEY },
    azure: { endpoint: process.env.AOAI_ENDPOINT || null, apiVersion: process.env.AOAI_API_VERSION || null },
    llm: {
      anthropic: { model: getLlmModel('anthropic'), models: llmModelsOf('anthropic') },
      foundry: { model: getLlmModel('foundry') || null, models: llmModelsOf('foundry') },
    },
    embeddingModel: CONFIG.embeddingModel, embeddingModels: EMBEDDING_MODELS.map((m) => ({ ...m })),
    busy: hasActiveJobs(),
  };
}

// 改行や「=」で .env に別の行を書き込ませないため、英数字と「-」「_」だけを受け付ける
const KEY_FORM = /^[A-Za-z0-9_-]{10,300}$/;
/** 画面と API から書けるキー（FR-97）。aoai は埋め込みと LLM で共通の AOAI_API_KEY。Azure の宛先などは .env の AOAI_* に手で書き、ここでは受け付けない（BR-34・B-072） */
const KEY_ENV = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', aoai: 'AOAI_API_KEY' } as const;

/** API キーを .env に書く（FR-97）。キーの値は返さない。処理の実行中・待ちは断る（BR-28） */
export function saveKeys(body: Record<string, unknown>): SettingsView {
  const patch: Record<string, string> = {};
  for (const k of Object.keys(body)) if (!(k in KEY_ENV)) throw badRequest(MSG.E02, [`${k} は受け付けません（openai・anthropic・aoai。Azure のエンドポイントなどは .env の AOAI_* に書く）`]);
  for (const [k, env] of Object.entries(KEY_ENV)) {
    const v = body[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !KEY_FORM.test(v)) throw badRequest(MSG.E52);
    patch[env] = v;
  }
  if (!Object.keys(patch).length) throw badRequest(MSG.E02, ['キーを 1 つ以上']);
  if (hasActiveJobs()) throw ruleViolation(MSG.E50);
  updateEnvFile(patch);
  resetClients();
  return settingsView();
}

/** その接続先を使えるか。Azure は AOAI のエンドポイントとキー（LLM はさらにデプロイが 1 つ以上）、ほかはキーがあるか */
const isReady = (p: Provider) => (p === 'azure' ? aoaiConfigured() : p === 'foundry' ? aoaiConfigured() && aoaiDeployments().length > 0 : !!process.env[KEY_ENV[p]]);

/** 使う接続先を切り替えて .env に書く（FR-103）。埋め込みは処理の実行中・待ちは断る（BR-28）。LLM はモデルと同じく処理中でも切り替えられる */
export function setProvider(target: unknown, provider: unknown): SettingsView {
  if ((target !== 'embedding' && target !== 'llm') || !PROVIDERS[target].includes(provider as Provider)) {
    throw badRequest(MSG.E02, ['target は embedding（provider は openai・azure）か llm（provider は anthropic・foundry）']);
  }
  const p = provider as Provider;
  if (!isReady(p)) throw ruleViolation(MSG.E69(PROVIDER_LABEL[p]));
  if (target === 'embedding') {
    if (hasActiveJobs()) throw ruleViolation(MSG.E50);
    updateEnvFile({ EMBEDDING_PROVIDER: p });
    CONFIG.embeddingProvider = p as EmbeddingProvider;
  } else {
    updateEnvFile({ LLM_PROVIDER: p });
    CONFIG.llmProvider = p as LlmProvider;
  }
  return settingsView();
}

/** コレクションを追加するときの既定の埋め込みのモデルを切り替えて .env に書く（FR-98）。作成済みのコレクションは変えない（BR-02） */
export function setEmbeddingModel(model: unknown): SettingsView {
  if (typeof model !== 'string' || !EMBEDDING_MODELS.some((m) => m.model === model)) throw badRequest(MSG.E02, ['embeddingModel は text-embedding-3-small・text-embedding-3-large のどれか']);
  if (hasActiveJobs()) throw ruleViolation(MSG.E50);
  updateEnvFile({ EMBEDDING_MODEL: model });
  CONFIG.embeddingModel = model;
  return settingsView();
}

// ===== 文書 =====
function docView(s: ScannedDoc): DocumentView {
  const d = s.record;
  return {
    docId: d.docId, name: fileNameOf(d.docId), docType: d.docType, status: s.status,
    markdown: d.docType === 'txt' ? '不要' : d.convertedPath ? '変換済み' : '—', ingestedAt: d.ingestedAt ? d.ingestedAt.slice(0, 16) : null,
    canDelete: s.status !== '未登録',
  };
}
const TYPE_ORDER = ['txt', 'docx', 'xlsx', 'pptx', 'pdf'];
const byTypeAndName = (a: ScannedDoc, b: ScannedDoc) => TYPE_ORDER.indexOf(a.record.docType) - TYPE_ORDER.indexOf(b.record.docType) || a.record.docId.localeCompare(b.record.docId, 'ja');
const tallyOf = (docs: ScannedDoc[]) => ({
  registered: docs.filter((d) => d.status === '利用中').length,
  stale: docs.filter((d) => d.status === '利用中（要再登録）').length, unregistered: docs.filter((d) => d.status === '未登録').length,
});
const sourceLabel = (src: SourceRecord) => (src.kind === 'folder' ? src.name : `${src.folder}/${src.name}`);

/** SC-00 の 2 段の表（FR-01）。読み込み元は場所の順、その下の文書は形式・文書名の順 */
export function documentsView(): DocumentListView {
  const docs = scanDocuments().sort(byTypeAndName);
  const sources: DocumentSourceView[] = D.listSources().map((src) => {
    const mine = docs.filter((d) => d.sourceId === src.sourceId);
    const tally = tallyOf(mine);
    return { sourceId: src.sourceId, kind: src.kind, label: sourceLabel(src), path: src.path, tally, canIngest: tally.stale + tally.unregistered > 0, documents: mine.map(docView) };
  });
  return { summary: { total: docs.length, ...tallyOf(docs) }, sources, documents: sources.flatMap((x) => x.documents) };
}

function acceptIngest(targets: ScannedDoc[], target: string, api: string, sourceId: number | null): JobAccepted {
  if (!targets.length) throw ruleViolation(MSG.E11);
  return { jobId: enqueue('投入', target, null, null, targets.length, api, sourceId).jobId };
}

/** すべての読み込み元の未登録・利用中（要再登録）の文書を投入する（画面からは使わない。B-056） */
export function startIngest(): JobAccepted {
  const targets = scanDocuments().filter((s) => s.status !== '利用中');
  const target = targets.length === 1 ? targets[0].record.docId : `未登録・利用中（要再登録）の文書（${targets.length} 件）`;
  return acceptIngest(targets, target, 'POST /api/documents/ingest', null);
}

/** 読み込み元の［登録］（FR-02）：その下の未登録・利用中（要再登録）の文書だけを投入する */
export function startSourceIngest(rawId: string): JobAccepted {
  const src = sourceById(rawId);
  const targets = scanDocuments().filter((s) => s.sourceId === src.sourceId && s.status !== '利用中');
  return acceptIngest(targets, `${sourceLabel(src)}（${targets.length} 件）`, `POST /api/sources/${src.sourceId}/ingest`, src.sourceId);
}

export async function removeDocument(docId: string): Promise<DocumentView> {
  const s = scanDocuments().find((x) => x.record.docId === docId);
  if (!s) throw notFound();
  if (s.status === '未登録') throw ruleViolation(MSG.E13);
  // 処理の実行中・待ちがあるあいだは削除しない【推測：BR-19】
  if (hasActiveJobs()) throw ruleViolation(MSG.E07);
  await deleteDocument(s.record);
  const after = scanDocuments().find((x) => x.record.docId === docId);
  return after ? docView(after) : { ...docView(s), status: '未登録', ingestedAt: null, canDelete: false };
}

// ===== 読み込み元（B-056） =====
function sourceById(raw: string): SourceRecord {
  const id = Number(raw);
  const src = Number.isInteger(id) ? D.getSource(id) : undefined;
  if (!src) throw notFound();
  return src;
}

/** 追加のダイアログでたどるフォルダー（BROWSE_ROOT の下だけ。BR-29） */
export function fsView(raw: unknown, kind?: unknown): FsListView {
  const want = typeof raw === 'string' && raw ? raw : CONFIG.browseRoot;
  const dir = resolveUnderRoot(want);
  if (!dir || isSymlink(path.resolve(want)) || !isFolder(dir)) throw badRequest(MSG.E56);
  const root = resolveUnderRoot(CONFIG.browseRoot) as string;
  const parent = dir === root ? null : path.dirname(dir);
  if (kind !== 'csv') return { path: dir, parent, ...listFolder(dir) };
  // 評価セットの CSV をインポートするとき（FR-36）は、CSV だけを出す
  const csvIn = (d: string) => { try { return fs.readdirSync(d).filter((n) => /\.csv$/i.test(n) && !n.startsWith('.') && !isSymlink(path.join(d, n)) && fs.statSync(path.join(d, n)).isFile()).sort((a, b) => a.localeCompare(b, 'ja')); } catch { return []; } };
  const { dirs } = listFolder(dir);
  return { path: dir, parent, dirs: dirs.map((d) => ({ ...d, fileCount: csvIn(d.path).length })), files: csvIn(dir).map((n) => ({ name: n, path: path.join(dir, n), docType: 'csv' as const })) };
}

/** 読み込み元を足す（FR-06・FR-07）。重なり・範囲・形式はここで判定する（BR-29） */
export function addSource(body: Record<string, unknown>): DocumentSourceView {
  const kind = body.kind, raw = body.path;
  if ((kind !== 'folder' && kind !== 'file') || typeof raw !== 'string' || !raw) throw badRequest(MSG.E02, ['kind は folder・file のどちらか、path は場所の文字']);
  const real = resolveUnderRoot(raw);
  // シンボリックリンクを解いた先は受け付けない（リンクで BROWSE_ROOT の外や別の場所を指させないため）
  if (!real || isSymlink(path.resolve(raw)) || (kind === 'folder' ? !isFolder(real) : !isReadable(real))) throw badRequest(MSG.E56);
  const folder = path.basename(kind === 'folder' ? real : path.dirname(real));
  const name = path.basename(real);
  const dir = kind === 'folder' ? real : path.dirname(real);
  const sources = D.listSources();
  const dirOf = (x: SourceRecord) => (x.kind === 'folder' ? x.path : path.dirname(x.path));
  const sameName = sources.filter((x) => x.folder === folder);
  const other = sameName.find((x) => dirOf(x) !== dir);
  if (other) throw ruleViolation(MSG.E53(folder, dirOf(other)));
  if (sources.some((x) => x.path === real) || sameName.some((x) => x.kind === 'folder') || (kind === 'folder' && sameName.length)) {
    throw ruleViolation(MSG.E54(kind === 'folder' ? folder : `${folder}/${name}`));
  }
  if (kind === 'folder' && !readableFilesIn(real).length) throw ruleViolation(MSG.E55);
  const src = D.insertSource({ kind: kind as SourceKind, name: kind === 'folder' ? folder : name, folder, path: real });
  return documentsView().sources.find((x) => x.sourceId === src.sourceId) as DocumentSourceView;
}

/** 読み込み元を解除する（FR-08）：その下の文書のチャンクを消し、文書と読み込み元の行を消す。元のファイルは消さない */
export async function removeSource(rawId: string): Promise<{ removedDocs: number }> {
  const src = sourceById(rawId);
  if (hasActiveJobs()) throw ruleViolation(MSG.E07);
  const docs = D.listDocuments().filter((d) => sourceHas(src, d.docId));
  for (const d of docs) if (d.ingestedAt) await deleteDocument(d);
  D.deleteSourceRows(src.sourceId, docs.map((d) => d.docId));
  return { removedDocs: docs.length };
}

// ===== パイプライン =====
/** パイプラインの表の正答率：既定の評価セット（確定したもののうち最初）で評価した最新の実行 */
const latestRun = (k: PipelineKey): EvalRunRecord | undefined => { const qs = defaultSet()?.questionSetId ?? null; return D.runsOf(k.pipelineId, k.collectionId).find((r) => r.questionSetId === qs); };
/** 比べる実行：同じ評価セット・今の文書の組で評価した最新の実行（BR-32） */
const latestComparable = (k: PipelineKey, qs: number | null, digest: string): EvalRunRecord | undefined =>
  D.runsOf(k.pipelineId, k.collectionId).find((r) => r.questionSetId === qs && r.corpusDigest === digest);
/** 評価・比較で使う評価セット（省いたときは既定のもの）。確定していないものは選べない */
function pickSet(raw: unknown) {
  if (raw === undefined || raw === null || raw === '') return defaultSet();
  const s = D.getQuestionSet(Number(raw));
  if (!s || s.status !== '確定') throw notFound();
  return s;
}

export function parseKeys(raw: unknown): PipelineKey[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [pipelineId, collectionId = ''] = x.split(':');
    return { pipelineId, collectionId };
  });
}

const cidOf = (p: PipelineDef) => (p.id === 'router' ? '' : defaultCollection(p));

function pipelineRow(p: PipelineDef): PipelineRowView {
  const cid = cidOf(p);
  const comp = p.comp;
  const b = p.base ? pipelineOf(p.base) : undefined;
  const cell = (k: keyof typeof comp) => ({ value: comp[k], changed: !!b && b.comp[k] !== comp[k] });
  const r = readinessOf(p);
  const run = latestRun({ pipelineId: p.id, collectionId: cid });
  return {
    pipelineId: p.id, collectionId: cid, no: p.no, name: p.name, isCustom: !!p.custom,
    // コレクションの色は、独自のパイプラインで複製元から変えたときだけ付ける（SC-07）
    collectionChanged: !!p.custom && !!b && defaultCollection(b) !== cid,
    load: cell('load'), split: cell('split'), index: cell('index'), route: cell('route'),
    filter: cell('filter'), retrieve: cell('retrieve'), rerank: cell('rerank'), context: cell('context'),
    baseId: p.base, readiness: r.readiness, accuracy: run?.accuracy ?? null,
  };
}

/** 既定のパイプラインの一覧（FR-11） */
export function pipelineRows(): PipelineRowView[] {
  return PIPELINES.map(pipelineRow);
}

/** 独自のパイプラインの一覧（FR-15。作った順） */
export function customRows(): PipelineRowView[] {
  return D.listCustomPipelines().map((c) => pipelineRow(customDef(c)));
}

export function pipelineDetail(pipelineId: string): PipelineDetailView {
  const p = pipelineOf(pipelineId);
  if (!p) throw notFound();
  const row = pipelineRow(p);
  const needed: NeededCollectionView[] = p.id === 'router' ? [] : neededFor(p).map((id) => {
    const c = D.getCollection(id);
    return { collectionId: id, kindLabel: c ? KIND_LABEL[c.kind] : '', readiness: collReady(c) };
  });
  const evaluated = D.countRunsOf(p.id) > 0;
  return { ...row, description: p.desc, neededCollections: needed, blockedReason: readinessOf(p).reason, evaluated, canDelete: !!p.custom && !evaluated };
}

// ===== 独自のパイプライン（B-041。判定はすべてここで行う：BR-13・BR-27） =====
const FILTERS = ['none', 'date'] as const;
const RETRIEVES = ['vec', 'hybrid'] as const;
const CONTEXTS = ['chunk', 'parent'] as const;
const FILTER_LABEL: Record<string, string> = { none: 'なし', date: '今の版に絞る' };
const RETRIEVE_LABEL: Record<string, string> = { vec: 'ベクトル', hybrid: 'ベクトル＋キーワード（RRF）' };
const RERANK_LABEL: Record<string, string> = { no: 'なし', yes: 'LLM で採点し直し（20 件→5 件）' };
const CONTEXT_LABEL: Record<string, string> = { chunk: 'チャンク 5 件', parent: '親の節を最大 4 件' };

/** 複製元にできるパイプライン（基準〜改善 6 と独自のパイプライン） */
function copyableBases(): PipelineDef[] {
  return [...Object.keys(SAMPLE_SETTINGS).map((id) => pipelineOf(id) as PipelineDef), ...D.listCustomPipelines().map(customDef)];
}
function baseOrThrow(baseId: unknown): { base: PipelineDef; bs: CustomPipelineSettings } {
  if (typeof baseId !== 'string' || !baseId) throw badRequest(MSG.E02, ['baseId']);
  const base = pipelineOf(baseId);
  if (!base) throw notFound();
  const bs = settingsOf(base);
  if (!bs) throw badRequest(MSG.E02, ['複製元は、既定のパイプラインの基準〜改善 6 か独自のパイプライン']);
  return { base, bs };
}
/** 送られた段階の設定を確かめる（形の誤りは 400） */
function settingsFrom(input: Record<string, unknown>, fallback: CustomPipelineSettings): CustomPipelineSettings {
  const pick = <T extends string>(k: string, list: readonly T[]): T => {
    const v = input[k];
    if (v === undefined || v === '') return fallback[k as keyof CustomPipelineSettings] as T;
    if (typeof v !== 'string' || !list.includes(v as T)) throw badRequest(MSG.E02, [`${k} は ${list.join('・')} のどれか`]);
    return v as T;
  };
  const rr = input.rerank;
  const rerank = rr === undefined || rr === '' ? fallback.rerank : rr === true || rr === 'true' ? true : rr === false || rr === 'false' ? false : null;
  if (rerank === null) throw badRequest(MSG.E02, ['rerank は true か false']);
  const cid = input.collectionId;
  if (cid !== undefined && cid !== '' && typeof cid !== 'string') throw badRequest(MSG.E02, ['collectionId']);
  return { collectionId: (cid as string) || fallback.collectionId, filter: pick('filter', FILTERS), retrieve: pick('retrieve', RETRIEVES), rerank, context: pick('context', CONTEXTS) };
}
/** コレクションが成り立たない理由（未作成を含む） */
function collReason(cid: string, set: CustomPipelineSettings): string {
  const c = D.getCollection(cid);
  if (!c) return '対象外';
  return customReason(c, set) || (collReady(c) === '準備済み' ? '' : '未作成');
}
function nameError(name: unknown): string | null {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) return MSG.E48;
  if (n.length > 60) return MSG.E02;
  const used = [...PIPELINES.map((p) => p.name), ...D.listCustomPipelines().map((c) => c.name)];
  return used.includes(n) ? MSG.E46(n) : null;
}

/** 作るカードの出来上がりと選択肢（FR-16。GET /api/custom-pipelines/preview） */
export function customPreview(q: Record<string, unknown>): CustomPipelinePreview {
  const { base, bs } = baseOrThrow(q.baseId);
  const set = settingsFrom(q, bs);
  if (!D.getCollection(set.collectionId)) throw notFound();
  const comp = genComp(base, bs, set);
  const cell = (v: string, b: string) => ({ value: v, changed: v !== b });
  const opt = (k: keyof CustomPipelineSettings, value: string, label: string, v: CustomPipelineSettings[keyof CustomPipelineSettings]): ChoiceOption =>
    choice(value, label, customReason(D.getCollection(set.collectionId) as CollectionRecord, { ...set, [k]: v }));
  const why = collReason(set.collectionId, set);
  const nameErr = nameError(q.name);
  return {
    baseId: base.id, settings: set,
    bases: copyableBases().map((b) => ({ pipelineId: b.id, label: `${b.no} ${b.name}（${b.id}）` })),
    cells: {
      load: cell(comp.load, base.comp.load), split: cell(comp.split, base.comp.split), index: cell(comp.index, base.comp.index),
      collection: cell(set.collectionId, bs.collectionId), route: cell(comp.route, base.comp.route), filter: cell(comp.filter, base.comp.filter),
      retrieve: cell(comp.retrieve, base.comp.retrieve), rerank: cell(comp.rerank, base.comp.rerank), context: cell(comp.context, base.comp.context),
    },
    options: {
      collectionId: selectableCollections().map((c) => choice(c.collectionId, c.collectionId, collReason(c.collectionId, set))),
      filter: FILTERS.map((f) => opt('filter', f, FILTER_LABEL[f], f)),
      retrieve: RETRIEVES.map((f) => opt('retrieve', f, RETRIEVE_LABEL[f], f)),
      rerank: (['no', 'yes'] as const).map((f) => opt('rerank', f, RERANK_LABEL[f], f === 'yes')),
      context: CONTEXTS.map((f) => opt('context', f, CONTEXT_LABEL[f], f)),
    },
    error: nameErr ?? (why ? MSG.E24(set.collectionId, why) : null),
  };
}

/** 独自のパイプラインを保存する（FR-16。POST /api/custom-pipelines） */
export function createCustom(input: Partial<CustomPipelineInput> & Record<string, unknown>): PipelineDetailView {
  const { bs } = baseOrThrow(input.baseId);
  if (typeof input.name !== 'string') throw badRequest(MSG.E02, ['name']);
  for (const k of ['collectionId', 'filter', 'retrieve', 'rerank', 'context']) if (input[k] === undefined) throw badRequest(MSG.E02, [k]);
  const set = settingsFrom(input, bs);
  if (!D.getCollection(set.collectionId)) throw notFound();
  const nameErr = nameError(input.name);
  if (nameErr === MSG.E48 || nameErr === MSG.E02) throw badRequest(MSG.E02, ['name は 1〜60 字']);
  if (nameErr) throw ruleViolation(nameErr);
  const why = collReason(set.collectionId, set);
  if (why) throw ruleViolation(MSG.E24(set.collectionId, why));
  const rec = D.insertCustomPipeline({ name: input.name.trim(), baseId: input.baseId as string, ...set });
  return pipelineDetail(rec.pipelineId);
}

/** 未評価の独自のパイプラインを削除する（FR-17・BR-27。DELETE /api/custom-pipelines/:id） */
export function deleteCustom(pipelineId: string): void {
  const c = D.getCustomPipeline(pipelineId);
  if (!c) throw notFound();
  if (D.countRunsOf(pipelineId) > 0) throw ruleViolation(MSG.E45);
  const busy = [...D.jobsWithStatus('待ち'), ...D.jobsWithStatus('実行中')].some((j) => j.pipelineId === pipelineId);
  if (busy) throw ruleViolation(MSG.E47);
  // 複製元になっているものは消さない（複製したものの前提と文言が、複製元の定義から求まるため）
  if (D.listCustomPipelines().some((x) => x.baseId === pipelineId)) throw ruleViolation(MSG.E49);
  D.deleteCustomPipeline(pipelineId);
}

function validateQuestion(q: unknown): string {
  if (typeof q !== 'string' || !q.trim()) throw badRequest(MSG.E01);
  if (q.trim().length > 1000) throw badRequest(MSG.E03);
  return q.trim();
}
function ensureRunnable(p: PipelineDef): void {
  if (!ingestedDocs().length) throw notReady(MSG.E05);
  const r = readinessOf(p);
  if (r.reason) throw ruleViolation(r.reason);
}

export async function ask(pipelineId: string, input: Partial<AskInput>): Promise<AskResult> {
  const question = validateQuestion(input.question);
  const { p, cid } = resolveKey(pipelineId, input.collectionId);
  ensureRunnable(p);
  const out = await runAsk(p, cid, question, today());
  return {
    pipelineId: p.id, collectionId: cid, answer: out.answer, isNoInfo: out.isNoInfo, route: out.route,
    sources: out.sources.map(toSourceView), latencySec: out.latencySec, llmCalls: out.llmCalls, tokens: out.tokens, headingNote: out.headingNote,
  };
}

// ===== 評価 =====
/** 評価セットの行の［評価を実行］（FR-101）。all は、準備のできた既定と独自のパイプラインを、既定のコレクションで 1 件ずつ受け付ける（BR-04） */
/** 評価を実行のダイアログで選べるパイプライン（既定・独自の順）。評価できるかと、この評価セットでの評価の状態を返す（FR-101・B-067） */
export function setEvaluationTargets(questionSetId: string): SetEvaluationTargetView[] {
  const set = pickSet(questionSetId);
  if (!set) throw notFound();
  const digest = corpusDigest();
  return allPipelineDefs().map((p): SetEvaluationTargetView => {
    const cid = cidOf(p);
    const runs = D.runsOf(p.id, cid).filter((r) => r.questionSetId === set.questionSetId);
    const cur = runs.find((r) => r.corpusDigest === digest);
    const last = cur ?? runs[0];
    return { pipelineId: p.id, collectionId: cid, no: p.no, name: p.name, reason: readinessOf(p).reason,
      state: cur ? '評価済み' : last ? '文書が変わった後は未評価' : '未評価',
      lastRunAt: last ? (last.finishedAt ?? last.startedAt).slice(0, 16) : null, accuracy: cur ? cur.accuracy : null };
  });
}

const allPipelineDefs = (): PipelineDef[] => [...PIPELINES, ...D.listCustomPipelines().map(customDef)];

/** 評価セットの行の［評価を実行］（FR-101）。選んだパイプラインを、一覧の順に 1 件ずつ受け付ける（BR-04）。1 つでも評価できなければ、どれも受け付けない */
export async function startSetEvaluation(questionSetId: string, pipelineIds: unknown): Promise<EvaluationsAccepted> {
  if (!Array.isArray(pipelineIds) || !pipelineIds.length || pipelineIds.some((x) => typeof x !== 'string' || !x) || new Set(pipelineIds).size !== pipelineIds.length) {
    throw badRequest(MSG.E02, ['pipelineIds はパイプラインの ID の並び（1 つ以上・重ならない）']);
  }
  const set = await setForEvaluation(questionSetId);
  const ids = pipelineIds as string[];
  const defs = allPipelineDefs();
  for (const id of ids) if (!defs.some((p) => p.id === id)) throw notFound();
  const targets = defs.filter((p) => ids.includes(p.id));
  for (const p of targets) ensureRunnable(p);
  return { jobIds: targets.map((p) => enqueue('評価', p.id, p.id, cidOf(p) || null, D.countQuestions(set.questionSetId), `POST /api/question-sets/${set.questionSetId}/evaluations`, null, { questionSetId: set.questionSetId }).jobId) };
}

export async function startEvaluation(pipelineId: string, input: { collectionId?: string; questionSetId?: unknown }): Promise<JobAccepted> {
  const { p, cid } = resolveKey(pipelineId, input.collectionId);
  ensureRunnable(p);
  const set = await setForEvaluation(input.questionSetId);
  return { jobId: enqueue('評価', p.id, p.id, cid || null, D.countQuestions(set.questionSetId), `POST /api/pipelines/${p.id}/evaluations`, null, { questionSetId: set.questionSetId }).jobId };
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

export function evaluationView(pipelineId: string, collectionId?: string, questionSetId?: unknown): EvaluationView {
  const { p, cid } = resolveKey(pipelineId, collectionId);
  const set = pickSet(questionSetId);
  const qsId = set?.questionSetId ?? null;
  const digest = corpusDigest();
  const runs = D.runsOf(p.id, cid);
  const cur = latestComparable({ pipelineId: p.id, collectionId: cid }, qsId, digest);
  const bk = baseKeyOf(p);
  const base = bk ? latestComparable(bk, qsId, digest) : undefined;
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
    kpi('正答率（基礎の問）', cur ? basicOf(cur) : null, base ? basicOf(base) : null, f1, 'pt'),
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
  const qtext = new Map((qsId === null ? [] : D.questionsOf(qsId)).map((q) => [q.questionId, q.question]));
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
    pipelineId: p.id, collectionId: cid, name: displayName(p), questionSet: set ? optionOf(set) : null, baseKey: bk, baseState, kpis, typeCompare,
    runs: runs.map((r) => ({ runId: r.runId, at: (r.finishedAt ?? r.startedAt).slice(0, 16), llmModel: r.llmModel,
      questionSetLabel: setLabel(r.questionSetId), corpusLabel: r.corpusDigest.slice(0, 8), isCurrentCorpus: r.corpusDigest === digest, accuracy: r.accuracy ?? 0,
      basicAccuracy: basicOf(r), recall: r.recall ?? 0, mrr: r.mrr ?? 0, faithfulness: r.faithfulness ?? 0 })),
    questions,
  };
}

// ===== 比較 =====
/** 既定のパイプライン（表の並び）、独自のパイプライン（作った順）の順 */
const order = (k: PipelineKey) => { const i = PIPELINES.findIndex((p) => p.id === k.pipelineId); return i >= 0 ? i : PIPELINES.length + D.listCustomPipelines().findIndex((c) => c.pipelineId === k.pipelineId); };

export function comparisonView(keysRaw: unknown, questionSetId?: unknown): ComparisonView {
  const set = pickSet(questionSetId);
  const digest = corpusDigest();
  const latest = D.latestRuns(set?.questionSetId ?? null, digest).filter((r) => pipelineOf(r.pipelineId))
    .sort((a, b) => order(a) - order(b) || a.collectionId.localeCompare(b.collectionId));
  const all = latest.map((r) => {
    const p = pipelineOf(r.pipelineId) as PipelineDef;
    return {
      pipelineId: r.pipelineId, collectionId: r.collectionId, no: p.no, name: displayName(p),
      accuracy: r.accuracy ?? 0, basicAccuracy: basicOf(r), recall: r.recall ?? 0, mrr: r.mrr ?? 0, faithfulness: r.faithfulness ?? 0,
      avgLatencySec: r.avgLatencySec ?? 0, avgLlmCalls: r.avgLlmCalls ?? 0, avgTokens: r.avgTokens ?? 0, llmModel: r.llmModel, embeddingModel: r.embeddingModel,
    };
  });
  let keys = parseKeys(keysRaw);
  if (typeof keysRaw === 'string' && keysRaw.trim() && (keys.length < 1 || keys.length > 6)) throw badRequest(MSG.E25);
  if (keys.length > 6) throw badRequest(MSG.E25);
  // 省いたときは、評価したもののうち表の並びで先頭のもの（使用中のパイプラインはなくした。B-041）
  if (!keys.length && latest[0]) keys = [{ pipelineId: latest[0].pipelineId, collectionId: latest[0].collectionId }];
  const runs = keys.map((k) => {
    const r = latest.find((x) => sameKey(x, k));
    if (!r) throw notFound();
    return r;
  });
  const results = runs.map((r) => D.resultsOf(r.runId));
  const stats = results.map(categoryStats);
  // 指標の行を開いたときの質問（FR-102）。根拠の取得率・順位は、正解の根拠がない K 未記載を除く
  const qs = set ? D.questionsOf(set.questionSetId) : [];
  const idsOf = (f: (q: QuestionRecord) => boolean) => qs.filter(f).map((q) => q.questionId);
  const withEvidence = idsOf((q) => q.category !== 'K 未記載');
  const best = (vals: number[], higher: boolean) => {
    if (vals.length < 2 || vals.every((v) => v === vals[0])) return null;
    return higher ? Math.max(...vals) : Math.min(...vals);
  };
  const table: CompareTableRow[] = CATEGORIES.map((c, ) => {
    const vals = stats.map((s) => s.get(c)?.acc ?? 0);
    const b = best(vals, true);
    return { label: c, isTotal: false, cells: stats.map((s, i) => ({ value: `${vals[i]}% / ${s.get(c)?.rec ?? '—'}${s.get(c)?.rec === null ? '' : '%'}`, best: b !== null && vals[i] === b })),
      detail: 'correct', questionIds: idsOf((q) => q.category === c) };
  });
  // 値が null の列は「—」にして、いちばん良い値の比べ方からも外す（基礎の問がない評価。B-073）
  const add = (label: string, get: (r: EvalRunRecord) => number | null, fmt: (x: number) => string, higher: boolean, detail: CompareDetail | null = null, questionIds: string[] = []) => {
    const vals = runs.map(get);
    const b = best(vals.filter((v): v is number => v !== null), higher);
    table.push({ label, isTotal: true, cells: vals.map((v) => ({ value: v === null ? '—' : fmt(v), best: b !== null && v === b })), detail, questionIds });
  };
  add('全体（正答率）', (r) => r.accuracy ?? 0, (x) => `${x.toFixed(1)}%`, true, 'correct', idsOf(() => true));
  add('基礎の問（正答率）', basicOf, (x) => `${x.toFixed(1)}%`, true, 'correct', idsOf((q) => q.isBasic));
  add('根拠の取得率', (r) => r.recall ?? 0, (x) => `${x.toFixed(1)}%`, true, 'recall', withEvidence);
  add('根拠の順位（MRR）', (r) => r.mrr ?? 0, (x) => x.toFixed(2), true, 'rank', withEvidence);
  add('平均の応答時間', (r) => r.avgLatencySec ?? 0, (x) => `${x.toFixed(1)} 秒`, false);
  add('平均の LLM 呼び出し', (r) => r.avgLlmCalls ?? 0, (x) => `${x.toFixed(1)} 回`, false);
  add('平均のトークン数', (r) => r.avgTokens ?? 0, (x) => Math.round(x).toLocaleString('en-US'), false);
  return {
    questionSet: set ? optionOf(set) : null, corpus: { docCount: ingestedDocs().length, digest: digest.slice(0, 8) },
    all,
    selected: runs.map((r, i) => ({ pipelineId: r.pipelineId, collectionId: r.collectionId, name: displayName(pipelineOf(r.pipelineId) as PipelineDef), colorIndex: i, embeddingModel: r.embeddingModel })),
    table,
    chart: CATEGORIES.map((c) => ({ category: c, values: stats.map((s) => s.get(c)?.acc ?? 0) })),
    questions: qs.map((q) => ({
      questionId: q.questionId, category: q.category, isBasic: q.isBasic, question: q.question, points: JSON.parse(q.pointsJson) as string[],
      cells: results.map((rs) => {
        const r = rs.find((x) => x.questionId === q.questionId);
        return {
          correct: r?.correct ?? false, answer: r?.answer ?? '',
          recallPct: r?.recall === null || r?.recall === undefined ? null : Math.round(r.recall * 100),
          // 根拠の順位は、順位の逆数（reciprocalRank）から戻す。0 は重なる根拠がない
          rank: r?.reciprocalRank ? Math.round(1 / r.reciprocalRank) : null,
        };
      }),
    })),
  };
}

// ===== 処理 =====
const JOB_KINDS: JobKind[] = ['投入', '作成', '再計算', '評価', '質問の作成'];
export function jobsView(kind: unknown, pipelineId: unknown): JobView[] {
  if (kind !== undefined && kind !== '' && !JOB_KINDS.includes(kind as JobKind)) throw badRequest(MSG.E02, ['kind']);
  let rel: Set<string> | null = null;
  let pid: string | null = null;
  if (typeof pipelineId === 'string' && pipelineId) {
    const p = pipelineOf(pipelineId);
    if (!p) throw notFound();
    pid = p.id;
    rel = new Set(neededFor(p));
  }
  return D.listJobs()
    .filter((j) => !kind || j.kind === kind)
    .filter((j) => !rel || j.pipelineId === pid || (j.collectionId && rel.has(j.collectionId) && j.kind !== '評価') || j.kind === '投入')
    .map(toJobView);
}

/** 処理のログ（FR-73）。after より後の行だけを返す（実行中の画面が続きを取るため） */
export function jobLogs(jobId: string, after: unknown): JobLogView[] {
  if (!/^\d+$/.test(jobId)) throw notFound();
  if (after !== undefined && (typeof after !== 'string' || !/^\d+$/.test(after))) throw badRequest(MSG.E02, ['after']);
  if (!D.getJob(Number(jobId))) throw notFound();
  return D.listJobLogs(Number(jobId), after === undefined ? 0 : Number(after));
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
  const all = allPipelineDefs();
  const used = (id: string) => all.filter((p) => neededFor(p).includes(id) && p.id !== 'router');
  const active = D.activeRebuildCollections();
  const collections: CollectionView[] = orderedCollections().map((c) => {
    const rb = rebuildTargetOf(c);
    const self = rb.target.collectionId === c.collectionId;
    const ready = collReady(c);
    const users = used(c.collectionId);
    const model = hasVectors(c) ? modelOfCollection(c) : null;
    return {
      collectionId: c.collectionId, kindLabel: KIND_LABEL[c.kind],
      // 既定と独自に分けて返し、既定のコレクションと追加したコレクションを見分けられるようにする（B-063）
      usedByBuiltin: users.filter((p) => !p.custom).map((p) => p.id), usedByCustom: users.filter((p) => !!p.custom).map((p) => p.id),
      count: c.builtAt ? countOf(c) : null, countNote: c.collectionId === 'pc_parent' ? '（親の節）' : '', readiness: ready,
      // そのコレクションの埋め込みのモデル（BR-02）。未作成でも、作るときのモデル（名前で決まる）を返す
      embeddingModel: model, dimensions: model ? dimsOf(model) : null,
      builtAt: c.builtAt ? c.builtAt.slice(0, 16) : null, canView: !!c.builtAt,
      // 組に入る行は主と一緒に作るので、操作を出さずに主の名前を返す（BR-35）
      action: self ? rb.kind : null, withPrimary: self ? null : rb.target.collectionId, blockedReason: rebuildBlockedReason(c, active),
    };
  });
  return {
    embedding: { provider: CONFIG.embeddingProvider, model: CONFIG.embeddingModel, dimensions: dimsOf(CONFIG.embeddingModel) },
    collections, nodeKinds: D.nodeKindCounts().map((k) => ({ kind: k.kind as NodeKind, count: k.count })),
  };
}

function previewOf(input: Partial<CollectionInput>): { name: string; ftsName: string | null; error: string | null; status: number } {
  const size = Number(input.size);
  if (![200, 500, 1000, 1500].includes(size)) return { name: '', ftsName: null, error: MSG.E33, status: 400 };
  if (input.load !== 'txt' && input.load !== 'converted') return { name: '', ftsName: null, error: MSG.E02, status: 400 };
  if (input.split !== 'para' && input.split !== 'heading') return { name: '', ftsName: null, error: MSG.E02, status: 400 };
  const model = input.model ?? CONFIG.embeddingModel;
  if (!EMBEDDING_MODELS.some((m) => m.model === model)) return { name: '', ftsName: null, error: MSG.E02, status: 400 };
  const heading = input.split === 'heading';
  // large は名前の末尾に _large を付ける。モデルは名前で決まる（BR-02・B-063）
  const name = (heading ? `md_${size}` : `${input.load === 'txt' ? 'flat' : 'files'}_${size}`) + (model === 'text-embedding-3-large' ? '_large' : '');
  const ftsName = heading && input.fts ? `${name}_fts` : null;
  if (heading && input.load === 'txt') return { name, ftsName, error: MSG.E31, status: 422 };
  if (D.getCollection(name)) return { name, ftsName, error: MSG.E32(name), status: 422 };
  return { name, ftsName, error: null, status: 200 };
}
const toBool = (v: unknown) => v === true || v === 'true' || v === '1';

export function collectionPreview(q: Record<string, unknown>): CollectionPreview {
  const r = previewOf({ load: q.load as CollectionInput['load'], split: q.split as CollectionInput['split'], size: Number(q.size) as CollectionInput['size'], meta: toBool(q.meta), fts: toBool(q.fts),
    model: (q.model || undefined) as CollectionInput['model'] | undefined });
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
  return { jobId: enqueue('作成', r.name, null, r.name, Math.max(1, ingestedDocs().length), 'POST /api/collections').jobId, collectionId: r.name };
}

/** ［作成］／［再計算］で受け付ける処理の種類と対象。FTS5 は主が作成済みなら単独で、それ以外は主の組ごと作る */
function rebuildTargetOf(c: CollectionRecord): { kind: '作成' | '再計算'; target: CollectionRecord; alone: boolean } {
  const owner = c.kind === 'fts5' ? ownerOfFts(c.collectionId) : undefined;
  if (owner?.builtAt) return { kind: c.builtAt ? '再計算' : '作成', target: c, alone: true };
  const primary = primaryOf(c);
  const made = membersOf(primary).every((m) => !!m.builtAt) && !!primary.builtAt;
  return { kind: made ? '再計算' : '作成', target: primary, alone: false };
}
/** 同じ組（主が同じ）の作成・再計算が待ちか実行中なら MSG-E70（BR-35） */
function rebuildBlockedReason(c: CollectionRecord, active: string[]): string | null {
  const primary = primaryOf(c).collectionId;
  const busy = active.some((id) => { const a = D.getCollection(id); return !!a && primaryOf(a).collectionId === primary; });
  return busy ? MSG.E70(primary) : null;
}

export function startRebuild(collectionId: string): JobAccepted {
  const c = D.getCollection(collectionId);
  if (!c) throw notFound();
  const blocked = rebuildBlockedReason(c, D.activeRebuildCollections());
  if (blocked) throw ruleViolation(blocked);
  const api = `POST /api/collections/${c.collectionId}/rebuild`;
  const { kind, target, alone } = rebuildTargetOf(c);
  return { jobId: enqueue(kind, target.collectionId, null, target.collectionId, alone ? 1 : Math.max(1, ingestedDocs().length), api).jobId, collectionId: target.collectionId };
}

export function chunkCounts(): ChunkCountView {
  const cols = orderedCollections().filter((c) => c.builtAt && c.kind !== 'sqlite_tables' && !['graph_entities', 'graph_communities'].includes(c.collectionId));
  const counts = cols.map((c) => D.countNodesByDoc(c.kind === 'fts5' ? (ownerOfFts(c.collectionId)?.collectionId ?? (c.baseCollectionId as string)) : c.collectionId));
  const docs = scanDocuments().sort(byTypeAndName).map((s) => s.record);
  return {
    columns: cols.map((c) => c.collectionId),
    totals: cols.map((c, i) => (c.collectionId === 'raptor_nodes' ? D.countNodes(c.collectionId) : [...counts[i].values()].reduce((a, b) => a + b, 0))),
    rows: docs.map((d) => ({ docId: d.docId, name: fileNameOf(d.docId), docType: d.docType, counts: counts.map((m) => m.get(d.docId) ?? null) })),
  };
}

// ===== データ管理（読み取りだけ。BR-16） =====
const SQLITE_DESC: Record<string, [string, string]> = {
  sources: ['文書', '読み込み元（データのタブで追加したフォルダー・ファイルの場所。B-056）。'],
  documents: ['文書', '文書の台帳。形式・ハッシュ・投入日時・施行日と廃止日。状態はこの表とファイルから求める。'],
  nodes: ['文書ストア', 'すべてのコレクションのチャンクの本文と位置（開始・終了・見出しのパス・親）。Chroma は本文を持たず、ここから引く。'],
  collections: ['コレクションの記録', 'コレクションごとの設定と、作ったときの埋め込みのモデル・次元数・作成日時（BR-02）。'],
  jobs: ['処理', '投入・作成・再計算・評価の状態と進み具合（BR-04）。'],
  job_logs: ['処理', '処理ごとのログ（受付・段階・結果・エラーとスタックトレース。FR-73）。質問・回答・チャンクの本文と API キーは入れない（BR-16）。'],
  eval_runs: ['評価', '評価の実行と、その集計（BR-05）。'],
  eval_results: ['評価', '質問ごとの結果（回答・根拠・採点の理由）。'],
  question_sets: ['評価', '評価セット。名前と版の組で 1 件。作り方（csv／llm）・状態（下書き／確定）・使った文書を持つ。確定したものは変えない（BR-31）。'],
  questions: ['評価', '評価セットの質問。質問の種類・質問・回答の要点・正解の根拠・基礎の問・K 未記載の確認。検索と回答の処理からは読まない（BR-12）。'],
  settings: ['設定', '使用中のパイプラインと LLM のモデル。'],
  xl_tables: ['検索用', 'Excel の表を読み込んだテーブルの台帳（改善 11）。'],
  graph_entities: ['検索用', 'エンティティ（改善 10）。'],
  graph_relations: ['検索用', 'エンティティの間の関係と、抜き出したもとの節（改善 10）。'],
  graph_communities: ['検索用', 'コミュニティとその要約（改善 10）。'],
};
const SQLITE_GROUPS = ['文書', '文書ストア', 'コレクションの記録', '処理', '評価', '設定', '検索用'];
const FILE_ITEMS = () => [
  { kind: '文書', name: '読み込み元' }, { kind: '評価セット', name: evalFileName() }, { kind: 'Markdown 変換した文書', name: 'converted/' },
];
const listDir = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith('.')) : []);
/** converted/ の Markdown（B-056 からは converted/〈フォルダー名〉/ の下） */
const convertedFiles = () => listDir(CONFIG.convertedDir).flatMap((f) => {
  const full = path.join(CONFIG.convertedDir, f);
  return fs.statSync(full).isDirectory() ? listDir(full).map((g) => `${f}/${g}`) : [f];
});
const sourceFiles = () => D.listSources().flatMap((src) => filesOf(src).map((f) => ({ docId: `${src.folder}/${f}`, file: src.kind === 'folder' ? path.join(src.path, f) : src.path })));
const envRows = (): [string, string][] => (fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/) : [])
  .map((l) => l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)).filter((m): m is RegExpMatchArray => !!m)
  .map((m) => [m[1], /KEY|TOKEN|SECRET|PASSWORD/i.test(m[1]) ? '••••••••（画面には出さない）' : m[2]]);

function sqliteItems(): { kind: string; name: string; rows: number | null; disabled: boolean }[] {
  const items: { kind: string; name: string; rows: number | null; disabled: boolean }[] = [];
  for (const name of ['sources', 'documents', 'nodes', 'collections', 'jobs', 'job_logs', 'question_sets', 'questions', 'eval_runs', 'eval_results', 'settings']) items.push({ kind: SQLITE_DESC[name][0], name, rows: D.tableCount(name), disabled: false });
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
    rows: f.name === '読み込み元' ? sourceFiles().length : f.name === 'converted/' ? convertedFiles().length : csvQuestionList().length,
  }));
  const chroma = orderedCollections().filter(hasVectors).map((c) => ({ kind: 'コレクション', name: c.collectionId, rows: c.builtAt ? D.countNodes(c.collectionId) : null, disabled: !c.builtAt }));
  return {
    stores: [
      { store: 'ファイル', path: 'data/', groups: group('ファイル', files, ['文書', '評価セット', 'Markdown 変換した文書']) },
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
    if (name === '読み込み元') {
      const files = sourceFiles();
      return { ...base, kind: '文書', rows: files.length, description: 'データのタブで追加した読み込み元（フォルダー・ファイル）の下の文書（B-056）。アプリからは書き換えない（BR-06）。',
        columns: ['文書の ID', '形式', '場所'], data: files.slice(0, 100).map((f) => [f.docId, path.extname(f.file).slice(1), f.file]) };
    }
    if (name === evalFileName()) {
      const qs = csvQuestionList();
      return { ...base, kind: '評価セット', rows: qs.length, description: '初めて起動したときに「corpus_golden_set」版 1 としてインポートした CSV（FR-37）。評価に使うのはデータベースの評価セット（question_sets・questions）。正解の根拠と回答の要点の列は、ここでは省略。アプリからは書き換えない（BR-06）。',
        columns: ['質問ID', '質問の種類', '基礎の単元で答えられるか', '質問'], data: qs.map((q) => [q.id, q.category, q.isBasic ? 'はい' : 'いいえ', cut(q.question)]) };
    }
    if (name === 'converted/') {
      const files = convertedFiles();
      return { ...base, kind: 'Markdown 変換した文書', rows: files.length, description: 'txt 以外の文書を Markdown 変換したもの（改善 1）。アプリが作る。',
        columns: ['ファイル', '元の文書', '作成日時'],
        data: files.slice(0, 100).map((f) => { const st = fs.statSync(path.join(CONFIG.convertedDir, f)); return [`converted/${f}`, f.includes('/') ? f.replace(/\.md$/, '') : `corpus/${f.replace(/\.md$/, '')}`, today(st.mtime)]; }) };
    }
    throw notFound();
  }
  if (store === 'SQLite3') {
    const item = sqliteItems().find((i) => i.name === name && !i.disabled);
    if (!item || !D.tableExists(name)) throw notFound();
    const head = D.tableHead(name, 100);
    const desc = SQLITE_DESC[name]?.[1] ?? (name.startsWith('xl_') ? `Excel の表（${D.listXlTables().find((t) => t.tableName === name)?.sheetName ?? ''}）。列 c1… の見出しは xl_tables にある。` : 'キーワード検索用の表（FTS5・trigram、改善 4）。');
    // nodes の行を開いたときに、本文（text）を切らずに出す（FR-82）
    const textCol = name === 'nodes' ? head.columns.indexOf('text') : -1;
    return { ...base, kind: item.kind, rows: D.tableCount(name), description: desc, columns: head.columns, data: head.rows.map((r) => r.map(cut)),
      ...(textCol >= 0 ? { rowTexts: head.rows.map((r) => String(r[textCol] ?? '')) } : {}) };
  }
  if (store === 'Chroma') {
    const c = D.getCollection(name);
    if (!c || !hasVectors(c) || !c.builtAt) throw notFound();
    const res = await V.headVectors(name, 100);
    const keys = Array.from(new Set(res.metadatas.flatMap((m) => Object.keys(m ?? {}))));
    // 行を開いたときに出すチャンクの本文は、Chroma の ID（= nodes.node_id）で nodes から引く（FR-82）
    const texts = new Map(D.nodesByIds(res.ids).map((n) => [n.nodeId, n.text]));
    return {
      ...base, kind: 'コレクション', rows: D.countNodes(name),
      // 説明は出さない（メタデータは画面の［詳細情報］で出す。FR-82・B-066）
      description: '',
      meta: [{ key: 'embedding_provider', value: c.embeddingProvider ?? '' }, { key: 'embedding_model', value: c.embeddingModel ?? '' },
        { key: 'dimensions', value: String(c.dimensions ?? '') }, { key: 'hnsw:space', value: 'cosine' }],
      columns: ['id', ...keys], data: res.ids.map((id, i) => [id, ...keys.map((k) => cut((res.metadatas[i] ?? {})[k]))]),
      rowTexts: res.ids.map((id) => texts.get(id) ?? ''),
    };
  }
  if (store === '環境変数' && name === '.env') {
    const rows = envRows();
    return { ...base, kind: '接続の設定', rows: rows.length, description: '埋め込みと LLM の接続情報。API キーは画面にもログにも出さない（BR-16）。', columns: ['キー', '値'], data: rows };
  }
  throw notFound();
}

export { AppError };

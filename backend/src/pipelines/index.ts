import type { CollectionRecord } from '../../../shared/types.js';
import { Meter } from '../ai.js';
import * as D from '../db.js';
import { askAutoMerging } from './autoMerging.js';
import type { AskCtx, AskOut } from './common.js';
import { askFlat } from './flat.js';
import { askGraphRag } from './graphrag.js';
import { askHybrid, askHybridRerank } from './hybrid.js';
import { askMdFilter } from './mdFilter.js';
import { askMultiRep } from './multiRep.js';
import { askParentChild } from './parentChild.js';
import { askRaptor } from './raptor.js';
import { askRoutedSql } from './routedSql.js';
import { ROUTER_DEFAULT, ROUTER_TARGETS, routeOf } from './router.js';

// 15 のパイプラインの定義（docs/design-architecture.md「パイプラインの定義」）

export interface StageComp { load: string; split: string; index: string; route: string; filter: string; retrieve: string; rerank: string; context: string }
export interface Need { load?: 'converted'; split?: 'para' | 'heading' | 'pc'; meta?: boolean; fts?: boolean }
export interface PipelineDef {
  id: string; no: string; name: string; base: string | null;
  /** 表に出す既定のコレクション（先頭が「コレクション」の列）と、準備に要るもの */
  colls: string[]; needs: string[];
  select: Need | null; comp: StageComp; desc: string;
  ask: (ctx: AskCtx) => Promise<AskOut>;
}

const TXT = 'txt のみ';
const CONV = 'txt＋Markdown 変換（docx・xlsx・pptx・pdf）';
const HEAD500 = '見出しで節→500 字＋見出しのパス';
const PC = '親＝節（〜1,500 字）・子＝200 字';

export const PIPELINES: PipelineDef[] = [
  { id: 'flat_500', no: '初版', name: 'Flat RAG（500 字）', base: null, colls: ['flat_500'], needs: ['flat_500'], select: null,
    comp: { load: TXT, split: '段落優先・500 字', index: 'ベクトル', route: '—', filter: '—', retrieve: 'ベクトル 上位 5 件', rerank: '—', context: 'チャンク 5 件' },
    desc: '500 字・重なり 50 字で分割し、質問を埋め込んで上位 5 件のチャンクを根拠に答える。初期のパイプライン。', ask: askFlat },
  { id: 'flat_200', no: '初版', name: 'Flat RAG（200 字）', base: 'flat_500', colls: ['flat_200'], needs: ['flat_200'], select: null,
    comp: { load: TXT, split: '段落優先・200 字', index: 'ベクトル', route: '—', filter: '—', retrieve: 'ベクトル 上位 5 件', rerank: '—', context: 'チャンク 5 件' },
    desc: '200 字・重なり 20 字で分割。一点の事実に強く、文脈を失いやすい。', ask: askFlat },
  { id: 'flat_1500', no: '初版', name: 'Flat RAG（1,500 字）', base: 'flat_500', colls: ['flat_1500'], needs: ['flat_1500'], select: null,
    comp: { load: TXT, split: '段落優先・1,500 字', index: 'ベクトル', route: '—', filter: '—', retrieve: 'ベクトル 上位 5 件', rerank: '—', context: 'チャンク 5 件' },
    desc: '1,500 字・重なり 150 字で分割。文脈を保ちやすいが、根拠が長くトークンが増える。', ask: askFlat },
  { id: 'flat_files', no: 'B-01', name: 'Flat RAG・全形式', base: 'flat_500', colls: ['files_500'], needs: ['files_500'], select: { load: 'converted', split: 'para' },
    comp: { load: CONV, split: '段落優先・500 字', index: 'ベクトル', route: '—', filter: '—', retrieve: 'ベクトル 上位 5 件', rerank: '—', context: 'チャンク 5 件' },
    desc: 'txt 以外の文書を Markdown 変換して検索の対象に加える。分割は flat_500 と同じ。', ask: askFlat },
  { id: 'flat_md', no: 'B-02', name: '見出しで分割', base: 'flat_files', colls: ['md_500'], needs: ['md_500'], select: { split: 'heading' },
    comp: { load: CONV, split: HEAD500, index: 'ベクトル', route: '—', filter: '—', retrieve: 'ベクトル 上位 5 件', rerank: '—', context: 'チャンク 5 件' },
    desc: '見出しごとに節を分けてから 500 字で分割し、チャンクと根拠の先頭に [文書の題名 > 見出しのパス] を付ける。', ask: askFlat },
  { id: 'md_filter', no: 'B-03', name: 'メタデータで絞り込み', base: 'flat_md', colls: ['md_500'], needs: ['md_500'], select: { split: 'heading', meta: true },
    comp: { load: CONV, split: HEAD500, index: 'ベクトル＋施行日・廃止日', route: '—', filter: '今の版に絞る', retrieve: 'ベクトル 上位 5 件', rerank: '—', context: 'チャンク 5 件' },
    desc: '文書の施行日・廃止日をメタデータに持たせ、質問の時点（なければ今日）で有効な版だけに絞ってから検索する。', ask: askMdFilter },
  { id: 'hybrid', no: 'B-04', name: 'ハイブリッド検索', base: 'md_filter', colls: ['md_500', 'md_500_fts'], needs: ['md_500', 'md_500_fts'], select: { split: 'heading', meta: true, fts: true },
    comp: { load: CONV, split: HEAD500, index: 'ベクトル＋キーワード（FTS5）', route: '—', filter: '今の版に絞る', retrieve: 'ベクトル 20＋キーワード 20 を RRF で統合', rerank: '—', context: '上位 5 件' },
    desc: 'ベクトル検索とキーワード検索（SQLite3 の FTS5）の上位 20 件ずつを RRF で 1 つの順位にする。B-03 の絞り込みも使う。', ask: askHybrid },
  { id: 'hybrid_rerank', no: 'B-05', name: '再ランキング', base: 'hybrid', colls: ['md_500', 'md_500_fts'], needs: ['md_500', 'md_500_fts'], select: { split: 'heading', meta: true, fts: true },
    comp: { load: CONV, split: HEAD500, index: 'ベクトル＋キーワード（FTS5）', route: '—', filter: '今の版に絞る', retrieve: 'ベクトル 20＋キーワード 20 を RRF で統合', rerank: 'LLM で採点し直し', context: '上位 5 件' },
    desc: 'hybrid の上位 20 件を、1 回の LLM の呼び出しで質問との関連の強さを採点し直して 5 件に絞る。', ask: askHybridRerank },
  { id: 'parent_child', no: 'B-06', name: 'Parent–Child 検索', base: 'hybrid_rerank', colls: ['pc_child', 'pc_parent'], needs: ['pc_child', 'pc_parent', 'pc_child_fts'], select: { split: 'pc' },
    comp: { load: CONV, split: PC, index: '子のベクトル＋FTS5／親は文書ストア', route: '—', filter: '今の版に絞る', retrieve: '子：ベクトル 20＋キーワード 20 を RRF で統合', rerank: 'LLM で採点し直し', context: '親の節を最大 4 件' },
    desc: '小さな子のチャンクで検索して再ランキングし、その親の節をまとめて回答に渡す。', ask: askParentChild },
  { id: 'auto_merging', no: 'B-07', name: 'Auto-Merging 検索', base: 'flat_md', colls: ['am_leaf', 'am_leaf_fts'], needs: ['am_leaf', 'am_nodes', 'am_leaf_fts'], select: null,
    comp: { load: CONV, split: '葉 200 字→節→章の 3 階層', index: '葉のベクトル＋キーワード（FTS5）／節・章は文書ストア', route: '—', filter: '—', retrieve: '葉：ベクトル 20＋キーワード 20 を RRF で統合', rerank: 'LLM で採点し直し→上位 10 件', context: 'ヒットの多い親に統合（6,000 字まで）' },
    desc: 'ヒットした子の割合が 0.5 以上の親に置き換えながら、章までまとめ上げる。D 広さの違いを改善する。', ask: askAutoMerging },
  { id: 'multi_rep', no: 'B-08', name: '多重表現検索', base: 'parent_child', colls: ['mr_reps', 'mr_parent_fts'], needs: ['mr_reps', 'mr_parent', 'mr_parent_fts'], select: null,
    comp: { load: CONV, split: PC, index: '要約・想定質問・表の解説のベクトル＋原文の親のキーワード（FTS5）', route: '—', filter: '—', retrieve: '表現 20＋原文の親のキーワード 20 を RRF で統合', rerank: 'LLM で採点し直し', context: '親を最大 4 件' },
    desc: '親ごとに要約・想定質問・表の解説を LLM で作って検索に使い、回答には原文を渡す。E 言い換え・F 表の読み取りを改善する。', ask: (ctx) => askMultiRep(ctx) },
  { id: 'routed_sql', no: 'B-09', name: '表の質問を SQL へ振り分け', base: 'multi_rep', colls: ['xl_tables'], needs: ['xl_tables', 'mr_reps', 'mr_parent', 'mr_parent_fts'], select: null,
    comp: { load: `${CONV}＋Excel の表を SQLite3 に`, split: PC, index: '表のテーブル（SQLite3）＋mr_reps（ハイブリッド）', route: 'LLM で 表／文書 を判定', filter: '—', retrieve: '表：SELECT 文／文書：multi_rep と同じ', rerank: '文書：LLM で採点し直し', context: '表：結果の行／文書：親を最大 4 件' },
    desc: '表を条件で引く質問を、Excel の表を読み込んだ SQLite3 への SQL に振り分ける。H 表の条件検索を改善する。', ask: askRoutedSql },
  { id: 'raptor', no: 'B-10', name: 'RAPTOR', base: 'auto_merging', colls: ['raptor_nodes', 'raptor_nodes_fts'], needs: ['raptor_nodes', 'raptor_nodes_fts'], select: null,
    comp: { load: CONV, split: '葉 200 字→クラスタの要約の木', index: '全階層のベクトル＋キーワード（FTS5）', route: '—', filter: '—', retrieve: '全階層：ベクトル 20＋キーワード 20 を RRF で統合', rerank: 'LLM で採点し直し', context: '上位 8 件' },
    desc: '文書をまたいで要約の木を積み上げ、全階層を一度に検索する。I 横断のまとめを改善する。', ask: askRaptor },
  { id: 'graphrag', no: 'B-11', name: 'GraphRAG', base: 'flat_md', colls: ['graph_entities', 'graph_communities'], needs: ['graph_entities', 'graph_communities', 'graph_relations'], select: null,
    comp: { load: CONV, split: '見出しで節', index: 'エンティティと関係のグラフ＋コミュニティの要約', route: 'LLM で 局所／全体 を判定', filter: '—', retrieve: '局所：エンティティから 2 段の関係／全体：コミュニティの要約', rerank: '—', context: 'エンティティと関係／要約' },
    desc: 'エンティティと関係のグラフと、コミュニティの要約で答える。J 関係を改善する。', ask: askGraphRag },
  { id: 'router', no: 'B-12', name: '質問の種類で振り分け', base: 'parent_child', colls: [], needs: [], select: null,
    comp: { load: CONV, split: '振り分け先による', index: '振り分け先による', route: 'LLM で種類を判定→routed_sql／raptor／graphrag／parent_child', filter: '振り分け先による', retrieve: '振り分け先による', rerank: '振り分け先による', context: '振り分け先による' },
    desc: '質問の種類を判定し、表の条件検索・横断のまとめ・関係・それ以外を 4 つのパイプラインに振り分ける。', ask: askRouter },
];

export const ROUTER_ALL = [...Object.values(ROUTER_TARGETS), ROUTER_DEFAULT];

export function pipelineOf(id: string): PipelineDef | undefined {
  return PIPELINES.find((p) => p.id === id);
}
export const defaultCollection = (p: PipelineDef) => p.colls[0] ?? '';

/** コレクションを選べる条件（BR-13。画面イメージのスクリプトの NEED・compat）。選べれば ''、選べなければ理由 */
export function compatReason(p: PipelineDef, c: CollectionRecord): string {
  if (!p.select) return c.collectionId === defaultCollection(p) ? '' : 'このパイプラインでは選べない';
  if (!c.kind.startsWith('chroma') || !['para', 'heading', 'pc'].includes(c.splitMode)) return '対象外';
  const n = p.select;
  if (n.split === 'pc') return c.splitMode === 'pc' ? '' : '親子の分割ではない';
  if (c.splitMode === 'pc') return '親子の分割は parent_child だけ';
  if (n.load === 'converted' && c.loadMode !== 'converted') return 'txt だけ';
  if (n.split === 'para' && c.splitMode !== 'para') return '段落優先で分割していない';
  if (n.split === 'heading' && c.splitMode !== 'heading') return c.loadMode === 'txt' ? 'txt だけ・見出しで分割していない' : '見出しで分割していない';
  if (n.meta && !c.hasMeta) return '施行日のメタデータがない';
  if (n.fts && !c.ftsCollectionId) return 'キーワード検索用（FTS5）がない';
  return '';
}

/** 選べるコレクションの候補（ベクトルを持つ段落優先・見出し・親子のもの） */
export function selectableCollections(): CollectionRecord[] {
  return D.listCollections().filter((c) => c.kind.startsWith('chroma') && ['para', 'heading', 'pc'].includes(c.splitMode) && !c.baseCollectionId);
}

/** 組み合わせ（パイプライン・コレクション）の準備に要るコレクション */
export function neededFor(p: PipelineDef, collectionId: string): string[] {
  if (p.id === 'router') return Array.from(new Set(ROUTER_ALL.flatMap((id) => neededFor(pipelineOf(id) as PipelineDef, defaultCollection(pipelineOf(id) as PipelineDef)))));
  if (!p.select) return p.needs;
  const c = D.getCollection(collectionId);
  const out = [collectionId];
  if (c?.ftsCollectionId && (p.select.fts || p.select.split === 'pc')) out.push(c.ftsCollectionId);
  if (p.select.split === 'pc') for (const m of D.listCollections()) if (m.baseCollectionId === collectionId && m.kind === 'docstore') out.push(m.collectionId);
  return out;
}

const fmt = (n: number | null) => (n ?? 0).toLocaleString('en-US');
/** 選んだコレクションで変わる「読み込み」「分割」の文言 */
export function compOf(p: PipelineDef, collectionId: string): StageComp {
  if (!p.select || collectionId === defaultCollection(p)) return p.comp;
  const c = D.getCollection(collectionId);
  if (!c) return p.comp;
  const load = c.loadMode === 'txt' ? TXT : CONV;
  const split = c.splitMode === 'para' ? `段落優先・${fmt(c.chunkSize)} 字` : c.splitMode === 'heading' ? `見出しで節→${fmt(c.chunkSize)} 字＋見出しのパス` : p.comp.split;
  return { ...p.comp, load, split };
}

/** 前提のパイプラインの組み合わせ（BR-11：選んだコレクションが前提にも合えば、同じコレクション） */
export function baseKeyOf(p: PipelineDef, collectionId: string): { pipelineId: string; collectionId: string } | null {
  if (!p.base) return null;
  const b = pipelineOf(p.base) as PipelineDef;
  const c = D.getCollection(collectionId);
  if (collectionId !== defaultCollection(p) && c && !compatReason(b, c)) return { pipelineId: b.id, collectionId };
  return { pipelineId: b.id, collectionId: defaultCollection(b) };
}

export function displayName(p: PipelineDef, collectionId: string): string {
  return collectionId && collectionId !== defaultCollection(p) ? `${p.name}（${collectionId}）` : p.name;
}

async function askRouter(ctx: AskCtx): Promise<AskOut> {
  const target = await routeOf(ctx.question, ctx.meter);
  const p = pipelineOf(target) as PipelineDef;
  const coll = D.getCollection(defaultCollection(p)) as CollectionRecord;
  const out = await p.ask({ ...ctx, coll });
  return { ...out, route: `振り分け先：${target}${out.route ? `（${out.route}）` : ''}` };
}

/** 組み合わせで質問に答える。応答時間と呼び出し回数も返す */
export async function runAsk(p: PipelineDef, collectionId: string, question: string, date: string): Promise<AskOut & { latencySec: number; llmCalls: number; tokens: number }> {
  const meter = new Meter();
  const started = Date.now();
  const coll = (D.getCollection(collectionId || defaultCollection(pipelineOf('flat_500') as PipelineDef)) ?? D.getCollection('flat_500')) as CollectionRecord;
  const out = await p.ask({ question, coll, meter, date });
  return { ...out, latencySec: Math.round((Date.now() - started) / 100) / 10, llmCalls: meter.calls, tokens: meter.tokens };
}

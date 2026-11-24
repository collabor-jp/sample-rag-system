import type { CollectionRecord, NodeRecord } from '../../../shared/types.js';
import { complete, embed, Meter, parseJson } from '../ai.js';
import { dateInt } from '../dates.js';
import * as D from '../db.js';
import * as V from '../vector.js';
import { ANSWER_SYSTEM, answerUser, NO_INFO, RERANK_SYSTEM } from './prompts.js';

// パイプラインが共通に使う検索・並べ替え・回答の部品

export interface Source { docId: string | null; docName: string; headingPath: string; text: string; score: number }
export interface AskCtx { question: string; coll: CollectionRecord; meter: Meter; date: string }
export interface AskOut { answer: string; isNoInfo: boolean; sources: Source[]; route: string | null; headingNote: string }

export const docName = (docId: string | null) => (docId ? docId.slice(docId.indexOf('/') + 1) : '');
const titleOf = (docId: string | null) => docName(docId).replace(/\.[^.]+$/, '');
export const stripPrefix = (t: string) => t.replace(/^\[[^\]]*\]\s*/, '');

export const NOTE_NO_HEADING = 'このパイプラインのチャンクには見出しを付けないため、見出しのパスは空です（B-02 で付きます）。';
export const NOTE_HEADING = '見出しのパスは、チャンクと根拠の先頭に付けた [文書の題名 > 見出しのパス] です（txt は見出しがないため題名だけ）。';

export function toSource(n: NodeRecord, score: number, withHeading: boolean): Source {
  const headingPath = withHeading ? [titleOf(n.docId), n.headingPath].filter(Boolean).join(' > ') : '—';
  return { docId: n.docId, docName: docName(n.docId) || n.headingPath, headingPath: headingPath || '—', text: n.text, score };
}

let lastQ = '';
let lastV: number[] = [];
export async function embedQuestion(q: string, meter: Meter): Promise<number[]> {
  if (q === lastQ) return lastV;
  const [v] = await embed([q], meter);
  lastQ = q;
  lastV = v;
  return v;
}

/** ベクトル検索。nodes にない ID（入れ替え中の古いベクトル）は除く */
export async function vectorSearch(collectionId: string, question: string, meter: Meter, n: number, where?: Record<string, unknown>): Promise<{ node: NodeRecord; score: number }[]> {
  const v = await embedQuestion(question, meter);
  const hits = await V.queryVectors(collectionId, v, n + 10, where as never);
  const nodes = new Map(D.nodesByIds(hits.map((h) => h.id)).map((x) => [x.nodeId, x]));
  return hits.filter((h) => nodes.has(h.id)).slice(0, n).map((h) => ({ node: nodes.get(h.id) as NodeRecord, score: h.score }));
}

/** 質問の時点で有効な版だけに絞る条件（B-03） */
export function dateWhere(date: string): Record<string, unknown> {
  const t = dateInt(date, 0);
  return { $and: [{ eff_from: { $lte: t } }, { eff_to: { $gte: t } }] };
}
export function validAt(n: NodeRecord, date: string): boolean {
  return (!n.effectiveFrom || n.effectiveFrom <= date) && (!n.effectiveTo || n.effectiveTo >= date);
}

/** キーワード検索（FTS5・trigram）。3 文字以上の語を OR でつなぐ */
export function keywordSearch(ftsTable: string, question: string, n: number): NodeRecord[] {
  const terms = Array.from(new Set(question.match(/[A-Za-z0-9][A-Za-z0-9\-_.]{2,}|[一-龠々ァ-ヶー]{3,}|[ぁ-ん一-龠々ァ-ヶーA-Za-z0-9]{3,}/g) ?? []));
  if (!terms.length) return [];
  const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
  const ids = D.ftsSearch(ftsTable, match, n).map((r) => r.nodeId);
  const nodes = new Map(D.nodesByIds(ids).map((x) => [x.nodeId, x]));
  return ids.filter((id) => nodes.has(id)).map((id) => nodes.get(id) as NodeRecord);
}

/** RRF：順位の逆数 1 / (60 + 順位) を足して 1 つの順位にする */
export function rrf(lists: NodeRecord[][], k = 60): { node: NodeRecord; score: number }[] {
  const score = new Map<string, { node: NodeRecord; score: number }>();
  for (const list of lists) list.forEach((node, i) => {
    const cur = score.get(node.nodeId) ?? { node, score: 0 };
    cur.score += 1 / (k + i + 1);
    score.set(node.nodeId, cur);
  });
  return [...score.values()].sort((a, b) => b.score - a.score).map((x) => ({ node: x.node, score: Math.round(x.score * 1000) / 1000 }));
}

/** ベクトルとキーワードの候補を RRF で統合する（施行日では絞らない。B-032 で B-07 以降に引き継ぐ） */
export async function hybridNoFilter(collectionId: string, ftsTable: string | null, question: string, meter: Meter, n = 20): Promise<{ node: NodeRecord; score: number }[]> {
  const vec = (await vectorSearch(collectionId, question, meter, n)).map((h) => h.node);
  const kw = ftsTable ? keywordSearch(ftsTable, question, n) : [];
  return rrf([vec, kw]).slice(0, n);
}

/** 再ランキング（B-05）：候補を 1 回の LLM の呼び出しで採点し直す */
export async function rerank(question: string, cands: { node: NodeRecord; score: number }[], meter: Meter): Promise<{ node: NodeRecord; score: number }[]> {
  if (!cands.length) return [];
  const user = `# 質問\n${question}\n\n# 候補\n${cands.map((c, i) => `[${i + 1}] ${c.node.text.slice(0, 500)}`).join('\n\n')}`;
  const res = parseJson<{ scores?: { index: number; score: number }[] }>(await complete({ task: 'rerank', system: RERANK_SYSTEM, user, meter, maxTokens: 2048 }), {});
  const s = new Map((res.scores ?? []).map((x) => [x.index, Number(x.score) || 0]));
  return cands.map((c, i) => ({ node: c.node, score: Math.round((s.get(i + 1) ?? 0) * 100) / 100 })).sort((a, b) => b.score - a.score);
}

/** 根拠の中身だけで答える（BR-01）。根拠がなければ LLM を呼ばずに「情報がありません」 */
export async function answerFrom(ctx: AskCtx, sources: Source[]): Promise<{ answer: string; isNoInfo: boolean }> {
  if (!sources.length) return { answer: NO_INFO, isNoInfo: true };
  const answer = await complete({
    task: 'answer', system: ANSWER_SYSTEM, meter: ctx.meter,
    user: answerUser(ctx.question, sources.map((s) => ({ name: s.docName, text: s.text })), ctx.date),
  });
  const a = answer.trim() || NO_INFO;
  return { answer: a, isNoInfo: a.startsWith('情報がありません') };
}

export async function finish(ctx: AskCtx, sources: Source[], route: string | null, withHeading: boolean): Promise<AskOut> {
  const a = await answerFrom(ctx, sources);
  return { ...a, sources, route, headingNote: withHeading ? NOTE_HEADING : NOTE_NO_HEADING };
}

/** 親を重複なく、点の高い順に最大 max 件 */
export function parentsOfHits(hits: { node: NodeRecord; score: number }[], max: number): { node: NodeRecord; score: number }[] {
  const parentIds = Array.from(new Set(hits.map((h) => h.node.parentId).filter((x): x is string => !!x)));
  const parents = new Map(D.nodesByIds(parentIds).map((p) => [p.nodeId, p]));
  const out: { node: NodeRecord; score: number }[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    const p = h.node.parentId ? parents.get(h.node.parentId) : undefined;
    if (!p || seen.has(p.nodeId)) continue;
    seen.add(p.nodeId);
    out.push({ node: p, score: h.score });
    if (out.length >= max) break;
  }
  return out;
}

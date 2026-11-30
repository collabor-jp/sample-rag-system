import { complete } from '../ai.js';
import * as D from '../db.js';
import { type AskCtx, type AskOut, dateWhere, docName, finish, type Source, validAt, vectorSearch } from './common.js';
import { questionDate } from './mdFilter.js';
import { ROUTE_GRAPH_SYSTEM } from './prompts.js';

/** 改善 10 graphrag：局所はエンティティから 2 段の関係を、全体はコミュニティの要約を根拠にする。局所は質問の時点で有効なエンティティと、もとの節が有効な関係だけを使う（B-033） */
export async function askGraphRag(ctx: AskCtx): Promise<AskOut> {
  const route = (await complete({ task: 'route_graph', system: ROUTE_GRAPH_SYSTEM, user: `# 質問\n${ctx.question}`, meter: ctx.meter, maxTokens: 64 })).trim();
  if (route.startsWith('全体')) {
    const hits = await vectorSearch('graph_communities', ctx.question, ctx.meter, 3);
    const sources: Source[] = hits.map((h) => ({ docId: null, docName: h.node.headingPath, headingPath: h.node.headingPath, text: h.node.text, score: h.score }));
    return finish(ctx, sources, '振り分け：全体', true);
  }
  const at = questionDate(ctx.question, ctx.date);
  const hits = await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, 5, dateWhere(at));
  const seedIds = hits.map((h) => h.node.startPos as number);
  const score = new Map(hits.map((h) => [h.node.startPos as number, h.score]));
  // もとの節が質問の時点で有効な関係だけをたどる（もとの節が消えた関係は、版が分からないので残す）
  const valid = (rels: ReturnType<typeof D.relationsAround>) => {
    const secs = new Map(D.nodesByIds(rels.map((r) => r.nodeId).filter((x): x is string => !!x)).map((n) => [n.nodeId, n]));
    return rels.filter((r) => { const sec = r.nodeId ? secs.get(r.nodeId) : undefined; return !sec || validAt(sec, at); });
  };
  const first = valid(D.relationsAround(seedIds));
  const neighbor = Array.from(new Set(first.flatMap((r) => [r.sourceId, r.targetId]))).filter((x) => !seedIds.includes(x));
  const second = valid(D.relationsAround(neighbor.slice(0, 20)).filter((r) => !first.some((f) => f.relationId === r.relationId)));
  const rels = [...first, ...second].slice(0, 30);
  const ents = new Map(D.entitiesByIds(Array.from(new Set([...seedIds, ...rels.flatMap((r) => [r.sourceId, r.targetId])]))).map((e) => [e.entityId, e]));
  const secNodes = new Map(D.nodesByIds(rels.map((r) => r.nodeId).filter((x): x is string => !!x)).map((n) => [n.nodeId, n]));
  const sources: Source[] = [];
  for (const id of seedIds) {
    const e = ents.get(id);
    if (e) sources.push({ docId: null, docName: `エンティティ：${e.name}（${e.type}）`, headingPath: '—', text: `${e.name}（${e.type}）：${e.description}`, score: score.get(id) ?? 0 });
  }
  for (const r of rels.slice(0, 10)) {
    const sec = r.nodeId ? secNodes.get(r.nodeId) : undefined;
    const line = `${ents.get(r.sourceId)?.name ?? ''} —${r.relation}→ ${ents.get(r.targetId)?.name ?? ''}`;
    sources.push({ docId: sec?.docId ?? null, docName: sec ? docName(sec.docId) : '関係', headingPath: sec?.headingPath || '—', text: sec ? `${line}\n${sec.text}` : line, score: Math.max(score.get(r.sourceId) ?? 0, score.get(r.targetId) ?? 0) });
  }
  return finish(ctx, sources, '振り分け：局所', true);
}

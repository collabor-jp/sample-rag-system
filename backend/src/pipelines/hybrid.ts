import type { NodeRecord } from '../../../shared/types.js';
import { type AskCtx, type AskOut, dateWhere, finish, keywordSearch, rerank, rrf, toSource, validAt, vectorSearch } from './common.js';
import { questionDate } from './mdFilter.js';

/** ベクトル 20 件とキーワード 20 件を RRF で 1 つの順位にする（B-03 の絞り込みも使う） */
export async function hybridCandidates(ctx: AskCtx, collectionId: string, ftsTable: string): Promise<{ node: NodeRecord; score: number }[]> {
  const at = questionDate(ctx.question, ctx.date);
  const vec = (await vectorSearch(collectionId, ctx.question, ctx.meter, 20, dateWhere(at))).map((h) => h.node);
  const kw = keywordSearch(ftsTable, ctx.question, 40).filter((n) => validAt(n, at)).slice(0, 20);
  return rrf([vec, kw]).slice(0, 20);
}

/** B-04 hybrid */
export async function askHybrid(ctx: AskCtx): Promise<AskOut> {
  const cands = await hybridCandidates(ctx, ctx.coll.collectionId, ctx.coll.ftsCollectionId as string);
  return finish(ctx, cands.slice(0, 5).map((h) => toSource(h.node, h.score, true)), null, true);
}

/** B-05 hybrid_rerank：RRF の 20 件を LLM で採点し直して 5 件に絞る */
export async function askHybridRerank(ctx: AskCtx): Promise<AskOut> {
  const cands = await hybridCandidates(ctx, ctx.coll.collectionId, ctx.coll.ftsCollectionId as string);
  const ranked = await rerank(ctx.question, cands, ctx.meter);
  return finish(ctx, ranked.slice(0, 5).map((h) => toSource(h.node, h.score, true)), null, true);
}

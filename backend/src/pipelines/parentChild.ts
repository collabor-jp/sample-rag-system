import { type AskCtx, type AskOut, finish, parentsOfHits, rerank, toSource } from './common.js';
import { hybridCandidates } from './hybrid.js';

/** 改善 6 parent_child：子で検索して再ランキングし、その親を重複なく最大 4 件渡す */
export async function askParentChild(ctx: AskCtx): Promise<AskOut> {
  const cands = await hybridCandidates(ctx, ctx.coll.collectionId, ctx.coll.ftsCollectionId as string);
  const ranked = await rerank(ctx.question, cands, ctx.meter);
  const parents = parentsOfHits(ranked, 4);
  return finish(ctx, parents.map((h) => toSource(h.node, h.score, true)), null, true);
}

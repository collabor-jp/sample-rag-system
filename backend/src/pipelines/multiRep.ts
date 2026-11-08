import { type AskCtx, type AskOut, finish, parentsOfHits, rerank, toSource, vectorSearch } from './common.js';

/** B-08 multi_rep：要約・想定質問・表の解説の 20 件で探して親に引き当て、親の候補を LLM で採点し直して（B-035）、原文の親を最大 4 件渡す */
export async function askMultiRep(ctx: AskCtx, repsCollection = 'mr_reps'): Promise<AskOut> {
  const hits = await vectorSearch(repsCollection, ctx.question, ctx.meter, 20);
  const parents = (await rerank(ctx.question, parentsOfHits(hits, 20), ctx.meter)).slice(0, 4);
  return finish(ctx, parents.map((h) => toSource(h.node, h.score, true)), null, true);
}

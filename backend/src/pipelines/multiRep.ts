import { type AskCtx, type AskOut, finish, parentsOfHits, toSource, vectorSearch } from './common.js';

/** B-08 multi_rep：要約・想定質問・表の解説の 20 件で探し、原文の親を最大 4 件渡す */
export async function askMultiRep(ctx: AskCtx, repsCollection = 'mr_reps'): Promise<AskOut> {
  const hits = await vectorSearch(repsCollection, ctx.question, ctx.meter, 20);
  const parents = parentsOfHits(hits, 4);
  return finish(ctx, parents.map((h) => toSource(h.node, h.score, true)), null, true);
}

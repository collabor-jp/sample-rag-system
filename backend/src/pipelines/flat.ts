import { type AskCtx, type AskOut, finish, toSource, vectorSearch } from './common.js';

/** 基準の Flat RAG・改善 1 flat_files・改善 2 flat_md：上位 5 件のチャンクを根拠に答える */
export async function askFlat(ctx: AskCtx): Promise<AskOut> {
  const withHeading = ctx.coll.splitMode === 'heading';
  const hits = await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, 5);
  return finish(ctx, hits.map((h) => toSource(h.node, h.score, withHeading)), null, withHeading);
}

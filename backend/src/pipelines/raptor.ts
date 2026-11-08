import { type AskCtx, type AskOut, finish, rerank, type Source, toSource, vectorSearch } from './common.js';

/** B-10 raptor：葉と要約の木の全階層から 20 件を探し、LLM で採点し直して（B-035）上位 8 件を根拠にする */
export async function askRaptor(ctx: AskCtx): Promise<AskOut> {
  const hits = (await rerank(ctx.question, await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, 20), ctx.meter)).slice(0, 8);
  const sources: Source[] = hits.map((h) => (h.node.kind === 'summary'
    ? { docId: null, docName: h.node.headingPath, headingPath: h.node.headingPath, text: h.node.text, score: h.score }
    : toSource(h.node, h.score, true)));
  return finish(ctx, sources, null, true);
}

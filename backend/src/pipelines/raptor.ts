import { type AskCtx, type AskOut, finish, type Source, toSource, vectorSearch } from './common.js';

/** B-10 raptor：葉と要約の木の全階層から、上位 8 件を根拠にする */
export async function askRaptor(ctx: AskCtx): Promise<AskOut> {
  const hits = await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, 8);
  const sources: Source[] = hits.map((h) => (h.node.kind === 'summary'
    ? { docId: null, docName: h.node.headingPath, headingPath: h.node.headingPath, text: h.node.text, score: h.score }
    : toSource(h.node, h.score, true)));
  return finish(ctx, sources, null, true);
}

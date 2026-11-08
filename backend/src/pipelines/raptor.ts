import { type AskCtx, type AskOut, finish, hybridNoFilter, type Source, toSource } from './common.js';

/** B-10 raptor：葉と要約の木の全階層で、ベクトル 20 件とキーワード 20 件を RRF で統合し（B-032）、上位 8 件を根拠にする */
export async function askRaptor(ctx: AskCtx): Promise<AskOut> {
  const hits = (await hybridNoFilter(ctx.coll.collectionId, ctx.coll.ftsCollectionId, ctx.question, ctx.meter, 20)).slice(0, 8);
  const sources: Source[] = hits.map((h) => (h.node.kind === 'summary'
    ? { docId: null, docName: h.node.headingPath, headingPath: h.node.headingPath, text: h.node.text, score: h.score }
    : toSource(h.node, h.score, true)));
  return finish(ctx, sources, null, true);
}

import { type AskCtx, type AskOut, finish, rerank, type Source, toSource } from './common.js';
import { hybridCandidates } from './hybrid.js';

/** B-10 raptor：葉と要約の木の全階層のうち質問の時点で有効なもの（B-033）で、ベクトル 20 件とキーワード 20 件を RRF で統合し（B-032）、LLM で採点し直して（B-035）上位 8 件を根拠にする */
export async function askRaptor(ctx: AskCtx): Promise<AskOut> {
  const cands = await hybridCandidates(ctx, ctx.coll.collectionId, ctx.coll.ftsCollectionId as string);
  const hits = (await rerank(ctx.question, cands, ctx.meter)).slice(0, 8);
  const sources: Source[] = hits.map((h) => (h.node.kind === 'summary'
    ? { docId: null, docName: h.node.headingPath, headingPath: h.node.headingPath, text: h.node.text, score: h.score }
    : toSource(h.node, h.score, true)));
  return finish(ctx, sources, null, true);
}

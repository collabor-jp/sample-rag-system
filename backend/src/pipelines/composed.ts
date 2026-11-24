import type { CustomPipelineSettings, NodeRecord } from '../../../shared/types.js';
import { type AskCtx, type AskOut, dateWhere, finish, keywordSearch, parentsOfHits, rerank, rrf, toSource, validAt, vectorSearch } from './common.js';
import { questionDate } from './mdFilter.js';

type Hit = { node: NodeRecord; score: number };

/**
 * 独自のパイプライン（B-041）：段階の設定から答え方を組み立てる（docs/design-architecture.md「独自のパイプライン」）。
 * 初版〜B-06 の設定（SAMPLE_SETTINGS）では、それぞれの既定のパイプラインと同じ手順になる（AC-81）
 */
export function composedAsk(set: CustomPipelineSettings): (ctx: AskCtx) => Promise<AskOut> {
  return async (ctx) => {
    const at = set.filter === 'date' ? questionDate(ctx.question, ctx.date) : null;
    const rr = set.rerank;
    let cands: Hit[];
    if (set.retrieve === 'hybrid') {
      // B-04：ベクトル 20 件とキーワード 20 件を RRF で統合する
      const vec = (await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, 20, at ? dateWhere(at) : undefined)).map((h) => h.node);
      const kw = ctx.coll.ftsCollectionId ? keywordSearch(ctx.coll.ftsCollectionId, ctx.question, at ? 40 : 20).filter((n) => !at || validAt(n, at)).slice(0, 20) : [];
      cands = rrf([vec, kw]).slice(0, 20);
    } else {
      cands = await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, rr ? 20 : 5, at ? dateWhere(at) : undefined);
    }
    // B-05：候補を LLM で採点し直す
    const ranked = rr ? await rerank(ctx.question, cands, ctx.meter) : cands;
    const withHeading = ctx.coll.splitMode !== 'para';
    // B-06：親の節を重複なく最大 4 件。それ以外は上位 5 件のチャンク
    const picked = set.context === 'parent' ? parentsOfHits(ranked, 4) : ranked.slice(0, 5);
    return finish(ctx, picked.map((h) => toSource(h.node, h.score, withHeading)), null, withHeading);
  };
}

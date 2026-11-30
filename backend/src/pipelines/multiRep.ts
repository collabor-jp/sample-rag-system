import type { NodeRecord } from '../../../shared/types.js';
import * as D from '../db.js';
import { type AskCtx, type AskOut, dateWhere, finish, keywordSearch, rerank, rrf, toSource, validAt, vectorSearch } from './common.js';
import { questionDate } from './mdFilter.js';

/** B-07 multi_rep：質問の時点で有効な版（B-033）の、要約・想定質問・表の解説の 20 件を親に引き当て、原文の親のキーワード 20 件と親の単位で RRF で統合し（B-032）、LLM で採点し直して（B-035）親を最大 4 件渡す */
export async function askMultiRep(ctx: AskCtx, repsCollection = 'mr_reps'): Promise<AskOut> {
  const at = questionDate(ctx.question, ctx.date);
  const hits = await vectorSearch(repsCollection, ctx.question, ctx.meter, 20, dateWhere(at));
  const parentIds = Array.from(new Set(hits.map((h) => h.node.parentId).filter((x): x is string => !!x)));
  const byId = new Map(D.nodesByIds(parentIds).map((p) => [p.nodeId, p]));
  const repParents = parentIds.map((id) => byId.get(id)).filter((p): p is NodeRecord => !!p);
  const parentColl = D.listCollections().find((c) => c.baseCollectionId === repsCollection && c.kind === 'docstore');
  const fts = parentColl?.ftsCollectionId ?? null;
  const kwParents = fts ? keywordSearch(fts, ctx.question, 40).filter((n) => validAt(n, at)).slice(0, 20) : [];
  const parents = (await rerank(ctx.question, rrf([repParents, kwParents]).slice(0, 20), ctx.meter)).slice(0, 4);
  return finish(ctx, parents.map((h) => toSource(h.node, h.score, true)), null, true);
}

import type { NodeRecord } from '../../../shared/types.js';
import * as D from '../db.js';
import { type AskCtx, type AskOut, finish, rerank, toSource } from './common.js';
import { hybridCandidates } from './hybrid.js';

// 子のうちヒットした割合がこの値以上なら、親に置き換える
const MERGE_RATIO = 0.5;
const MAX_CHARS = 6000;

/** ヒットしたノードを、条件を満たす親にまとめ上げる（葉→節→章） */
function mergeUp(hits: Map<string, { node: NodeRecord; score: number }>): Map<string, { node: NodeRecord; score: number }> {
  const byParent = new Map<string, { node: NodeRecord; score: number }[]>();
  for (const h of hits.values()) if (h.node.parentId) byParent.set(h.node.parentId, [...(byParent.get(h.node.parentId) ?? []), h]);
  if (!byParent.size) return hits;
  const children = D.nodesByParent([...byParent.keys()]);
  const parents = new Map(D.nodesByIds([...byParent.keys()]).map((p) => [p.nodeId, p]));
  const out = new Map(hits);
  for (const [pid, list] of byParent) {
    const total = children.filter((c) => c.parentId === pid).length || 1;
    const parent = parents.get(pid);
    if (parent && list.length / total >= MERGE_RATIO) {
      for (const h of list) out.delete(h.node.nodeId);
      out.set(pid, { node: parent, score: Math.max(...list.map((h) => h.score)) });
    }
  }
  return out;
}

/** B-09 auto_merging：質問の時点で有効な版の葉（B-033）のベクトル 20 件とキーワード 20 件を RRF で統合し（B-032）、LLM で採点し直して上位 10 件にしてから（B-035）、ヒットの多い親（節・章）に統合する（6,000 字まで） */
export async function askAutoMerging(ctx: AskCtx): Promise<AskOut> {
  const cands = await hybridCandidates(ctx, ctx.coll.collectionId, ctx.coll.ftsCollectionId as string);
  // B-035：葉を採点し直してから統合する。採点の低い葉まで統合に回すと 6,000 字の枠を雑音が占めるので、上位 10 件に絞る
  const leaves = (await rerank(ctx.question, cands, ctx.meter)).slice(0, 10);
  let cur = new Map(leaves.map((h) => [h.node.nodeId, h]));
  for (let i = 0; i < 2; i++) cur = mergeUp(cur);
  const sorted = [...cur.values()].sort((a, b) => b.score - a.score);
  const picked: { node: NodeRecord; score: number }[] = [];
  let chars = 0;
  for (const h of sorted) {
    const room = MAX_CHARS - chars;
    if (room <= 0) break;
    const node = h.node.text.length > room ? { ...h.node, text: h.node.text.slice(0, room) } : h.node;
    picked.push({ node, score: h.score });
    chars += node.text.length;
  }
  return finish(ctx, picked.map((h) => toSource(h.node, h.score, true)), null, true);
}

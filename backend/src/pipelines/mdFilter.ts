import { type AskCtx, type AskOut, dateWhere, finish, toSource, vectorSearch } from './common.js';

/** 質問の時点を取り出す【推測：docs/PRD.md 未決事項】。「YYYY年M月D日」「YYYY年M月」「YYYY年度」、なければ今日 */
export function questionDate(question: string, today: string): string {
  const q = question.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  let m = q.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = q.match(/(\d{4})年\s*(\d{1,2})月/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-01`;
  m = q.match(/(\d{4})年度/);
  if (m) return `${m[1]}-04-01`;
  return today;
}

/** 改善 3 md_filter：質問の時点で有効な版だけに絞って上位 5 件 */
export async function askMdFilter(ctx: AskCtx): Promise<AskOut> {
  const at = questionDate(ctx.question, ctx.date);
  const hits = await vectorSearch(ctx.coll.collectionId, ctx.question, ctx.meter, 5, dateWhere(at));
  return finish(ctx, hits.map((h) => toSource(h.node, h.score, true)), null, true);
}

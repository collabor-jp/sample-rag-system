import { complete } from '../ai.js';
import * as D from '../db.js';
import { AppError } from '../errors.js';
import { MSG } from '../messages.js';
import { type AskCtx, type AskOut, docName, finish, type Source } from './common.js';
import { askMultiRep } from './multiRep.js';
import { ROUTE_TABLE_SYSTEM, SQL_SYSTEM } from './prompts.js';

/** LLM が作った文が、表のテーブル（xl_*）だけを読む 1 つの SELECT 文かを確かめる（docs/security.md 7.2） */
export function checkSelect(raw: string, allowed: Set<string>): string {
  let sql = raw.trim().replace(/^```\w*\s*/, '').replace(/```$/, '').trim().replace(/;\s*$/, '');
  if (sql.includes(';')) throw new Error('複数の文があります');
  if (!/^(SELECT|WITH)\b/i.test(sql)) throw new Error('SELECT 以外の文です');
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|PRAGMA|REPLACE|VACUUM)\b/i.test(sql)) throw new Error('SELECT 以外の文です');
  const tables = [...sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)/gi)].map((m) => m[1]);
  if (!tables.length || tables.some((t) => !allowed.has(t))) throw new Error('表のテーブル以外を読みます');
  sql = sql.replace(/\s+/g, ' ');
  return sql;
}

/** 改善 11 routed_sql：表の質問は SELECT 文で、文書の質問は multi_rep で答える */
export async function askRoutedSql(ctx: AskCtx): Promise<AskOut> {
  const route = (await complete({ task: 'route_table', system: ROUTE_TABLE_SYSTEM, user: `# 質問\n${ctx.question}`, meter: ctx.meter, maxTokens: 64 })).trim();
  if (!route.startsWith('表')) {
    const out = await askMultiRep(ctx);
    return { ...out, route: '振り分け：文書' };
  }
  const catalog = D.listXlTables();
  const listing = catalog.map((t) => {
    const cols = JSON.parse(t.columnsJson) as string[];
    const head = D.tableHead(t.tableName, 3);
    return `テーブル: ${t.tableName}（${docName(t.docId)} › ${t.sheetName}、${t.rowCount} 行）\n列の見出し: ${cols.map((c, i) => `c${i + 1}=${c}`).join('、')}\n例: ${head.rows.map((r) => r.join(' / ')).join(' ｜ ')}`;
  }).join('\n\n');
  const raw = await complete({ task: 'sql', system: SQL_SYSTEM, user: `# テーブル\n${listing}\n\n# 質問\n${ctx.question}`, meter: ctx.meter, maxTokens: 1024 });
  let sql: string;
  let result: { columns: string[]; rows: unknown[][] };
  try {
    sql = checkSelect(raw, new Set(catalog.map((t) => t.tableName)));
    result = D.runReadonlySelect(sql);
  } catch (e) {
    throw new AppError(500, MSG.E44((e as Error).message));
  }
  const used = catalog.find((t) => new RegExp(`\\b${t.tableName}\\b`).test(sql)) ?? catalog[0];
  const cols = used ? (JSON.parse(used.columnsJson) as string[]) : [];
  const label = (c: string) => { const m = c.match(/^c(\d+)$/); return m && cols[Number(m[1]) - 1] ? cols[Number(m[1]) - 1] : c; };
  const rowsText = result.rows.map((r) => r.map((v, i) => `${label(result.columns[i])}: ${v ?? ''}`).join(' / ')).join('\n');
  const source: Source = {
    docId: used?.docId ?? null, docName: used ? docName(used.docId) : '表', headingPath: used ? `${used.sheetName}（${used.tableName}）` : '—',
    text: `SQL: ${sql}\n${rowsText || '（該当する行なし）'}`, score: 1,
  };
  const out = await finish(ctx, [source], '振り分け：表', true);
  return out;
}

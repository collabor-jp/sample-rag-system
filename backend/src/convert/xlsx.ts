import ExcelJS from 'exceljs';
import { today } from '../dates.js';

export interface XlSheet {
  sheetName: string;
  header: string[];
  rows: string[][];
}

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return today(v);
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('');
    if ('result' in o) return cellText(o.result as ExcelJS.CellValue);
    if (typeof o.text === 'string') return o.text;
    if ('error' in o) return String(o.error);
    return '';
  }
  return String(v);
}

/** シートごとに、見出しの行と値の行を取り出す（空の行・列は除く） */
export async function xlsxSheets(file: string): Promise<XlSheet[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const sheets: XlSheet[] = [];
  for (const ws of wb.worksheets) {
    const grid: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = (row.values as ExcelJS.CellValue[]).slice(1).map((v) => cellText(v).replace(/\r?\n/g, ' ').trim());
      if (vals.some((x) => x)) grid.push(vals);
    });
    if (!grid.length) continue;
    const width = Math.max(...grid.map((r) => r.length));
    const keep = Array.from({ length: width }, (_, i) => grid.some((r) => (r[i] ?? '') !== '')).map((k, i) => (k ? i : -1)).filter((i) => i >= 0);
    const norm = grid.map((r) => keep.map((i) => r[i] ?? ''));
    // 表の上の題名の行（値が 1 つだけの行）は見出しにしない
    let h = 0;
    while (h < norm.length - 1 && norm[h].filter((x) => x).length <= 1 && keep.length > 1) h++;
    sheets.push({ sheetName: ws.name, header: norm[h].map((x, i) => x || `列${i + 1}`), rows: norm.slice(h + 1) });
  }
  return sheets;
}

export async function xlsxToMarkdown(file: string): Promise<string> {
  const sheets = await xlsxSheets(file);
  const esc = (s: string) => s.replace(/\|/g, '｜');
  return sheets.map((s) => {
    const head = `| ${s.header.map(esc).join(' | ')} |\n| ${s.header.map(() => '---').join(' | ')} |`;
    const body = s.rows.map((r) => `| ${s.header.map((_, i) => esc(r[i] ?? '')).join(' | ')} |`).join('\n');
    return `## ${s.sheetName}\n\n${head}\n${body}\n`;
  }).join('\n');
}

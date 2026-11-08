import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { extractText, getDocumentProxy } from 'unpdf';

// ページの上の表題とページ番号（ページごとに同じ位置に繰り返す行）を除き、章・条・様式を見出しにする
const PAGE_NO = /^[-–—\s]*\d+\s*(\/\s*\d+)?[-–—\s]*$|^\d+\s*ページ$|^p\.\s*\d+$/i;
const normalize = (s: string) => s.replace(/\d+/g, '#').replace(/\s+/g, '');

export async function pdfToMarkdown(file: string): Promise<string> {
  const buf = await fs.readFile(file);
  let pages: string[][] = [];
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: false });
    pages = (text as string[]).map((p) => p.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  } catch {
    pages = [];
  }
  // 日本語のフォント（UniJIS-UCS2-H・ToUnicode なし）は cMap がないと読めないので、ページの中身を直接読む
  if (pages.flat().join('').length < 20) pages = rawPages(buf);
  return toMarkdown(pages);
}

function toMarkdown(pages: string[][]): string {
  const edgeCount = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map(normalize));
    for (const e of edges) edgeCount.set(e, (edgeCount.get(e) ?? 0) + 1);
  }
  const repeated = new Set([...edgeCount].filter(([, n]) => pages.length >= 2 && n >= Math.max(2, Math.ceil(pages.length / 2))).map(([k]) => k));
  const out: string[] = [];
  for (const lines of pages) {
    lines.forEach((l, i) => {
      const atEdge = i < 2 || i >= lines.length - 2;
      if (PAGE_NO.test(l)) return;
      if (atEdge && repeated.has(normalize(l))) return;
      if (/^第[0-9０-９一二三四五六七八九十百]+章/.test(l)) out.push(`\n## ${l}\n`);
      else if (/^第[0-9０-９一二三四五六七八九十百]+条/.test(l)) out.push(`\n### ${l}\n`);
      else if (/^様式第[0-9０-９一二三四五六七八九十]+号/.test(l)) out.push(`\n## ${l}\n`);
      else out.push(l);
    });
    out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ===== ページの中身を直接読む（ASCII85・Flate の展開と、Tj・TJ の文字） =====
function ascii85(data: Buffer): Buffer {
  let s = data.toString('latin1').replace(/\s+/g, '');
  if (s.startsWith('<~')) s = s.slice(2);
  const end = s.indexOf('~>');
  if (end >= 0) s = s.slice(0, end);
  const out: number[] = [];
  let group: number[] = [];
  const flush = (g: number[], n: number) => {
    let v = 0;
    for (const c of g) v = v * 85 + c;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n));
  };
  for (const ch of s) {
    if (ch === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    group.push(ch.charCodeAt(0) - 33);
    if (group.length === 5) { flush(group, 4); group = []; }
  }
  if (group.length) {
    const n = group.length - 1;
    while (group.length < 5) group.push(84);
    flush(group, n);
  }
  return Buffer.from(out);
}

function decodeStream(dict: string, raw: Buffer): Buffer | null {
  const filters = (dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/)?.[1] ?? '').match(/\/\w+/g) ?? [];
  let data = raw;
  try {
    for (const f of filters) {
      if (f === '/ASCII85Decode') data = ascii85(data);
      else if (f === '/FlateDecode') data = zlib.inflateSync(data);
      else return null;
    }
  } catch {
    return null;
  }
  return data;
}

function literalBytes(s: string): Buffer {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out.push(c.charCodeAt(0) & 255); continue; }
    const n = s[++i];
    if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(s[i + 1] ?? '')) oct += s[++i];
      out.push(parseInt(oct, 8) & 255);
    } else {
      out.push(({ n: 10, r: 13, t: 9, b: 8, f: 12 } as Record<string, number>)[n] ?? n.charCodeAt(0));
    }
  }
  return Buffer.from(out);
}

function rawPages(buf: Buffer): string[][] {
  const src = buf.toString('latin1');
  // Type0（2 バイトの文字）のフォントの名前を求める
  const type0Objs = new Set<string>();
  for (const m of src.matchAll(/(\d+) 0 obj\s*<<([\s\S]*?)>>\s*endobj/g)) if (/\/Subtype\s*\/Type0/.test(m[2])) type0Objs.add(m[1]);
  const type0Names = new Set<string>();
  for (const m of src.matchAll(/\/(F\d+)\s+(\d+)\s+0\s+R/g)) if (type0Objs.has(m[2])) type0Names.add(m[1]);

  const pages: string[][] = [];
  for (const m of src.matchAll(/<<((?:(?!>>\s*stream)[\s\S])*?)>>\s*stream\r?\n/g)) {
    const start = (m.index ?? 0) + m[0].length;
    const end = src.indexOf('endstream', start);
    if (end < 0) continue;
    const data = decodeStream(m[1], buf.subarray(start, end));
    if (!data) continue;
    const content = data.toString('latin1');
    if (!/\bBT\b/.test(content)) continue;
    const lines: string[] = [];
    for (const bt of content.matchAll(/BT([\s\S]*?)ET/g)) {
      let font = '';
      let line = '';
      for (const op of bt[1].matchAll(/\/(F\d+)\s+[\d.]+\s+Tf|\(((?:\\.|[^\\)])*)\)\s*Tj|\[((?:\\.|[^\]])*)\]\s*TJ/g)) {
        if (op[1]) { font = op[1]; continue; }
        const strs = op[2] !== undefined ? [op[2]] : [...(op[3] ?? '').matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((x) => x[1]);
        for (const s of strs) {
          const bytes = literalBytes(s);
          if (type0Names.has(font)) {
            const sw = Buffer.alloc(bytes.length - (bytes.length % 2));
            for (let i = 0; i + 1 < bytes.length; i += 2) { sw[i] = bytes[i + 1]; sw[i + 1] = bytes[i]; }
            line += sw.toString('utf16le');
          } else {
            line += bytes.toString('latin1');
          }
        }
      }
      if (line.trim()) lines.push(line.trim());
    }
    if (lines.length) pages.push(lines);
  }
  return pages;
}

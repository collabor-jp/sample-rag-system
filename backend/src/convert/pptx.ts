import fs from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';

// pptx は XML の ZIP。スライドごとに題名・本文・発表者のノートを取り出す
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, isArray: () => true });

type X = Record<string, unknown>;
const arr = (v: unknown): X[] => (Array.isArray(v) ? (v as X[]) : v ? [v as X] : []);

/** ある要素の下の段落（a:p）ごとの文字 */
function paragraphs(node: X): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    for (const x of arr(n)) {
      for (const [k, v] of Object.entries(x)) {
        if (k === 'p') {
          for (const p of arr(v)) {
            const texts: string[] = [];
            const collect = (m: unknown) => {
              for (const y of arr(m)) {
                for (const [kk, vv] of Object.entries(y)) {
                  if (kk === 't') for (const t of arr(vv)) texts.push(typeof t === 'object' ? String((t as X)['#text'] ?? '') : String(t));
                  else if (typeof vv === 'object') collect(vv);
                }
              }
            };
            collect(p);
            const line = texts.join('').trim();
            if (line) out.push(line);
          }
        } else if (typeof v === 'object' && !k.startsWith('@')) walk(v);
      }
    }
  };
  walk(node);
  return out;
}

function shapes(doc: X): { type: string; texts: string[] }[] {
  const found: { type: string; texts: string[] }[] = [];
  const walk = (n: unknown) => {
    for (const x of arr(n)) {
      for (const [k, v] of Object.entries(x)) {
        if (k === 'sp') {
          for (const sp of arr(v)) {
            // isArray: () => true なので、属性の値も配列（"@type":["title"]）になる
            const ph = JSON.stringify(sp).match(/"ph":\[\{[^\]]*?"@type":\[?"(\w+)"/);
            found.push({ type: ph ? ph[1] : '', texts: paragraphs({ txBody: (sp as X).txBody }) });
          }
        } else if (k === 'graphicFrame') {
          // 表はスライドの図形（sp）ではなく graphicFrame > graphic > graphicData > tbl にある
          for (const tbl of findAll(v, 'tbl')) found.push({ type: 'table', texts: tableLines(tbl) });
        } else if (typeof v === 'object' && !k.startsWith('@')) walk(v);
      }
    }
  };
  walk(doc);
  return found;
}

function findAll(n: unknown, key: string): X[] {
  const out: X[] = [];
  for (const x of arr(n)) {
    for (const [k, v] of Object.entries(x)) {
      if (k === key) out.push(...arr(v));
      else if (typeof v === 'object' && !k.startsWith('@')) out.push(...findAll(v, key));
    }
  }
  return out;
}

/** 表を Markdown の表の行にする（1 行めを見出しとする） */
function tableLines(tbl: X): string[] {
  const rows = arr(tbl.tr).map((tr) => arr(tr.tc).map((tc) => paragraphs({ txBody: tc.txBody }).join(' ').replace(/\|/g, '｜')));
  if (!rows.length) return [];
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)];
}

export async function pptxToMarkdown(file: string): Promise<string> {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const slideFiles = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  // ノートとスライドの対応は、ノートの側の rels（Target="../slides/slideN.xml"）にだけ書かれていることがある
  const notesOf = new Map<string, string>();
  for (const rf of Object.keys(zip.files).filter((x) => /^ppt\/notesSlides\/_rels\/notesSlide\d+\.xml\.rels$/.test(x))) {
    const m = (await zip.file(rf)!.async('string')).match(/Target="\.\.\/slides\/(slide\d+\.xml)"/);
    if (m) notesOf.set(`ppt/slides/${m[1]}`, rf.replace('_rels/', '').replace(/\.rels$/, ''));
  }
  const parts: string[] = [];
  for (const [i, f] of slideFiles.entries()) {
    const xml = parser.parse(await zip.file(f)!.async('string')) as X;
    const sps = shapes(xml);
    const title = sps.find((s) => s.type === 'title' || s.type === 'ctrTitle')?.texts.join(' ') ?? '';
    const body = sps.filter((s) => !['title', 'ctrTitle', 'sldNum', 'dt', 'ftr'].includes(s.type)).flatMap((s) => s.texts);
    let notes: string[] = [];
    const rels = zip.file(f.replace('slides/', 'slides/_rels/') + '.rels');
    if (rels) {
      const target = (await rels.async('string')).match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/);
      if (target) notesOf.set(f, `ppt/notesSlides/${target[1]}`);
    }
    {
      const nfPath = notesOf.get(f);
      const nf = nfPath ? zip.file(nfPath) : null;
      if (nf) {
        const nx = parser.parse(await nf.async('string')) as X;
        notes = shapes(nx).filter((s) => s.type === 'body').flatMap((s) => s.texts);
      }
    }
    parts.push([`## スライド ${i + 1} ${title}`.trim(), body.join('\n'), notes.length ? `> ノート: ${notes.join(' ')}` : ''].filter(Boolean).join('\n\n'));
  }
  return parts.join('\n\n') + '\n';
}

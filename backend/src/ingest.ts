import crypto from 'node:crypto';
import fs from 'node:fs';
import graphology from 'graphology';
import louvainModule from 'graphology-communities-louvain';
import path from 'node:path';
import type { CollectionRecord, DocType, DocumentRecord, DocumentStatus, JobLogLevel, NodeKind, NodeRecord, SourceRecord, XlTableRecord } from '../../shared/types.js';
import { complete, embed, Meter, parseJson } from './ai.js';
import { CONFIG, dimsOf, modelOfCollection, modelOfName } from './config.js';
import { docTypeOf, fileNameOf, isReadable, readableFilesIn, readAsMarkdown, readConverted, splitDocId, writeConverted, xlsxSheets } from './convert/index.js';
import { addDays, dateInt, NO_END, NO_START, now, today } from './dates.js';
import * as D from './db.js';
import { JobError, maskSecrets } from './errors.js';
import { validAt } from './pipelines/common.js';
import * as V from './vector.js';

// 文書をコレクションに入れる・消す。1 つの処理の中の変更は JobCtx にためておき、失敗したらすべて戻す。

// CommonJS の既定のエクスポートを NodeNext から呼べる形にする
type Louvain = (g: InstanceType<typeof graphology.UndirectedGraph>) => Record<string, number>;
const louvain = ((louvainModule as unknown as { default?: Louvain }).default ?? (louvainModule as unknown as Louvain));

// ===== 文書の一覧と状態 =====
const hashCache = new Map<string, { mtime: number; size: number; sha: string }>();
function sha256Of(file: string): string {
  const st = fs.statSync(file);
  const hit = hashCache.get(file);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.sha;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  hashCache.set(file, { mtime: st.mtimeMs, size: st.size, sha });
  return sha;
}

export interface ScannedDoc { record: DocumentRecord; currentSha: string | null; status: DocumentStatus; sourceId: number }

export const titleOf = (fileName: string) => fileName.replace(/\.[^.]+$/, '');

/**
 * 既定の読み込み元（FR-09）：読み込み元の表を初めて作ったときだけ、CORPUS_DIR を「corpus」として入れる。文書の ID は corpus/〇〇 のまま。
 * すべて解除した後に起動し直しても戻さない（表はもうあるため）
 */
export function ensureDefaultSource(): void {
  if (!D.sourcesTableIsNew || D.listSources().length || !fs.existsSync(CONFIG.corpusDir)) return;
  D.insertSource({ kind: 'folder', name: 'corpus', folder: 'corpus', path: fs.realpathSync(CONFIG.corpusDir) });
}

/** 文書がその読み込み元の下にあるか（フォルダーは同じフォルダー名のすべて、ファイルはそのファイルだけ） */
export function sourceHas(src: SourceRecord, docId: string): boolean {
  const { folder, file } = splitDocId(docId);
  return folder === src.folder && (src.kind === 'folder' || file === src.name);
}
const sourceOf = (docId: string) => D.listSources().find((x) => sourceHas(x, docId));

/** 文書のファイルのパス。sources にある読み込み元の場所からだけ組み立てる（URL の docId からパスを作らない。docs/security.md） */
export function docPath(docId: string): string {
  const src = sourceOf(docId);
  if (!src) throw new Error('document is not under any source');
  return src.kind === 'folder' ? path.join(src.path, splitDocId(docId).file) : src.path;
}

/** 読み込み元の下のファイル名（フォルダーは直下の読み込めるファイル、ファイルはそれ自身） */
export const filesOf = (src: SourceRecord) => (src.kind === 'folder' ? readableFilesIn(src.path) : isReadable(src.path) ? [src.name] : []);

/** 読み込み元のファイルと documents を突き合わせ、利用状態を求める（docs/design-data-model.md「計算で求める値」） */
export function scanDocuments(): ScannedDoc[] {
  const sources = D.listSources();
  const present = new Set<string>();
  for (const src of sources) for (const f of filesOf(src)) {
    const docId = `${src.folder}/${f}`;
    D.ensureDocument(docId, docTypeOf(f) as DocType, titleOf(f));
    present.add(docId);
  }
  return D.listDocuments().flatMap((record) => {
    const src = sources.find((x) => sourceHas(x, record.docId));
    if (!src) return [];
    const exists = present.has(record.docId);
    // ファイルを消した文書は、投入していれば一覧に残す【推測】（未登録なら出さない）
    if (!exists && !record.ingestedAt) return [];
    const currentSha = exists ? sha256Of(docPath(record.docId)) : null;
    const status: DocumentStatus = !record.ingestedAt ? '未登録' : currentSha && currentSha !== record.sha256 ? '利用中（要再登録）' : '利用中';
    return [{ record, currentSha, status, sourceId: src.sourceId }];
  });
}

export const ingestedDocs = () => D.listDocuments().filter((d) => d.ingestedAt);

// ===== 施行日・廃止日【推測：docs/PRD.md 未決事項】 =====
export function effectiveFromOf(md: string): string | null {
  const m = md.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*施行/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}
const familyOf = (title: string) => title.replace(/（第[0-9０-９]+版）/g, '').trim();

/** 同じ名前の規程の次の版の施行日の前日を廃止日にする */
export function effectiveTos(docs: { docId: string; title: string; effectiveFrom: string | null }[]): Map<string, string | null> {
  const fam = new Map<string, { docId: string; from: string }[]>();
  for (const d of docs) if (d.effectiveFrom) {
    const k = familyOf(d.title);
    fam.set(k, [...(fam.get(k) ?? []), { docId: d.docId, from: d.effectiveFrom }]);
  }
  const out = new Map<string, string | null>();
  for (const list of fam.values()) {
    list.sort((a, b) => a.from.localeCompare(b.from));
    list.forEach((x, i) => out.set(x.docId, i + 1 < list.length ? addDays(list[i + 1].from, -1) : null));
  }
  return out;
}

// ===== 分割 =====
interface Piece { text: string; start: number; end: number }
interface Section { path: string[]; body: string; start: number; end: number }

export function sectionsOf(md: string): Section[] {
  const out: Section[] = [];
  const stack: { level: number; title: string }[] = [];
  let cur: Section = { path: [], body: '', start: 0, end: 0 };
  let pos = 0;
  const flush = () => { if (cur.body.trim()) out.push({ ...cur, body: cur.body.trim() }); };
  for (const line of md.split('\n')) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      cur.end = pos;
      flush();
      const level = h[1].length;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, title: h[2].trim() });
      cur = { path: stack.map((s) => s.title), body: '', start: pos + line.length + 1, end: 0 };
    } else {
      cur.body += line + '\n';
    }
    pos += line.length + 1;
  }
  cur.end = pos;
  flush();
  return out;
}

/** 段落を優先して size 字までにまとめる。overlap 字だけ前のチャンクの終わりを重ねる */
export function splitText(text: string, size: number, overlap: number, base = 0): Piece[] {
  const units: Piece[] = [];
  const re = /[^\n]+(?:\n(?!\s*\n)[^\n]*)*/g;
  for (const m of text.matchAll(re)) {
    const para = m[0];
    const at = base + (m.index ?? 0);
    if (para.length <= size) { units.push({ text: para, start: at, end: at + para.length }); continue; }
    let off = 0;
    for (const s of para.split(/(?<=。)/)) {
      for (let i = 0; i < s.length; i += size) {
        const t = s.slice(i, i + size);
        units.push({ text: t, start: at + off + i, end: at + off + i + t.length });
      }
      off += s.length;
    }
  }
  const out: Piece[] = [];
  let cur: Piece | null = null;
  for (const u of units) {
    if (cur && cur.text.length + 1 + u.text.length > size) { out.push(cur); cur = null; }
    if (!cur) {
      const prev = out[out.length - 1];
      const tail = prev && overlap > 0 ? prev.text.slice(-overlap) : '';
      cur = { text: tail ? `${tail}\n${u.text}` : u.text, start: tail ? prev.end - tail.length : u.start, end: u.end };
      if (cur.text.length > size + overlap) cur = { text: u.text, start: u.start, end: u.end };
    } else {
      cur = { text: `${cur.text}\n${u.text}`, start: cur.start, end: u.end };
    }
  }
  if (cur) out.push(cur);
  return out.filter((p) => p.text.trim());
}

// ===== コレクションの組（主のコレクションと、FTS5・親の保存先など） =====
export function primaryOf(c: CollectionRecord): CollectionRecord {
  return c.baseCollectionId ? (D.getCollection(c.baseCollectionId) as CollectionRecord) : c;
}
export function membersOf(primary: CollectionRecord): CollectionRecord[] {
  return D.listCollections().filter((c) => c.collectionId === primary.collectionId || c.baseCollectionId === primary.collectionId);
}
export const hasVectors = (c: CollectionRecord) => c.kind.startsWith('chroma');
/** キーワード検索用（FTS5）のコレクションの相手（本文を持つコレクション） */
export function ownerOfFts(ftsId: string): CollectionRecord | undefined {
  return D.listCollections().find((c) => c.ftsCollectionId === ftsId);
}
const isCrossDoc = (c: CollectionRecord) => c.splitMode === 'raptor' || c.splitMode === 'graph';
const docsFor = (c: CollectionRecord, docs: DocumentRecord[]) =>
  docs.filter((d) => (c.loadMode === 'txt' ? d.docType === 'txt' : true) && (c.splitMode === 'table' ? d.docType === 'xlsx' : true));

// ===== 1 つの処理の中の変更（取り消しのため） =====
type NewNode = NodeRecord & { embedding?: number[] };
interface Built {
  nodes: NewNode[];
  graph?: D.GraphData;
  xl?: { catalog: XlTableRecord[]; created: string[] };
}
interface Applied {
  oldNodes: NodeRecord[];
  newNodes: NodeRecord[];
  addedVectors: Map<string, string[]>;
  graphOld?: D.GraphData;
  xlOld?: { docId: string | null; catalog: XlTableRecord[] };
  xlNew?: string[];
}

export class JobCtx {
  applied: Applied[] = [];
  docSnapshots = new Map<string, DocumentRecord>();
  meter = new Meter();
  private seq = new Map<string, number>();
  constructor(public jobId: number) {}

  /** 処理のログに 1 行書く（FR-73）。文書の名前と件数だけを書き、本文は書かない（AC-66） */
  log(text: string, level: JobLogLevel = 'INFO'): void {
    D.insertJobLog(this.jobId, level, maskSecrets(text));
  }

  /** この処理で入れたチャンクなど（文書ストアの行）の件数。完了の要約に使う */
  get savedCount(): number {
    return this.applied.reduce((n, a) => n + a.newNodes.length, 0);
  }

  nextId(collectionId: string): string {
    const n = (this.seq.get(collectionId) ?? D.maxNodeSeq(collectionId)) + 1;
    this.seq.set(collectionId, n);
    return `${collectionId}-${String(n).padStart(5, '0')}`;
  }

  async commit(): Promise<void> {
    for (const a of this.applied) {
      const byColl = groupIds(a.oldNodes.filter((n) => isVectorColl(n.collectionId)));
      for (const [c, ids] of byColl) await V.deleteVectors(c, ids).catch(() => undefined);
      for (const t of a.xlOld?.catalog ?? []) D.dropTable(t.tableName);
    }
    D.clearBackup(this.jobId);
    this.applied = [];
  }

  async rollback(): Promise<void> {
    for (const a of [...this.applied].reverse()) await undo(a);
    D.tx(() => { for (const d of this.docSnapshots.values()) D.saveDocument(d); });
    D.clearBackup(this.jobId);
    this.applied = [];
  }
}

const collCache = new Map<string, CollectionRecord>();
function isVectorColl(id: string): boolean {
  const c = collCache.get(id) ?? D.getCollection(id);
  if (c) collCache.set(id, c);
  return !!c && hasVectors(c);
}
function groupIds(nodes: NodeRecord[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const n of nodes) m.set(n.collectionId, [...(m.get(n.collectionId) ?? []), n.nodeId]);
  return m;
}
const ftsOf = (collectionId: string) => (collCache.get(collectionId) ?? D.getCollection(collectionId))?.ftsCollectionId ?? null;

function ftsRows(nodes: NodeRecord[]): Map<string, { nodeId: string; text: string }[]> {
  const m = new Map<string, { nodeId: string; text: string }[]>();
  for (const n of nodes) {
    const f = ftsOf(n.collectionId);
    if (f) m.set(f, [...(m.get(f) ?? []), { nodeId: n.nodeId, text: n.text }]);
  }
  return m;
}

export function vectorMeta(n: NodeRecord, docType: string): V.VectorMeta {
  return {
    doc_id: n.docId ?? '', doc_type: docType, kind: n.kind, level: n.level, parent_id: n.parentId ?? '',
    eff_from: dateInt(n.effectiveFrom, NO_START), eff_to: dateInt(n.effectiveTo, NO_END),
  };
}

async function undo(a: Applied): Promise<void> {
  for (const [c, ids] of a.addedVectors) await V.deleteVectors(c, ids).catch(() => undefined);
  D.tx(() => {
    for (const [f, rows] of ftsRows(a.newNodes)) D.ftsDelete(f, rows.map((r) => r.nodeId));
    D.deleteNodes(a.newNodes.map((n) => n.nodeId));
    D.restoreNodes(a.oldNodes);
    for (const [f, rows] of ftsRows(a.oldNodes)) D.ftsInsert(f, rows);
    if (a.graphOld) D.writeGraph(a.graphOld);
    if (a.xlOld) D.replaceXlCatalog(a.xlOld.docId, a.xlOld.catalog);
  });
  for (const t of a.xlNew ?? []) D.dropTable(t);
}

/** 組の中の、ある文書（docId）か全体（undefined）のノードを、built に入れ替える */
async function applyUnit(ctx: JobCtx, members: CollectionRecord[], docId: string | undefined, built: Built): Promise<void> {
  const docTypes = new Map(D.listDocuments().map((d) => [d.docId, d.docType]));
  // ① データベースを変える前に埋め込む（ここで失敗しても何も変わらない）
  const needVec = built.nodes.filter((n) => isVectorColl(n.collectionId) && !n.embedding);
  const calls0 = ctx.meter.embedCalls;
  // 組の中のベクトルは、組のコレクションのモデルで作る（組はどれも同じ名前の規則で、同じモデル。BR-02）
  const vecOwner = members.find(hasVectors);
  const vecs = await embed(needVec.map((n) => n.text), vecOwner ? modelOfCollection(vecOwner) : CONFIG.embeddingModel, ctx.meter);
  needVec.forEach((n, i) => { n.embedding = vecs[i]; });

  const memberIds = members.map((m) => m.collectionId);
  const a: Applied = { oldNodes: [], newNodes: built.nodes.map(({ embedding: _e, ...n }) => n), addedVectors: new Map() };
  // ② データベースを 1 つのトランザクションで入れ替える
  D.tx(() => {
    a.oldNodes = memberIds.flatMap((c) => (docId === undefined ? D.nodesOf(c) : D.nodesOf(c, docId)));
    D.backupNodes(ctx.jobId, a.oldNodes);
    for (const [f, rows] of ftsRows(a.oldNodes)) D.ftsDelete(f, rows.map((r) => r.nodeId));
    if (built.graph) a.graphOld = D.readGraph();
    D.deleteNodes(a.oldNodes.map((n) => n.nodeId));
    D.insertNodes(a.newNodes);
    for (const [f, rows] of ftsRows(a.newNodes)) D.ftsInsert(f, rows);
    if (built.graph) D.writeGraph(built.graph);
    if (built.xl) {
      const key = docId ?? null;
      a.xlOld = { docId: key, catalog: key === null ? D.listXlTables() : D.xlCatalogOf(key) };
      a.xlNew = built.xl.created;
      D.replaceXlCatalog(key, built.xl.catalog);
    }
  });
  // ③ Chroma に足す。古いベクトルは処理の完了のときに消す（それまでは nodes にないので検索に出ない）
  try {
    const byColl = new Map<string, NewNode[]>();
    for (const n of built.nodes) if (n.embedding) byColl.set(n.collectionId, [...(byColl.get(n.collectionId) ?? []), n]);
    for (const [c, list] of byColl) {
      a.addedVectors.set(c, list.map((n) => n.nodeId));
      await V.addVectors(c, list.map((n) => ({ id: n.nodeId, embedding: n.embedding as number[], metadata: vectorMeta(n, n.docId ? docTypes.get(n.docId) ?? '' : '') })));
    }
  } catch (e) {
    await undo(a);
    throw e;
  }
  ctx.applied.push(a);
  const where = memberIds.join('・');
  ctx.log(`${docId ? `${docId}：` : ''}埋め込み ${needVec.length} 件（呼び出し ${ctx.meter.embedCalls - calls0} 回） → 保存 ${a.newNodes.length} 件（${where}）`);
}

// ===== 組ごとのノードの作り方 =====
export interface Prepared { doc: DocumentRecord; title: string; md: string }

function node(ctx: JobCtx, coll: string, p: Prepared | null, kind: NodeKind, text: string, o: Partial<NodeRecord> = {}): NewNode {
  return {
    nodeId: ctx.nextId(coll), collectionId: coll, docId: p?.doc.docId ?? null, kind, text,
    startPos: null, endPos: null, headingPath: '', parentId: null, level: 0, effectiveFrom: null, effectiveTo: null, repKind: null, ...o,
  };
}
const prefix = (title: string, path: string[]) => `[${[title, ...path].join(' > ')}] `;
const eff = (c: CollectionRecord, p: Prepared) => (c.hasMeta ? { effectiveFrom: p.doc.effectiveFrom, effectiveTo: p.doc.effectiveTo } : {});

/** 親（節を 1,500 字まで）と、その本文 */
function parentsOf(p: Prepared): { path: string[]; piece: Piece }[] {
  return sectionsOf(p.md).flatMap((s) => splitText(s.body, 1500, 0, s.start).map((piece) => ({ path: s.path, piece })));
}

async function buildDoc(ctx: JobCtx, primary: CollectionRecord, members: CollectionRecord[], p: Prepared): Promise<Built> {
  const size = primary.chunkSize ?? 500;
  const id = primary.collectionId;
  const companion = (pred: (c: CollectionRecord) => boolean) => members.find((m) => m.collectionId !== id && pred(m))?.collectionId as string;
  switch (primary.splitMode) {
    case 'para':
      return { nodes: splitText(p.md, size, Math.round(size / 10)).map((x) => node(ctx, id, p, 'chunk', x.text, { startPos: x.start, endPos: x.end })) };
    case 'heading': {
      const nodes = sectionsOf(p.md).flatMap((s) => splitText(s.body, size, Math.round(size / 10), s.start).map((x) =>
        node(ctx, id, p, 'chunk', prefix(p.title, s.path) + x.text, { startPos: x.start, endPos: x.end, headingPath: s.path.join(' > '), ...eff(primary, p) })));
      return { nodes };
    }
    case 'pc': {
      const parentColl = companion((c) => c.kind === 'docstore');
      const nodes: NewNode[] = [];
      for (const { path, piece } of parentsOf(p)) {
        const parent = node(ctx, parentColl, p, 'parent', prefix(p.title, path) + piece.text, { startPos: piece.start, endPos: piece.end, headingPath: path.join(' > '), level: 1, ...eff(primary, p) });
        nodes.push(parent);
        for (const c of splitText(piece.text, size, Math.round(size / 10), piece.start)) {
          nodes.push(node(ctx, id, p, 'chunk', prefix(p.title, path) + c.text, { startPos: c.start, endPos: c.end, headingPath: path.join(' > '), parentId: parent.nodeId, ...eff(primary, p) }));
        }
      }
      return { nodes };
    }
    case 'tree': {
      const store = companion((c) => c.kind === 'docstore');
      const nodes: NewNode[] = [];
      const secs = sectionsOf(p.md);
      const chapters = new Map<string, Section[]>();
      for (const s of secs) chapters.set(s.path[0] ?? p.title, [...(chapters.get(s.path[0] ?? p.title) ?? []), s]);
      for (const [chTitle, list] of chapters) {
        const ch = node(ctx, store, p, 'chapter', prefix(p.title, list[0].path.slice(0, 1)) + list.map((s) => s.body).join('\n\n'),
          { headingPath: list[0].path.slice(0, 1).join(' > ') || chTitle, level: 2, startPos: list[0].start, endPos: list[list.length - 1].end, ...eff(primary, p) });
        nodes.push(ch);
        for (const s of list) {
          for (const sp of splitText(s.body, 1500, 0, s.start)) {
            const sec = node(ctx, store, p, 'section', prefix(p.title, s.path) + sp.text, { headingPath: s.path.join(' > '), level: 1, parentId: ch.nodeId, startPos: sp.start, endPos: sp.end, ...eff(primary, p) });
            nodes.push(sec);
            for (const lf of splitText(sp.text, size, Math.round(size / 10), sp.start)) {
              nodes.push(node(ctx, id, p, 'leaf', prefix(p.title, s.path) + lf.text, { headingPath: s.path.join(' > '), parentId: sec.nodeId, startPos: lf.start, endPos: lf.end, ...eff(primary, p) }));
            }
          }
        }
      }
      return { nodes };
    }
    case 'none': {
      // 改善 7：親ごとに要約・想定質問・表の解説を LLM で作る
      const parentColl = companion((c) => c.kind === 'docstore');
      const nodes: NewNode[] = [];
      for (const { path, piece } of parentsOf(p)) {
        const text = prefix(p.title, path) + piece.text;
        const parent = node(ctx, parentColl, p, 'parent', text, { headingPath: path.join(' > '), level: 1, startPos: piece.start, endPos: piece.end, ...eff(primary, p) });
        nodes.push(parent);
        const res = parseJson<{ summary?: string; questions?: string[]; table?: string | null }>(await complete({
          task: 'represent', meter: ctx.meter,
          system: 'あなたは社内文書の検索を助けます。与えられた原文について、検索に使う表現を JSON だけで返してください。{"summary": "2〜3 文の要約", "questions": ["この原文で答えられる質問（3 つまで）"], "table": "原文に表があれば、その表が何を表すかの解説。なければ null"}',
          user: `# 原文\n${text.slice(0, 6000)}`,
        }), {});
        const reps: [string, 'summary' | 'question' | 'table'][] = [];
        if (res.summary) reps.push([res.summary, 'summary']);
        for (const q of (res.questions ?? []).slice(0, 3)) reps.push([q, 'question']);
        if (res.table) reps.push([res.table, 'table']);
        if (!reps.length) reps.push([text.slice(0, 300), 'summary']);
        for (const [t, k] of reps) nodes.push(node(ctx, id, p, 'representation', t, { parentId: parent.nodeId, headingPath: path.join(' > '), repKind: k, ...eff(primary, p) }));
      }
      return { nodes };
    }
    case 'table': {
      if (p.doc.docType !== 'xlsx') return { nodes: [], xl: { catalog: [], created: [] } };
      const sheets = await xlsxSheets(docPath(p.doc.docId));
      const catalog: XlTableRecord[] = [];
      const created: string[] = [];
      let n = D.nextXlNumber();
      for (const s of sheets) {
        const name = `xl_${String(n++).padStart(2, '0')}`;
        D.createXlTable(name, s.header, s.rows);
        created.push(name);
        catalog.push({ tableName: name, docId: p.doc.docId, sheetName: s.sheetName, columnsJson: JSON.stringify(s.header), rowCount: s.rows.length });
      }
      return { nodes: [], xl: { catalog, created } };
    }
    default:
      return { nodes: [] };
  }
}

// ===== 文書をまたぐもの（改善 9 RAPTOR・改善 10 GraphRAG） =====
function kmeans(vectors: number[][], k: number): number[] {
  const n = vectors.length;
  if (k >= n) return vectors.map((_, i) => i);
  let centers = Array.from({ length: k }, (_, i) => [...vectors[Math.floor((i * n) / k)]]);
  let assign = new Array<number>(n).fill(0);
  const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
  for (let it = 0; it < 12; it++) {
    assign = vectors.map((v) => { let best = 0; let bs = -Infinity; centers.forEach((c, j) => { const s = dot(v, c); if (s > bs) { bs = s; best = j; } }); return best; });
    centers = centers.map((c, j) => {
      const members = vectors.filter((_, i) => assign[i] === j);
      if (!members.length) return c;
      const m = new Array<number>(c.length).fill(0);
      for (const v of members) v.forEach((x, i) => { m[i] += x; });
      const norm = Math.sqrt(m.reduce((s, x) => s + x * x, 0)) || 1;
      return m.map((x) => x / norm);
    });
  }
  return assign;
}

/** 要約の施行日・廃止日：その下のノードの期間の重なり（施行日は最も遅いもの、廃止日は最も早いもの。B-033） */
function overlapOf(members: NodeRecord[]): Pick<NodeRecord, 'effectiveFrom' | 'effectiveTo'> {
  const froms = members.map((m) => m.effectiveFrom).filter((x): x is string => !!x).sort();
  const tos = members.map((m) => m.effectiveTo).filter((x): x is string => !!x).sort();
  return { effectiveFrom: froms[froms.length - 1] ?? null, effectiveTo: tos[0] ?? null };
}

async function buildRaptor(ctx: JobCtx, primary: CollectionRecord, preps: Prepared[], progress: () => void): Promise<Built> {
  const id = primary.collectionId;
  const size = primary.chunkSize ?? 200;
  const leaves: NewNode[] = preps.flatMap((p) => splitText(p.md, size, Math.round(size / 10)).map((x) => node(ctx, id, p, 'leaf', prefix(p.title, []) + x.text, { startPos: x.start, endPos: x.end, ...eff(primary, p) })));
  const all: NewNode[] = [...leaves];
  const model = modelOfCollection(primary);
  let vecs = await embed(leaves.map((n) => n.text), model, ctx.meter);
  leaves.forEach((n, i) => { n.embedding = vecs[i]; });
  // B-033：旧版と今の版を 1 つの要約に混ぜないよう、木は作る日に有効な版の葉だけから作る（旧版の葉は葉としてだけ残す）
  const day = today();
  let layer: NewNode[] = primary.hasMeta ? leaves.filter((n) => validAt(n, day)) : leaves;
  let level = 0;
  while (layer.length > 1 && level < 5) {
    level++;
    const k = Math.max(1, Math.ceil(Math.sqrt(layer.length)));
    const assign = kmeans(layer.map((n) => n.embedding as number[]), k);
    const next: NewNode[] = [];
    for (let j = 0; j < k; j++) {
      const members = layer.filter((_, i) => assign[i] === j);
      if (!members.length) continue;
      const text = await complete({
        task: 'summarize', meter: ctx.meter,
        system: 'あなたは社内の備品管理の文書を要約します。与えられた本文の共通の話題と、手続き・条件・期限・部署などの要点を、日本語の 5 文以内で要約してください。前置きは書かないでください。',
        user: `# 本文\n${members.map((m) => m.text).join('\n\n').slice(0, 12000)}`,
      });
      const s = node(ctx, id, null, 'summary', text, { level, headingPath: `要約（階層 ${level}）`, ...overlapOf(members) });
      for (const m of members) m.parentId = s.nodeId;
      next.push(s);
    }
    vecs = await embed(next.map((n) => n.text), model, ctx.meter);
    next.forEach((n, i) => { n.embedding = vecs[i]; });
    all.push(...next);
    if (next.length === layer.length) break;
    layer = next;
    progress();
  }
  return { nodes: all };
}

/** エンティティの施行日・廃止日：出てくる節の期間を合わせたもの（施行日は最も早いもの、廃止日は最も遅いもの。どれかが NULL なら NULL。B-033） */
function unionOf(spans: Pick<NodeRecord, 'effectiveFrom' | 'effectiveTo'>[]): Pick<NodeRecord, 'effectiveFrom' | 'effectiveTo'> {
  if (!spans.length) return { effectiveFrom: null, effectiveTo: null };
  const froms = spans.map((x) => x.effectiveFrom);
  const tos = spans.map((x) => x.effectiveTo);
  return {
    effectiveFrom: froms.some((x) => !x) ? null : (froms as string[]).sort()[0],
    effectiveTo: tos.some((x) => !x) ? null : (tos as string[]).sort()[tos.length - 1],
  };
}

const ENTITY_TYPES = ['文書', '手続き', '様式', '部署', '業者', '備品'];

async function buildGraph(ctx: JobCtx, primary: CollectionRecord, members: CollectionRecord[], preps: Prepared[], progress: () => void): Promise<Built> {
  const entColl = primary.collectionId;
  const comColl = members.find((m) => m.collectionId === 'graph_communities')?.collectionId ?? 'graph_communities';
  const secColl = members.find((m) => m.collectionId === 'graph_relations')?.collectionId ?? 'graph_relations';
  const nodes: NewNode[] = [];
  const entities = new Map<string, { entityId: number; name: string; type: string; description: string }>();
  const relations: D.GraphData['relations'] = [];
  const byName = new Map<string, number>();
  // エンティティが出てくる節の期間（B-033）
  const spans = new Map<number, Pick<NodeRecord, 'effectiveFrom' | 'effectiveTo'>[]>();
  for (const p of preps) {
    for (const { path, piece } of parentsOf(p)) {
      const text = prefix(p.title, path) + piece.text;
      const sec = node(ctx, secColl, p, 'section', text, { headingPath: path.join(' > '), level: 1, startPos: piece.start, endPos: piece.end, ...eff(primary, p) });
      nodes.push(sec);
      const res = parseJson<{ entities?: { name: string; type: string; description?: string }[]; relations?: { source: string; target: string; relation: string }[] }>(await complete({
        task: 'extract', meter: ctx.meter,
        system: `あなたは社内の備品管理の文書から、エンティティと関係を抜き出します。種類は ${ENTITY_TYPES.join('・')} のどれかです。JSON だけで返してください。{"entities": [{"name": "名前", "type": "種類", "description": "1 文の説明"}], "relations": [{"source": "名前", "target": "名前", "relation": "関係（例：提出先、承認者、委託先、様式）"}]}`,
        user: `# 本文\n${text.slice(0, 6000)}`,
      }), {});
      for (const e of res.entities ?? []) {
        if (!e?.name) continue;
        const type = ENTITY_TYPES.includes(e.type) ? e.type : '備品';
        const key = `${e.name}\u0000${type}`;
        if (!entities.has(key)) {
          const ent = { entityId: entities.size + 1, name: e.name, type, description: e.description ?? '' };
          entities.set(key, ent);
          if (!byName.has(e.name)) byName.set(e.name, ent.entityId);
        }
        const entityId = (entities.get(key) as { entityId: number }).entityId;
        spans.set(entityId, [...(spans.get(entityId) ?? []), { effectiveFrom: sec.effectiveFrom, effectiveTo: sec.effectiveTo }]);
      }
      for (const r of res.relations ?? []) {
        const s = byName.get(r?.source);
        const t = byName.get(r?.target);
        if (s && t && s !== t) relations.push({ relationId: relations.length + 1, sourceId: s, targetId: t, relation: r.relation || '関係', nodeId: sec.nodeId });
      }
    }
    progress();
  }
  // Louvain 法でコミュニティに分ける
  const g = new graphology.UndirectedGraph();
  for (const e of entities.values()) g.addNode(String(e.entityId));
  for (const r of relations) if (!g.hasEdge(String(r.sourceId), String(r.targetId))) g.addEdge(String(r.sourceId), String(r.targetId));
  const comm = g.order ? louvain(g) : {};
  const groups = new Map<number, number[]>();
  for (const [eid, c] of Object.entries(comm)) groups.set(c, [...(groups.get(c) ?? []), Number(eid)]);
  const entList = [...entities.values()];
  const communities: D.GraphData['communities'] = [];
  for (const [c, ids] of groups) {
    const ents = entList.filter((e) => ids.includes(e.entityId));
    const rels = relations.filter((r) => ids.includes(r.sourceId) && ids.includes(r.targetId));
    const label = (x: number) => entList.find((e) => e.entityId === x)?.name ?? '';
    const facts = [...ents.map((e) => `${e.name}（${e.type}）：${e.description}`), ...rels.map((r) => `${label(r.sourceId)} —${r.relation}→ ${label(r.targetId)}`)].join('\n');
    // 3 つ未満の小さなまとまりは LLM を呼ばずに説明をつなぐ
    const summary = ents.length >= 3 ? await complete({
      task: 'summarize', meter: ctx.meter,
      system: 'あなたは社内の備品管理の文書のつながりを要約します。与えられたエンティティと関係のまとまりが何についてのものかを、日本語の 4 文以内で要約してください。前置きは書かないでください。',
      user: `# 本文\n${facts.slice(0, 12000)}`,
    }) : facts;
    communities.push({ communityId: c + 1, level: 0, summary });
  }
  const g2: D.GraphData = {
    communities,
    entities: entList.map((e) => ({ ...e, communityId: comm[String(e.entityId)] !== undefined ? comm[String(e.entityId)] + 1 : null })),
    relations,
  };
  // 検索用のベクトル：エンティティ（graph_entities）とコミュニティの要約（graph_communities）。startPos に番号を持たせて引く
  for (const e of g2.entities) nodes.push(node(ctx, entColl, null, 'representation', `${e.name}（${e.type}）：${e.description}`, { startPos: e.entityId, endPos: e.entityId, headingPath: e.name, ...unionOf(spans.get(e.entityId) ?? []) }));
  for (const c of g2.communities) nodes.push(node(ctx, comColl, null, 'community', c.summary, { startPos: c.communityId, endPos: c.communityId, headingPath: `コミュニティ ${c.communityId}` }));
  return { nodes, graph: g2 };
}

// ===== 処理の本体 =====
async function prepare(doc: DocumentRecord): Promise<Prepared> {
  const fileName = fileNameOf(doc.docId);
  let md: string | null = null;
  if (doc.docType !== 'txt' && doc.convertedPath) md = await readConverted(doc.convertedPath);
  if (md === null) {
    try {
      md = await readAsMarkdown(docPath(doc.docId), doc.docType as DocType);
    } catch (e) {
      throw new JobError(`文書の読み込みに失敗しました（${fileName}：${(e as Error).message}）。`);
    }
  }
  return { doc, title: titleOf(fileName), md };
}

const madePrimaries = () => D.listCollections().filter((c) => !c.baseCollectionId && c.builtAt);

/** 投入の処理（FR-02・FR-03）：未登録・利用中（要再登録）の文書を、作成済みのすべてのコレクションに入れる */
export async function runIngest(ctx: JobCtx, onProgress: (done: number, total: number) => void, sourceId: number | null = null): Promise<number> {
  // 読み込み元の［登録］は、その読み込み元の下の文書だけを入れる（B-056）
  const targets = scanDocuments().filter((s) => s.status !== '利用中' && (sourceId === null || s.sourceId === sourceId));
  if (!targets.length) return 0;
  const primaries = madePrimaries();
  const perDoc = primaries.filter((c) => !isCrossDoc(c));
  const cross = primaries.filter(isCrossDoc);
  const units = targets.reduce((n, t) => n + 1 + perDoc.filter((c) => docsFor(c, [t.record]).length).length, 0) + cross.length;
  let done = 0;
  const step = () => onProgress(++done, Math.max(units, 1));
  onProgress(0, Math.max(units, 1));
  ctx.log(`未登録・利用中（要再登録）の文書 ${targets.length} 件 → 作成済みのコレクション ${primaries.length} 組（${primaries.map((c) => c.collectionId).join('・') || 'なし'}）`);
  if (!primaries.length) ctx.log('作成済みのコレクションがないので、利用状態だけを「利用中」にします（コレクションのタブで作成すると、そのとき入ります）', 'WARN');

  // ① 読み込みと Markdown 変換、施行日
  const prepared: Prepared[] = [];
  for (const t of targets) {
    ctx.docSnapshots.set(t.record.docId, { ...t.record });
    let md: string;
    try {
      md = await readAsMarkdown(docPath(t.record.docId), t.record.docType);
    } catch (e) {
      throw new JobError(`文書の読み込みに失敗しました（${t.record.docId}：${(e as Error).message}）。`);
    }
    const convertedPath = t.record.docType === 'txt' ? null : await writeConverted(t.record.docId, md);
    ctx.log(`[${prepared.length + 1}/${targets.length}] ${t.record.docId}：${convertedPath ? `Markdown に変換（${md.length} 字）` : `読み込み（${md.length} 字。変換は不要）`}`);
    prepared.push({ doc: { ...t.record, sha256: t.currentSha, ingestedAt: now(), convertedPath, effectiveFrom: effectiveFromOf(md) }, title: t.record.title, md });
    step();
  }
  // ② 廃止日（同じ名前の規程の次の版の施行日の前日）
  const targetIds = new Set(prepared.map((p) => p.doc.docId));
  const others = ingestedDocs().filter((d) => !targetIds.has(d.docId));
  const tos = effectiveTos([...others, ...prepared.map((p) => p.doc)]);
  for (const p of prepared) p.doc.effectiveTo = tos.get(p.doc.docId) ?? null;

  // ③ 文書ごとのコレクション
  for (const p of prepared) {
    for (const c of perDoc) {
      if (!docsFor(c, [p.doc]).length) continue;
      const members = membersOf(c);
      await applyUnit(ctx, members, p.doc.docId, await buildDoc(ctx, c, members, p));
      step();
    }
  }
  // ④ 文書をまたぐコレクションは、すべての登録した文書から作り直す
  if (cross.length) {
    // 前からある文書の廃止日は⑤で保存するが、文書をまたぐもの（raptor の木・graph の期間）はここで新しい廃止日を使う（B-033）
    const preps = [...await Promise.all(others.map((d) => prepare({ ...d, effectiveTo: tos.get(d.docId) ?? null }))), ...prepared];
    for (const c of cross) {
      const members = membersOf(c);
      const built = c.splitMode === 'raptor' ? await buildRaptor(ctx, c, preps, () => undefined) : await buildGraph(ctx, c, members, preps, () => undefined);
      await applyUnit(ctx, members, undefined, built);
      step();
    }
  }
  // ⑤ 前からある文書の廃止日が変わったら、チャンクとベクトルのメタデータも直す
  for (const d of others) {
    const to = tos.get(d.docId) ?? null;
    if (to === d.effectiveTo) continue;
    ctx.docSnapshots.set(d.docId, { ...d });
    D.saveDocument({ ...d, effectiveTo: to });
    const ids = D.updateNodeDates(d.docId, d.effectiveFrom, to);
    const nodes = D.nodesByIds(ids).filter((n) => isVectorColl(n.collectionId));
    for (const [c, list] of groupIds(nodes)) {
      await V.updateVectorMeta(c, D.nodesByIds(list).map((n) => ({ id: n.nodeId, metadata: vectorMeta(n, d.docType) })));
    }
  }
  // ⑥ 利用状態を「利用中」に
  D.tx(() => { for (const p of prepared) D.saveDocument(p.doc); });
  return prepared.length;
}

/** 作成・再計算の処理（FR-62・FR-63）：組をすべての登録した文書から作り直す */
export async function runRebuild(ctx: JobCtx, collectionId: string, onProgress: (done: number, total: number) => void): Promise<void> {
  const target = D.getCollection(collectionId);
  if (!target) throw new JobError('対象のデータが見つかりません。画面を再読み込みしてください。');
  // キーワード検索用（FTS5）だけを作る：相手のコレクションが作成済みなら、今ある本文から作り、API を呼ばない（B-032）
  const owner = target.kind === 'fts5' ? ownerOfFts(target.collectionId) : undefined;
  if (owner?.builtAt) {
    onProgress(0, 1);
    const rows = D.nodesOf(owner.collectionId).map((n) => ({ nodeId: n.nodeId, text: n.text }));
    ctx.log(`キーワード検索用の表を、${owner.collectionId} の今ある本文 ${rows.length} 件から作ります（埋め込み・LLM は呼びません）`);
    D.tx(() => {
      D.ftsClear(target.collectionId);
      D.ftsInsert(target.collectionId, rows);
      D.markBuilt(target.collectionId, null, null, null, now());
    });
    onProgress(1, 1);
    return;
  }
  // 作成・再計算は名前で決まるモデルで作る。記録が違う（B-063 より前に設定を切り替えて作った）ものは、モデルの違うベクトルを混ぜないよう先に消す（BR-02）
  for (const m of membersOf(primaryOf(target))) {
    if (hasVectors(m) && m.embeddingModel && m.embeddingModel !== modelOfName(m.collectionId)) {
      await V.dropCollection(m.collectionId);
      D.setCollectionModel(m.collectionId, modelOfName(m.collectionId), dimsOf(modelOfName(m.collectionId)));
    }
  }
  const primary = primaryOf(D.getCollection(target.collectionId) ?? target);
  const members = membersOf(primary);
  const docs = docsFor(primary, ingestedDocs());
  ctx.log(`登録した文書 ${docs.length} 件から ${members.map((m) => m.collectionId).join('・')} を作り直します`);
  if (!docs.length) ctx.log('登録した文書がありません（データのタブの［文書の登録］で文書を入れると、作成済みのコレクションに入ります）', 'WARN');
  const preps: Prepared[] = [];
  let done = 0;
  const total = Math.max(1, docs.length * 2);
  onProgress(0, total);
  for (const d of docs) { preps.push(await prepare(d)); onProgress(++done, total); }
  let built: Built;
  if (primary.splitMode === 'raptor') built = await buildRaptor(ctx, primary, preps, () => undefined);
  else if (primary.splitMode === 'graph') built = await buildGraph(ctx, primary, members, preps, () => onProgress(Math.min(total - 1, ++done), total));
  else {
    built = { nodes: [], xl: primary.splitMode === 'table' ? { catalog: [], created: [] } : undefined };
    for (const [i, p] of preps.entries()) {
      const b = await buildDoc(ctx, primary, members, p);
      ctx.log(`[${i + 1}/${preps.length}] ${p.doc.docId}：分割 ${b.nodes.length} 件${b.xl?.catalog.length ? `・表 ${b.xl.catalog.length} 個` : ''}`);
      built.nodes.push(...b.nodes);
      if (b.xl && built.xl) { built.xl.catalog.push(...b.xl.catalog); built.xl.created.push(...b.xl.created); }
      onProgress(Math.min(total - 1, ++done), total);
    }
  }
  await applyUnit(ctx, members, undefined, built);
  const at = now();
  D.tx(() => {
    for (const m of members) {
      if (hasVectors(m)) D.markBuilt(m.collectionId, CONFIG.embeddingProvider, modelOfName(m.collectionId), dimsOf(modelOfName(m.collectionId)), at);
      else D.markBuilt(m.collectionId, null, null, null, at);
    }
  });
  onProgress(total, total);
}

/** 文書の削除（FR-04）：その文書のチャンクを、すべてのコレクションから消す。ファイルは消さない */
export async function deleteDocument(doc: DocumentRecord): Promise<void> {
  const colls = D.listCollections();
  const nodes = colls.flatMap((c) => D.nodesOf(c.collectionId, doc.docId));
  const xl = D.xlCatalogOf(doc.docId);
  D.tx(() => {
    for (const [f, rows] of ftsRows(nodes)) D.ftsDelete(f, rows.map((r) => r.nodeId));
    D.deleteNodes(nodes.map((n) => n.nodeId));
    D.replaceXlCatalog(doc.docId, []);
    D.saveDocument({ ...doc, sha256: null, ingestedAt: null });
  });
  for (const t of xl) D.dropTable(t.tableName);
  for (const [c, ids] of groupIds(nodes.filter((n) => isVectorColl(n.collectionId)))) await V.deleteVectors(c, ids).catch(() => undefined);
}

/** 起動のときに、実行中だった処理の写しから、消したノードを戻す（足したノードは残る） */
export function recoverInterrupted(jobId: number): void {
  const old = D.backupOf(jobId);
  D.tx(() => {
    D.restoreNodes(old);
    for (const [f, rows] of ftsRows(old)) D.ftsInsert(f, rows);
  });
  D.clearBackup(jobId);
}

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  CollectionRecord, CustomPipelineRecord, DocumentRecord, EvalResultRecord, EvalRunRecord, JobLogLevel, JobLogRecord, JobRecord, JobStatus, NodeRecord,
  QuestionRecord, QuestionSetRecord, SourceRecord, SourceKind, XlTableRecord,
} from '../../shared/types.js';
import { CONFIG } from './config.js';
import { now } from './dates.js';

// SQL とトランザクションはこのファイルに集める。値は必ずプレースホルダで渡す。
fs.mkdirSync(path.dirname(CONFIG.dbPath), { recursive: true });
export const db = new Database(CONFIG.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  source_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('folder','file')),
  name TEXT NOT NULL,
  folder TEXT NOT NULL CHECK (folder <> '' AND instr(folder, '/') = 0),
  path TEXT NOT NULL UNIQUE,
  added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  doc_id TEXT PRIMARY KEY,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('txt','docx','xlsx','pptx','pdf')),
  title TEXT NOT NULL,
  sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
  ingested_at TEXT,
  converted_path TEXT,
  effective_from TEXT,
  effective_to TEXT,
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_from <= effective_to),
  CHECK ((sha256 IS NULL) = (ingested_at IS NULL))
);
CREATE TABLE IF NOT EXISTS collections (
  collection_id TEXT PRIMARY KEY CHECK (collection_id GLOB '[a-z]*' AND collection_id NOT GLOB '*[^a-z0-9_]*'),
  kind TEXT NOT NULL CHECK (kind IN ('chroma','fts5','docstore','chroma_docstore','sqlite_tables','chroma_sqlite')),
  load_mode TEXT NOT NULL CHECK (load_mode IN ('txt','converted')),
  split_mode TEXT NOT NULL CHECK (split_mode IN ('para','heading','pc','tree','raptor','graph','table','none')),
  chunk_size INTEGER CHECK (chunk_size IS NULL OR chunk_size IN (200,500,1000,1500)),
  has_meta INTEGER NOT NULL DEFAULT 0 CHECK (has_meta IN (0,1)),
  fts_collection_id TEXT REFERENCES collections(collection_id),
  base_collection_id TEXT REFERENCES collections(collection_id),
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0,1)),
  embedding_provider TEXT,
  embedding_model TEXT,
  dimensions INTEGER CHECK (dimensions IS NULL OR dimensions >= 1),
  built_at TEXT,
  created_at TEXT NOT NULL,
  CHECK (has_meta = 0 OR split_mode IN ('heading','pc','tree','none','raptor','graph')),
  CHECK (split_mode <> 'heading' OR load_mode = 'converted')
);
CREATE TABLE IF NOT EXISTS nodes (
  node_id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(collection_id),
  doc_id TEXT REFERENCES documents(doc_id),
  kind TEXT NOT NULL CHECK (kind IN ('chunk','parent','leaf','section','chapter','summary','representation','community')),
  text TEXT NOT NULL,
  start_pos INTEGER CHECK (start_pos IS NULL OR start_pos >= 0),
  end_pos INTEGER CHECK (end_pos IS NULL OR end_pos >= start_pos),
  heading_path TEXT NOT NULL DEFAULT '',
  parent_id TEXT REFERENCES nodes(node_id) ON DELETE SET NULL,
  level INTEGER NOT NULL DEFAULT 0 CHECK (level >= 0),
  effective_from TEXT,
  effective_to TEXT,
  rep_kind TEXT CHECK (rep_kind IS NULL OR rep_kind IN ('summary','question','table'))
);
CREATE INDEX IF NOT EXISTS nodes_by_collection_doc ON nodes(collection_id, doc_id);
CREATE INDEX IF NOT EXISTS nodes_by_parent ON nodes(parent_id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY CHECK (key IN ('active_pipeline','llm_model')),
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS custom_pipelines (
  pipeline_id TEXT PRIMARY KEY CHECK (pipeline_id GLOB 'custom_[0-9][0-9]*'),
  name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  base_id TEXT NOT NULL,
  collection_id TEXT NOT NULL REFERENCES collections(collection_id),
  filter TEXT NOT NULL CHECK (filter IN ('none','date')),
  retrieve TEXT NOT NULL CHECK (retrieve IN ('vec','hybrid')),
  rerank INTEGER NOT NULL CHECK (rerank IN (0,1)),
  context TEXT NOT NULL CHECK (context IN ('chunk','parent')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  job_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('投入','作成','再計算','評価','質問の作成')),
  target TEXT NOT NULL,
  pipeline_id TEXT,
  collection_id TEXT REFERENCES collections(collection_id),
  source_id INTEGER,
  question_set_id INTEGER,
  question_params_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('待ち','実行中','完了','失敗')),
  done INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
  total INTEGER NOT NULL CHECK (total >= 1),
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  CHECK (done <= total),
  CHECK (started_at IS NULL OR created_at <= started_at),
  CHECK (finished_at IS NULL OR (started_at IS NOT NULL AND started_at <= finished_at))
);
CREATE TABLE IF NOT EXISTS job_logs (
  job_id INTEGER NOT NULL REFERENCES jobs(job_id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  at TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('INFO','WARN','ERROR','STACK')),
  text TEXT NOT NULL,
  PRIMARY KEY (job_id, seq)
);
CREATE TABLE IF NOT EXISTS nodes_backup (
  job_id INTEGER NOT NULL REFERENCES jobs(job_id),
  node_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  doc_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  start_pos INTEGER,
  end_pos INTEGER,
  heading_path TEXT NOT NULL,
  parent_id TEXT,
  level INTEGER NOT NULL,
  effective_from TEXT,
  effective_to TEXT,
  rep_kind TEXT,
  PRIMARY KEY (job_id, node_id)
);
CREATE TABLE IF NOT EXISTS question_sets (
  question_set_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (name <> ''),
  version INTEGER NOT NULL CHECK (version >= 1),
  origin TEXT NOT NULL CHECK (origin IN ('csv','llm')),
  status TEXT NOT NULL CHECK (status IN ('下書き','確定')),
  source TEXT NOT NULL,
  docs_json TEXT NOT NULL DEFAULT '[]',
  auto_docs INTEGER NOT NULL DEFAULT 0 CHECK (auto_docs IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (name, version)
);
CREATE TABLE IF NOT EXISTS questions (
  question_set_id INTEGER NOT NULL REFERENCES question_sets(question_set_id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  question_id TEXT NOT NULL CHECK (question_id <> ''),
  category TEXT NOT NULL,
  is_basic INTEGER NOT NULL CHECK (is_basic IN (0,1)),
  question TEXT NOT NULL,
  points_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  k_check_json TEXT,
  PRIMARY KEY (question_set_id, question_id)
);
CREATE TABLE IF NOT EXISTS eval_runs (
  run_id INTEGER PRIMARY KEY,
  pipeline_id TEXT NOT NULL,
  collection_id TEXT REFERENCES collections(collection_id),
  job_id INTEGER NOT NULL UNIQUE REFERENCES jobs(job_id),
  status TEXT NOT NULL CHECK (status IN ('実行中','完了','失敗')),
  corpus_digest TEXT NOT NULL,
  llm_model TEXT NOT NULL,
  embedding_model TEXT,
  question_set_id INTEGER REFERENCES question_sets(question_set_id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  accuracy REAL CHECK (accuracy IS NULL OR accuracy BETWEEN 0 AND 100),
  basic_accuracy REAL CHECK (basic_accuracy IS NULL OR basic_accuracy BETWEEN 0 AND 100),
  recall REAL CHECK (recall IS NULL OR recall BETWEEN 0 AND 100),
  mrr REAL CHECK (mrr IS NULL OR mrr BETWEEN 0 AND 1),
  faithfulness REAL CHECK (faithfulness IS NULL OR faithfulness BETWEEN 0 AND 1),
  avg_latency_sec REAL CHECK (avg_latency_sec IS NULL OR avg_latency_sec >= 0),
  avg_llm_calls REAL CHECK (avg_llm_calls IS NULL OR avg_llm_calls >= 0),
  avg_tokens REAL CHECK (avg_tokens IS NULL OR avg_tokens >= 0),
  CHECK (finished_at IS NULL OR started_at <= finished_at)
);
CREATE TABLE IF NOT EXISTS eval_results (
  run_id INTEGER NOT NULL REFERENCES eval_runs(run_id),
  question_id TEXT NOT NULL,
  category TEXT NOT NULL,
  is_basic INTEGER NOT NULL CHECK (is_basic IN (0,1)),
  correct INTEGER NOT NULL CHECK (correct IN (0,1)),
  reason TEXT NOT NULL,
  recall REAL CHECK (recall IS NULL OR recall BETWEEN 0 AND 1),
  reciprocal_rank REAL CHECK (reciprocal_rank IS NULL OR reciprocal_rank BETWEEN 0 AND 1),
  faithfulness REAL NOT NULL CHECK (faithfulness BETWEEN 0 AND 1),
  latency_sec REAL NOT NULL CHECK (latency_sec >= 0),
  llm_calls INTEGER NOT NULL CHECK (llm_calls >= 0),
  tokens INTEGER NOT NULL CHECK (tokens >= 0),
  answer TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  PRIMARY KEY (run_id, question_id)
);
CREATE TABLE IF NOT EXISTS xl_tables (
  table_name TEXT PRIMARY KEY CHECK (table_name GLOB 'xl_[0-9]*'),
  doc_id TEXT NOT NULL REFERENCES documents(doc_id),
  sheet_name TEXT NOT NULL,
  columns_json TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count >= 0),
  UNIQUE (doc_id, sheet_name)
);
CREATE TABLE IF NOT EXISTS graph_communities (
  community_id INTEGER PRIMARY KEY,
  level INTEGER NOT NULL CHECK (level >= 0),
  summary TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS graph_entities (
  entity_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('文書','手続き','様式','部署','業者','備品')),
  description TEXT NOT NULL,
  community_id INTEGER REFERENCES graph_communities(community_id),
  UNIQUE (name, type)
);
CREATE TABLE IF NOT EXISTS graph_relations (
  relation_id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES graph_entities(entity_id),
  target_id INTEGER NOT NULL REFERENCES graph_entities(entity_id),
  relation TEXT NOT NULL,
  node_id TEXT REFERENCES nodes(node_id) ON DELETE SET NULL
);
`;
// 読み込み元の表を初めて作るとき（新しいデータベースか、B-056 より前のもの）だけ、既定の読み込み元を入れる（FR-09）
export const sourcesTableIsNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sources'").get();
// 評価セットの表を初めて作るときだけ、既定の評価セット（corpus_golden_set）を取り込む（FR-37）
export const questionSetsTableIsNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'question_sets'").get();
/** SCHEMA の定義で表を作り直し、共通の列を写す（CHECK を変えるため。記録は残す） */
function rebuildTable(name: string): void {
  const def = SCHEMA.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([\\s\\S]*?\\n\\);`));
  if (!def) throw new Error(`${name} の定義が見つかりません`);
  const oldCols = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name);
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(def[0].replace(`CREATE TABLE IF NOT EXISTS ${name}`, `CREATE TABLE ${name}_new`));
    const newCols = (db.prepare(`PRAGMA table_info(${name}_new)`).all() as { name: string }[]).map((c) => c.name);
    const cols = oldCols.filter((c) => newCols.includes(c)).join(', ');
    db.exec(`INSERT INTO ${name}_new (${cols}) SELECT ${cols} FROM ${name}`);
    db.exec(`DROP TABLE ${name}`);
    db.exec(`ALTER TABLE ${name}_new RENAME TO ${name}`);
  })();
  db.pragma('foreign_keys = ON');
}
db.exec(SCHEMA);
// B-056 より前のデータベースの jobs に、読み込み元の列を足す
if (!(db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).some((c) => c.name === 'source_id')) db.exec('ALTER TABLE jobs ADD COLUMN source_id INTEGER');
// B-057 より前の jobs は、種類に「質問の作成」がなく、評価セットの列もない
if (!(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get() as { sql: string }).sql.includes('質問の作成')) rebuildTable('jobs');
// router（改善 12）は自分のコレクションを持たないので、eval_runs.collection_id を NULL にできる形に移す（記録は残す）
if ((db.prepare('PRAGMA table_info(eval_runs)').all() as { name: string; notnull: number }[]).find((c) => c.name === 'collection_id')?.notnull === 1) rebuildTable('eval_runs');
// B-057 より前の eval_runs に、評価セットの列を足す
if (!(db.prepare('PRAGMA table_info(eval_runs)').all() as { name: string }[]).some((c) => c.name === 'question_set_id')) {
  db.exec('ALTER TABLE eval_runs ADD COLUMN question_set_id INTEGER REFERENCES question_sets(question_set_id)');
}
// B-063 より前の eval_runs に、埋め込みのモデルの列を足す（前の実行は NULL のまま）
if (!(db.prepare('PRAGMA table_info(eval_runs)').all() as { name: string }[]).some((c) => c.name === 'embedding_model')) db.exec('ALTER TABLE eval_runs ADD COLUMN embedding_model TEXT');
// B-033 より前の collections は、施行日のメタデータを heading・pc にしか付けられない
const collectionsSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'collections'").get() as { sql: string }).sql;
if (!collectionsSql.includes("'tree','none','raptor','graph')),")) rebuildTable('collections');

// ===== 既定のコレクション（画面イメージのスクリプトの COLLS と docs/design-data-model.md） =====
type CollSeed = Omit<CollectionRecord, 'embeddingProvider' | 'embeddingModel' | 'dimensions' | 'builtAt' | 'createdAt' | 'isBuiltin'>;
const seed = (collectionId: string, kind: CollectionRecord['kind'], loadMode: CollectionRecord['loadMode'], splitMode: CollectionRecord['splitMode'],
  chunkSize: CollectionRecord['chunkSize'], hasMeta = false, ftsCollectionId: string | null = null, baseCollectionId: string | null = null): CollSeed =>
  ({ collectionId, kind, loadMode, splitMode, chunkSize, hasMeta, ftsCollectionId, baseCollectionId });

export const BUILTIN_COLLECTIONS: CollSeed[] = [
  seed('flat_200', 'chroma', 'txt', 'para', 200),
  seed('flat_500', 'chroma', 'txt', 'para', 500),
  seed('flat_1500', 'chroma', 'txt', 'para', 1500),
  seed('files_500', 'chroma', 'converted', 'para', 500),
  seed('md_500', 'chroma', 'converted', 'heading', 500, true, 'md_500_fts'),
  seed('md_500_fts', 'fts5', 'converted', 'heading', 500, false, null, 'md_500'),
  seed('pc_child', 'chroma', 'converted', 'pc', 200, true, 'pc_child_fts'),
  seed('pc_parent', 'docstore', 'converted', 'pc', 1500, false, null, 'pc_child'),
  seed('pc_child_fts', 'fts5', 'converted', 'pc', 200, false, null, 'pc_child'),
  seed('am_leaf', 'chroma_docstore', 'converted', 'tree', 200, true, 'am_leaf_fts'),
  seed('am_leaf_fts', 'fts5', 'converted', 'tree', 200, false, null, 'am_leaf'),
  seed('am_nodes', 'docstore', 'converted', 'tree', null, false, null, 'am_leaf'),
  seed('mr_reps', 'chroma', 'converted', 'none', null, true),
  seed('mr_parent', 'docstore', 'converted', 'none', 1500, false, 'mr_parent_fts', 'mr_reps'),
  seed('mr_parent_fts', 'fts5', 'converted', 'none', 1500, false, null, 'mr_reps'),
  seed('xl_tables', 'sqlite_tables', 'converted', 'table', null),
  seed('raptor_nodes', 'chroma', 'converted', 'raptor', 200, true, 'raptor_nodes_fts'),
  seed('raptor_nodes_fts', 'fts5', 'converted', 'raptor', 200, false, null, 'raptor_nodes'),
  seed('graph_entities', 'chroma_sqlite', 'converted', 'graph', null, true),
  seed('graph_communities', 'chroma', 'converted', 'graph', null, false, null, 'graph_entities'),
  seed('graph_relations', 'sqlite_tables', 'converted', 'graph', null, false, null, 'graph_entities'),
];

const insertCollStmt = db.prepare(`INSERT OR IGNORE INTO collections
  (collection_id, kind, load_mode, split_mode, chunk_size, has_meta, fts_collection_id, base_collection_id, is_builtin, created_at)
  VALUES (@collectionId, @kind, @loadMode, @splitMode, @chunkSize, @hasMeta, @ftsCollectionId, @baseCollectionId, @isBuiltin, @createdAt)`);

export function insertCollection(c: CollSeed, isBuiltin: boolean): void {
  insertCollStmt.run({ ...c, hasMeta: c.hasMeta ? 1 : 0, isBuiltin: isBuiltin ? 1 : 0, createdAt: now() });
}

db.transaction(() => {
  // FTS の相手を先に入れると外部キーで落ちるので、相手のない順に入れる
  const order = [...BUILTIN_COLLECTIONS].sort((a, b) => Number(!!(a.ftsCollectionId || a.baseCollectionId)) - Number(!!(b.ftsCollectionId || b.baseCollectionId)));
  db.pragma('defer_foreign_keys = ON');
  for (const c of order) insertCollection(c, true);
  // 既存のデータベースにも、後から足したキーワード検索用（B-032）の相手を書き足す
  const setFts = db.prepare('UPDATE collections SET fts_collection_id = ? WHERE collection_id = ? AND fts_collection_id IS NULL');
  for (const c of BUILTIN_COLLECTIONS) if (c.ftsCollectionId) setFts.run(c.ftsCollectionId, c.collectionId);
  // B-033 で施行日のメタデータを付けた既定の行（作成済みのものは、作り直すまで施行日・廃止日を持たない）
  const setMeta = db.prepare('UPDATE collections SET has_meta = 1 WHERE collection_id = ? AND is_builtin = 1 AND has_meta = 0');
  for (const c of BUILTIN_COLLECTIONS) if (c.hasMeta) setMeta.run(c.collectionId);
})();

// ===== 行の変換 =====
type Row = Record<string, unknown>;
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
function toCamel<T>(row: Row | undefined): T | undefined {
  if (!row) return undefined;
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[camel(k)] = v;
  return out as T;
}
const all = <T>(rows: unknown[]): T[] => rows.map((r) => toCamel<T>(r as Row) as T);

function toCollection(r: Row | undefined): CollectionRecord | undefined {
  const c = toCamel<Omit<CollectionRecord, 'hasMeta' | 'isBuiltin'> & { hasMeta: number; isBuiltin: number }>(r);
  if (!c) return undefined;
  return { ...c, hasMeta: !!c.hasMeta, isBuiltin: !!c.isBuiltin };
}

export const tx = <T>(fn: () => T): T => db.transaction(fn)();

// ===== 設定 =====
export function getSetting(key: 'llm_model'): string | undefined {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value;
}
export function setSetting(key: 'llm_model', value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

// ===== 独自のパイプライン（B-041。定義は保存した後に変えない：BR-27） =====
const toCustom = (r: Row | undefined): CustomPipelineRecord | undefined => {
  const c = toCamel<Omit<CustomPipelineRecord, 'rerank'> & { rerank: number }>(r);
  return c ? { ...c, rerank: !!c.rerank } : undefined;
};
export function listCustomPipelines(): CustomPipelineRecord[] {
  return (db.prepare('SELECT * FROM custom_pipelines ORDER BY created_at, pipeline_id').all() as Row[]).map((r) => toCustom(r) as CustomPipelineRecord);
}
export function getCustomPipeline(pipelineId: string): CustomPipelineRecord | undefined {
  return toCustom(db.prepare('SELECT * FROM custom_pipelines WHERE pipeline_id = ?').get(pipelineId) as Row | undefined);
}
/** ID は custom_ ＋ 2 桁の連番（既存の最大値 + 1。BR-21） */
export function insertCustomPipeline(c: Omit<CustomPipelineRecord, 'pipelineId' | 'createdAt'>): CustomPipelineRecord {
  return tx(() => {
    const max = (db.prepare("SELECT MAX(CAST(substr(pipeline_id, 8) AS INTEGER)) AS m FROM custom_pipelines").get() as { m: number | null }).m ?? 0;
    const pipelineId = `custom_${String(max + 1).padStart(2, '0')}`;
    db.prepare(`INSERT INTO custom_pipelines (pipeline_id, name, base_id, collection_id, filter, retrieve, rerank, context, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pipelineId, c.name, c.baseId, c.collectionId, c.filter, c.retrieve, c.rerank ? 1 : 0, c.context, now());
    return getCustomPipeline(pipelineId) as CustomPipelineRecord;
  });
}
export function deleteCustomPipeline(pipelineId: string): void {
  db.prepare('DELETE FROM custom_pipelines WHERE pipeline_id = ?').run(pipelineId);
}

// ===== 読み込み元（B-056） =====
export function listSources(): SourceRecord[] {
  return all<SourceRecord>(db.prepare('SELECT * FROM sources ORDER BY path').all());
}
export function getSource(sourceId: number): SourceRecord | undefined {
  return toCamel<SourceRecord>(db.prepare('SELECT * FROM sources WHERE source_id = ?').get(sourceId) as Row | undefined);
}
/** ID は既存の最大値 + 1（BR-21 と同じ決め方） */
export function insertSource(s: { kind: SourceKind; name: string; folder: string; path: string }): SourceRecord {
  return tx(() => {
    const id = ((db.prepare('SELECT MAX(source_id) AS m FROM sources').get() as { m: number | null }).m ?? 0) + 1;
    db.prepare('INSERT INTO sources (source_id, kind, name, folder, path, added_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, s.kind, s.name, s.folder, s.path, now());
    return getSource(id) as SourceRecord;
  });
}
/** 読み込み元と、その下の文書の行を消す（チャンクは先に ingest.ts の deleteDocument で消しておく） */
export function deleteSourceRows(sourceId: number, docIds: string[]): void {
  tx(() => {
    const del = db.prepare('DELETE FROM documents WHERE doc_id = ?');
    for (const d of docIds) del.run(d);
    db.prepare('DELETE FROM sources WHERE source_id = ?').run(sourceId);
  });
}

// ===== 文書 =====
export function listDocuments(): DocumentRecord[] {
  return all<DocumentRecord>(db.prepare('SELECT * FROM documents ORDER BY doc_id').all());
}
export function getDocument(docId: string): DocumentRecord | undefined {
  return toCamel<DocumentRecord>(db.prepare('SELECT * FROM documents WHERE doc_id = ?').get(docId) as Row | undefined);
}
export function ensureDocument(docId: string, docType: string, title: string): void {
  db.prepare('INSERT OR IGNORE INTO documents (doc_id, doc_type, title) VALUES (?, ?, ?)').run(docId, docType, title);
}
export function saveDocument(d: DocumentRecord): void {
  db.prepare(`UPDATE documents SET sha256 = @sha256, ingested_at = @ingestedAt, converted_path = @convertedPath,
    effective_from = @effectiveFrom, effective_to = @effectiveTo WHERE doc_id = @docId`).run(d);
}
export function deleteDocumentRow(docId: string): void {
  db.prepare('DELETE FROM documents WHERE doc_id = ?').run(docId);
}

// ===== コレクション =====
export function listCollections(): CollectionRecord[] {
  return (db.prepare('SELECT * FROM collections ORDER BY rowid').all() as Row[]).map((r) => toCollection(r) as CollectionRecord);
}
export function getCollection(id: string): CollectionRecord | undefined {
  return toCollection(db.prepare('SELECT * FROM collections WHERE collection_id = ?').get(id) as Row | undefined);
}
export function markBuilt(id: string, provider: string | null, model: string | null, dims: number | null, at: string | null): void {
  db.prepare('UPDATE collections SET embedding_provider = ?, embedding_model = ?, dimensions = ?, built_at = ? WHERE collection_id = ?')
    .run(provider, model, dims, at, id);
}
export function setCollectionModel(id: string, model: string, dims: number): void {
  db.prepare('UPDATE collections SET embedding_model = ?, dimensions = ? WHERE collection_id = ?').run(model, dims, id);
}

// ===== 文書ストア（nodes） =====
const NODE_COLS = 'node_id, collection_id, doc_id, kind, text, start_pos, end_pos, heading_path, parent_id, level, effective_from, effective_to, rep_kind';
const insertNodeStmt = db.prepare(`INSERT INTO nodes (${NODE_COLS}) VALUES
  (@nodeId, @collectionId, @docId, @kind, @text, @startPos, @endPos, @headingPath, @parentId, @level, @effectiveFrom, @effectiveTo, @repKind)`);

export function insertNodes(nodes: NodeRecord[]): void {
  // 親を先に入れる（parent_id の外部キー）
  const sorted = [...nodes].sort((a, b) => b.level - a.level || Number(!!a.parentId) - Number(!!b.parentId));
  for (const n of sorted) insertNodeStmt.run(n);
}
export function maxNodeSeq(collectionId: string): number {
  const rows = db.prepare('SELECT node_id FROM nodes WHERE collection_id = ? UNION SELECT node_id FROM nodes_backup WHERE collection_id = ?')
    .all(collectionId, collectionId) as { node_id: string }[];
  let max = 0;
  for (const r of rows) {
    const n = Number(r.node_id.slice(r.node_id.lastIndexOf('-') + 1));
    if (n > max) max = n;
  }
  return max;
}
export function nodesByIds(ids: string[]): NodeRecord[] {
  if (!ids.length) return [];
  const out: NodeRecord[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    out.push(...all<NodeRecord>(db.prepare(`SELECT * FROM nodes WHERE node_id IN (${part.map(() => '?').join(',')})`).all(...part)));
  }
  return out;
}
export function nodesOf(collectionId: string, docId?: string | null): NodeRecord[] {
  if (docId === undefined) return all<NodeRecord>(db.prepare('SELECT * FROM nodes WHERE collection_id = ? ORDER BY rowid').all(collectionId));
  return all<NodeRecord>(db.prepare('SELECT * FROM nodes WHERE collection_id = ? AND doc_id IS ? ORDER BY rowid').all(collectionId, docId));
}
export function nodesByParent(parentIds: string[]): NodeRecord[] {
  if (!parentIds.length) return [];
  return all<NodeRecord>(db.prepare(`SELECT * FROM nodes WHERE parent_id IN (${parentIds.map(() => '?').join(',')})`).all(...parentIds));
}
export function deleteNodes(ids: string[]): void {
  const stmt = db.prepare('DELETE FROM nodes WHERE node_id = ?');
  for (const id of ids) stmt.run(id);
}
export function countNodes(collectionId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM nodes WHERE collection_id = ?').get(collectionId) as { n: number }).n;
}
export function countNodesByDoc(collectionId: string): Map<string, number> {
  const rows = db.prepare('SELECT doc_id, COUNT(*) AS n FROM nodes WHERE collection_id = ? AND doc_id IS NOT NULL GROUP BY doc_id').all(collectionId) as { doc_id: string; n: number }[];
  return new Map(rows.map((r) => [r.doc_id, r.n]));
}
export function nodeKindCounts(): { kind: string; count: number }[] {
  return db.prepare('SELECT kind, COUNT(*) AS count FROM nodes GROUP BY kind ORDER BY count DESC').all() as { kind: string; count: number }[];
}
export function updateNodeDates(docId: string, from: string | null, to: string | null): string[] {
  db.prepare('UPDATE nodes SET effective_from = ?, effective_to = ? WHERE doc_id = ? AND (effective_from IS NOT NULL OR effective_to IS NOT NULL OR ? IS NOT NULL)')
    .run(from, to, docId, from);
  return (db.prepare("SELECT node_id FROM nodes n JOIN collections c ON c.collection_id = n.collection_id WHERE n.doc_id = ? AND c.has_meta = 1").all(docId) as { node_id: string }[]).map((r) => r.node_id);
}

// ===== 処理の取り消し用の写し =====
export function backupNodes(jobId: number, nodes: NodeRecord[]): void {
  const stmt = db.prepare(`INSERT OR IGNORE INTO nodes_backup (job_id, ${NODE_COLS}) VALUES
    (@jobId, @nodeId, @collectionId, @docId, @kind, @text, @startPos, @endPos, @headingPath, @parentId, @level, @effectiveFrom, @effectiveTo, @repKind)`);
  for (const n of nodes) stmt.run({ ...n, jobId });
}
export function backupOf(jobId: number, ids?: string[]): NodeRecord[] {
  const rows = all<NodeRecord & { jobId: number }>(db.prepare('SELECT * FROM nodes_backup WHERE job_id = ?').all(jobId));
  const set = ids ? new Set(ids) : null;
  return rows.filter((r) => !set || set.has(r.nodeId)).map(({ jobId: _j, ...n }) => n as NodeRecord);
}
export function clearBackup(jobId: number): void {
  db.prepare('DELETE FROM nodes_backup WHERE job_id = ?').run(jobId);
}
export function restoreNodes(nodes: NodeRecord[]): void {
  const stmt = db.prepare(`INSERT OR IGNORE INTO nodes (${NODE_COLS}) VALUES
    (@nodeId, @collectionId, @docId, @kind, @text, @startPos, @endPos, @headingPath, @parentId, @level, @effectiveFrom, @effectiveTo, @repKind)`);
  const sorted = [...nodes].sort((a, b) => b.level - a.level || Number(!!a.parentId) - Number(!!b.parentId));
  for (const n of sorted) stmt.run(n);
}

// ===== キーワード検索用（FTS5） =====
const SAFE_NAME = /^[a-z][a-z0-9_]*$/;
function safe(name: string): string {
  if (!SAFE_NAME.test(name)) throw new Error('invalid table name');
  return name;
}
export function ensureFts(name: string): void {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${safe(name)} USING fts5(node_id UNINDEXED, text, tokenize = 'trigram')`);
}
export function ftsInsert(name: string, rows: { nodeId: string; text: string }[]): void {
  ensureFts(name);
  const stmt = db.prepare(`INSERT INTO ${safe(name)} (node_id, text) VALUES (?, ?)`);
  for (const r of rows) stmt.run(r.nodeId, r.text);
}
export function ftsDelete(name: string, ids: string[]): void {
  ensureFts(name);
  const stmt = db.prepare(`DELETE FROM ${safe(name)} WHERE node_id = ?`);
  for (const id of ids) stmt.run(id);
}
export function ftsSearch(name: string, match: string, limit: number): { nodeId: string; rank: number }[] {
  ensureFts(name);
  try {
    return (db.prepare(`SELECT node_id, rank FROM ${safe(name)} WHERE ${safe(name)} MATCH ? ORDER BY rank LIMIT ?`).all(match, limit) as { node_id: string; rank: number }[])
      .map((r) => ({ nodeId: r.node_id, rank: r.rank }));
  } catch {
    return [];
  }
}
export function ftsClear(name: string): void {
  ensureFts(name);
  db.exec(`DELETE FROM ${safe(name)}`);
}
export function ftsCount(name: string): number {
  ensureFts(name);
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${safe(name)}`).get() as { n: number }).n;
}

// ===== 処理（jobs） =====
export function insertJob(j: Omit<JobRecord, 'jobId' | 'done' | 'message' | 'startedAt' | 'finishedAt' | 'status' | 'createdAt'>): JobRecord {
  return tx(() => {
    const id = ((db.prepare('SELECT MAX(job_id) AS m FROM jobs').get() as { m: number | null }).m ?? 0) + 1;
    db.prepare(`INSERT INTO jobs (job_id, kind, target, pipeline_id, collection_id, source_id, question_set_id, question_params_json, status, done, total, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '待ち', 0, ?, '', ?)`).run(id, j.kind, j.target, j.pipelineId, j.collectionId, j.sourceId, j.questionSetId, j.questionParamsJson, j.total, now());
    return getJob(id) as JobRecord;
  });
}
export function getJob(id: number): JobRecord | undefined {
  return toCamel<JobRecord>(db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(id) as Row | undefined);
}
export function listJobs(): JobRecord[] {
  return all<JobRecord>(db.prepare('SELECT * FROM jobs ORDER BY job_id DESC').all());
}
export function jobsWithStatus(status: JobStatus): JobRecord[] {
  return all<JobRecord>(db.prepare('SELECT * FROM jobs WHERE status = ? ORDER BY job_id').all(status));
}
export function updateJob(id: number, patch: Partial<Pick<JobRecord, 'status' | 'done' | 'total' | 'message' | 'startedAt' | 'finishedAt'>>): void {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const map: Record<string, string> = { status: 'status', done: 'done', total: 'total', message: 'message', startedAt: 'started_at', finishedAt: 'finished_at' };
  for (const [k, v] of Object.entries(patch)) { sets.push(`${map[k]} = ?`); vals.push(v); }
  if (sets.length) db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE job_id = ?`).run(...vals, id);
}

// ===== 処理のログ（job_logs） =====
export function insertJobLog(jobId: number, level: JobLogLevel, text: string): void {
  tx(() => {
    const seq = ((db.prepare('SELECT MAX(seq) AS m FROM job_logs WHERE job_id = ?').get(jobId) as { m: number | null }).m ?? 0) + 1;
    db.prepare('INSERT INTO job_logs (job_id, seq, at, level, text) VALUES (?, ?, ?, ?, ?)').run(jobId, seq, now(), level, text);
  });
}
export function listJobLogs(jobId: number, after: number): JobLogRecord[] {
  return all<JobLogRecord>(db.prepare('SELECT * FROM job_logs WHERE job_id = ? AND seq > ? ORDER BY seq').all(jobId, after));
}

// ===== 評価 =====
export function insertRun(r: Pick<EvalRunRecord, 'pipelineId' | 'collectionId' | 'jobId' | 'corpusDigest' | 'llmModel' | 'embeddingModel' | 'questionSetId'>): number {
  return tx(() => {
    const id = ((db.prepare('SELECT MAX(run_id) AS m FROM eval_runs').get() as { m: number | null }).m ?? 0) + 1;
    db.prepare(`INSERT INTO eval_runs (run_id, pipeline_id, collection_id, job_id, status, corpus_digest, llm_model, embedding_model, question_set_id, started_at)
      VALUES (?, ?, ?, ?, '実行中', ?, ?, ?, ?, ?)`).run(id, r.pipelineId, r.collectionId || null, r.jobId, r.corpusDigest, r.llmModel, r.embeddingModel, r.questionSetId, now());
    return id;
  });
}
export function finishRun(runId: number, status: '完了' | '失敗', s?: Partial<EvalRunRecord>): void {
  db.prepare(`UPDATE eval_runs SET status = ?, finished_at = ?, accuracy = ?, basic_accuracy = ?, recall = ?, mrr = ?, faithfulness = ?,
    avg_latency_sec = ?, avg_llm_calls = ?, avg_tokens = ? WHERE run_id = ?`).run(status, now(), s?.accuracy ?? null, s?.basicAccuracy ?? null,
    s?.recall ?? null, s?.mrr ?? null, s?.faithfulness ?? null, s?.avgLatencySec ?? null, s?.avgLlmCalls ?? null, s?.avgTokens ?? null, runId);
}
export function insertResult(r: EvalResultRecord): void {
  db.prepare(`INSERT INTO eval_results (run_id, question_id, category, is_basic, correct, reason, recall, reciprocal_rank, faithfulness,
    latency_sec, llm_calls, tokens, answer, sources_json) VALUES (@runId, @questionId, @category, @isBasic, @correct, @reason, @recall,
    @reciprocalRank, @faithfulness, @latencySec, @llmCalls, @tokens, @answer, @sourcesJson)`)
    .run({ ...r, isBasic: r.isBasic ? 1 : 0, correct: r.correct ? 1 : 0 });
}
export function runsOf(pipelineId: string, collectionId: string): EvalRunRecord[] {
  return all<EvalRunRecord>(db.prepare("SELECT * FROM eval_runs WHERE pipeline_id = ? AND collection_id IS ? AND status = '完了' ORDER BY run_id DESC")
    .all(pipelineId, collectionId || null)).map((x) => ({ ...x, collectionId: x.collectionId ?? '' }));
}
/** そのパイプラインの評価の実行の件数（状態を問わない。BR-27 で削除を断るため） */
export function countRunsOf(pipelineId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM eval_runs WHERE pipeline_id = ?').get(pipelineId) as { n: number }).n;
}
/** 同じ評価セット・同じ文書の組で評価した、組み合わせごとの最新の完了した実行（BR-32） */
export function latestRuns(questionSetId: number | null, corpusDigest: string): EvalRunRecord[] {
  return all<EvalRunRecord>(db.prepare(`SELECT * FROM eval_runs r WHERE status = '完了' AND question_set_id IS ? AND corpus_digest = ? AND run_id = (SELECT MAX(run_id) FROM eval_runs x
    WHERE x.pipeline_id = r.pipeline_id AND x.collection_id IS r.collection_id AND x.status = '完了' AND x.question_set_id IS r.question_set_id AND x.corpus_digest = r.corpus_digest)`)
    .all(questionSetId, corpusDigest)).map((x) => ({ ...x, collectionId: x.collectionId ?? '' }));
}
export function countDoneRunsOfSet(questionSetId: number): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM eval_runs WHERE question_set_id = ? AND status = '完了'").get(questionSetId) as { n: number }).n;
}
export function countRunsOfSet(questionSetId: number): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM eval_runs WHERE question_set_id = ?').get(questionSetId) as { n: number }).n;
}
/** B-057 より前の評価の実行を、既定の評価セットで評価したものにする（FR-37） */
export function attachRunsToSet(questionSetId: number): void {
  db.prepare('UPDATE eval_runs SET question_set_id = ? WHERE question_set_id IS NULL').run(questionSetId);
}

// ===== 評価セット（B-057） =====
const toSet = (r: Row | undefined) => { const x = toCamel<Omit<QuestionSetRecord, 'autoDocs'> & { autoDocs: number }>(r); return x ? { ...x, autoDocs: !!x.autoDocs } as QuestionSetRecord : undefined; };
const toQuestion = (r: Row) => { const x = toCamel<Omit<QuestionRecord, 'isBasic'> & { isBasic: number }>(r) as Omit<QuestionRecord, 'isBasic'> & { isBasic: number }; return { ...x, isBasic: !!x.isBasic } as QuestionRecord; };
export function listQuestionSets(): QuestionSetRecord[] {
  return (db.prepare('SELECT * FROM question_sets ORDER BY question_set_id').all() as Row[]).map((r) => toSet(r) as QuestionSetRecord);
}
export function getQuestionSet(id: number): QuestionSetRecord | undefined {
  return toSet(db.prepare('SELECT * FROM question_sets WHERE question_set_id = ?').get(id) as Row | undefined);
}
export function nextVersionOf(name: string): number {
  return ((db.prepare('SELECT MAX(version) AS m FROM question_sets WHERE name = ?').get(name) as { m: number | null }).m ?? 0) + 1;
}
export function questionsOf(id: number): QuestionRecord[] {
  return (db.prepare('SELECT * FROM questions WHERE question_set_id = ? ORDER BY seq').all(id) as Row[]).map(toQuestion);
}
export function countQuestions(id: number): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM questions WHERE question_set_id = ?').get(id) as { n: number }).n;
}
type NewQuestion = Omit<QuestionRecord, 'questionSetId' | 'seq'>;
const insertQ = (id: number, seq: number, q: NewQuestion) => db.prepare(`INSERT INTO questions (question_set_id, seq, question_id, category, is_basic, question, points_json, evidence_json, note, k_check_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, seq, q.questionId, q.category, q.isBasic ? 1 : 0, q.question, q.pointsJson, q.evidenceJson, q.note, q.kCheckJson);
/** 評価セットと質問を 1 つのトランザクションで入れる。版は同じ名前の最大 + 1 */
export function insertQuestionSet(s: Omit<QuestionSetRecord, 'questionSetId' | 'version' | 'createdAt'>, qs: NewQuestion[]): QuestionSetRecord {
  return tx(() => {
    const id = ((db.prepare('SELECT MAX(question_set_id) AS m FROM question_sets').get() as { m: number | null }).m ?? 0) + 1;
    db.prepare(`INSERT INTO question_sets (question_set_id, name, version, origin, status, source, docs_json, auto_docs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.name, nextVersionOf(s.name), s.origin, s.status, s.source, s.docsJson, s.autoDocs ? 1 : 0, now());
    qs.forEach((q, i) => insertQ(id, i + 1, q));
    return getQuestionSet(id) as QuestionSetRecord;
  });
}
export function setQuestionSetStatus(id: number, status: QuestionSetRecord['status']): void {
  db.prepare('UPDATE question_sets SET status = ? WHERE question_set_id = ?').run(status, id);
}
export function deleteQuestionSet(id: number): void {
  tx(() => {
    db.prepare('DELETE FROM questions WHERE question_set_id = ?').run(id);
    db.prepare('DELETE FROM question_sets WHERE question_set_id = ?').run(id);
  });
}
export function addQuestion(id: number, q: NewQuestion): void {
  tx(() => insertQ(id, ((db.prepare('SELECT MAX(seq) AS m FROM questions WHERE question_set_id = ?').get(id) as { m: number | null }).m ?? 0) + 1, q));
}
export function updateQuestion(id: number, questionId: string, q: NewQuestion): void {
  db.prepare(`UPDATE questions SET question_id = ?, category = ?, is_basic = ?, question = ?, points_json = ?, evidence_json = ?, note = ?, k_check_json = ?
    WHERE question_set_id = ? AND question_id = ?`).run(q.questionId, q.category, q.isBasic ? 1 : 0, q.question, q.pointsJson, q.evidenceJson, q.note, q.kCheckJson, id, questionId);
}
export function setKCheck(id: number, questionId: string, json: string): void {
  db.prepare('UPDATE questions SET k_check_json = ? WHERE question_set_id = ? AND question_id = ?').run(json, id, questionId);
}
export function deleteQuestion(id: number, questionId: string): void {
  db.prepare('DELETE FROM questions WHERE question_set_id = ? AND question_id = ?').run(id, questionId);
}
/** 作成・再計算で、待ちか実行中の処理のコレクション（同じ組を重ねて積まない。BR-35） */
export function activeRebuildCollections(): string[] {
  return (db.prepare("SELECT collection_id AS c FROM jobs WHERE kind IN ('作成','再計算') AND status IN ('待ち','実行中')").all() as { c: string }[]).map((r) => r.c);
}
/** 評価の実行中・待ちの処理があるか（その評価セットを削除しない。BR-31） */
export function hasActiveEvalJobs(): boolean {
  return !!db.prepare("SELECT 1 FROM jobs WHERE kind = '評価' AND status IN ('待ち','実行中')").get();
}
/** 評価の実行に基礎の問があったか（ない評価セットでは基礎の問の正答率を出さない。B-073） */
export function hasBasic(runId: number): boolean {
  return !!db.prepare('SELECT 1 FROM eval_results WHERE run_id = ? AND is_basic = 1 LIMIT 1').get(runId);
}

export function resultsOf(runId: number): EvalResultRecord[] {
  return all<Omit<EvalResultRecord, 'isBasic' | 'correct'> & { isBasic: number; correct: number }>(db.prepare('SELECT * FROM eval_results WHERE run_id = ? ORDER BY question_id').all(runId))
    .map((r) => ({ ...r, isBasic: !!r.isBasic, correct: !!r.correct }));
}
export function failRunsOfJob(jobId: number): void {
  db.prepare("UPDATE eval_runs SET status = '失敗', finished_at = ? WHERE job_id = ? AND status = '実行中'").run(now(), jobId);
}

// ===== Excel の表（改善 11） =====
export function listXlTables(): XlTableRecord[] {
  return all<XlTableRecord>(db.prepare('SELECT * FROM xl_tables ORDER BY table_name').all());
}
export function nextXlNumber(): number {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'xl_[0-9]*'").all() as { name: string }[]).map((r) => Number(r.name.slice(3)));
  return (names.length ? Math.max(...names) : 0) + 1;
}
export function createXlTable(name: string, columns: string[], rows: string[][]): void {
  safe(name);
  const cols = columns.map((_, i) => `c${i + 1} TEXT`).join(', ');
  db.exec(`CREATE TABLE ${name} (${cols})`);
  const stmt = db.prepare(`INSERT INTO ${name} VALUES (${columns.map(() => '?').join(',')})`);
  for (const r of rows) stmt.run(...columns.map((_, i) => r[i] ?? ''));
}
export function dropTable(name: string): void {
  db.exec(`DROP TABLE IF EXISTS ${safe(name)}`);
}
export function xlCatalogOf(docId: string): XlTableRecord[] {
  return all<XlTableRecord>(db.prepare('SELECT * FROM xl_tables WHERE doc_id = ?').all(docId));
}
export function replaceXlCatalog(docId: string | null, rows: XlTableRecord[]): void {
  if (docId === null) db.prepare('DELETE FROM xl_tables').run();
  else db.prepare('DELETE FROM xl_tables WHERE doc_id = ?').run(docId);
  const stmt = db.prepare('INSERT INTO xl_tables (table_name, doc_id, sheet_name, columns_json, row_count) VALUES (@tableName, @docId, @sheetName, @columnsJson, @rowCount)');
  for (const r of rows) stmt.run(r);
}
export function xlRowTotal(): number {
  return (db.prepare('SELECT COALESCE(SUM(row_count), 0) AS n FROM xl_tables').get() as { n: number }).n;
}
/** 改善 11 の SELECT 文を読み取り専用の接続で実行する（docs/security.md「受け付ける入力」） */
export function runReadonlySelect(sql: string): { columns: string[]; rows: unknown[][] } {
  const ro = new Database(CONFIG.dbPath, { readonly: true, fileMustExist: true });
  try {
    const stmt = ro.prepare(sql);
    if (!stmt.reader) throw new Error('SELECT 以外の文です');
    const columns = stmt.columns().map((c) => c.name);
    const rows = (stmt.raw(true).all() as unknown[][]).slice(0, 200);
    return { columns, rows };
  } finally {
    ro.close();
  }
}

// ===== グラフ（改善 10） =====
export interface GraphData {
  communities: { communityId: number; level: number; summary: string }[];
  entities: { entityId: number; name: string; type: string; description: string; communityId: number | null }[];
  relations: { relationId: number; sourceId: number; targetId: number; relation: string; nodeId: string | null }[];
}
export function readGraph(): GraphData {
  return {
    communities: all(db.prepare('SELECT * FROM graph_communities').all()),
    entities: all(db.prepare('SELECT * FROM graph_entities').all()),
    relations: all(db.prepare('SELECT * FROM graph_relations').all()),
  };
}
export function writeGraph(g: GraphData): void {
  db.prepare('DELETE FROM graph_relations').run();
  db.prepare('DELETE FROM graph_entities').run();
  db.prepare('DELETE FROM graph_communities').run();
  const c = db.prepare('INSERT INTO graph_communities (community_id, level, summary) VALUES (@communityId, @level, @summary)');
  for (const x of g.communities) c.run(x);
  const e = db.prepare('INSERT INTO graph_entities (entity_id, name, type, description, community_id) VALUES (@entityId, @name, @type, @description, @communityId)');
  for (const x of g.entities) e.run(x);
  const r = db.prepare('INSERT INTO graph_relations (relation_id, source_id, target_id, relation, node_id) VALUES (@relationId, @sourceId, @targetId, @relation, @nodeId)');
  for (const x of g.relations) r.run(x);
}
export function relationsAround(entityIds: number[]): GraphData['relations'] {
  if (!entityIds.length) return [];
  const q = entityIds.map(() => '?').join(',');
  return all(db.prepare(`SELECT * FROM graph_relations WHERE source_id IN (${q}) OR target_id IN (${q})`).all(...entityIds, ...entityIds));
}
export function entitiesByIds(ids: number[]): GraphData['entities'] {
  if (!ids.length) return [];
  return all(db.prepare(`SELECT * FROM graph_entities WHERE entity_id IN (${ids.map(() => '?').join(',')})`).all(...ids));
}
export function graphCount(table: 'graph_relations' | 'graph_entities' | 'graph_communities'): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

// ===== データ管理（読み取りだけ） =====
export function sqliteTableNames(): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table') AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '*_fts_*' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
}
export function tableCount(name: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${safe(name)}`).get() as { n: number }).n;
}
export function tableHead(name: string, limit: number): { columns: string[]; rows: unknown[][] } {
  const stmt = db.prepare(`SELECT * FROM ${safe(name)} LIMIT ?`);
  return { columns: stmt.columns().map((c) => c.name), rows: stmt.raw(true).all(limit) as unknown[][] };
}
export function tableExists(name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name);
}

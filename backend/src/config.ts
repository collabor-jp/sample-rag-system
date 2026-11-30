import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CollectionRecord, EmbeddingModel, EmbeddingProvider, LlmProvider } from '../../shared/types.js';
import { APP_SYSTEM, portOf } from '../../shared/ports.js';

// 環境変数とパスを 1 か所で解決する。相対パスは起動したディレクトリ（backend/）から見る。
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const ENV_PATH = path.resolve(process.env.ENV_PATH ?? path.join(ROOT, '.env'));

// 既に設定されている環境変数（テストの指定など）を優先する
if (fs.existsSync(ENV_PATH)) {
  const text = fs.readFileSync(ENV_PATH, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const resolvePath = (v: string | undefined, def: string) => (v ? path.resolve(v) : path.join(ROOT, def));

export const CONFIG = {
  dbPath: resolvePath(process.env.DB_PATH, 'data/rag.db'),
  corpusDir: resolvePath(process.env.CORPUS_DIR, 'data/corpus'),
  // 追加のダイアログでたどれる範囲と、読み込み元にできる場所（BR-29）。テストでは一時のディレクトリにする
  browseRoot: path.resolve(process.env.BROWSE_ROOT ?? os.homedir()),
  convertedDir: resolvePath(process.env.CONVERTED_DIR, 'data/converted'),
  chromaUrl: process.env.CHROMA_URL ?? `http://127.0.0.1:${portOf(APP_SYSTEM, 'chroma')}`,
  aiProvider: (process.env.AI_PROVIDER === 'fake' ? 'fake' : 'real') as 'fake' | 'real',
  // 使う接続先（FR-103・B-071）。指定がなければ AOAI（B-072）。SC-08 で切り替えると、ここと .env を書き換える
  embeddingProvider: (process.env.EMBEDDING_PROVIDER === 'openai' ? 'openai' : 'azure') as EmbeddingProvider,
  llmProvider: (process.env.LLM_PROVIDER === 'anthropic' ? 'anthropic' : 'foundry') as LlmProvider,
  embeddingModel: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
  port: Number(process.env.PORT ?? portOf(APP_SYSTEM, 'backend')),
};

/** 選べる埋め込みのモデルと次元数（FR-98） */
export const EMBEDDING_MODELS = [{ model: 'text-embedding-3-small', dimensions: 1536 }, { model: 'text-embedding-3-large', dimensions: 3072 }] as const;
export const dimsOf = (model: string) => (model === 'text-embedding-3-large' ? 3072 : 1536);
/** コレクションの埋め込みのモデルは名前で決まる（末尾が _large なら large。BR-02・B-063）。設定の CONFIG.embeddingModel は追加するときの既定にだけ使う */
export const modelOfName = (collectionId: string): EmbeddingModel => (/_large$/.test(collectionId) ? 'text-embedding-3-large' : 'text-embedding-3-small');
/** 投入・質問に使うモデル。作成済みなら記録したモデル（今あるベクトルと揃えるため。B-063 より前に設定を切り替えて作ったものは、再計算で名前のモデルに戻る） */
export const modelOfCollection = (c: CollectionRecord): EmbeddingModel => (c.builtAt && c.embeddingModel ? (c.embeddingModel as EmbeddingModel) : modelOfName(c.collectionId));

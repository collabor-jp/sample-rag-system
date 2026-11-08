import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  convertedDir: resolvePath(process.env.CONVERTED_DIR, 'data/converted'),
  chromaUrl: process.env.CHROMA_URL ?? 'http://127.0.0.1:8000',
  aiProvider: (process.env.AI_PROVIDER === 'fake' ? 'fake' : 'real') as 'fake' | 'real',
  embeddingProvider: process.env.EMBEDDING_PROVIDER ?? 'openai',
  embeddingModel: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
  port: Number(process.env.PORT ?? 3001),
};

export const EMBEDDING_DIMS = CONFIG.embeddingModel === 'text-embedding-3-large' ? 3072 : 1536;

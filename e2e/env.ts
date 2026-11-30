import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// テストの一時ディレクトリ。data/ の文書と評価セットの複製を置き、data/ 本体は使わない
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** テストの中で DB を直接読むときの better-sqlite3（`node -e` のスクリプトに JSON.stringify で埋める。Windows のパスの \ をそのまま埋めない） */
export const SQLITE = path.join(ROOT, 'backend', 'node_modules', 'better-sqlite3');
export const TMP = path.join(os.tmpdir(), 'eir-e2e');
export const MAIN = {
  dir: path.join(TMP, 'main'),
  get corpus() { return path.join(this.dir, 'corpus'); },
  get evalPath() { return path.join(this.dir, 'eval', 'corpus_golden_set.csv'); },
  get db() { return path.join(this.dir, 'rag.db'); },
  get converted() { return path.join(this.dir, 'converted'); },
  get vdb() { return path.join(this.dir, 'vectordb'); },
  get envFile() { return path.join(this.dir, '.env'); },
  get log() { return path.join(this.dir, 'backend.log'); },
  get browse() { return path.join(this.dir, 'browse'); },
};
export const FAKE_SECRET = 'sk-ant-test-DO-NOT-LEAK-7d1f';
/** AOAI（社内のゲートウェイ）の接続情報のテスト用の値（B-072）。テストの中で .env に追記し、s.restartBackend() で読み直す */
export const AOAI_SECRET = 'aoai-test-DO-NOT-LEAK-3e8b';
export const AOAI_ENV = [
  'AOAI_ENDPOINT=https://aoai-gw.example.com', 'AOAI_DEPLOYMENT=claude-opus-5', 'AOAI_DEPLOYMENTS=claude-opus-5, claude-sonnet-5,claude-haiku-4-5',
  'AOAI_API_VERSION=2024-02-01', `AOAI_API_KEY=${AOAI_SECRET}`,
].map((l) => `${l}\n`).join('');
/** AOAI_ENV から AOAI_API_KEY の行を除いたもの（キーを画面・API から保存するテストで使う） */
export const AOAI_ENV_NO_KEY = AOAI_ENV.replace(/^AOAI_API_KEY=.*\n/m, '');

/** data/ の文書と評価セットを、一時ディレクトリに写す */
export function prepareDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'eval'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data', 'corpus'), path.join(dir, 'corpus'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data', 'eval', 'corpus_golden_set.csv'), path.join(dir, 'eval', 'corpus_golden_set.csv'));
  prepareBrowse(path.join(dir, 'browse'));
  fs.writeFileSync(path.join(dir, '.env'), `ANTHROPIC_API_KEY=${FAKE_SECRET}\nOPENAI_API_KEY=sk-openai-test-DO-NOT-LEAK-9a2c\nEMBEDDING_PROVIDER=openai\nLLM_PROVIDER=anthropic\nEMBEDDING_MODEL=text-embedding-3-small\n`);
}

/**
 * 読み込み元のテスト（B-056）に使うフォルダー。BROWSE_ROOT にする。
 * docs/ に業務用データセットの 2 フォルダーを写し、サブフォルダー・読めない形式・同じ名前の別のフォルダー・空のフォルダー・外へのリンクを足す
 */
function prepareBrowse(b: string): void {
  for (const f of ['01_規程', '05_お知らせ']) fs.cpSync(path.join(ROOT, 'data', 'business', f), path.join(b, 'docs', f), { recursive: true });
  fs.mkdirSync(path.join(b, 'docs', '01_規程', 'サブフォルダー'), { recursive: true });
  fs.writeFileSync(path.join(b, 'docs', '01_規程', 'サブフォルダー', '読まない.txt'), 'サブフォルダーの中は読まない。\n');
  fs.writeFileSync(path.join(b, 'docs', '01_規程', '配置図.png'), 'not a document');
  fs.mkdirSync(path.join(b, 'other', '01_規程'), { recursive: true });
  fs.writeFileSync(path.join(b, 'other', '01_規程', '別の場所の規程.txt'), '同じ名前の別のフォルダー。\n');
  fs.mkdirSync(path.join(b, 'empty'), { recursive: true });
  fs.symlinkSync(os.tmpdir(), path.join(b, 'link'), 'junction'); // Windows は junction なら管理者の権限が要らない（Mac・Linux では種類を無視する）
}

export function backendEnv(dir: string, port: number, chromaPort: number, extra: Record<string, string> = {}): Record<string, string> {
  return {
    AI_PROVIDER: 'fake', PORT: String(port), CHROMA_URL: `http://127.0.0.1:${chromaPort}`,
    DB_PATH: path.join(dir, 'rag.db'), CONVERTED_DIR: path.join(dir, 'converted'), CORPUS_DIR: path.join(dir, 'corpus'),
    EVAL_PATH: path.join(dir, 'eval', 'corpus_golden_set.csv'), ENV_PATH: path.join(dir, '.env'), BROWSE_ROOT: path.join(dir, 'browse'), ...extra,
  };
}

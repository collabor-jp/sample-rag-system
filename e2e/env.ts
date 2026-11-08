import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// テストの一時ディレクトリ。data/ の文書と質問セットの複製を置き、data/ 本体は使わない
export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const TMP = path.join(os.tmpdir(), 'eir-e2e');
export const MAIN = {
  dir: path.join(TMP, 'main'),
  get corpus() { return path.join(this.dir, 'corpus'); },
  get evalPath() { return path.join(this.dir, 'eval', 'golden_set.csv'); },
  get db() { return path.join(this.dir, 'rag.db'); },
  get converted() { return path.join(this.dir, 'converted'); },
  get vdb() { return path.join(this.dir, 'vectordb'); },
  get envFile() { return path.join(this.dir, '.env'); },
  get log() { return path.join(this.dir, 'backend.log'); },
};
export const FAKE_SECRET = 'sk-ant-test-DO-NOT-LEAK-7d1f';

/** data/ の文書と質問セットを、一時ディレクトリに写す */
export function prepareDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'eval'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data', 'corpus'), path.join(dir, 'corpus'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data', 'eval', 'golden_set.csv'), path.join(dir, 'eval', 'golden_set.csv'));
  fs.writeFileSync(path.join(dir, '.env'), `ANTHROPIC_API_KEY=${FAKE_SECRET}\nOPENAI_API_KEY=sk-openai-test-DO-NOT-LEAK-9a2c\nEMBEDDING_PROVIDER=openai\nEMBEDDING_MODEL=text-embedding-3-small\n`);
}

export function backendEnv(dir: string, port: number, chromaPort: number, extra: Record<string, string> = {}): Record<string, string> {
  return {
    AI_PROVIDER: 'fake', PORT: String(port), CHROMA_URL: `http://127.0.0.1:${chromaPort}`,
    DB_PATH: path.join(dir, 'rag.db'), CONVERTED_DIR: path.join(dir, 'converted'), CORPUS_DIR: path.join(dir, 'corpus'),
    EVAL_PATH: path.join(dir, 'eval', 'golden_set.csv'), ENV_PATH: path.join(dir, '.env'), ...extra,
  };
}

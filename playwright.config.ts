import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { backendEnv, MAIN, prepareDir, ROOT } from './e2e/env';
import { portOf, TEST_SYSTEM } from './shared/ports';

// 一時のデータは、設定を最初に読む親のプロセスでだけ作る（ワーカーが読み直したときに消さない）
if (!process.env.TEST_WORKER_INDEX && !process.env.EIR_PREPARED) {
  prepareDir(MAIN.dir);
  process.env.EIR_PREPARED = '1';
}

// テストはアプリ本体（系統 0）と別の系統 1 のポートで動かし、動作確認中のアプリと並べて実行できるようにする（shared/ports.ts）
const P = { web: portOf(TEST_SYSTEM, 'frontend'), backend: portOf(TEST_SYSTEM, 'backend'), chroma: portOf(TEST_SYSTEM, 'chroma') };
const env = backendEnv(MAIN.dir, P.backend, P.chroma);
// コマンドは sh（Mac・Linux）と cmd.exe（Windows）のどちらでも通る書き方にする：環境変数は env で渡し、パスは二重引用符で囲み、
// node_modules/.bin/ の代わりに node でパッケージの入口を直接動かす
const q = (p: string) => `"${p}"`;
const TSX = path.join(ROOT, 'backend', 'node_modules', 'tsx', 'dist', 'cli.mjs');

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { baseURL: `http://localhost:${P.web}`, browserName: 'chromium', viewport: { width: 1280, height: 900 } },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    { command: `node ${q(path.join(ROOT, 'chroma.mjs'))} run --host 127.0.0.1 --port ${P.chroma} --path ${q(MAIN.vdb)}`, url: `http://127.0.0.1:${P.chroma}/api/v2/heartbeat`, reuseExistingServer: false, timeout: 60_000 },
    { command: `node ${q(TSX)} ${q(path.join(ROOT, 'backend', 'src', 'index.ts'))} > ${q(MAIN.log)} 2>&1`, env, url: `http://127.0.0.1:${P.backend}/api/status`, reuseExistingServer: false, timeout: 60_000 },
    { command: 'npm run dev', env: { VITE_PORT: String(P.web), API_TARGET: `http://127.0.0.1:${P.backend}` }, cwd: path.join(ROOT, 'frontend'), url: `http://localhost:${P.web}`, reuseExistingServer: false, timeout: 60_000 },
  ],
});

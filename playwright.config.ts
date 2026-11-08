import { defineConfig } from '@playwright/test';
import { backendEnv, MAIN, prepareDir, ROOT } from './e2e/env';

// 一時のデータは、設定を最初に読む親のプロセスでだけ作る（ワーカーが読み直したときに消さない）
if (!process.env.TEST_WORKER_INDEX && !process.env.EIR_PREPARED) {
  prepareDir(MAIN.dir);
  process.env.EIR_PREPARED = '1';
}

const env = backendEnv(MAIN.dir, 3001, 8001);
const envStr = Object.entries(env).map(([k, v]) => `${k}='${v}'`).join(' ');

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5173', browserName: 'chromium', viewport: { width: 1280, height: 900 } },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    { command: `${ROOT}/node_modules/.bin/chroma run --host 127.0.0.1 --port 8001 --path '${MAIN.vdb}'`, url: 'http://127.0.0.1:8001/api/v2/heartbeat', reuseExistingServer: false, timeout: 60_000 },
    { command: `sh -c "env ${envStr} ${ROOT}/backend/node_modules/.bin/tsx ${ROOT}/backend/src/index.ts > '${MAIN.log}' 2>&1"`, url: 'http://127.0.0.1:3001/api/status', reuseExistingServer: false, timeout: 60_000 },
    { command: 'npm run dev', cwd: `${ROOT}/frontend`, url: 'http://localhost:5173', reuseExistingServer: false, timeout: 60_000 },
  ],
});

#!/usr/bin/env node
// 備品管理 RAG を、アプリ本体（46000〜46002）と別の系統 20（46200〜46202）で立てて動かすドライバー。
// データは一時ディレクトリ（os.tmpdir()/eir-run）に置き、data/ 本体は変えない。既定は仮の AI（AI_PROVIDER=fake。費用なし）。
//
//   node .claude/skills/run-equipment-inventory-rag/driver.mjs up [--seed]   起動（--seed で文書を登録し flat_500 を作る）
//   node .claude/skills/run-equipment-inventory-rag/driver.mjs shot <tab> [out.png]   タブを開いてスクリーンショット
//   node .claude/skills/run-equipment-inventory-rag/driver.mjs run <script.mjs>       script の default export({ page, api, webUrl, apiUrl, shot }) を実行
//   node .claude/skills/run-equipment-inventory-rag/driver.mjs status | down
//
// タブ：data（データ）・method（パイプライン）・ask（質問）・compare・jobs（処理）・coll（コレクション）・db（データ管理）・conn（設定）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DIR = path.join(os.tmpdir(), 'eir-run');
const STATE = path.join(DIR, 'pids.json');
const SHOTS = path.join(DIR, 'screenshots');
const P = { web: 46200, backend: 46201, chroma: 46202 };
const webUrl = `http://localhost:${P.web}`;
const apiUrl = `http://127.0.0.1:${P.backend}`;
const WIN = process.platform === 'win32';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUrl(url, ms = 60_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return; } catch { /* まだ */ }
    await sleep(300);
  }
  throw new Error(`${url} が起動しません。ログ：${DIR}/*.log`);
}
// Vite は localhost（IPv6 の ::1 のことがある）で待ち受けるので、localhost で確かめる
const listening = (port) => fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);

function startNode(name, args, opts = {}) {
  const log = fs.openSync(path.join(DIR, `${name}.log`), 'w');
  const p = spawn(process.execPath, args, { ...opts, stdio: ['ignore', log, log], detached: true, windowsHide: true });
  p.unref();
  return p.pid;
}

async function up(seed) {
  for (const port of Object.values(P)) if (await listening(port)) throw new Error(`ポート ${port} が使用中です。先に down してください`);
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(DIR, 'eval'), { recursive: true });
  fs.mkdirSync(path.join(DIR, 'browse'), { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.cpSync(path.join(ROOT, 'data', 'corpus'), path.join(DIR, 'corpus'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data', 'eval', 'corpus_golden_set.csv'), path.join(DIR, 'eval', 'corpus_golden_set.csv'));
  fs.writeFileSync(path.join(DIR, '.env'), 'ANTHROPIC_API_KEY=sk-ant-run-fake-0000\nOPENAI_API_KEY=sk-openai-run-fake-0000\nEMBEDDING_PROVIDER=openai\nLLM_PROVIDER=anthropic\nEMBEDDING_MODEL=text-embedding-3-small\n');
  const env = {
    ...process.env, AI_PROVIDER: 'fake', PORT: String(P.backend), CHROMA_URL: `http://127.0.0.1:${P.chroma}`,
    DB_PATH: path.join(DIR, 'rag.db'), CONVERTED_DIR: path.join(DIR, 'converted'), CORPUS_DIR: path.join(DIR, 'corpus'),
    EVAL_PATH: path.join(DIR, 'eval', 'corpus_golden_set.csv'), ENV_PATH: path.join(DIR, '.env'), BROWSE_ROOT: path.join(DIR, 'browse'),
  };
  const pids = {};
  pids.chroma = startNode('chroma', [path.join(ROOT, 'chroma.mjs'), 'run', '--host', '127.0.0.1', '--port', String(P.chroma), '--path', path.join(DIR, 'vectordb')]);
  fs.writeFileSync(STATE, JSON.stringify(pids));
  await waitUrl(`http://127.0.0.1:${P.chroma}/api/v2/heartbeat`);
  pids.backend = startNode('backend', [path.join(ROOT, 'backend', 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT, 'backend', 'src', 'index.ts')], { env });
  fs.writeFileSync(STATE, JSON.stringify(pids));
  await waitUrl(`${apiUrl}/api/status`);
  pids.web = startNode('frontend', [path.join(ROOT, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js')],
    { cwd: path.join(ROOT, 'frontend'), env: { ...process.env, VITE_PORT: String(P.web), API_TARGET: apiUrl } });
  fs.writeFileSync(STATE, JSON.stringify(pids));
  await waitUrl(webUrl);
  if (seed) await seedData();
  console.log(`起動しました：画面 ${webUrl}  API ${apiUrl}  データ ${DIR}`);
}

async function call(method, p, body) {
  const r = await fetch(apiUrl + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
async function waitIdle() {
  for (let i = 0; i < 600; i++) { if (!(await call('GET', '/api/status')).hasPendingJobs) return; await sleep(300); }
  throw new Error('処理が終わりません');
}
/** 文書を登録して flat_500 を作る（仮の AI なので費用はかからない） */
async function seedData() {
  await call('POST', '/api/documents/ingest');
  await waitIdle();
  await call('POST', '/api/collections/flat_500/rebuild');
  await waitIdle();
  console.log('文書を登録し、flat_500 を作りました');
}

async function down() {
  const pids = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
  // Chroma は SIGTERM では止まらず SIGINT（Ctrl + C）で止まるので、SIGINT を送る。止まらなければ 5 秒後に SIGKILL
  const kill = (pid, sig) => { try { if (WIN) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-pid, sig); } catch { /* 止まっている */ } };
  for (const pid of Object.values(pids)) kill(pid, 'SIGINT');
  for (let i = 0; i < 17 && (await Promise.all(Object.values(P).map(listening))).some(Boolean); i++) await sleep(300);
  if ((await Promise.all(Object.values(P).map(listening))).some(Boolean)) for (const pid of Object.values(pids)) kill(pid, 'SIGKILL');
  for (const [name, pid] of Object.entries(pids)) console.log(`止めました：${name}（${pid}）`);
  fs.rmSync(STATE, { force: true });
}

async function withPage(fn) {
  const { chromium } = await import(pathToFileURL(path.join(ROOT, 'node_modules', '@playwright', 'test', 'index.mjs')).href);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  const shot = async (name) => { const f = path.isAbsolute(name) ? name : path.join(SHOTS, name); await page.screenshot({ path: f, fullPage: true }); console.log(`スクリーンショット：${f}`); return f; };
  try {
    await page.goto(webUrl);
    await page.getByTestId('tab-data').waitFor();
    await fn({ page, shot, webUrl, apiUrl, api: call });
  } finally {
    if (errors.length) console.log(`ブラウザーのエラー：\n${errors.join('\n')}`);
    await browser.close();
  }
}

const [cmd, a1, a2] = process.argv.slice(2);
try {
  if (cmd === 'up') await up(a1 === '--seed');
  else if (cmd === 'down') await down();
  else if (cmd === 'status') console.log(JSON.stringify({ webUrl, apiUrl, dir: DIR, up: await Promise.all(Object.values(P).map(listening)), status: await call('GET', '/api/status').catch((e) => String(e)) }, null, 2));
  else if (cmd === 'shot') await withPage(async ({ page, shot }) => { await page.getByTestId(`tab-${a1 ?? 'data'}`).click(); await page.waitForLoadState('networkidle'); await page.mouse.move(0, 0); await page.waitForTimeout(300); await shot(a2 ?? `${a1 ?? 'data'}.png`); });
  else if (cmd === 'run') { const mod = await import(pathToFileURL(path.resolve(a1)).href); await withPage(mod.default); }
  else { console.log('使い方：up [--seed] | shot <tab> [out.png] | run <script.mjs> | status | down'); process.exitCode = 2; }
} catch (e) {
  console.error(String(e?.message ?? e));
  process.exitCode = 1;
}

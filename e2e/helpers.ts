import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type APIRequestContext, expect, request } from '@playwright/test';
import type { CollectionListView, DocumentListView, JobView, StatusView } from '../shared/types';
import { portOf } from '../shared/ports';
import { backendEnv, prepareDir, ROOT, TMP } from './env';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 処理（待ち・実行中）がなくなるまで待つ */
export async function waitIdle(api: APIRequestContext, timeoutMs = 170_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const s = (await (await api.get('/api/status')).json()) as StatusView;
    if (!s.hasPendingJobs) return;
    await sleep(300);
  }
  throw new Error('処理が終わりません');
}

export async function job(api: APIRequestContext, jobId: number): Promise<JobView> {
  const jobs = (await (await api.get('/api/jobs')).json()) as JobView[];
  const j = jobs.find((x) => x.jobId === jobId);
  if (!j) throw new Error(`job ${jobId} がない`);
  return j;
}

export async function documents(api: APIRequestContext): Promise<DocumentListView> {
  return (await api.get('/api/documents')).json();
}

/** 未作成のコレクションをすべて作り、終わるまで待つ */
export async function buildAll(api: APIRequestContext): Promise<void> {
  const list = (await (await api.get('/api/collections')).json()) as CollectionListView;
  for (const c of list.collections) {
    if (c.readiness === '未作成') expect((await api.post(`/api/collections/${c.collectionId}/rebuild`)).status()).toBe(202);
  }
  await waitIdle(api);
}

export async function chunkCount(api: APIRequestContext, collectionId: string, docName: string): Promise<number | null> {
  const v = await (await api.get('/api/collections/chunk-counts')).json() as { columns: string[]; rows: { name: string; counts: (number | null)[] }[] };
  const i = v.columns.indexOf(collectionId);
  if (i < 0) throw new Error(`列 ${collectionId} がない`);
  return v.rows.find((r) => r.name === docName)?.counts[i] ?? null;
}

export function hashDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) out[f] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}

async function waitUrl(url: string, ms = 60_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return; } catch { /* まだ起動していない */ }
    await sleep(300);
  }
  throw new Error(`${url} が起動しません`);
}

/**
 * 別の構成（環境変数）で動かすための、もう 1 組の Chroma・バックエンド（・画面）。
 * 起動時の環境変数で決まる状態（埋め込みのモデル・仮の AI の失敗・再起動）を確かめるときに使う。
 */
export class Stack {
  dir: string;
  procs: { chroma?: ChildProcess; backend?: ChildProcess; vite?: ChildProcess } = {};
  log = '';
  api!: APIRequestContext;
  port: number;
  chromaPort: number;
  vitePort?: number;
  /** system は shared/ports.ts の系統の番号（2 以上。テストごとに別にする）。withUi のときは画面も立てる */
  constructor(public name: string, system: number, withUi = false) {
    this.dir = path.join(TMP, name);
    this.port = portOf(system, 'backend');
    this.chromaPort = portOf(system, 'chroma');
    if (withUi) this.vitePort = portOf(system, 'frontend');
  }
  get url() { return `http://127.0.0.1:${this.port}`; }
  get webUrl() { return `http://localhost:${this.vitePort}`; }

  async start(extra: Record<string, string> = {}): Promise<this> {
    prepareDir(this.dir);
    for (const port of [this.port, this.chromaPort, ...(this.vitePort ? [this.vitePort] : [])]) {
      if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) throw new Error(`ポート ${port} が使われています（前のテストの残りかもしれません）`);
    }
    this.procs.chroma = spawn(process.execPath, [`${ROOT}/chroma.mjs`, 'run', '--host', '127.0.0.1', '--port', String(this.chromaPort), '--path', path.join(this.dir, 'vectordb')], { stdio: 'ignore', detached: true });
    await waitUrl(`http://127.0.0.1:${this.chromaPort}/api/v2/heartbeat`);
    await this.startBackend(extra);
    if (this.vitePort) {
      this.procs.vite = spawn(`${ROOT}/frontend/node_modules/.bin/vite`, [], { cwd: `${ROOT}/frontend`, env: { ...process.env, VITE_PORT: String(this.vitePort), API_TARGET: this.url }, stdio: 'ignore', detached: true });
      await waitUrl(this.webUrl);
    }
    this.api = await request.newContext({ baseURL: this.url });
    return this;
  }

  async startBackend(extra: Record<string, string> = {}): Promise<void> {
    const env = { ...process.env, ...backendEnv(this.dir, this.port, this.chromaPort, extra) };
    const p = spawn(`${ROOT}/backend/node_modules/.bin/tsx`, [`${ROOT}/backend/src/index.ts`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout?.on('data', (d) => { this.log += String(d); });
    p.stderr?.on('data', (d) => { this.log += String(d); });
    this.procs.backend = p;
    await waitUrl(`${this.url}/api/status`);
  }

  async stopBackend(): Promise<void> {
    const p = this.procs.backend;
    if (!p || p.exitCode !== null) return;
    await new Promise<void>((r) => { p.once('exit', () => r()); p.kill('SIGTERM'); });
  }

  /** バックエンドだけを、別の環境変数で起動し直す（DB と Chroma はそのまま） */
  async restartBackend(extra: Record<string, string> = {}): Promise<void> {
    await this.stopBackend();
    await this.startBackend(extra);
  }

  async stop(): Promise<void> {
    await this.api?.dispose();
    await this.stopBackend();
    // Chroma と Vite は、子のプロセスごと（プロセスグループで）止める。止まらなければ SIGKILL
    for (const p of [this.procs.vite, this.procs.chroma]) {
      if (!p || p.exitCode !== null || !p.pid) continue;
      const pid = p.pid;
      await new Promise<void>((r) => {
        const t = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* 止まっている */ } r(); }, 4000);
        p.once('exit', () => { clearTimeout(t); r(); });
        try { process.kill(-pid, 'SIGTERM'); } catch { r(); }
      });
    }
  }
}

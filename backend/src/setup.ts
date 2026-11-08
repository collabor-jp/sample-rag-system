import fs from 'node:fs';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { ENV_PATH } from './config.js';

// npm run setup：Anthropic と OpenAI の API キーを対話で尋ね、.env に書いて、接続を確かめる（FR-96）。
// キーの値は画面に出さない。標準入力が端末でないとき（テスト）は、1 行ずつ読む。

const KEYS: { key: string; label: string }[] = [
  { key: 'ANTHROPIC_API_KEY', label: 'Anthropic の API キー（LLM：Claude）' },
  { key: 'OPENAI_API_KEY', label: 'OpenAI の API キー（埋め込み）' },
];
const DEFAULTS: Record<string, string> = { EMBEDDING_PROVIDER: 'openai', EMBEDDING_MODEL: 'text-embedding-3-small' };

function readEnv(): Map<string, string> {
  const m = new Map<string, string>();
  if (!fs.existsSync(ENV_PATH)) return m;
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const x = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (x) m.set(x[1], x[2].replace(/^["']|["']$/g, ''));
  }
  return m;
}

function writeEnv(env: Map<string, string>): void {
  const lines = [...env].map(([k, v]) => `${k}=${v}`);
  fs.writeFileSync(ENV_PATH, `${lines.join('\n')}\n`, { mode: 0o600 });
}

const tty = !!process.stdin.isTTY;
let muted = false;
const out = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
const rl = readline.createInterface({ input: process.stdin, output: tty ? out : undefined, terminal: tty });
const lines: string[] = [];
const waiting: ((s: string) => void)[] = [];
rl.on('line', (l) => { const w = waiting.shift(); if (w) w(l); else lines.push(l); });
rl.on('close', () => { while (waiting.length) (waiting.shift() as (s: string) => void)(''); });

function ask(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  muted = true;
  return new Promise((resolve) => {
    const done = (s: string) => { muted = false; process.stdout.write('\n'); resolve(s.trim()); };
    const l = lines.shift();
    if (l !== undefined) done(l); else waiting.push(done);
  });
}

async function check(env: Map<string, string>): Promise<void> {
  if (process.env.SETUP_SKIP_CHECK === '1') {
    console.log('接続の確認：省きました（SETUP_SKIP_CHECK=1）');
    return;
  }
  try {
    await new Anthropic({ apiKey: env.get('ANTHROPIC_API_KEY') }).messages.create({
      model: 'claude-haiku-5-5', max_tokens: 16, messages: [{ role: 'user', content: '「OK」とだけ答えてください。' }],
    });
    console.log('Anthropic（LLM）の接続：OK');
  } catch (e) {
    console.log(`Anthropic（LLM）の接続：失敗（${e instanceof Anthropic.APIError ? `${e.constructor.name}: ${e.status ?? ''}` : (e as Error).name}）`);
  }
  try {
    await new OpenAI({ apiKey: env.get('OPENAI_API_KEY') }).embeddings.create({ model: env.get('EMBEDDING_MODEL') ?? 'text-embedding-3-small', input: '接続の確認' });
    console.log('OpenAI（埋め込み）の接続：OK');
  } catch (e) {
    console.log(`OpenAI（埋め込み）の接続：失敗（${e instanceof OpenAI.APIError ? `${e.constructor.name}: ${e.status ?? ''}` : (e as Error).name}）`);
  }
}

async function main(): Promise<void> {
  console.log(`接続の設定を ${ENV_PATH} に書きます。入力したキーは画面に表示しません。`);
  const env = readEnv();
  for (const [k, v] of Object.entries(DEFAULTS)) if (!env.has(k)) env.set(k, v);
  for (const { key, label } of KEYS) {
    const has = !!env.get(key);
    const v = await ask(has ? `${label}：設定済みです。そのまま使うときは Enter、入れ直すときは新しいキーを入力してください：` : `${label}を入力してください：`);
    if (v) env.set(key, v);
    else if (!has) console.log(`${label}が空のままです。後で npm run setup をもう一度実行してください。`);
  }
  writeEnv(env);
  console.log(`.env に書きました（${KEYS.map((k) => `${k.key}：${env.get(k.key) ? '設定あり' : '未設定'}`).join('、')}）。`);
  await check(env);
  rl.close();
}

main().catch((e) => {
  console.error(`設定に失敗しました（${(e as Error).name}）。`);
  process.exit(1);
});

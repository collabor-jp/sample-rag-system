import fs from 'node:fs';
import { ENV_PATH } from './config.js';

// .env の読み書き（npm run setup と SC-08 の両方から使う）。変えるキーの行だけを置き換え、ほかの行は残す。

export function readEnvFile(): Map<string, string> {
  const m = new Map<string, string>();
  if (!fs.existsSync(ENV_PATH)) return m;
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const x = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (x) m.set(x[1], x[2].replace(/^["']|["']$/g, ''));
  }
  return m;
}

export function writeEnvFile(env: Map<string, string>): void {
  const lines = [...env].map(([k, v]) => `${k}=${v}`);
  fs.writeFileSync(ENV_PATH, `${lines.join('\n')}\n`, { mode: 0o600 });
}

/** 指定したキーだけを書き換えて保存し、動いているプロセスにもすぐ反映する */
export function updateEnvFile(patch: Record<string, string>): void {
  const env = readEnvFile();
  for (const [k, v] of Object.entries(patch)) {
    env.set(k, v);
    process.env[k] = v;
  }
  writeEnvFile(env);
}

// Chroma を起動する（`node chroma.mjs run --host ... --port ... --path ...`）。
// chromadb 3.5.0 の `chroma` コマンドは、Windows の x64 で「Only ARM64 is supported」と止まる
// （x64 の部品 chromadb-js-bindings-win32-x64-msvc は入っているのに、判定が ARM64 しか通さない）。
// そこで Windows の x64 では部品を直接呼び、それ以外は chromadb の `chroma` コマンドに任せる。
import { createRequire } from 'node:module';
if (process.platform === 'win32' && process.arch === 'x64') {
  process.on('SIGINT', () => process.exit(0));
  createRequire(import.meta.url)('chromadb-js-bindings-win32-x64-msvc').cli(['chroma', ...process.argv.slice(2)]);
} else {
  await import(new URL('./node_modules/chromadb/dist/cli.mjs', import.meta.url).href);
}

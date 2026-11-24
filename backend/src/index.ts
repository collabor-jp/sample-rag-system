import express, { type NextFunction, type Request, type Response } from 'express';
import type { ApiErrorBody } from '../../shared/types.js';
import { CONFIG } from './config.js';
import { AppError } from './errors.js';
import { ensureDefaultSource } from './ingest.js';
import { recoverOnStartup } from './jobs.js';
import { ensureDefaultQuestionSet } from './questionSets.js';
import { MSG } from './messages.js';
import { routes } from './routes.js';
import { heartbeat } from './vector.js';

const app = express();
app.use(express.json({ limit: '1mb' }));

// ログには方法・パス・ステータス・時間だけを出す（質問や本文を出さない。docs/security.md 7.3）
app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    if (req.path === '/api/status' || req.path === '/api/jobs') return;
    console.log(`${req.method} ${req.path.startsWith('/api/documents/') && req.method === 'DELETE' ? '/api/documents/:docId' : req.path} ${res.statusCode} ${Date.now() - started}ms`);
  });
  next();
});

// 別のサイトが、担当のブラウザから裏で書き込みを送るのを断る（docs/security.md 7.1。AC-90）。Origin のない呼び出しは同じ PC の中から
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin && !LOCAL_ORIGIN.test(origin)) {
    res.status(403).json({ error: MSG.E51 } satisfies ApiErrorBody);
    return;
  }
  next();
});

app.use('/api', routes);
app.use('/api', (_req, res) => { res.status(404).json({ error: MSG.E06 } satisfies ApiErrorBody); });

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) } satisfies ApiErrorBody);
    return;
  }
  if (err instanceof SyntaxError) {
    res.status(400).json({ error: MSG.E02 } satisfies ApiErrorBody);
    return;
  }
  const e = err as Error & { kind?: string };
  if (e?.constructor?.name === 'AiError') {
    res.status(500).json({ error: e.message } satisfies ApiErrorBody);
    return;
  }
  console.error(`エラー：${e?.name ?? 'Error'}`, e?.stack?.split('\n').slice(1, 3).join(' '));
  res.status(500).json({ error: MSG.E09(e?.name ?? 'Error') } satisfies ApiErrorBody);
});

ensureDefaultSource();
ensureDefaultQuestionSet();
recoverOnStartup();
app.listen(CONFIG.port, '127.0.0.1', async () => {
  console.log(`バックエンド：http://127.0.0.1:${CONFIG.port}（AI：${CONFIG.aiProvider}）`);
  if (!(await heartbeat())) console.log(`Chroma（${CONFIG.chromaUrl}）に接続できません。npm run chroma で起動してください。`);
});

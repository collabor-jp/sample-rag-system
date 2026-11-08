import type { JobKind, JobRecord } from '../../shared/types.js';
import { now } from './dates.js';
import * as D from './db.js';
import { AiError, AppError, JobError } from './errors.js';
import { runEvaluation } from './eval.js';
import { JobCtx, recoverInterrupted, runIngest, runRebuild } from './ingest.js';
import { MSG } from './messages.js';
import { type PipelineDef, pipelineOf } from './pipelines/index.js';

// 処理（投入・作成・再計算・評価）は、すべてのパイプラインを通して 1 件ずつ、受け付けた順に実行する（BR-04）

let running = false;

export function enqueue(kind: JobKind, target: string, pipelineId: string | null, collectionId: string | null, total: number): JobRecord {
  const job = D.insertJob({ kind, target, pipelineId, collectionId, total: Math.max(1, total) });
  setImmediate(kick);
  return job;
}

export function kick(): void {
  if (running) return;
  const next = D.jobsWithStatus('待ち')[0];
  if (!next) return;
  running = true;
  run(next).finally(() => {
    running = false;
    setImmediate(kick);
  });
}

const log = (job: JobRecord, msg: string) => console.log(`[job ${job.jobId}] ${job.kind} ${msg}`);

async function run(job: JobRecord): Promise<void> {
  const started = Date.now();
  D.updateJob(job.jobId, { status: '実行中', startedAt: now() });
  log(job, '開始');
  const progress = (done: number, total: number) => D.updateJob(job.jobId, { done: Math.min(done, total), total: Math.max(1, total) });
  const ctx = new JobCtx(job.jobId);
  try {
    if (job.kind === '投入') {
      await runIngest(ctx, progress);
    } else if (job.kind === '作成' || job.kind === '再計算') {
      await runRebuild(ctx, job.collectionId as string, progress);
    } else {
      const p = pipelineOf(job.pipelineId ?? '') as PipelineDef;
      if (!p) throw new JobError(MSG.E06);
      await runEvaluation(job.jobId, p, job.collectionId as string, progress);
    }
    await ctx.commit();
    const cur = D.getJob(job.jobId) as JobRecord;
    D.updateJob(job.jobId, { status: '完了', done: cur.total, finishedAt: now() });
    log(job, `完了（${Math.round((Date.now() - started) / 1000)} 秒・LLM ${ctx.meter.calls} 回）`);
  } catch (e) {
    await ctx.rollback().catch((err) => console.error(`[job ${job.jobId}] 取り消しに失敗：${(err as Error).name}`));
    D.failRunsOfJob(job.jobId);
    const message = e instanceof AiError || e instanceof JobError || e instanceof AppError ? e.message : MSG.E09((e as Error).name || 'Error');
    D.updateJob(job.jobId, { status: '失敗', message, finishedAt: now() });
    // ログにはエラーの種類だけを出す（本文・キーを出さない）
    log(job, `失敗（${e instanceof AiError ? `AI:${e.kind}` : (e as Error).name}）`);
    if (!(e instanceof AiError || e instanceof JobError || e instanceof AppError)) console.error((e as Error).stack?.split('\n').slice(0, 3).join('\n'));
  }
}

/** 起動のときに、実行中だった処理を「失敗」にする（MSG-E43） */
export function recoverOnStartup(): void {
  for (const j of D.jobsWithStatus('実行中')) {
    recoverInterrupted(j.jobId);
    D.failRunsOfJob(j.jobId);
    D.updateJob(j.jobId, { status: '失敗', message: MSG.E43, finishedAt: now() });
  }
  setImmediate(kick);
}

export const hasActiveJobs = () => D.jobsWithStatus('実行中').length + D.jobsWithStatus('待ち').length > 0;

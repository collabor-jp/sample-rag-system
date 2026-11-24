import type { JobKind, JobRecord } from '../../shared/types.js';
import { now } from './dates.js';
import * as D from './db.js';
import { AiError, AppError, JobError, maskSecrets } from './errors.js';
import { runEvaluation } from './eval.js';
import { runGenerate } from './questionSets.js';
import { JobCtx, recoverInterrupted, runIngest, runRebuild } from './ingest.js';
import { MSG } from './messages.js';
import { type PipelineDef, pipelineOf } from './pipelines/index.js';

// 処理（投入・作成・再計算・評価）は、すべてのパイプラインを通して 1 件ずつ、受け付けた順に実行する（BR-04）

let running = false;

/** api は受け付けた API のメソッドとパス（処理のログの最初の行。FR-73） */
export function enqueue(kind: JobKind, target: string, pipelineId: string | null, collectionId: string | null, total: number, api: string, sourceId: number | null = null,
  extra: { questionSetId?: number; questionParamsJson?: string } = {}): JobRecord {
  const job = D.insertJob({ kind, target, pipelineId, collectionId, sourceId, questionSetId: extra.questionSetId ?? null, questionParamsJson: extra.questionParamsJson ?? null, total: Math.max(1, total) });
  D.insertJobLog(job.jobId, 'INFO', `受付 ${api}（処理 ${job.jobId}・${kind}・${target}）`);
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
  ctx.log('開始');
  try {
    if (job.kind === '投入') {
      await runIngest(ctx, progress, job.sourceId);
    } else if (job.kind === '作成' || job.kind === '再計算') {
      await runRebuild(ctx, job.collectionId as string, progress);
    } else if (job.kind === '質問の作成') {
      await runGenerate(job.questionParamsJson ?? '{}', progress, (t, l) => ctx.log(t, l), ctx.meter);
    } else {
      const p = pipelineOf(job.pipelineId ?? '') as PipelineDef;
      if (!p || job.questionSetId === null) throw new JobError(MSG.E06);
      await runEvaluation(job.jobId, p, job.collectionId as string, job.questionSetId, progress, (t, l) => ctx.log(t, l));
    }
    const saved = ctx.savedCount;
    await ctx.commit();
    const cur = D.getJob(job.jobId) as JobRecord;
    D.updateJob(job.jobId, { status: '完了', done: cur.total, finishedAt: now() });
    const sec = Math.round((Date.now() - started) / 1000);
    log(job, `完了（${sec} 秒・LLM ${ctx.meter.calls} 回）`);
    if (job.kind === '評価' || job.kind === '質問の作成') ctx.log(`完了 ${sec} 秒・LLM ${ctx.meter.calls} 回`);
    // チャンクが 0 件で終わると、画面では成功と見分けにくいので警告にする（B-052）
    else ctx.log(`完了 チャンク ${saved} 件・${sec} 秒・埋め込み ${ctx.meter.embedCalls} 回・LLM ${ctx.meter.calls} 回`, saved ? 'INFO' : 'WARN');
  } catch (e) {
    const rolledBack = await ctx.rollback().then(() => true, (err) => { console.error(`[job ${job.jobId}] 取り消しに失敗：${(err as Error).name}`); return false; });
    D.failRunsOfJob(job.jobId);
    const message = e instanceof AiError || e instanceof JobError || e instanceof AppError ? e.message : MSG.E09((e as Error).name || 'Error');
    D.updateJob(job.jobId, { status: '失敗', message, finishedAt: now() });
    logFailure(ctx, e, message, rolledBack);
    // ログにはエラーの種類だけを出す（本文・キーを出さない）
    log(job, `失敗（${e instanceof AiError ? `AI:${e.kind}` : (e as Error).name}）`);
    if (!(e instanceof AiError || e instanceof JobError || e instanceof AppError)) console.error((e as Error).stack?.split('\n').slice(0, 3).join('\n'));
  }
}

/** 失敗の行（MSG の文・もとのエラー・スタックトレース）を処理のログに書く。キーは maskSecrets で伏せ字にする */
function logFailure(ctx: JobCtx, e: unknown, message: string, rolledBack: boolean): void {
  ctx.log(`失敗 ${message}`, 'ERROR');
  const src = e instanceof AiError && e.original instanceof Error ? e.original : e instanceof Error ? e : null;
  if (src) {
    if (src !== e) ctx.log(`${src.name}: ${src.message}`, 'ERROR');
    for (const line of (src.stack ?? '').split('\n').slice(1, 21)) if (line.trim()) ctx.log(line.trim(), 'STACK');
  }
  if (rolledBack) ctx.log('取り消し この処理で変えたデータを、処理の前に戻しました');
  else ctx.log('取り消しに失敗しました（バックエンドのログを確かめてください）', 'ERROR');
}

/** 起動のときに、実行中だった処理を「失敗」にする（MSG-E43） */
export function recoverOnStartup(): void {
  for (const j of D.jobsWithStatus('実行中')) {
    recoverInterrupted(j.jobId);
    D.failRunsOfJob(j.jobId);
    D.updateJob(j.jobId, { status: '失敗', message: MSG.E43, finishedAt: now() });
    D.insertJobLog(j.jobId, 'ERROR', `失敗 ${maskSecrets(MSG.E43)}`);
  }
  setImmediate(kick);
}

export const hasActiveJobs = () => D.jobsWithStatus('実行中').length + D.jobsWithStatus('待ち').length > 0;

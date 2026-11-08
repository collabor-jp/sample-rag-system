import { useEffect, useState } from 'react';
import type { JobView, PipelineRowView } from '../../../shared/types';
import { api, qs } from '../api';
import { Pill, jobCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { clock } from '../format';

/** SC-04 処理ステータス（Main.dc.html 598〜627 行） */
export function JobsScreen({ ctx }: { ctx: Ctx }) {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [pipelines, setPipelines] = useState<PipelineRowView[]>([]);
  const { jobKind, jobPipeline } = ctx.nav;

  useEffect(() => { api.get<PipelineRowView[]>('/api/pipelines').then(setPipelines).catch(ctx.err); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.get<JobView[]>(`/api/jobs${qs({ kind: jobKind, pipelineId: jobPipeline })}`).then(setJobs).catch(ctx.err);
  }, [jobKind, jobPipeline, ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>処理ステータス</h2>
        <p style={{ margin: 0, fontSize: 13, color: '#55585F' }}>投入・作成・再計算・評価は、すべてのパイプラインを通して 1 件ずつ順に実行します。実行中は自動で更新します。</p>
      </div>
      <div className="card tblbox">
        <div style={{ padding: '16px 20px 8px', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <h3 style={{ margin: '0 auto 0 0', fontSize: 15 }}>処理の一覧（<span data-testid="jobs-count">{jobs.length}</span> 件）</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="jk">種類</label>
            <select id="jk" className="field" style={{ minHeight: 40, minWidth: 140 }} value={jobKind} onChange={(e) => ctx.setNav({ jobKind: e.target.value })} data-testid="job-kind-filter">
              {[['', 'すべて'], ['投入', '投入'], ['作成', '作成'], ['再計算', '再計算'], ['評価', '評価']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="jm">パイプライン</label>
            <select id="jm" className="field" style={{ minHeight: 40, minWidth: 220 }} value={jobPipeline} onChange={(e) => ctx.setNav({ jobPipeline: e.target.value })} data-testid="job-pipeline-filter">
              <option value="">すべて</option>
              {pipelines.map((p) => <option key={p.pipelineId} value={p.pipelineId}>{p.no} {p.name}</option>)}
            </select></div>
        </div>
        <table className="tbl">
          <thead><tr><th>受付日時</th><th>種類</th><th>対象</th><th>状態</th><th>進み具合</th><th>開始</th><th>終了</th><th>エラー</th></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.jobId} data-testid="jobs-row" data-kind={j.kind} data-status={j.status}>
                <td className="mono">{j.createdAt}</td><td>{j.kind}</td><td style={{ minWidth: 160 }}>{j.target}</td>
                <td><Pill cls={jobCls(j.status)}>{j.status}</Pill></td>
                <td style={{ minWidth: 180 }}><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className={j.status === '失敗' ? 'bar bar-err' : 'bar'} style={{ flex: 1 }}><div style={{ width: `${j.progressPct}%` }} /></div>
                  <span className="num" style={{ fontSize: 12, minWidth: 44 }} data-testid="job-progress">{j.done}/{j.total}</span></div></td>
                <td className="mono">{clock(j.startedAt)}</td><td className="mono">{clock(j.finishedAt)}</td>
                <td style={{ minWidth: 240, color: '#8E1C16', lineHeight: 1.5 }} data-testid="job-error">{j.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

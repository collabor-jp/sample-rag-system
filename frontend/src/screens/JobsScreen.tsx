import { Fragment, useEffect, useState } from 'react';
import type { JobView, PipelineRowView } from '../../../shared/types';
import { api, qs } from '../api';
import { JobLog } from '../components/JobLog';
import { Pill, jobCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { clock } from '../format';

/** SC-04 処理（Main.dc.html 831〜866 行） */
export function JobsScreen({ ctx }: { ctx: Ctx }) {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [pipelines, setPipelines] = useState<PipelineRowView[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const { jobKind, jobPipeline } = ctx.nav;

  useEffect(() => {
    Promise.all([api.get<PipelineRowView[]>('/api/pipelines'), api.get<PipelineRowView[]>('/api/custom-pipelines')]).then(([a, b]) => setPipelines([...a, ...b])).catch(ctx.err);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.get<JobView[]>(`/api/jobs${qs({ kind: jobKind, pipelineId: jobPipeline })}`).then(setJobs).catch(ctx.err);
  }, [jobKind, jobPipeline, ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div className="card tblbox sticky-head">
        <div style={{ padding: '16px 20px 8px', display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'center' }}>
          <h3 style={{ margin: '0 auto 0 0', fontSize: 15 }}>処理の一覧（<span data-testid="jobs-count">{jobs.length}</span> 件）</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><label className="lbl" htmlFor="jk">種類</label>
            <select id="jk" className="field" style={{ height: 46, paddingTop: 0, paddingBottom: 0, minWidth: 140 }} value={jobKind} onChange={(e) => ctx.setNav({ jobKind: e.target.value })} data-testid="job-kind-filter">
              {[['', 'すべて'], ['投入', '投入'], ['作成', '作成'], ['再計算', '再計算'], ['評価', '評価'], ['質問の作成', '質問の作成']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><label className="lbl" htmlFor="jm">パイプライン</label>
            <select id="jm" className="field" style={{ height: 46, paddingTop: 0, paddingBottom: 0, minWidth: 220 }} value={jobPipeline} onChange={(e) => ctx.setNav({ jobPipeline: e.target.value })} data-testid="job-pipeline-filter">
              <option value="">すべて</option>
              {pipelines.map((p) => <option key={p.pipelineId} value={p.pipelineId}>{p.no} {p.name}</option>)}
            </select></div>
        </div>
        <table className="tbl">
          <thead><tr><th>受付日時</th><th>種類</th><th>対象</th><th>状態</th><th>進み具合</th><th>開始</th><th>終了</th><th>エラー</th></tr></thead>
          <tbody>
            {jobs.map((j) => { const open = openId === j.jobId; return (
              <Fragment key={j.jobId}>
              <tr className={open ? 'row-on' : ''} data-testid="jobs-row" data-kind={j.kind} data-status={j.status} data-job-id={j.jobId}>
                <td className="mono" style={{ minWidth: 170 }}><button className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  onClick={() => setOpenId(open ? null : j.jobId)} aria-expanded={open} aria-label={`処理 ${j.jobId} のログを${open ? '閉じる' : '開く'}`} data-testid="job-toggle">
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={open ? 'M1 5h8' : 'M1 5h8M5 1v8'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>{j.createdAt}</button></td><td>{j.kind}</td><td style={{ minWidth: 160 }}>{j.target}</td>
                <td><Pill cls={jobCls(j.status)}>{j.status}</Pill></td>
                <td style={{ minWidth: 180 }}><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className={j.status === '失敗' ? 'bar bar-err' : 'bar'} style={{ flex: 1 }}><div style={{ width: `${j.progressPct}%` }} /></div>
                  <span className="num" style={{ fontSize: 12, minWidth: 44 }} data-testid="job-progress">{j.done}/{j.total}</span></div></td>
                <td className="mono">{clock(j.startedAt)}</td><td className="mono">{clock(j.finishedAt)}</td>
                <td style={{ minWidth: 240, color: '#7E2A12', lineHeight: 1.5 }} data-testid="job-error">{j.message}</td>
              </tr>
              {open && <tr className="row-detail"><td colSpan={8} style={{ padding: 0, background: '#F4F7F5', borderBottom: '2px solid #C5D6D2' }}><JobLog jobId={j.jobId} status={j.status} onError={ctx.err} /></td></tr>}
              </Fragment>
            ); })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

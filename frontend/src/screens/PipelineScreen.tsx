import { Fragment, useEffect, useState } from 'react';
import type { PipelineDetailView, PipelineRowView, StageCell, StatusView } from '../../../shared/types';
import { api, qs } from '../api';
import { Pill, readyCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { pct } from '../format';
import { PipelineViewScreen } from './PipelineViewScreen';

function selectionsQuery(sel: Record<string, string>): string {
  return Object.entries(sel).map(([p, c]) => `${p}:${c}`).join(',');
}

function Comp({ c }: { c: StageCell }) {
  return <span className={c.changed ? 'comp comp-chg' : 'comp'} data-changed={c.changed ? '1' : '0'}>{c.value}</span>;
}

/** SC-01 パイプライン（Main.dc.html 247〜309 行）。明細から SC-02 を開く */
export function PipelineScreen({ ctx }: { ctx: Ctx }) {
  const { detail, selections, view } = ctx.nav;
  const [rows, setRows] = useState<PipelineRowView[]>([]);
  const [dm, setDm] = useState<PipelineDetailView | null>(null);
  const [busy, setBusy] = useState(false);

  const loadRows = async () => {
    try { setRows(await api.get<PipelineRowView[]>(`/api/pipelines${qs({ selections: selectionsQuery(selections) })}`)); } catch (e) { ctx.err(e); }
  };
  const loadDetail = async () => {
    if (!detail) { setDm(null); return; }
    try { setDm(await api.get<PipelineDetailView>(`/api/pipelines/${encodeURIComponent(detail)}${qs({ collectionId: selections[detail] })}`)); } catch (e) { ctx.err(e); }
  };
  useEffect(() => { void loadRows(); }, [selectionsQuery(selections), ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void loadDetail(); }, [detail, detail ? selections[detail] : '', ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (view && detail && dm) return <PipelineViewScreen ctx={ctx} detail={dm} onChanged={() => { void loadDetail(); }} />;

  const use = async () => {
    if (!dm) return;
    setBusy(true);
    try {
      await api.put<StatusView>('/api/settings/active-pipeline', { pipelineId: dm.pipelineId, collectionId: dm.collectionId });
      ctx.ok(`パイプラインを「${dm.name}」に切り替えました。`);
      ctx.refreshStatus();
      await Promise.all([loadRows(), loadDetail()]);
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };

  return (
    <section style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 24px', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#5E554A' }}><span className="comp comp-chg" style={{ minWidth: 0, padding: '3px 8px' }}>色付き</span>＝前提のパイプラインから変えたところ</span>
      </div>
      {/* 見出しと番号・パイプライン名の列を固定し、表の中だけで縦横にスクロールする（.tbl-freeze） */}
      <div className="card tblbox" style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto' }} data-testid="pipeline-table-box">
        <table className="tbl tbl-freeze">
          <thead>
            <tr><th rowSpan={2} className="fz1" style={{ verticalAlign: 'bottom' }}>番号</th><th rowSpan={2} className="fz2" style={{ verticalAlign: 'bottom' }}>パイプライン名</th>
              <th colSpan={4} style={{ textAlign: 'center', borderLeft: '1px solid #DDD6CA', color: '#2B2620' }}>蓄積フェーズ<span style={{ fontWeight: 400, color: '#5E554A' }}>（文書を登録するとき）</span></th>
              <th colSpan={5} style={{ textAlign: 'center', borderLeft: '1px solid #DDD6CA', borderRight: '1px solid #DDD6CA', color: '#2B2620' }}>推論フェーズ<span style={{ fontWeight: 400, color: '#5E554A' }}>（質問から回答を生成するとき）</span></th>
              <th rowSpan={2} style={{ verticalAlign: 'bottom' }}>前提のパイプライン</th><th rowSpan={2} style={{ verticalAlign: 'bottom' }}>準備</th><th rowSpan={2} className="num" style={{ verticalAlign: 'bottom' }}>正答率</th></tr>
            <tr><th style={{ borderLeft: '1px solid #DDD6CA' }}>読み込み</th><th>分割</th><th>索引</th><th>コレクション</th><th style={{ borderLeft: '1px solid #DDD6CA' }}>振り分け</th><th>絞り込み</th><th>候補の取得</th><th>採点し直し</th><th style={{ borderRight: '1px solid #DDD6CA' }}>渡す文脈</th></tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const open = detail === m.pipelineId;
              return (
                <Fragment key={m.pipelineId}>
                  <tr className={m.isActive ? 'row-on' : ''} data-testid={`pipeline-row-${m.pipelineId}`} data-active={m.isActive ? '1' : '0'}>
                    <td className="mono fz1" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><strong>{m.no}</strong></td>
                    <td className="fz2" style={{ verticalAlign: 'top', minWidth: 190 }}>
                      <button type="button" className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left', fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        onClick={() => ctx.setNav({ detail: open ? null : m.pipelineId, view: null })} aria-expanded={open}
                        aria-label={`${m.name}${open ? ' の明細を閉じる' : ' の明細を開く'}`} data-testid={`pipeline-toggle-${m.pipelineId}`}>
                        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={open ? 'M1 5h8' : 'M1 5h8M5 1v8'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>{m.name}</button>
                      <div style={{ paddingLeft: 18, marginTop: 2, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
                        <span className="mono" style={{ color: '#5E554A' }}>{m.pipelineId}</span>
                        {m.isActive && <Pill cls="b-info">使用中</Pill>}
                      </div>
                    </td>
                    {[m.load, m.split, m.index].map((c, i) => <td key={i} style={{ verticalAlign: 'top', padding: '8px 6px' }}><Comp c={c} /></td>)}
                    <td style={{ verticalAlign: 'top', padding: '8px 6px', minWidth: 150 }}>
                      {m.canSelectCollection ? (
                        <select className="field mono" style={{ minHeight: 34, padding: '4px 8px', fontSize: 12, width: '100%' }} value={m.collectionId}
                          aria-label="使うコレクション" data-testid={`collection-select-${m.pipelineId}`}
                          onChange={(e) => ctx.setNav({ selections: { ...selections, [m.pipelineId]: e.target.value } })}>
                          {m.collectionOptions.map((o) => <option key={o.collectionId} value={o.collectionId} disabled={o.disabled}>{o.label}</option>)}
                        </select>
                      ) : <span className="mono" style={{ fontSize: 12, color: '#433B32' }}>{m.collectionId || '—'}</span>}
                    </td>
                    {[m.route, m.filter, m.retrieve, m.rerank, m.context].map((c, i) => <td key={i} style={{ verticalAlign: 'top', padding: '8px 6px' }}><Comp c={c} /></td>)}
                    <td className="mono" style={{ verticalAlign: 'top', color: '#5E554A' }}>{m.baseId ?? '—'}</td>
                    <td style={{ verticalAlign: 'top' }}><Pill cls={readyCls(m.readiness)} testId="pipeline-ready">{m.readiness}</Pill></td>
                    <td className="num" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }} data-testid="pipeline-accuracy">{m.accuracy === null ? '未評価' : pct(m.accuracy)}</td>
                  </tr>
                  {open && dm && dm.pipelineId === m.pipelineId && (
                    <tr className="row-detail" data-testid="pipeline-detail"><td colSpan={14} style={{ padding: 0, background: '#F4F7F5', borderBottom: '2px solid #C5D6D2' }}>
                      <div style={{ padding: '16px 20px 20px', display: 'flex', flexWrap: 'wrap', gap: '12px 24px', alignItems: 'flex-start' }}>
                        <div style={{ flex: '1 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <p style={{ margin: 0, fontSize: 14, color: '#433B32', lineHeight: 1.6, maxWidth: 820 }}>{dm.description}</p>
                          {dm.ancestors.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 6px', alignItems: 'center', fontSize: 12, color: '#5E554A' }}>
                              <span className="lbl" style={{ marginRight: 4 }}>前提までの積み上げ</span>
                              {dm.ancestors.map((a) => (
                                <span key={a} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  <button type="button" className="btn-link mono" style={{ fontSize: 12, minHeight: 28 }} onClick={() => ctx.setNav({ detail: a, view: null })}>{a}</button><span aria-hidden="true">→</span></span>
                              ))}
                              <span>前提</span>
                            </div>
                          )}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 8px', alignItems: 'center' }}>
                            <span className="lbl" style={{ marginRight: 4 }}>必要なコレクション</span>
                            {dm.neededCollections.length === 0 && <span style={{ fontSize: 12, color: '#5E554A' }}>振り分け先のパイプラインのコレクションを使う</span>}
                            {dm.neededCollections.map((c) => (
                              <span key={c.collectionId} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 6px 4px 10px', border: '1px solid #DDD6CA', borderRadius: 999, background: '#FFFDF9' }}>
                                <span className="mono" style={{ fontWeight: 700 }}>{c.collectionId}</span><span style={{ fontSize: 11, color: '#5E554A' }}>{c.kindLabel}</span>
                                <Pill cls={readyCls(c.readiness)}>{c.readiness}</Pill></span>
                            ))}
                          </div>
                        </div>
                        <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
                            {dm.canUse && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => { void use(); }} data-testid="use-pipeline">このパイプラインを使う</button>}
                            <button type="button" className="btn btn-sm" onClick={() => ctx.setNav({ view: 'eval' })} data-testid="open-eval">評価の結果</button>
                            <button type="button" className="btn btn-sm" onClick={() => ctx.setNav({ view: 'ask' })} data-testid="open-ask">質問する</button>
                            <button type="button" className="btn btn-sm" onClick={() => ctx.goto('jobs', { jobPipeline: dm.pipelineId, jobKind: '' })} data-testid="open-jobs">処理ステータス</button>
                            <button type="button" className="btn btn-sm" onClick={() => ctx.goto('coll')} data-testid="open-coll">コレクション</button>
                          </div>
                          {dm.blockedReason && <span style={{ fontSize: 12, color: '#7E2A12', maxWidth: 420, lineHeight: 1.5, textAlign: 'right' }} data-testid="blocked-reason">{dm.blockedReason}</span>}
                        </div>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

import { Fragment } from 'react';
import type { PipelineDetailView, PipelineRowView, StageCell } from '../../../shared/types';
import { pct } from '../format';
import { Pill, readyCls } from './ui';

function Comp({ c }: { c: StageCell }) {
  return <span className={c.changed ? 'comp comp-chg' : 'comp'} data-changed={c.changed ? '1' : '0'}>{c.value}</span>;
}

const td = { verticalAlign: 'top', padding: '8px 6px' } as const;

/** 表の段（既定のパイプライン／独自のパイプライン）。行がないときは empty を出す */
export interface PipelineGroup { key: 'builtin' | 'custom'; title: string; note: string; rows: PipelineRowView[]; empty?: string }

/** 段の区切りの行（Main.dc.html 349・382 行） */
function GroupRow({ g }: { g: PipelineGroup }) {
  return (
    <tr className="row-group" data-testid={`pipeline-group-${g.key}`}><td colSpan={13} style={{ padding: 0, background: '#F1EDE5', borderBottom: '1px solid #DDD6CA' }}>
      <div className="stick-l" style={{ padding: '8px 12px', display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'baseline' }}>
        <strong style={{ fontSize: 13, color: '#2B2620' }}>{g.title}</strong><span style={{ fontSize: 12, color: '#5E554A' }}>{g.note}</span></div>
    </td></tr>
  );
}

/**
 * パイプラインの表（SC-01・SC-07。Main.dc.html 342〜421 行）。既定のパイプラインと独自のパイプラインを、区切りの行で 2 段に分けて 1 つの表に出す。
 * 左の番号・パイプライン名と右のステータス・正答率は固定し、横に送って動くのは蓄積フェーズと推論フェーズだけ。
 * 明細は表の見えている幅に固定する（.stick-l）。必要なコレクションと［削除］は独自のパイプラインの明細だけに出す
 */
export function PipelineTable({ groups, detail, dm, onToggle, onEval, onAsk, onDelete }: {
  groups: PipelineGroup[]; detail: string | null; dm: PipelineDetailView | null; onToggle: (id: string) => void;
  onEval: () => void; onAsk: () => void; onDelete: () => void;
}) {
  return (
    <div className="card tblbox" style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto' }} data-testid="pipeline-table-box">
      <table className="tbl tbl-freeze">
        <thead>
          <tr><th rowSpan={2} className="fz1" style={{ verticalAlign: 'bottom' }}>番号</th><th rowSpan={2} className="fz2" style={{ verticalAlign: 'bottom' }}>パイプライン名</th>
            <th colSpan={4} style={{ textAlign: 'center', borderLeft: '1px solid #DDD6CA', color: '#2B2620' }}>蓄積フェーズ<span style={{ fontWeight: 400, color: '#5E554A' }}>（文書を登録するとき）</span></th>
            <th colSpan={5} style={{ textAlign: 'center', borderLeft: '1px solid #DDD6CA', borderRight: '1px solid #DDD6CA', color: '#2B2620' }}>推論フェーズ<span style={{ fontWeight: 400, color: '#5E554A' }}>（質問から回答を生成するとき）</span></th>
            <th rowSpan={2} className="fr2" style={{ verticalAlign: 'bottom' }}>ステータス</th><th rowSpan={2} className="num fr1" style={{ verticalAlign: 'bottom' }}>正答率</th></tr>
          <tr><th style={{ borderLeft: '1px solid #DDD6CA' }}>読み込み</th><th>分割</th><th>索引</th><th>コレクション</th><th style={{ borderLeft: '1px solid #DDD6CA' }}>振り分け</th><th>絞り込み</th><th>候補の取得</th><th>採点し直し</th><th style={{ borderRight: '1px solid #DDD6CA' }}>渡す文脈</th></tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              <GroupRow g={g} />
              {g.rows.length === 0 && g.empty && (
                <tr data-testid="custom-empty"><td colSpan={13} style={{ padding: 0 }}><div className="stick-l" style={{ padding: '14px 20px', fontSize: 13, color: '#5E554A' }}>{g.empty}</div></td></tr>
              )}
              {g.rows.map((m) => {
                const open = detail === m.pipelineId;
                const custom = m.isCustom;
                return (
                  <Fragment key={m.pipelineId}>
                    <tr data-testid={`pipeline-row-${m.pipelineId}`}>
                      <td className="mono fz1" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><strong>{m.no}</strong></td>
                      <td className="fz2" style={{ verticalAlign: 'top', minWidth: 190 }}>
                        <button type="button" className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left', fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                          onClick={() => onToggle(m.pipelineId)} aria-expanded={open}
                          aria-label={`${m.name}${open ? ' の明細を閉じる' : ' の明細を開く'}`} data-testid={`pipeline-toggle-${m.pipelineId}`}>
                          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={open ? 'M1 5h8' : 'M1 5h8M5 1v8'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>{m.name}</button>
                        <div style={{ paddingLeft: 18, marginTop: 2 }}><span className="mono" style={{ color: '#5E554A' }}>{m.pipelineId}</span></div>
                      </td>
                      {[m.load, m.split, m.index].map((c, i) => <td key={i} style={td}><Comp c={c} /></td>)}
                      <td style={{ ...td, minWidth: 110 }}><span className={m.collectionChanged ? 'comp comp-chg' : 'comp'} data-testid="pipeline-collection" data-changed={m.collectionChanged ? '1' : '0'}><span className="mono">{m.collectionId || '—'}</span></span></td>
                      {[m.route, m.filter, m.retrieve, m.rerank, m.context].map((c, i) => <td key={i} style={td}><Comp c={c} /></td>)}
                      <td className="fr2" style={{ verticalAlign: 'top' }}><Pill cls={readyCls(m.readiness)} testId="pipeline-ready">{m.readiness}</Pill></td>
                      <td className="num fr1" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }} data-testid="pipeline-accuracy">{m.accuracy === null ? '未評価' : pct(m.accuracy)}</td>
                    </tr>
                    {open && dm && dm.pipelineId === m.pipelineId && (
                      <tr className="row-detail" data-testid="pipeline-detail"><td colSpan={13} style={{ padding: 0, background: '#F4F7F5', borderBottom: '2px solid #C5D6D2' }}>
                        <div className="stick-l" style={{ padding: '16px 20px 20px', display: 'flex', flexWrap: 'wrap', gap: '12px 24px', alignItems: 'flex-start' }}>
                          <div style={{ flex: '1 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <p style={{ margin: 0, fontSize: 14, color: '#433B32', lineHeight: 1.6, maxWidth: 820 }}>{dm.description}
                              {dm.baseId && <> <span className="badge b-info" style={{ marginLeft: 4, verticalAlign: 1 }} data-testid="base-pill">前提 <span className="mono" style={{ fontWeight: 700 }}>{dm.baseId}</span></span></>}</p>
                            {custom && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 8px', alignItems: 'center' }} data-testid="needed-collections">
                                <span className="lbl" style={{ marginRight: 4 }}>必要なコレクション</span>
                                {dm.neededCollections.map((c) => (
                                  <span key={c.collectionId} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 6px 4px 10px', border: '1px solid #DDD6CA', borderRadius: 999, background: '#FFFDF9' }}>
                                    <span className="mono" style={{ fontWeight: 700 }}>{c.collectionId}</span><span style={{ fontSize: 11, color: '#5E554A' }}>{c.kindLabel}</span>
                                    <Pill cls={readyCls(c.readiness)}>{c.readiness}</Pill></span>
                                ))}
                              </div>
                            )}
                          </div>
                          <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
                              <button type="button" className="btn btn-sm" onClick={onEval} data-testid="open-eval">評価の結果</button>
                              <button type="button" className="btn btn-sm" onClick={onAsk} data-testid="open-ask">質問する</button>
                              {custom && dm.canDelete && <button type="button" className="btn btn-sm btn-danger" onClick={onDelete} data-testid="delete-pipeline">削除</button>}
                            </div>
                            {dm.blockedReason && <span style={{ fontSize: 12, color: '#7E2A12', maxWidth: 420, lineHeight: 1.5, textAlign: 'right' }} data-testid="blocked-reason">{dm.blockedReason}</span>}
                            {custom && dm.evaluated && <span style={{ fontSize: 12, color: '#5E554A' }} data-testid="evaluated-note">評価したので削除できません。</span>}
                          </div>
                        </div>
                      </td></tr>
                    )}
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

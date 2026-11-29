import { Fragment, useEffect, useState } from 'react';
import type { CompareDetail, CompareQuestionCell, ComparisonView, QuestionSetListView } from '../../../shared/types';
import { api, qs } from '../api';
import { Segment } from '../components/ui';
import type { Ctx } from '../ctx';
import { dec2, num, pct, sec, times } from '../format';
import { QuestionSetCard, QuestionSetDetail } from './QuestionSetPanel';

// 比べるパイプラインの色（Main.dc.html のスクリプト 1191 行の PAL）
const PAL = ['#2F6F69', '#B5562E', '#6E8B2B', '#C99400', '#8C5A7A', '#6B4A2E'];
const MAX_SELECT = 6;
const keyOf = (p: { pipelineId: string; collectionId: string }) => `${p.pipelineId}:${p.collectionId}`;

function YAxis({ h }: { h: number }) {
  const step = (h - 0) / 4;
  return (
    <div style={{ position: 'relative', height: h, fontSize: 11, color: '#5E554A', fontFamily: "'M PLUS 1p', sans-serif" }}>
      {['100%', '75%', '50%', '25%', '0%'].map((l, i) => <span key={l} style={{ position: 'absolute', right: 0, top: i * step - 7 }}>{l}</span>)}
    </div>
  );
}
function Grid() {
  return (
    <div aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', pointerEvents: 'none' }}>
      {[0, 1, 2, 3].map((i) => <div key={i} style={{ borderTop: '1px solid #E9E4DA' }} />)}<div style={{ borderTop: '1px solid #B5AB9B' }} />
    </div>
  );
}

/** 開いた指標の行の、パイプラインの列のピル（FR-102） */
function detailPill(d: CompareDetail, c: CompareQuestionCell): { label: string; cls: string } {
  if (d === 'correct') return c.correct ? { label: '正答', cls: 'badge b-ok' } : { label: '誤答', cls: 'badge b-err' };
  if (d === 'recall') {
    if (c.recallPct === null) return { label: '—', cls: 'badge b-mute' };
    return c.recallPct >= 100 ? { label: '取得', cls: 'badge b-ok' } : c.recallPct <= 0 ? { label: '取れず', cls: 'badge b-err' } : { label: `一部 ${c.recallPct}%`, cls: 'badge b-mute' };
  }
  if (c.rank === null) return { label: '圏外', cls: 'badge b-err' };
  return { label: `${c.rank} 位`, cls: c.rank === 1 ? 'badge b-ok' : 'badge b-mute' };
}

/** SC-03 パイプラインの評価：評価セット（B-057）・パイプラインの評価・パイプラインの評価を比較 */
export function CompareScreen({ ctx }: { ctx: Ctx }) {
  const [cv, setCv] = useState<ComparisonView | null>(null);
  const [cmp, setCmp] = useState<ComparisonView | null>(null);
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [list, setList] = useState<QuestionSetListView | null>(null);
  const [listTick, setListTick] = useState(0);
  const [evView, setEvView] = useState<'table' | 'chart'>('table');
  const [cmpView, setCmpView] = useState<'table' | 'chart'>('table');
  const keys = ctx.nav.compareKeys;
  const qsId = ctx.nav.questionSetId;
  const cmpQsId = ctx.nav.compareQuestionSetId;
  const reload = () => setListTick((t) => t + 1);

  useEffect(() => { api.get<QuestionSetListView>('/api/question-sets').then(setList).catch(ctx.err); }, [ctx.tick, listTick]); // eslint-disable-line react-hooks/exhaustive-deps
  // 2 つのカードは評価セットを別々に選ぶので、カードごとに取る（B-069）
  useEffect(() => {
    api.get<ComparisonView>(`/api/comparison${qs({ questionSetId: qsId })}`).then(setCv).catch((e) => {
      // 選んでいた評価セットを消したときは、既定のものに戻す
      if (qsId !== null) ctx.setNav({ questionSetId: null }); else ctx.err(e);
    });
  }, [qsId, ctx.tick, listTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.get<ComparisonView>(`/api/comparison${qs({ keys: keys && keys.length ? keys.join(',') : undefined, questionSetId: cmpQsId })}`).then(setCmp).catch((e) => {
      // 選んでいた評価セットを消した・選んでいた組み合わせがその評価セットで未評価のときは、既定に戻す
      if (cmpQsId !== null || keys !== null) ctx.setNav({ compareQuestionSetId: null, compareKeys: null }); else ctx.err(e);
    });
  }, [keys ? keys.join(',') : '', cmpQsId, ctx.tick, listTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setOpenRows({}); }, [cmpQsId]);

  if (ctx.nav.questionSetOpen !== null) {
    return <section style={{ display: 'flex', flexDirection: 'column', gap: 20 }}><QuestionSetDetail ctx={ctx} id={ctx.nav.questionSetOpen} onChanged={reload} /></section>;
  }
  // 選べるのは、評価の完了した実行がある評価セットだけ（B-061）。共有した選択が未評価のものなら、選べない見出しを出して表を空にする
  const options = (list?.options ?? []).filter((o) => o.evaluated);
  const selQs = cv?.questionSet ?? null;
  const selOk = !!selQs && options.some((o) => o.questionSetId === selQs.questionSetId);

  const cmpQs = cmp?.questionSet ?? null;
  const cmpOk = !!cmpQs && options.some((o) => o.questionSetId === cmpQs.questionSetId);
  const cmpAll = cmpOk ? cmp?.all ?? [] : [];
  const selectedKeys = (cmp?.selected ?? []).map(keyOf);
  const toggle = (k: string) => {
    const cur = selectedKeys.slice();
    const i = cur.indexOf(k);
    if (i >= 0) { if (cur.length <= 1) return; cur.splice(i, 1); } else { if (cur.length >= MAX_SELECT) return; cur.push(k); }
    ctx.setNav({ compareKeys: cur });
  };
  const openRow = (pipelineId: string) => ctx.goto('method', { detail: pipelineId, view: 'eval' });

  const all = selOk ? cv?.all ?? [] : [];
  const maxAcc = all.length ? Math.max(...all.map((r) => r.accuracy)) : 0;
  const cols = `repeat(${Math.max(1, all.length)}, minmax(0, 1fr))`;
  const barW = Math.max(4, Math.min(16, Math.floor(72 / Math.max(1, cmp?.selected.length ?? 1))));
  const colorOf = (i: number) => PAL[(cmp?.selected[i]?.colorIndex ?? i) % PAL.length];
  const qOf = new Map((cmp?.questions ?? []).map((q) => [q.questionId, q]));

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <QuestionSetCard ctx={ctx} list={list} reload={reload} />
      <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '12px 20px', display: 'flex', flexWrap: 'wrap', gap: '8px 20px', alignItems: 'center', borderBottom: '1px solid #E9E3D9' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>パイプラインの評価</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label className="lbl" htmlFor="cmp-qs">評価セット（質問と想定回答）</label>
            <select id="cmp-qs" className="field" style={{ minHeight: 40, minWidth: 260 }} value={selOk ? selQs.questionSetId : ''} data-testid="cmp-qs"
              title="選べるのは、1 つ以上のパイプラインを評価した評価セットだけです。この評価セットの同じ版を、今の文書の組で評価した実行だけを並べます（BR-32）"
              onChange={(e) => ctx.setNav({ questionSetId: Number(e.target.value) })}>
              {!selOk && <option value="" disabled>{options.length ? '— 評価した評価セットを選んでください —' : '— 評価した評価セットがありません —'}</option>}
              {options.map((o) => <option key={o.questionSetId} value={o.questionSetId}>{o.optionLabel}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} title="評価の対象になる、今の登録した文書の組です。指紋は文書の組から作る値で、文書を足したり入れ直したりすると変わり、評価し直すまで表に出ません">
            <span className="lbl">文書の組</span>
            <span style={{ fontSize: 14 }} data-testid="cmp-corpus">{cv?.corpus.docCount ?? 0} 件 <span className="mono" style={{ color: '#5E554A' }}>（指紋 {cv?.corpus.digest ?? '—'}）</span></span>
          </div>
          <div style={{ marginLeft: 'auto' }}><Segment label="表示" items={[['table', '表'], ['chart', 'グラフ']]} value={evView} onChange={setEvView} testId="ev-view" /></div>
        </div>
        {all.length === 0 && <p style={{ margin: 0, padding: '16px 20px', fontSize: 13, color: '#5E554A' }} data-testid="compare-empty">この評価セットと今の文書の組で評価したパイプラインは、まだありません。</p>}
        {evView === 'table' && all.length > 0 && (
          <div className="tblbox sticky-head">
            <table className="tbl">
              <thead><tr><th>番号</th><th>パイプライン</th><th>埋め込みのモデル</th><th>LLM</th><th className="num">正答率</th><th className="num">基礎の問</th><th className="num">根拠の取得率</th><th className="num">MRR</th><th className="num">忠実性</th><th className="num">応答時間</th><th className="num">LLM 呼び出し</th><th className="num">トークン数</th></tr></thead>
              <tbody>
                {all.map((r) => (
                  <tr key={keyOf(r)} data-testid="compare-all-row" data-key={keyOf(r)}>
                    <td className="mono">{r.no}</td>
                    <td><button type="button" className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left' }} onClick={() => openRow(r.pipelineId)}>{r.name}</button></td>
                    <td className="mono" style={{ color: '#5E554A', whiteSpace: 'nowrap' }} data-testid="compare-embedding">{r.embeddingModel ?? '—'}</td>
                    <td className="mono">{r.llmModel}</td>
                    <td className={`num${r.accuracy >= 60 ? ' cell-hi' : r.accuracy >= 40 ? ' cell-mid' : ''}`} data-testid="compare-accuracy">{pct(r.accuracy)}</td>
                    <td className="num">{pct(r.basicAccuracy)}</td><td className="num">{pct(r.recall)}</td><td className="num">{dec2(r.mrr)}</td><td className="num">{dec2(r.faithfulness)}</td>
                    <td className="num">{sec(r.avgLatencySec)}</td><td className="num">{times(r.avgLlmCalls)}</td><td className="num">{num(r.avgTokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {evView === 'chart' && all.length > 0 && (
          <div style={{ padding: '8px 20px 16px', display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="ev-chart">
            <div role="img" aria-label="パイプラインごとの最新の正答率（表の表示に同じ数値があります）" style={{ display: 'grid', gridTemplateColumns: '40px minmax(0, 1fr)', gap: '0 6px' }}>
              <YAxis h={240} />
              <div style={{ position: 'relative', height: 240 }}>
                <Grid />
                <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: cols }}>
                  {all.map((r) => (
                    <div key={keyOf(r)} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', padding: '0 6px' }}>
                      {r.accuracy === maxAcc && <span className="num" style={{ fontSize: 11, fontWeight: 700, color: '#2B2620', marginBottom: 4 }}>{pct(r.accuracy)}</span>}
                      <div title={`${r.no} ${r.name}：正答率 ${pct(r.accuracy)}`} data-testid="ev-bar"
                        style={{ width: '100%', maxWidth: 36, height: `${r.accuracy}%`, background: '#2F5B57', borderRadius: '4px 4px 0 0' }} />
                    </div>
                  ))}
                </div>
              </div>
              <div />
              <div style={{ display: 'grid', gridTemplateColumns: cols, paddingTop: 6 }}>
                {all.map((r) => (
                  <div key={keyOf(r)} style={{ textAlign: 'center', fontSize: 11, lineHeight: 1.35, color: '#433B32', padding: '0 2px', overflowWrap: 'anywhere' }}>
                    <strong className="mono">{r.no}</strong><br /><span style={{ color: '#5E554A' }}>{r.name}</span>
                  </div>
                ))}
              </div>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>数値は、いちばん高いものに付けています。棒にポインターを合わせると値が出ます。</p>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>パイプラインの評価を比較</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label className="lbl" htmlFor="cmp2-qs">評価セット（質問と想定回答）</label>
            <select id="cmp2-qs" className="field" style={{ minHeight: 40, minWidth: 260 }} value={cmpOk ? cmpQs.questionSetId : ''} data-testid="cmp2-qs"
              title="選べるのは、1 つ以上のパイプラインを評価した評価セットだけです。この評価セットの同じ版を、今の文書の組で評価した実行どうしを比べます（BR-32）"
              onChange={(e) => ctx.setNav({ compareQuestionSetId: Number(e.target.value), compareKeys: null })}>
              {!cmpOk && <option value="" disabled>{options.length ? '— 評価した評価セットを選んでください —' : '— 評価した評価セットがありません —'}</option>}
              {options.map((o) => <option key={o.questionSetId} value={o.questionSetId}>{o.optionLabel}</option>)}
            </select>
          </div>
          <div style={{ marginLeft: 'auto' }}><Segment label="表示" items={[['table', '表'], ['chart', 'グラフ']]} value={cmpView} onChange={setCmpView} testId="cmp-view" /></div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span className="lbl">比べるパイプライン（最大 6 つ。<span data-testid="cmp-count">{selectedKeys.length}</span> 件を選択中。評価セット「{cmpOk ? cmpQs.label : '—'}」の結果）</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {cmpAll.map((r) => {
              const k = keyOf(r); const idx = selectedKeys.indexOf(k); const on = idx >= 0;
              return (
                <label key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 36, padding: '4px 12px 4px 8px', borderRadius: 999, border: '1px solid #CFC7B9', background: '#FFFDF9', fontSize: 13, cursor: 'pointer' }}>
                  <input type="checkbox" checked={on} disabled={(!on && selectedKeys.length >= MAX_SELECT) || (on && selectedKeys.length <= 1)} onChange={() => toggle(k)}
                    style={{ width: 18, height: 18, margin: 0 }} data-testid={`compare-choice-${k}`} />
                  <span style={{ width: 10, height: 10, borderRadius: 3, background: on ? colorOf(idx) : '#CFC7B9' }} aria-hidden="true" />
                  {r.no} {r.name}</label>
              );
            })}
          </div>
        </div>
        {cmpOk && cmp && cmp.selected.length === 0 && <p style={{ margin: 0, fontSize: 13, color: '#5E554A' }} data-testid="cmp-empty">この評価セットで評価したパイプラインを、上で 1 つ以上選んでください。</p>}
        {cmpView === 'table' && cmpOk && cmp && cmp.selected.length > 0 && (
          <>
            <div className="tblbox sticky-head" style={{ border: '1px solid #DDD6CA', borderRadius: 10 }}>
              <table className="tbl" data-testid="compare-table">
                <thead><tr><th>指標</th>{cmp.selected.map((c, i) => <th key={keyOf(c)} className="num"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: colorOf(i) }} aria-hidden="true" />{c.name}</span><br /><span className="mono" style={{ fontSize: 11, fontWeight: 400, color: '#5E554A' }} data-testid="compare-col-embedding">{c.embeddingModel ?? '—'}</span></th>)}</tr></thead>
                <tbody>
                  {cmp.table.map((r, ri) => {
                    // 質問の種類の行と全体の指標の行のあいだを、行の幅いっぱいの線で仕切る（B-061）
                    const line = r.isTotal && ri > 0 && !cmp.table[ri - 1].isTotal ? { borderTop: '2px solid #5E554A' } : undefined;
                    const detail = r.detail;
                    const open = !!detail && !!openRows[r.label];
                    return (
                      <Fragment key={r.label}>
                        <tr data-testid="compare-table-row" data-label={r.label} data-separator={line ? '1' : undefined}>
                          <td style={r.isTotal ? { fontWeight: 700, ...line } : undefined}>
                            {detail ? (
                              <button type="button" className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left', font: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                aria-expanded={open} aria-label={`${r.label} の質問ごとの結果を${open ? '閉じる' : '開く'}`} data-testid="compare-row-toggle"
                                onClick={() => setOpenRows((o) => ({ ...o, [r.label]: !open }))}>
                                <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={open ? 'M2 3.5l3 3 3-3' : 'M3.5 2l3 3-3 3'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                                {r.label}<span style={{ fontSize: 12, fontWeight: 400, color: '#5E554A' }}>（{r.questionIds.length} 問）</span>
                              </button>
                            ) : r.label}
                          </td>
                          {r.cells.map((c, i) => <td key={i} className={`num${c.best ? ' cell-hi' : ''}`} style={line} data-testid="compare-cell" data-best={c.best ? '1' : '0'}>{c.value}</td>)}
                        </tr>
                        {open && detail && r.questionIds.map((id, qi) => {
                          const q = qOf.get(id);
                          if (!q) return null;
                          const top = qi === 0 ? { borderTop: '1px solid #C5D6D2' } : undefined;
                          return (
                            <tr key={id} className="row-detail" data-testid="compare-q-row" data-qid={id}>
                              <td className="cell-q" style={{ verticalAlign: 'top', minWidth: 360, maxWidth: 520, paddingLeft: 30, lineHeight: 1.6, ...top }}>
                                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}><strong className="mono" style={{ flex: 'none' }}>{q.questionId}</strong><span style={{ fontSize: 12, color: '#5E554A' }}>{q.category}</span>{q.isBasic && <span className="badge b-mute">基礎の問</span>}</div>
                                <div style={{ fontSize: 13, color: '#2B2620' }}>{q.question}</div>
                                <div style={{ fontSize: 12, color: '#5E554A', marginTop: 2 }}><span style={{ fontWeight: 500 }}>想定回答：</span>{q.points.join('／')}</div>
                              </td>
                              {q.cells.map((c, i) => {
                                const pill = detailPill(detail, c);
                                const ng = detail === 'correct' && !c.correct;
                                return (
                                  <td key={i} className={`cell-q${ng ? ' cell-ng' : ''}`} data-testid="compare-q-cell" data-ng={ng ? '1' : '0'}
                                    style={{ verticalAlign: 'top', ...(detail === 'correct' ? { textAlign: 'left', minWidth: 220, maxWidth: 320 } : { textAlign: 'right' }), ...top }}>
                                    <span className={pill.cls}>{pill.label}</span>
                                    {detail === 'correct' && <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.6, color: '#2B2620', whiteSpace: 'pre-wrap' }} data-testid="compare-q-answer">{c.answer}</div>}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>色付きのセルは、その行でいちばん良い値（正答率・取得率は高いほど、応答時間・呼び出し・トークン数は少ないほど良い）。質問の種類の行は正答率 / 根拠の取得率。指標の名前を押すと、その指標の質問ごとに、質問と想定回答、パイプラインごとの正誤と回答文（根拠の取得率は取得・一部 n%・取れず、MRR は正解の根拠と最初に重なった根拠の順位）を出します。応答時間・LLM 呼び出し・トークン数は正誤がないので開けません。</p>
          </>
        )}
        {cmpView === 'chart' && cmpOk && cmp && cmp.selected.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="cmp-chart">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', fontSize: 12, color: '#433B32' }}>
              {cmp.selected.map((c, i) => <span key={keyOf(c)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: colorOf(i) }} aria-hidden="true" />{c.name}</span>)}
            </div>
            <div role="img" aria-label="質問の種類ごとの正答率の比較（表の表示に同じ数値があります）" style={{ display: 'grid', gridTemplateColumns: '40px minmax(0, 1fr)', gap: '0 6px' }}>
              <YAxis h={260} />
              <div style={{ position: 'relative', height: 260 }}>
                <Grid />
                <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))' }}>
                  {cmp.chart.map((g) => (
                    <div key={g.category} style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 2, height: '100%', padding: '0 2px' }}>
                      {g.values.map((v, i) => <div key={i} title={`${cmp.selected[i]?.name ?? ''}・${g.category}：${v}%`}
                        style={{ width: barW, height: `${v}%`, minHeight: 2, background: colorOf(i), opacity: v ? 1 : 0.35, borderRadius: '4px 4px 0 0' }} />)}
                    </div>
                  ))}
                </div>
              </div>
              <div />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', paddingTop: 6 }}>
                {cmp.chart.map((g) => { const [l, n] = g.category.split(' '); return <div key={g.category} style={{ textAlign: 'center', fontSize: 11, lineHeight: 1.35, color: '#433B32', padding: '0 2px' }}><strong>{l}</strong><br /><span style={{ color: '#5E554A' }}>{n}</span></div>; })}
              </div>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>corpus_golden_set では各質問の種類が 4 問なので、正答率は 0・25・50・75・100% のどれかになります。評価セットによって、質問の種類ごとの問題数は違います。棒にポインターを合わせると値が出ます。数値は表の表示でも確かめられます。</p>
          </div>
        )}
      </div>
    </section>
  );
}

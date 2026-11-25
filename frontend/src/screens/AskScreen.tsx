import { useEffect, useRef, useState } from 'react';
import type { AskResult, PipelineRowView } from '../../../shared/types';
import { api, errorMessage } from '../api';
import { Segment } from '../components/ui';
import type { Ctx } from '../ctx';

// 質問の例（画面の定数。評価セットからは読まない。BR-12）
const PRESETS = [
  'ノートPCをなくしたら最初に何をする？',
  '社用車を借りられる期間は？',
  '東京工場で、プロジェクターを夕方に借りて翌朝に返してもいいですか。',
  '東京工場のハンディターミナルも、12月は3日までしか借りられませんか。',
];
const MAX_QUESTION = 1000;

type Mode = 'all' | 'pick';
interface AnswerRow { row: PipelineRowView; state: '待ち' | '回答中…' | '完了' | '失敗'; res: AskResult | null; error: string }
interface Asked { question: string; at: string; rows: AnswerRow[] }

function hhmm() { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }

/**
 * SC-09 質問（Main.dc.html 751〜866 行）。1 つの質問に、すべてか選んだパイプラインで答え、パイプラインごとに 1 行の表で並べる（B-068）。
 * パイプラインごとの質問の API を 1 件ずつ順に呼ぶ：同時に呼ぶと LLM の呼び出しの数の制限に当たりやすいため。届いた行から表に出す
 */
export function AskScreen({ ctx }: { ctx: Ctx }) {
  const [pipes, setPipes] = useState<PipelineRowView[] | null>(null);
  const [q, setQ] = useState('');
  const [inputErr, setInputErr] = useState('');
  const [mode, setMode] = useState<Mode>('all');
  const [picked, setPicked] = useState<string[]>([]);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  // 質問し直したとき・タブを離れたときに、前の質問の残りを呼ばないための番号
  const runNo = useRef(0);
  useEffect(() => () => { runNo.current++; }, []);

  useEffect(() => {
    Promise.all([api.get<PipelineRowView[]>('/api/pipelines'), api.get<PipelineRowView[]>('/api/custom-pipelines')])
      .then(([b, c]) => setPipes([...b, ...c])).catch(ctx.err);
  }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = pipes ?? [];
  const ready = all.filter((p) => p.readiness === '利用可');
  const targets = mode === 'all' ? ready : ready.filter((p) => picked.includes(p.pipelineId));
  const notReady = all.length - ready.length;
  const running = !!asked && asked.rows.some((r) => r.state === '待ち' || r.state === '回答中…');

  const setRow = (no: number, i: number, patch: Partial<AnswerRow>) => {
    if (no !== runNo.current) return;
    setAsked((a) => a && { ...a, rows: a.rows.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  };

  const ask = async (question: string) => {
    const t = question.trim();
    if (!t) { setInputErr('質問を入力してください。'); return; }
    if (t.length > MAX_QUESTION) { setInputErr('質問は 1,000 字までで入力してください。'); return; }
    if (!targets.length) return;
    setInputErr('');
    const no = ++runNo.current;
    const list = targets.slice();
    setAsked({ question: t, at: hhmm(), rows: list.map((row) => ({ row, state: '待ち', res: null, error: '' })) });
    setHidden({}); setOpen({});
    for (let i = 0; i < list.length; i++) {
      if (no !== runNo.current) return;
      setRow(no, i, { state: '回答中…' });
      try {
        const res = await api.post<AskResult>(`/api/pipelines/${encodeURIComponent(list[i].pipelineId)}/ask`, { question: t, collectionId: list[i].collectionId });
        setRow(no, i, { state: '完了', res });
      } catch (e) {
        // 入力の誤り（400）はどの行でも同じなので、欄の下に出して残りを呼ばない
        const msg = errorMessage(e);
        if (msg === '質問を入力してください。' || msg === '質問は 1,000 字までで入力してください。') { setInputErr(msg); runNo.current++; setAsked(null); return; }
        setRow(no, i, { state: '失敗', error: msg });
      }
    }
  };

  const rows = asked?.rows ?? [];
  const shown = rows.filter((r) => !hidden[r.row.pipelineId]);
  const allOpen = shown.length > 0 && shown.every((r) => open[r.row.pipelineId]);
  const toggleOpen = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="ask-screen">
      <div className="card" style={{ padding: 20, display: 'flex', flexWrap: 'wrap', gap: '20px 28px', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 520px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="lbl" htmlFor="q">質問 *</label>
            <textarea id="q" className="field" rows={4} style={{ resize: 'vertical', lineHeight: 1.6 }} value={q}
              onChange={(e) => setQ(e.target.value)} placeholder="例: ノートPCをなくしたら最初に何をする？" data-testid="ask-input" />
            {inputErr && <span className="err-text" style={{ fontSize: 12 }} data-testid="ask-input-error">{inputErr}</span>}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="lbl">質問の例</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {PRESETS.map((p) => <button key={p} type="button" className="chip" disabled={running || !targets.length} onClick={() => { setQ(p); void ask(p); }} data-testid="ask-preset">{p}</button>)}
            </div>
          </div>
        </div>
        <div style={{ flex: '1 1 380px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="lbl" id="ask-pipes">回答するパイプライン</span>
            <Segment label="回答するパイプライン" items={[['all', `すべて（${ready.length} 件）`], ['pick', '選ぶ']]} value={mode} onChange={setMode} testId="ask-mode" />
          </div>
          {mode === 'pick' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12, color: '#5E554A' }} data-testid="ask-sel-count">{targets.length} 件を選択中</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button type="button" className="btn-link" disabled={targets.length === ready.length} onClick={() => setPicked(ready.map((p) => p.pipelineId))}>すべて選ぶ</button>
                  <span style={{ color: '#CFC7B9' }} aria-hidden="true">|</span>
                  <button type="button" className="btn-link" disabled={!targets.length} onClick={() => setPicked([])}>選択を解除</button>
                </div>
              </div>
              <div role="group" aria-labelledby="ask-pipes" style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid #DDD6CA', borderRadius: 8, padding: 4 }}>
                {all.map((p) => {
                  const ok = p.readiness === '利用可';
                  const on = ok && picked.includes(p.pipelineId);
                  return (
                    <label key={p.pipelineId} data-testid="ask-pipe" data-id={p.pipelineId}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 40, padding: '4px 8px', borderRadius: 6, fontSize: 13, cursor: ok ? 'pointer' : 'not-allowed', color: ok ? '#2B2620' : '#8A8174', background: on ? '#E3ECEA' : 'transparent' }}>
                      <input type="checkbox" checked={on} disabled={!ok} style={{ width: 18, height: 18, margin: 0, flex: 'none' }}
                        onChange={() => setPicked((s) => (on ? s.filter((x) => x !== p.pipelineId) : [...s, p.pipelineId]))} />
                      <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span className="mono" style={{ color: '#5E554A' }}>{p.no}</span> {p.name}</span>
                      {!ok && <span className="badge b-mute" title={`${p.readiness}のため、答えられません`}>準備ができていません</span>}
                    </label>
                  );
                })}
              </div>
            </>
          )}
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }} data-testid="ask-note">
            {targets.length
              ? `${mode === 'pick' ? '選んだ ' : '準備のできたすべての '}${targets.length} 件のパイプラインで答えます。LLM の呼び出しは少なくとも ${targets.length} 回です（パイプラインによっては 1 問で 2 回以上呼びます。費用がかかります）。${mode === 'all' && notReady ? `準備ができていない ${notReady} 件（コレクションが未作成など）は除きます。` : ''}`
              : '回答するパイプラインを 1 つ以上選んでください。準備ができていないもの（コレクションが未作成など）は選べません。'}
          </p>
          <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={running || !targets.length} onClick={() => { void ask(q); }} data-testid="ask-button">質問する（{targets.length} 件）</button>
        </div>
      </div>

      {!asked && <div className="card" style={{ padding: '40px 24px', textAlign: 'center', color: '#5E554A', fontSize: 14 }}>質問を入力して［質問する］を押すと、選んだパイプラインの回答と根拠が、パイプラインごとにここに並びます。</div>}
      {asked && (
        <>
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 18, lineHeight: 1.5 }} data-testid="asked-question">{asked.question}</h2>
            <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>{rows.length} 件のパイプラインの回答（{asked.at} に質問。保存しません）。並び順はパイプラインのタブと同じです。</p>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center' }}>
            <span className="lbl" id="ask-show" data-testid="ask-shown-count">表示するパイプライン（{shown.length} / {rows.length} 件）</span>
            <button type="button" className="btn-link" disabled={shown.length === rows.length} onClick={() => setHidden({})} data-testid="ask-show-all">すべて表示</button>
            <span style={{ color: '#CFC7B9' }} aria-hidden="true">|</span>
            <button type="button" className="btn-link" disabled={!shown.length} onClick={() => setHidden(Object.fromEntries(rows.map((r) => [r.row.pipelineId, true])))} data-testid="ask-hide-all">すべて隠す</button>
            <button type="button" className="btn-link" style={{ marginLeft: 'auto' }} disabled={!shown.length}
              onClick={() => setOpen(allOpen ? {} : Object.fromEntries(shown.map((r) => [r.row.pipelineId, true])))} data-testid="ask-toggle-all">{allOpen ? 'すべての根拠を閉じる' : 'すべての根拠を開く'}</button>
          </div>
          <div role="group" aria-labelledby="ask-show" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {rows.map((r) => {
              const on = !hidden[r.row.pipelineId];
              return (
                <label key={r.row.pipelineId} data-testid="ask-pill" data-id={r.row.pipelineId}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 36, padding: '4px 12px 4px 8px', borderRadius: 999, fontSize: 13, cursor: 'pointer', border: `1px solid ${on ? '#2F5B57' : '#CFC7B9'}`, background: on ? '#E3ECEA' : '#FFFDF9', color: on ? '#2B2620' : '#5E554A' }}>
                  <input type="checkbox" checked={on} onChange={() => setHidden((h) => ({ ...h, [r.row.pipelineId]: on }))} style={{ width: 18, height: 18, margin: 0 }} />
                  <span className="mono" style={{ fontWeight: 700 }}>{r.row.no}</span>{r.row.name}</label>
              );
            })}
          </div>
          {!shown.length && <div className="card" style={{ padding: '16px 20px', fontSize: 14, color: '#5E554A' }} data-testid="ask-none-shown">表示するパイプラインがありません。上のピルで、表に出すパイプラインを選んでください。</div>}
          {shown.length > 0 && (
            <div className="card tblbox sticky-head">
              <table className="tbl" data-testid="ask-table">
                <thead><tr><th>番号</th><th>パイプライン</th><th>回答</th><th className="num">応答時間</th><th className="num">LLM の呼び出し</th><th>根拠（開くと、順位・文書と見出しのパス・抜粋・スコア）</th></tr></thead>
                <tbody>
                  {shown.map((r) => {
                    const id = r.row.pipelineId, res = r.res, isOpen = !!open[id];
                    return (
                      <tr key={id} data-testid="answer-row" data-id={id}>
                        <td className="mono" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><strong>{r.row.no}</strong></td>
                        <td style={{ verticalAlign: 'top', minWidth: 170 }}><div style={{ fontWeight: 500 }}>{r.row.name}</div><div className="mono" style={{ marginTop: 2, fontSize: 12, color: '#5E554A' }}>{r.row.collectionId}</div></td>
                        <td style={{ verticalAlign: 'top', minWidth: 340, fontSize: 14, lineHeight: 1.75 }}>
                          {res ? (
                            <>
                              {res.route && <div style={{ fontSize: 12, color: '#5E554A' }} data-testid="answer-route">振り分け <strong style={{ color: '#2B2620' }}>{res.route}</strong></div>}
                              <div style={{ whiteSpace: 'pre-line' }} data-testid="answer">{res.answer}</div>
                              {res.isNoInfo && <div style={{ marginTop: 4, fontSize: 12, color: '#5E554A' }}>根拠に答えがないため「情報がありません」と答えています（BR-01）。</div>}
                            </>
                          ) : r.state === '失敗' ? <span className="err-text" data-testid="answer-error">{r.error}</span>
                            : <span style={{ color: '#5E554A' }} data-testid="answer-wait">{r.state}</span>}
                        </td>
                        <td className="num" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }} data-testid="answer-latency">{res ? `${res.latencySec.toFixed(1)} 秒` : '—'}</td>
                        <td className="num" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }} data-testid="answer-calls">{res ? `${res.llmCalls} 回` : '—'}</td>
                        <td style={{ verticalAlign: 'top', minWidth: 600, paddingTop: 4, paddingBottom: 4 }}>
                          {res && (
                            <>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36, minWidth: 0 }}>
                                <button type="button" className="btn-link" style={{ flex: 'none', padding: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                                  onClick={() => toggleOpen(id)} aria-expanded={isOpen} aria-label={`${r.row.name} の根拠を${isOpen ? '閉じる' : '開く'}`} data-testid="source-toggle">
                                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={isOpen ? 'M2 3.5l3 3 3-3' : 'M3.5 2l3 3-3 3'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                                  根拠 {res.sources.length} 件</button>
                                {!isOpen && <span style={{ minWidth: 0, fontSize: 12, color: '#5E554A', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={res.sources.map((s) => s.docName).join('・')} data-testid="source-docs">{res.sources.map((s) => s.docName).join('・')}</span>}
                              </div>
                              {isOpen && (
                                <>
                                  <ol style={{ margin: 0, padding: 0, listStyle: 'none', borderTop: '1px solid #E9E3D9' }}>
                                    {res.sources.map((s, i) => (
                                      <li key={s.rank} data-testid="source-row"
                                        style={{ display: 'grid', gridTemplateColumns: '20px 230px minmax(0, 1fr) 40px', gap: 12, alignItems: 'start', padding: '6px 0', fontSize: 13, lineHeight: 1.6, borderTop: i ? '1px solid #E9E3D9' : undefined }}>
                                        <strong className="num" style={{ textAlign: 'left' }}>{s.rank}</strong>
                                        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{s.docName}</span><span style={{ fontSize: 12, color: '#5E554A' }} data-testid="source-heading">{s.headingPath || '—'}</span></div>
                                        <span style={{ minWidth: 0, color: '#433B32' }}>{s.excerpt}</span>
                                        <span className="num">{s.score.toFixed(2)}</span>
                                      </li>
                                    ))}
                                  </ol>
                                  <p style={{ margin: '4px 0 0', fontSize: 12, color: '#5E554A' }}>{res.headingNote}</p>
                                </>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

import { useEffect, useState } from 'react';
import type { AskResult, EvaluationView, JobAccepted, PipelineDetailView, QuestionSetListView } from '../../../shared/types';
import { api, qs } from '../api';
import { Pill, Segment, deltaCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { dec2, dt, pct } from '../format';

// 質問の例（画面の定数。評価の質問セットからは読まない。BR-12）
const PRESETS = [
  'ノートPCをなくしたら最初に何をする？',
  '社用車を借りられる期間は？',
  '東京工場で、プロジェクターを夕方に借りて翌朝に返してもいいですか。',
  '東京工場のハンディターミナルも、12月は3日までしか借りられませんか。',
];
const MAX_QUESTION = 1000;

/** SC-02 パイプラインの評価・質問（Main.dc.html 404〜547 行） */
export function PipelineViewScreen({ ctx, detail: dm, backLabel, onChanged }: { ctx: Ctx; detail: PipelineDetailView; backLabel: string; onChanged: () => void }) {
  const view = ctx.nav.view ?? 'eval';
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="pipeline-view">
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#5E554A' }}>
        <button type="button" className="btn-link" onClick={() => ctx.setNav({ view: null })} data-testid="breadcrumb-pipelines">{backLabel}</button>
        <span aria-hidden="true">›</span><span>{dm.name}</span><span aria-hidden="true">›</span><span>{view === 'ask' ? '質問する' : '評価'}</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 20 }} data-testid="view-title">{dm.name}</h2>
        <span className="badge b-mute mono">{dm.no} · {dm.pipelineId}</span>
        <span style={{ fontSize: 13, color: '#5E554A' }}>前提 <strong className="mono">{dm.baseId ?? '—'}</strong></span>
      </div>
      <Segment label="パイプラインの画面" items={[['eval', '評価'], ['ask', '質問する']]} value={view} onChange={(v) => ctx.setNav({ view: v })} testId="view-seg" />
      {view === 'ask' ? <AskPane ctx={ctx} dm={dm} /> : <EvalPane ctx={ctx} dm={dm} onChanged={onChanged} />}
    </section>
  );
}

function AskPane({ ctx, dm }: { ctx: Ctx; dm: PipelineDetailView }) {
  const [q, setQ] = useState('');
  const [inputErr, setInputErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<AskResult | null>(null);

  const ask = async (question: string) => {
    const t = question.trim();
    if (!t) { setInputErr('質問を入力してください。'); return; }
    if (t.length > MAX_QUESTION) { setInputErr('質問は 1,000 字までで入力してください。'); return; }
    setInputErr(''); setBusy(true);
    try {
      setRes(await api.post<AskResult>(`/api/pipelines/${encodeURIComponent(dm.pipelineId)}/ask`, { question: t, collectionId: dm.collectionId }));
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
      <div className="card" style={{ flex: '1 1 380px', padding: 20, display: 'flex', flexDirection: 'column', gap: 14, boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="lbl" htmlFor="q">質問 *</label>
          <textarea id="q" className="field" rows={4} style={{ resize: 'vertical', lineHeight: 1.6 }} value={q}
            onChange={(e) => setQ(e.target.value)} placeholder="例: ノートPCをなくしたら最初に何をする？" data-testid="ask-input" />
          {inputErr && <span className="err-text" style={{ fontSize: 12 }} data-testid="ask-input-error">{inputErr}</span>}
        </div>
        <button type="button" className="btn btn-primary" style={{ minHeight: 44, alignSelf: 'flex-start' }} disabled={busy} onClick={() => { void ask(q); }} data-testid="ask-button">質問する</button>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid #E9E3D9' }}>
          <span className="lbl">質問の例</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {PRESETS.map((p) => <button key={p} type="button" className="chip" disabled={busy} onClick={() => { setQ(p); void ask(p); }} data-testid="ask-preset">{p}</button>)}
          </div>
        </div>
      </div>
      <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {!res && <div className="card" style={{ padding: '40px 24px', textAlign: 'center', color: '#5E554A', fontSize: 14 }}>{busy ? '回答を作っています…' : '質問を入力して［質問する］を押すと、このパイプラインでの回答と根拠がここに出ます。'}</div>}
        {res && (
          <>
            <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: 15, marginRight: 'auto' }}>回答</h3>
                {res.route && <span style={{ fontSize: 13, color: '#5E554A' }} data-testid="answer-route">振り分け <strong style={{ color: '#2B2620' }}>{res.route}</strong></span>}
                <span style={{ fontSize: 13, color: '#5E554A' }}>応答時間 <strong className="num" style={{ color: '#2B2620' }} data-testid="answer-latency">{res.latencySec.toFixed(1)} 秒</strong></span>
                <span style={{ fontSize: 13, color: '#5E554A' }}>LLM の呼び出し <strong className="num" style={{ color: '#2B2620' }} data-testid="answer-calls">{res.llmCalls} 回</strong></span>
              </div>
              <p style={{ margin: 0, fontSize: 15, lineHeight: 1.85, whiteSpace: 'pre-line' }} data-testid="answer">{res.answer}</p>
              {res.isNoInfo && <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>根拠に答えがないため「情報がありません」と答えています（BR-01）。</p>}
            </div>
            <div className="card tblbox">
              <table className="tbl">
                <thead><tr><th className="num">順位</th><th>文書</th><th>見出しのパス</th><th>抜粋（200 字）</th><th className="num">スコア</th></tr></thead>
                <tbody>
                  {res.sources.map((s) => (
                    <tr key={s.rank} data-testid="source-row">
                      <td className="num" style={{ verticalAlign: 'top', fontWeight: 700 }}>{s.rank}</td>
                      <td style={{ verticalAlign: 'top', minWidth: 170, fontWeight: 500 }}>{s.docName}</td>
                      <td style={{ verticalAlign: 'top', color: '#5E554A', minWidth: 150, lineHeight: 1.6 }} data-testid="source-heading">{s.headingPath || '—'}</td>
                      <td style={{ verticalAlign: 'top', lineHeight: 1.7, minWidth: 260 }}>{s.excerpt}</td>
                      <td className="num" style={{ verticalAlign: 'top' }}>{s.score.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>{res.headingNote}</p>
          </>
        )}
      </div>
    </div>
  );
}

function EvalPane({ ctx, dm, onChanged }: { ctx: Ctx; dm: PipelineDetailView; onChanged: () => void }) {
  const [ev, setEv] = useState<EvaluationView | null>(null);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sets, setSets] = useState<QuestionSetListView | null>(null);
  const qsId = ctx.nav.questionSetId;

  const load = async () => {
    try { setEv(await api.get<EvaluationView>(`/api/pipelines/${encodeURIComponent(dm.pipelineId)}/evaluation${qs({ collectionId: dm.collectionId, questionSetId: qsId })}`)); } catch (e) { ctx.err(e); }
  };
  useEffect(() => { void load(); }, [dm.pipelineId, dm.collectionId, qsId, ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.get<QuestionSetListView>('/api/question-sets').then(setSets).catch(ctx.err); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = sets?.options.find((o) => o.questionSetId === (ev?.questionSet?.questionSetId ?? -1)) ?? null;
  const n = sel ? (sets?.sets.find((x) => x.questionSetId === sel.questionSetId)?.questionCount ?? 0) : 0;
  const blocked = !sel || sel.checkCount > 0;

  const run = async () => {
    setBusy(true);
    try {
      await api.post<JobAccepted>(`/api/pipelines/${encodeURIComponent(dm.pipelineId)}/evaluations`, { collectionId: dm.collectionId, questionSetId: sel?.questionSetId });
      ctx.ok('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
      ctx.refreshStatus(); onChanged();
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };

  const hasCmp = ev?.baseState === '評価済み' && (ev?.questions.length ?? 0) > 0;
  const questions = (ev?.questions ?? []).filter((q) => !onlyChanged || ev?.baseState !== '評価済み' || q.change === '改善' || q.change === '悪化');
  const openCompare = () => {
    if (!ev) return;
    const keys = [ev.baseKey ? `${ev.baseKey.pipelineId}:${ev.baseKey.collectionId}` : null, ev.questions.length ? `${ev.pipelineId}:${ev.collectionId}` : null].filter((x): x is string => !!x);
    ctx.goto('compare', { compareKeys: keys, questionSetOpen: null });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px', alignItems: 'flex-end' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="lbl" htmlFor="ev-qs">評価の質問セット</label>
          <select id="ev-qs" className="field" style={{ minHeight: 44, minWidth: 280 }} value={sel?.questionSetId ?? ''} data-testid="ev-qs"
            onChange={(e) => ctx.setNav({ questionSetId: Number(e.target.value), compareKeys: null })}>
            {(sets?.options ?? []).map((o) => <option key={o.questionSetId} value={o.questionSetId}>{o.label}（{sets?.sets.find((x) => x.questionSetId === o.questionSetId)?.questionCount ?? 0} 問{o.checkCount ? `・要確認 ${o.checkCount}` : ''}）</option>)}
          </select>
        </div>
        <p style={{ margin: '0 auto 0 0', flex: '1 1 320px', fontSize: 13, color: '#5E554A', lineHeight: 1.6 }} data-testid="eval-lead">
          {sel ? `「${sel.label}」の ${n} 問すべてで測り、同じ質問セット・今の文書の組で評価した前提のパイプラインの最新の結果と比べます。1 回の評価で LLM を約 ${n * 3} 回呼び出します。` : '確定した質問セットがありません。パイプラインの評価のタブで質問セットを作るか取り込んでください。'}
        </p>
        <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} disabled={busy || blocked} onClick={() => { void run(); }} data-testid="run-eval">このパイプラインを評価する</button>
      </div>
      {sel && sel.checkCount > 0 && (
        <p role="alert" style={{ margin: 0, padding: '10px 12px', borderRadius: 8, background: '#F6E1D9', color: '#9A3418', fontSize: 13, lineHeight: 1.6 }} data-testid="eval-blocked">
          「{sel.label}」に要確認の質問が {sel.checkCount} 問あるため、評価できません。正解の根拠の文が文書の今の中身に見つからないか、答えがありそうな K 未記載の質問があります。［新しい版にする］で直してから評価してください。{' '}
          <button type="button" className="btn-link" style={{ minHeight: 0, padding: 0 }} onClick={() => ctx.goto('compare', { questionSetOpen: sel.questionSetId })}>質問セットを開く</button>
        </p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
        {(ev?.kpis ?? []).map((k) => (
          <div key={k.label} className="card kpi" data-testid="kpi" data-label={k.label}>
            <span className="lbl">{k.label}</span>
            <span className="num" style={{ textAlign: 'left', fontSize: 22, fontWeight: 700 }}>{k.value}</span>
            <span className={deltaCls(k.delta)} style={{ fontSize: 12 }} data-testid="kpi-note">{k.delta ? `${k.note}${k.note ? ' ' : ''}${k.delta.text}` : k.note}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div className="card tblbox" style={{ flex: '1 1 440px', minWidth: 0 }}>
          <div style={{ padding: '16px 20px 8px', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
            <div style={{ marginRight: 'auto' }}><h3 style={{ margin: '0 0 4px', fontSize: 15 }}>前提のパイプラインとの比較（質問の種類ごと）</h3><p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>{ev?.questionSet ? `質問セット「${ev.questionSet.label}」・今の文書の組で評価した実行どうし。` : ''}パイプラインの評価タブと同じ表です。正答率と、そのポイント差</p></div>
            {hasCmp && <button type="button" className="btn-link" onClick={openCompare} data-testid="open-compare">パイプラインの評価タブで開く</button>}
          </div>
          {hasCmp ? (
            <table className="tbl" data-testid="type-compare">
              <thead><tr><th>質問の種類</th><th className="num">前提</th><th className="num">このパイプライン</th><th className="num">差</th></tr></thead>
              <tbody>
                {ev!.typeCompare.map((t) => (
                  <tr key={t.category}>
                    <td style={t.category === '全体（根拠の取得率）' ? { fontWeight: 700, borderTop: '2px solid #DDD6CA' } : undefined}>{t.category}</td>
                    <td className="num" style={{ color: '#5E554A' }}>{t.base}</td>
                    <td className={`num${t.currentHigher ? ' cell-mid' : ''}`}>{t.current}</td>
                    <td className="num"><span className={deltaCls(t.delta)}>{t.delta.text}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p style={{ margin: 0, padding: '16px 20px', fontSize: 13, color: '#5E554A' }} data-testid="no-compare">{ev?.baseState === 'なし' ? '前提のパイプラインなし' : '比べる前提のパイプラインがないか、まだ評価していません。'}</p>}
        </div>
        <div className="card tblbox" style={{ flex: '1 1 440px', minWidth: 0 }}>
          <div style={{ padding: '16px 20px 8px' }}><h3 style={{ margin: 0, fontSize: 15 }}>このパイプラインの実行</h3></div>
          <table className="tbl">
            <thead><tr><th>実行</th><th>日時</th><th>LLM</th><th>質問セット</th><th>文書の組</th><th className="num">正答率</th><th className="num">基礎の問</th><th className="num">根拠の取得率</th><th className="num">MRR</th><th className="num">忠実性</th></tr></thead>
            <tbody>
              {(ev?.runs ?? []).map((r) => (
                <tr key={r.runId} data-testid="run-row">
                  <td className="mono"><strong>#{r.runId}</strong></td><td className="mono">{dt(r.at)}</td><td className="mono" data-testid="run-model">{r.llmModel}</td><td style={{ whiteSpace: 'nowrap' }} data-testid="run-qs">{r.questionSetLabel}</td>
                  <td style={{ whiteSpace: 'nowrap' }}><Pill cls={r.isCurrentCorpus ? 'b-info' : 'b-mute'} mono>{r.corpusLabel}{r.isCurrentCorpus ? '（今）' : ''}</Pill></td>
                  <td className="num">{pct(r.accuracy)}</td><td className="num">{pct(r.basicAccuracy)}</td><td className="num">{pct(r.recall)}</td>
                  <td className="num">{dec2(r.mrr)}</td><td className="num">{dec2(r.faithfulness)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ev && ev.runs.length === 0 && <p style={{ margin: 0, padding: '16px 20px', fontSize: 13, color: '#5E554A' }}>まだ評価していません。</p>}
        </div>
      </div>
      <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '16px 20px 8px', display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 15, marginRight: 'auto' }}>質問ごとの結果</h3>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, minHeight: 36, cursor: 'pointer' }}>
            <input type="checkbox" checked={onlyChanged} onChange={() => setOnlyChanged((v) => !v)} style={{ width: 18, height: 18 }} data-testid="only-changed" />前提のパイプラインから正誤が変わった質問だけ</label>
        </div>
        <div className="tblbox">
          <table className="tbl">
            <thead><tr><th>ID</th><th>質問</th><th>このパイプライン</th><th>前提</th><th>変化</th><th>採点の理由</th></tr></thead>
            <tbody>
              {questions.map((q) => (
                <tr key={q.questionId} data-testid="question-row">
                  <td className="mono" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><strong>{q.questionId}</strong><br /><span style={{ color: '#5E554A' }}>{q.category}</span></td>
                  <td style={{ verticalAlign: 'top', minWidth: 260, lineHeight: 1.6 }}>{q.question}</td>
                  <td style={{ verticalAlign: 'top' }}><Pill cls={q.correct ? 'b-ok' : 'b-err'}>{q.correct ? '正答' : '誤答'}</Pill></td>
                  <td style={{ verticalAlign: 'top' }}><Pill cls={q.baseCorrect === null ? 'b-mute' : q.baseCorrect ? 'b-ok' : 'b-err'}>{q.baseCorrect === null ? '—' : q.baseCorrect ? '正答' : '誤答'}</Pill></td>
                  <td style={{ verticalAlign: 'top' }}>{q.change === '改善' ? <Pill cls="b-ok">改善</Pill> : q.change === '悪化' ? <Pill cls="b-err">悪化</Pill> : <span className="dzero">{q.change}</span>}</td>
                  <td style={{ verticalAlign: 'top', minWidth: 240, lineHeight: 1.6, color: '#433B32' }}>{q.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p style={{ margin: 0, padding: '12px 20px', fontSize: 12, color: '#5E554A', borderTop: '1px solid #E9E3D9' }}>LLM が採点する正答率は、同じ設定でも 1〜2 問（約 2〜4 ポイント）揺れます。差を見るときは、どの質問が変わったかを確かめてください。</p>
      </div>
    </div>
  );
}

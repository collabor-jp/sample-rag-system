import { useEffect, useState } from 'react';
import type { EvaluationView, JobAccepted, PipelineDetailView, QuestionSetListView } from '../../../shared/types';
import { api, qs } from '../api';
import { Pill, deltaCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { dec2, dt, pct } from '../format';

/** SC-02 パイプラインの評価の結果（Main.dc.html 429〜516 行）。質問は SC-09（AskScreen） */
export function PipelineViewScreen({ ctx, detail: dm, backLabel, onChanged }: { ctx: Ctx; detail: PipelineDetailView; backLabel: string; onChanged: () => void }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="pipeline-view">
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#5E554A' }}>
        <button type="button" className="btn-link" onClick={() => ctx.setNav({ view: null })} data-testid="breadcrumb-pipelines">{backLabel}</button>
        <span aria-hidden="true">›</span><span>{dm.name}</span><span aria-hidden="true">›</span><span>評価の結果</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 20 }} data-testid="view-title">{dm.name}</h2>
        <span className="badge b-mute mono">{dm.no} · {dm.pipelineId}</span>
        <span style={{ fontSize: 13, color: '#5E554A' }}>前提 <strong className="mono">{dm.baseId ?? '—'}</strong></span>
      </div>
      <EvalPane ctx={ctx} dm={dm} onChanged={onChanged} />
    </section>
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
    ctx.goto('compare', { compareKeys: keys, compareQuestionSetId: ev.questionSet?.questionSetId ?? null, questionSetOpen: null });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px', alignItems: 'flex-end' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="lbl" htmlFor="ev-qs">評価セット（質問と想定回答）</label>
          <select id="ev-qs" className="field" style={{ minHeight: 44, minWidth: 280 }} value={sel?.questionSetId ?? ''} data-testid="ev-qs"
            onChange={(e) => ctx.setNav({ questionSetId: Number(e.target.value) })}>
            {(sets?.options ?? []).map((o) => <option key={o.questionSetId} value={o.questionSetId}>{o.optionLabel}</option>)}
          </select>
        </div>
        <p style={{ margin: '0 auto 0 0', flex: '1 1 320px', fontSize: 13, color: '#5E554A', lineHeight: 1.6 }} data-testid="eval-lead">
          {sel ? `「${sel.label}」の ${n} 問すべてで測り、同じ評価セット・今の文書の組で評価した前提のパイプラインの最新の結果と比べます。1 回の評価で LLM を約 ${n * 3} 回呼び出します。` : '確定した評価セットがありません。パイプラインの評価のタブで評価セットを作るか取り込んでください。'}
        </p>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || blocked} onClick={() => { void run(); }} data-testid="run-eval">評価を実行</button>
      </div>
      {sel && sel.checkCount > 0 && (
        <p role="alert" style={{ margin: 0, padding: '10px 12px', borderRadius: 8, background: '#F6E1D9', color: '#9A3418', fontSize: 13, lineHeight: 1.6 }} data-testid="eval-blocked">
          「{sel.label}」に要確認の質問が {sel.checkCount} 問あるため、評価できません。正解の根拠の文が文書の今の中身に見つからないか、答えがありそうな K 未記載の質問があります。［編集］で直してから評価してください。{' '}
          <button type="button" className="btn-link" style={{ minHeight: 0, padding: 0 }} onClick={() => ctx.goto('compare', { questionSetOpen: sel.questionSetId })}>評価セットを開く</button>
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
            <div style={{ marginRight: 'auto' }}><h3 style={{ margin: '0 0 4px', fontSize: 15 }}>前提のパイプラインとの比較（質問の種類ごと）</h3><p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>{ev?.questionSet ? `評価セット「${ev.questionSet.label}」・今の文書の組で評価した実行どうし。` : ''}パイプラインの評価タブと同じ表です。正答率と、そのポイント差</p></div>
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
            <thead><tr><th>実行</th><th>日時</th><th>LLM</th><th>評価セット</th><th>文書の組</th><th className="num">正答率</th><th className="num">基礎の問</th><th className="num">根拠の取得率</th><th className="num">MRR</th><th className="num">忠実性</th></tr></thead>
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

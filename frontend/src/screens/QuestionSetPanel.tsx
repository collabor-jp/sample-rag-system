import { useEffect, useState } from 'react';
import type {
  ContextView, DocumentListView, EvaluationsAccepted, GenerateInput, JobAccepted, QuestionCategory, QuestionInput, QuestionSetDetailView, QuestionSetListView,
  QuestionSetRowView, QuestionView, SetEvaluationInput, SetEvaluationTargetView,
} from '../../../shared/types';
import { api, errorMessage } from '../api';
import { pct } from '../format';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SourcePicker } from '../components/SourcePicker';
import { Pill } from '../components/ui';
import type { Ctx } from '../ctx';

// 評価セット（SC-03 のいちばん上。Main.dc.html の「評価セット（質問と想定回答）」のカード・明細・ダイアログ。B-057）

const CATS: QuestionCategory[] = ['A 手順', 'B 条件・例外', 'C 版・時点', 'D 広さの違い', 'E 言い換え', 'F 表の読み取り',
  'G 番号・名前', 'H 表の条件検索', 'I 横断のまとめ', 'J 関係', 'K 未記載', 'L 食い違い'];
const overlay = { position: 'fixed', inset: 0, background: 'rgba(43, 38, 32, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 10 } as const;
const dialog = { width: '100%', maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', boxSizing: 'border-box', padding: 24, display: 'flex', flexDirection: 'column', gap: 14, boxShadow: '0 12px 40px rgba(43,38,32,0.2)' } as const;
const alertStyle = { margin: 0, padding: '10px 12px', borderRadius: 8, background: '#F6E1D9', color: '#9A3418', fontSize: 13, lineHeight: 1.6 } as const;
const CHECK_TIP = '正解の根拠の文が、登録した文書の今の中身に見つからない質問の数です。残っていると評価・確定ができません';
const checkCls = (c: QuestionView['check']) => (c === '要確認' ? 'b-err' : c === '対象外' ? 'b-mute' : 'b-ok');

/** 一覧のカード（FR-35） */
export function QuestionSetCard({ ctx, list, reload }: { ctx: Ctx; list: QuestionSetListView | null; reload: () => void }) {
  const [gen, setGen] = useState(false);
  const [csv, setCsv] = useState(false);
  const [del, setDel] = useState<{ id: number; label: string; n: number } | null>(null);
  const [runFor, setRunFor] = useState<QuestionSetRowView | null>(null);
  const [busy, setBusy] = useState(false);
  const open = (id: number) => ctx.setNav({ questionSetOpen: id });
  /** ダウンロードで保存する（FR-100。サーバーのフォルダーには書かない） */
  const exportCsv = async (id: number, name: string, version: number, n: number) => {
    try {
      const res = await fetch(`/api/question-sets/${id}/export`);
      if (!res.ok) { const b = (await res.json().catch(() => ({}))) as { error?: string }; throw new Error(b.error ?? `処理に失敗しました。（HTTP ${res.status}）`); }
      const fileName = `${name}_v${version}.csv`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(a.href);
      ctx.ok(`評価セット「${name}」版 ${version}（${n} 問）を「${fileName}」にエクスポートしました（列は corpus_golden_set.csv と同じ）。`);
    } catch (e) { ctx.err(e); }
  };
  const newVersion = async (id: number) => {
    try { const d = await api.post<QuestionSetDetailView>(`/api/question-sets/${id}/versions`); ctx.ok(`「${d.label}」の下書きを作りました。もとの版と、その評価の記録は変わりません。`); reload(); open(d.questionSetId); } catch (e) { ctx.err(e); }
  };
  const remove = async () => {
    if (!del) return;
    setBusy(true);
    try { await api.del(`/api/question-sets/${del.id}`); ctx.ok(`「${del.label}」を削除しました。`); setDel(null); reload(); } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };
  const s = list?.summary;
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column' }} data-testid="qs-card">
      <div style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', borderBottom: '1px solid #DDD6CA' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 15 }}>評価セット（質問と想定回答）</h2>
          {s && <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }} data-testid="qs-summary">
            <Pill cls="b-mute" title="評価セットの数">評価セット<strong className="num" style={{ fontWeight: 700 }}>{s.total}</strong></Pill>
            <Pill cls="b-ok" title="評価に使える評価セットの数">確定<strong className="num" style={{ fontWeight: 700 }}>{s.fixed}</strong></Pill>
            <Pill cls="b-warn" title="確定する前の評価セットの数。下書きでは評価できません">下書き<strong className="num" style={{ fontWeight: 700 }}>{s.draft}</strong></Pill>
            <Pill cls={s.check ? 'b-err' : 'b-mute'} title={CHECK_TIP}>要確認の質問<strong className="num" style={{ fontWeight: 700 }}>{s.check}</strong></Pill>
          </div>}
        </div>
        <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setGen(true)} data-testid="qs-generate"
            title="データのタブで業務データの全量を読み込み元に登録してから、その一部の文書を選んで、質問の下書き（評価セット）を作ります。評価は、登録した文書の全量で行います">質問を作る</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setCsv(true)} data-testid="qs-import"
            title="CSV（corpus_golden_set.csv と同じ列）を取り込みます。インポートすると、確定の評価セットの行が 1 つ増えます">インポート</button>
        </div>
      </div>
      <div className="tblbox sticky-head">
        <table className="tbl">
          <thead><tr><th>評価セット</th><th className="num">版</th><th>作り方</th><th title="評価に使えるのは「確定」の評価セットだけです。確定した評価セットは変えず、［編集］で次の版の下書きを作って直します">状態</th><th className="num">問題数</th><th title={CHECK_TIP}>要確認</th><th className="num">評価</th><th>作成日時</th><th><span style={{ position: 'absolute', left: -9999 }}>操作</span></th></tr></thead>
          <tbody>
            {(list?.sets ?? []).map((r) => (
              <tr key={r.questionSetId} data-testid="qs-row" data-label={r.label}>
                <td style={{ minWidth: 220 }}>
                  <button type="button" className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left', fontSize: 14, fontWeight: 700 }} onClick={() => open(r.questionSetId)}>{r.name}</button>
                  <div style={{ fontSize: 12, color: '#5E554A', marginTop: 2, wordBreak: 'break-all' }}>{r.source}</div>
                </td>
                <td className="num">{r.version}</td>
                <td><Pill cls="b-mute">{r.origin}</Pill></td>
                <td><Pill cls={r.status === '確定' ? 'b-ok' : 'b-warn'} testId="qs-status">{r.status}</Pill></td>
                <td className="num" data-testid="qs-count">{r.questionCount}</td>
                <td><Pill cls={r.checkCount ? 'b-err' : 'b-mute'} testId="qs-check">{r.checkCount ? `要確認 ${r.checkCount}` : 'なし'}</Pill></td>
                <td className="num">{r.runCount} 回</td>
                <td className="mono" style={{ color: '#5E554A' }}>{r.createdAt}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <div style={{ display: 'inline-flex', gap: 6 }}>
                    <button type="button" className="btn btn-sm" onClick={() => open(r.questionSetId)} aria-label={`${r.label} を開く`} data-testid="qs-open">開く</button>
                    <button type="button" className="btn btn-sm" disabled={!r.canNewVersion} title={r.canNewVersion ? '次の版の下書きを作って直します。この版と評価の記録は残ります' : '下書きは、そのまま直せます'} onClick={() => { void newVersion(r.questionSetId); }} data-testid="qs-new-version">編集</button>
                    <button type="button" className="btn btn-sm" onClick={() => { void exportCsv(r.questionSetId, r.name, r.version, r.questionCount); }} aria-label={`${r.label} をエクスポート`} title="corpus_golden_set.csv と同じ列の CSV に書き出します" data-testid="qs-export">エクスポート</button>
                    <button type="button" className="btn btn-sm btn-danger" disabled={!r.canDelete} title={r.deleteReason ?? undefined}
                      onClick={() => setDel({ id: r.questionSetId, label: r.label, n: r.questionCount })} data-testid="qs-delete">削除</button>
                    <span aria-hidden="true" style={{ alignSelf: 'center', color: '#CFC6B8' }}>|</span>
                    <button type="button" className="btn btn-sm btn-primary" disabled={!r.canRun} onClick={() => setRunFor(r)} aria-label={`${r.label} で評価を実行`}
                      title={r.runReason ?? '選んだパイプラインを、この評価セットで評価・再評価します'} data-testid="qs-run">評価を実行</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {gen && <GenerateDialog ctx={ctx} onClose={() => setGen(false)} onDone={() => { setGen(false); reload(); }} />}
      {csv && <SourcePicker kind="csv" onCancel={() => setCsv(false)}
        onImported={(d) => { setCsv(false); ctx.ok(`CSV を、評価セット「${d.label}」（${d.questionCount} 問・確定）としてインポートしました。CSV のファイルは変えていません。`); reload(); }} />}
      {del && <ConfirmDialog title="評価セットを削除しますか" body={`「${del.label}」（${del.n} 問）を削除します。まだ評価に使っていないので、評価の記録は消えません。インポートした CSV のファイルは消えません。`}
        okLabel="削除する" busy={busy} onOk={() => { void remove(); }} onCancel={() => setDel(null)} />}
      {runFor && <RunDialog ctx={ctx} set={runFor} onClose={() => setRunFor(null)} onDone={() => { setRunFor(null); reload(); }} />}
    </div>
  );
}

/** 評価セットの行の［評価を実行］（FR-101・B-067）。評価できるか・評価の状態はバックエンドが返す。開いたときは、評価できて評価済みでないものを選んでおく */
function RunDialog({ ctx, set, onClose, onDone }: { ctx: Ctx; set: QuestionSetRowView; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<SetEvaluationTargetView[] | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<SetEvaluationTargetView[]>(`/api/question-sets/${set.questionSetId}/evaluation-targets`).then((r) => {
      setRows(r);
      setSel(r.filter((x) => !x.reason && x.state !== '評価済み').map((x) => x.pipelineId));
    }).catch(ctx.err);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = (rows ?? []).filter((x) => !x.reason).map((x) => x.pipelineId);
  const fresh = (rows ?? []).filter((x) => !x.reason && x.state !== '評価済み').map((x) => x.pipelineId);
  // 一覧の順に並べて送る（バックエンドも一覧の順に積む）
  const picked = ready.filter((id) => sel.includes(id));
  const reN = (rows ?? []).filter((x) => x.state === '評価済み' && picked.includes(x.pipelineId)).length;
  const n = set.questionCount;
  const toggle = (id: string) => setSel((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const submit = async () => {
    const body: SetEvaluationInput = { pipelineIds: picked };
    setBusy(true);
    try {
      const r = await api.post<EvaluationsAccepted>(`/api/question-sets/${set.questionSetId}/evaluations`, body);
      ctx.ok(r.jobIds.length > 1 ? `「${set.label}」で ${r.jobIds.length} 件のパイプラインの評価を受け付けました。処理のタブで、1 件ずつ順に実行します。` : '処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
      ctx.setNav({ questionSetId: set.questionSetId, compareQuestionSetId: set.questionSetId, compareKeys: null });
      ctx.refreshStatus(); onDone();
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };
  return (
    <div style={overlay}>
      <div role="dialog" aria-modal="true" aria-labelledby="dlgqr" className="card" style={{ ...dialog, maxWidth: 520 }} data-testid="qs-run-dialog">
        <h2 id="dlgqr" style={{ margin: 0, fontSize: 17 }}>評価を実行</h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7 }}>評価セット「{set.name}」版 {set.version}（{n} 問）で評価します。1 つのパイプラインの評価で LLM を約 {n * 3} 回呼び出します（費用がかかります）。</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="lbl" id="qr-pipes" data-testid="qs-run-count">評価するパイプライン（{picked.length} 件を選択中）</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button type="button" className="btn-link" disabled={!fresh.length} onClick={() => setSel(fresh)} data-testid="qs-run-pick-new">未評価を選ぶ</button>
              <span style={{ color: '#CFC7B9' }} aria-hidden="true">|</span>
              <button type="button" className="btn-link" disabled={picked.length === ready.length} onClick={() => setSel(ready)} data-testid="qs-run-pick-all">すべて選ぶ</button>
              <span style={{ color: '#CFC7B9' }} aria-hidden="true">|</span>
              <button type="button" className="btn-link" disabled={!picked.length} onClick={() => setSel([])} data-testid="qs-run-pick-none">選択を解除</button>
            </div>
          </div>
          <div role="group" aria-labelledby="qr-pipes" style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid #DDD6CA', borderRadius: 8, padding: 4 }}>
            {(rows ?? []).map((x) => {
              const ok = !x.reason, on = picked.includes(x.pipelineId);
              const [st, cls, tip] = !ok ? ['準備ができていません', 'b-mute', x.reason ?? '']
                : x.state === '評価済み' ? [`評価済み ${x.lastRunAt}・${pct(x.accuracy)}`, 'b-ok', '選ぶと再評価します。前の評価の記録は残ります']
                : x.state === '文書が変わった後は未評価' ? [x.state, 'b-warn', `前の評価（${x.lastRunAt}）の後に文書が変わりました`]
                : ['未評価', 'b-warn', 'この評価セットでまだ評価していません'];
              return (
                <label key={x.pipelineId} data-testid="qs-run-row" data-pipeline={x.pipelineId}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 40, padding: '4px 8px', borderRadius: 6, fontSize: 13, cursor: ok ? 'pointer' : 'not-allowed', color: ok ? '#2B2620' : '#8A8174', background: on ? '#E3ECEA' : 'transparent' }}>
                  <input type="checkbox" checked={on} disabled={!ok} onChange={() => toggle(x.pipelineId)} style={{ width: 18, height: 18, margin: 0, flex: 'none' }} />
                  <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><span className="mono" style={{ color: '#5E554A' }}>{x.no}</span> {x.name}</span>
                  <span className={`badge ${cls}`} title={tip} data-testid="qs-run-state">{st}</span>
                </label>
              );
            })}
          </div>
        </div>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>
          {picked.length
            ? `選んだ ${picked.length} 件を処理のタブに 1 件ずつ積み、順に実行します。LLM の呼び出しは合計で約 ${picked.length * n * 3} 回です。${reN ? `うち ${reN} 件は評価済みで、再評価になります（前の評価の記録は残ります）。` : ''}`
            : '評価するパイプラインを 1 つ以上選んでください。準備ができていないもの（コレクションが未作成など）は選べません。'}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>キャンセル</button>
          <button type="button" className="btn btn-primary" disabled={busy || !picked.length} onClick={() => { void submit(); }} data-testid="qs-run-submit">選んだ {picked.length} 件を評価</button>
        </div>
      </div>
    </div>
  );
}

/** 質問を作る（FR-38）。名前と問題数だけ。［詳しく設定する］で文書と種類ごとの問題数を選ぶ */
function GenerateDialog({ ctx, onClose, onDone }: { ctx: Ctx; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [total, setTotal] = useState<24 | 48>(24);
  const [adv, setAdv] = useState(false);
  const [docs, setDocs] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get<DocumentListView>('/api/documents').then((v) => {
      const reg = v.documents.filter((d) => d.status !== '未登録').map((d) => d.docId);
      // 業務データを先に、既定の読み込み元（corpus）を後に並べる
      setDocs([...reg.filter((d) => !d.startsWith('corpus/')), ...reg.filter((d) => d.startsWith('corpus/'))]);
    }).catch(ctx.err);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const bizN = docs.filter((d) => !d.startsWith('corpus/')).length;
  const advTotal = CATS.reduce((a, c) => a + (counts[c] ?? 0), 0);
  const shown = adv ? advTotal : total;
  const kinds = adv ? CATS.filter((c) => (counts[c] ?? 0) > 0).length : 12;
  const calls = kinds + (adv ? 0 : 1) + (adv ? (counts['K 未記載'] ?? 0) : total / 12);
  const problem = !name.trim() ? '名前を入れてください' : !adv ? (!bizN ? '登録した業務データの文書がありません' : '')
    : !picked.size ? '文書を 1 本以上選んでください' : picked.size > 10 ? '文書は 10 本までです' : !advTotal ? '問題数を 1 問以上にしてください' : advTotal > 48 ? '問題数は合計 48 問までです' : '';
  const toggleAdv = () => { if (!adv) setCounts(Object.fromEntries(CATS.map((c) => [c, total / 12]))); setAdv(!adv); };
  const pickTotal = (n: 24 | 48) => { setTotal(n); if (adv) setCounts(Object.fromEntries(CATS.map((c) => [c, n / 12]))); };
  const submit = async () => {
    if (problem) return;
    setBusy(true); setError('');
    const body: GenerateInput = adv ? { name: name.trim(), docIds: [...picked], counts } : { name: name.trim(), total };
    try {
      await api.post<JobAccepted>('/api/question-sets/generate', body);
      ctx.ok('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
      ctx.refreshStatus(); onDone();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div style={overlay}>
      <div role="dialog" aria-modal="true" aria-labelledby="dlgqg" className="card" style={{ ...dialog, maxWidth: 760 }} data-testid="qs-generate-dialog">
        <h2 id="dlgqg" style={{ margin: 0, fontSize: 17 }}>質問を作る</h2>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: '#5E554A' }}>登録した業務データの文書から、評価セットの下書きを作ります（処理「質問の作成」）。どの文書から作るかと、質問の種類ごとの問題数は自動で決めます。できた下書きは、確かめて直してから［確定する］で評価に使えるようにします。</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="lbl" htmlFor="qg-name">評価セットの名前</label>
          <input id="qg-name" type="text" className="field" style={{ minHeight: 40 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 2026年度下期" data-testid="qg-name" />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="lbl" id="qg-total-l">問題数</span>
          <div role="radiogroup" aria-labelledby="qg-total-l" style={{ display: 'inline-flex', alignSelf: 'flex-start', gap: 2, padding: 4, borderRadius: 10, background: '#E8E2D7' }}>
            {([24, 48] as const).map((n) => (
              <button key={n} type="button" role="radio" aria-checked={total === n} className={total === n ? 'seg seg-on' : 'seg'} onClick={() => pickTotal(n)} data-testid={`qg-total-${n}`}>{n} 問（各種類 {n / 12} 問）</button>
            ))}
          </div>
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>12 の質問の種類に同じ数ずつ割り当てます（corpus_golden_set と同じ形にして、質問の種類ごとの正答率を比べやすくするため）。</p>
        </div>
        {!adv && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '12px 14px', borderRadius: 8, background: '#F7F4EE' }}>
            <span className="lbl">文書は自動で選びます</span>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: '#433B32' }}>対象は、登録した業務データの文書 <span data-testid="qg-biz">{bizN}</span> 本です（corpus は除く）。LLM に全文書の題名と見出しの一覧を渡して、質問の種類に合う文書を選ばせます（本文は渡しません）。たとえば、表の読み取り・表の条件検索は Excel の台帳・一覧から、版・時点は版が複数ある規程から、食い違いは規程と拠点の運用メモの組から作ります。選んだ文書は、下書きの明細に出ます。</p>
          </div>
        )}
        <button type="button" className="btn-link" style={{ alignSelf: 'flex-start', padding: 0 }} onClick={toggleAdv} aria-expanded={adv} data-testid="qg-adv">{adv ? '自動で選ぶに戻す' : '詳しく設定する（文書と問題数を自分で選ぶ）'}</button>
        {adv && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>試したい文書に寄せたいときに、文書と質問の種類ごとの問題数を自分で選びます。</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="lbl">文書（登録した文書から 1〜10 本。{picked.size} 本を選択中）</span>
              <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid #DDD6CA', borderRadius: 8, padding: '4px 8px', display: 'flex', flexDirection: 'column' }}>
                {docs.map((d) => (
                  <label key={d} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 34, fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" checked={picked.has(d)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(d)) n.delete(d); else n.add(d); return n; })} style={{ width: 18, height: 18, margin: 0 }} data-testid="qg-doc" data-doc={d} />
                    <span className="mono" style={{ wordBreak: 'break-all' }}>{d}</span>
                  </label>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="lbl">質問の種類ごとの問題数（合計 1〜48 問）</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
                {CATS.map((c) => (
                  <label key={c} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#433B32' }}>{c}
                    <select className="field" style={{ minHeight: 36, padding: '6px 8px' }} value={String(counts[c] ?? 0)} onChange={(e) => setCounts((x) => ({ ...x, [c]: Number(e.target.value) }))} data-testid="qg-count" data-cat={c}>
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => <option key={i} value={i}>{i} 問</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>K 未記載の質問は、作った後に全文書を検索し、答えがありそうなものを「要確認」にします（K の問題数ぶん LLM を呼びます）。担当が確かめて［書かれていないと確かめた］を押すと、要確認が外れます。</p>
        {error && <p role="alert" style={alertStyle} data-testid="qg-error">{error}</p>}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', paddingTop: 4, borderTop: '1px solid #E9E3D9' }}>
          <span style={{ fontSize: 13, color: '#433B32' }}>合計 <strong className="num" data-testid="qg-total">{shown}</strong> 問・LLM の呼び出し 約 <strong className="num" data-testid="qg-calls">{calls}</strong> 回{problem && <span style={{ color: '#7A4E08' }}>・{problem}</span>}</span>
          <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>キャンセル</button>
            <button type="button" className="btn btn-primary" disabled={!!problem || busy} onClick={() => { void submit(); }} data-testid="qg-ok">作成を受け付ける</button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface EditState { questionId: string; category: QuestionCategory; question: string; points: string; evidence: string; note: string; isNew: boolean; orig: string }

/** 評価セットの明細（FR-39） */
export function QuestionSetDetail({ ctx, id, onChanged }: { ctx: Ctx; id: number; onChanged: () => void }) {
  const [d, setD] = useState<QuestionSetDetailView | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [editErr, setEditErr] = useState('');
  const [cx, setCx] = useState<{ title: string; note: string; v: ContextView } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setD(await api.get<QuestionSetDetailView>(`/api/question-sets/${id}`)); } catch (e) { ctx.err(e); } };
  useEffect(() => { void load(); }, [id, ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => ctx.setNav({ questionSetOpen: null });
  const act = async (fn: () => Promise<QuestionSetDetailView>, msg: (v: QuestionSetDetailView) => string) => {
    setBusy(true);
    try { const v = await fn(); setD(v); ctx.ok(msg(v)); onChanged(); return v; } catch (e) { ctx.err(e); return null; } finally { setBusy(false); }
  };
  const base = `/api/question-sets/${id}`;
  const qpath = (qid: string) => `${base}/questions/${encodeURIComponent(qid)}`;
  const showContext = async (q: QuestionView, which: number | 'k') => {
    try {
      const v = await api.get<ContextView>(`${qpath(q.questionId)}/context?evidence=${which}`);
      setCx({ title: which === 'k' ? `答えがありそうな箇所（${q.questionId}）` : `根拠の前後（${q.questionId}）`,
        note: which === 'k' ? 'K 未記載の質問で全文書を検索したときに、答えがありそうだと判定された箇所です。本当に答えになっているかを確かめてください。' : '色の付いたところが、正解の根拠の抜き出し文です。前後は、文書の今の中身（Markdown 変換の後）から取っています。', v });
    } catch (e) { ctx.err(e); }
  };
  const saveEdit = async () => {
    if (!edit) return;
    const lines = edit.evidence.split('\n').map((x) => x.trim()).filter(Boolean);
    const bad = lines.find((x) => x.indexOf('#') < 1);
    if (bad) { setEditErr(`正解の根拠は「文書の ID#抜き出し文」の形で書いてください（${bad}）。`); return; }
    const body: QuestionInput = {
      questionId: edit.questionId.trim(), category: edit.category, question: edit.question.trim(), note: edit.note.trim(),
      points: edit.points.split('\n').map((x) => x.trim()).filter(Boolean),
      evidence: lines.map((x) => { const k = x.indexOf('#'); return { docId: x.slice(0, k).trim(), quote: x.slice(k + 1).trim() }; }),
    };
    setBusy(true); setEditErr('');
    try {
      const v = edit.isNew ? await api.post<QuestionSetDetailView>(`${base}/questions`, body) : await api.put<QuestionSetDetailView>(qpath(edit.orig), body);
      setD(v); setEdit(null);
      const q = v.questions.find((x) => x.questionId === body.questionId);
      ctx.ok(`質問「${body.questionId}」を保存しました。${q?.checkReason ? `要確認：${q.checkReason}` : ''}`);
      onChanged();
    } catch (e) { setEditErr(errorMessage(e)); } finally { setBusy(false); }
  };
  if (!d) return null;
  const basicPreview = (() => { const ls = (edit?.evidence ?? '').split('\n').map((x) => x.trim()).filter(Boolean); return ls.length > 0 && ls.every((x) => /\.txt#/i.test(x)); })();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="qs-detail">
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#5E554A' }}>
        <button type="button" className="btn-link" onClick={close} data-testid="qs-back">パイプラインの評価</button><span aria-hidden="true">›</span><span>評価セット（質問と想定回答）</span><span aria-hidden="true">›</span><span>{d.label}</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>{d.name}</h2>
        <span className="badge b-mute mono">版 {d.version}</span>
        <Pill cls="b-mute">{d.origin}</Pill>
        <Pill cls={d.status === '確定' ? 'b-ok' : 'b-warn'} testId="qs-detail-status">{d.status}</Pill>
        <span style={{ fontSize: 13, color: '#5E554A' }}>{d.questionCount} 問・{d.source}・作成 {d.createdAt}・評価 {d.runCount} 回</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          {d.canEdit && <>
            <button type="button" className="btn btn-sm" onClick={() => { setEditErr(''); setEdit({ questionId: '', category: 'A 手順', question: '', points: '', evidence: '', note: '', isNew: true, orig: '' }); }} data-testid="qs-add">質問を足す</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={!d.canConfirm || busy} title={d.confirmReason ?? undefined}
              onClick={() => { void act(() => api.post(`${base}/confirm`), (v) => `「${v.label}」を確定しました。評価セットの行の［評価を実行］か、パイプラインの明細の［評価を実行］で評価できます。これからは変えられません。`); }} data-testid="qs-confirm">確定する</button>
          </>}
          {d.canNewVersion && <button type="button" className="btn btn-primary btn-sm" onClick={() => { void act(() => api.post(`${base}/versions`), (v) => `「${v.label}」の下書きを作りました。もとの版と、その評価の記録は変わりません。`).then((v) => { if (v) ctx.setNav({ questionSetOpen: v.questionSetId }); }); }} data-testid="qs-detail-new-version">編集</button>}
        </div>
      </div>
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: '#433B32' }}>
        {d.canEdit ? '下書きです。質問・回答の要点・正解の根拠を確かめて直し、［確定する］を押します。確定すると評価に使えるようになり、それからは変えられません。'
          : `確定した評価セットは変えられません（BR-31）。直すときは［編集］で、版 ${d.nextVersion} の下書きを作ります。この版と、この版で評価した記録は残ります。`}
      </p>
      {d.docs.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }} data-testid="qs-docs">
          <span className="lbl" style={{ marginRight: 4 }}>{d.autoDocs ? '自動で選んだ文書' : '使った文書'}（{d.docs.length} 本）</span>
          {d.docs.map((x) => <span key={x} className="badge b-mute mono">{x}</span>)}
        </div>
      )}
      {d.checkCount > 0 && <p role="alert" style={alertStyle} data-testid="qs-check-alert">要確認の質問が {d.checkCount} 問あります。正解の根拠の文が、登録した文書の今の中身に見つからないか、答えがありそうな K 未記載の質問があります。{d.canEdit ? '［直す］で直すか、質問を消してください。要確認の質問が残っているあいだは確定できません。' : 'この版では評価できません。［編集］で直してください。'}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <span className="lbl" style={{ marginRight: 4 }}>質問の種類ごとの問題数</span>
        {d.categories.map((c) => <Pill key={c.category} cls={c.count ? 'b-info' : 'b-mute'}>{c.category} <strong className="num">{c.count}</strong></Pill>)}
      </div>
      <div className="card tblbox sticky-head">
        <table className="tbl">
          <thead><tr><th>ID</th><th>質問</th><th>回答の要点</th><th>正解の根拠</th><th>照合</th><th><span style={{ position: 'absolute', left: -9999 }}>操作</span></th></tr></thead>
          <tbody>
            {d.questions.map((q) => (
              <tr key={q.questionId} className={q.check === '要確認' ? 'row-warn' : undefined} data-testid="qs-question" data-qid={q.questionId}>
                <td className="mono" style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}><strong>{q.questionId}</strong><br /><span style={{ color: '#5E554A' }}>{q.category}</span>{q.isBasic && <><br /><span className="badge b-mute" style={{ marginTop: 4 }}>基礎</span></>}</td>
                <td style={{ verticalAlign: 'top', minWidth: 240, lineHeight: 1.6 }}>{q.question}</td>
                <td style={{ verticalAlign: 'top', minWidth: 180 }}><ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>{q.points.map((p) => <li key={p}>{p}</li>)}</ul></td>
                <td style={{ verticalAlign: 'top', minWidth: 260 }}>
                  {!q.evidence.length && <span style={{ color: '#6F665A' }}>—（K 未記載は根拠を持たない）</span>}
                  {q.evidence.map((e, i) => (
                    <div key={i} style={{ marginBottom: 6, lineHeight: 1.6 }}>
                      <span className="mono" style={{ color: '#5E554A', wordBreak: 'break-all' }}>{e.docId}</span><br />「{e.quote}」<br />
                      <button type="button" className="btn-link" style={{ minHeight: 28, padding: 0 }} onClick={() => { void showContext(q, i); }} aria-label={`${q.questionId} の根拠の前後を見る`} data-testid="qs-context">前後を見る</button>
                    </div>
                  ))}
                </td>
                <td style={{ verticalAlign: 'top', minWidth: 120 }}>
                  <Pill cls={checkCls(q.check)} testId="qs-question-check">{q.check}</Pill>
                  {q.checkReason && <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: '#9A3418' }}>{q.checkReason}</div>}
                  {q.kFound && d.canEdit && (
                    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                      <button type="button" className="btn-link" style={{ minHeight: 28, padding: 0 }} onClick={() => { void showContext(q, 'k'); }} data-testid="qs-k-show">答えがありそうな箇所を見る</button>
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { void act(() => api.post(`${qpath(q.questionId)}/k-confirm`), () => `「${q.questionId}」を、答えが書かれていないと担当が確かめた質問にしました。`); }} data-testid="qs-k-confirm">書かれていないと確かめた</button>
                    </div>
                  )}
                </td>
                <td style={{ verticalAlign: 'top', textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {d.canEdit && (
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button type="button" className="btn btn-sm" aria-label={`${q.questionId} を直す`} data-testid="qs-edit"
                        onClick={() => { setEditErr(''); setEdit({ questionId: q.questionId, category: q.category, question: q.question, points: q.points.join('\n'), evidence: q.evidence.map((e) => `${e.docId}#${e.quote}`).join('\n'), note: q.note, isNew: false, orig: q.questionId }); }}>直す</button>
                      <button type="button" className="btn btn-sm btn-danger" aria-label={`${q.questionId} を消す`} disabled={busy} data-testid="qs-remove"
                        onClick={() => { void act(() => api.del(qpath(q.questionId)), () => `質問「${q.questionId}」を下書きから消しました。`); }}>消す</button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <div style={overlay}>
          <div role="dialog" aria-modal="true" aria-labelledby="dlgqe" className="card" style={{ ...dialog, maxWidth: 680, gap: 12 }} data-testid="qs-edit-dialog">
            <h2 id="dlgqe" style={{ margin: 0, fontSize: 17 }}>{edit.isNew ? '質問を足す' : `質問を直す（${edit.orig}）`}</h2>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '0 0 140px' }}><label className="lbl" htmlFor="qe-id">質問ID</label>
                <input id="qe-id" type="text" className="field" style={{ minHeight: 40 }} value={edit.questionId} disabled={!edit.isNew} onChange={(e) => setEdit({ ...edit, questionId: e.target.value })} placeholder="例: A5" data-testid="qe-id" /></div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 200px' }}><label className="lbl" htmlFor="qe-cat">質問の種類</label>
                <select id="qe-cat" className="field" style={{ minHeight: 40 }} value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value as QuestionCategory })} data-testid="qe-cat">
                  {CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="qe-q">質問</label>
              <textarea id="qe-q" className="field" rows={2} style={{ resize: 'vertical', lineHeight: 1.6 }} value={edit.question} onChange={(e) => setEdit({ ...edit, question: e.target.value })} data-testid="qe-q" /></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="qe-p">回答の要点（1 行に 1 つ。採点では、すべてを満たすと正答）</label>
              <textarea id="qe-p" className="field" rows={3} style={{ resize: 'vertical', lineHeight: 1.6 }} value={edit.points} onChange={(e) => setEdit({ ...edit, points: e.target.value })} data-testid="qe-p" /></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="qe-e">正解の根拠（1 行に 1 つ。「文書の ID#抜き出し文」。抜き出し文は文書の本文のとおりに書く）</label>
              <textarea id="qe-e" className="field mono" rows={3} style={{ resize: 'vertical', lineHeight: 1.6 }} value={edit.evidence} onChange={(e) => setEdit({ ...edit, evidence: e.target.value })} data-testid="qe-e" /></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="qe-n">備考</label>
              <input id="qe-n" type="text" className="field" style={{ minHeight: 40 }} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></div>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>基礎の問：<strong>{basicPreview ? 'はい' : 'いいえ'}</strong>（正解の根拠がすべて txt にあるとき「はい」）。保存すると、根拠の文が登録した文書にあるかを照らし直します。K 未記載の質問を足す・文を変えたときは、全文書を検索し直します（LLM 1 回）。</p>
            {editErr && <p role="alert" style={alertStyle} data-testid="qe-error">{editErr}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setEdit(null)}>キャンセル</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { void saveEdit(); }} data-testid="qe-save">保存する</button>
            </div>
          </div>
        </div>
      )}
      {cx && (
        <div style={overlay}>
          <div role="dialog" aria-modal="true" aria-labelledby="dlgcx" className="card" style={{ ...dialog, maxWidth: 680, gap: 12 }} data-testid="qs-context-dialog">
            <h2 id="dlgcx" style={{ margin: 0, fontSize: 17 }}>{cx.title}</h2>
            <span className="mono" style={{ color: '#5E554A', wordBreak: 'break-all' }}>{cx.v.docId}</span>
            {cx.v.found ? <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '14px 16px', borderRadius: 8, background: '#F7F4EE', fontSize: 14, lineHeight: 1.8 }}>
                {cx.v.heading && <span className="lbl">{cx.v.heading}</span>}
                {cx.v.before && <p style={{ margin: 0, color: '#5E554A' }}>{cx.v.before}</p>}
                <p style={{ margin: 0 }} data-testid="qs-context-line">{cx.v.pre}<mark style={{ background: '#F5E6C8', color: '#2B2620', padding: '1px 2px', borderRadius: 3 }}>{cx.v.match}</mark>{cx.v.post}</p>
                {cx.v.after && <p style={{ margin: 0, color: '#5E554A' }}>{cx.v.after}</p>}
              </div>
              <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>{cx.note}</p>
            </> : <p role="alert" style={alertStyle} data-testid="qs-context-missing">この抜き出し文は、文書の今の中身に見つかりません（要確認）。下書きなら［直す］で、文書の本文のとおりに直してください。</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button type="button" className="btn" onClick={() => setCx(null)}>閉じる</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

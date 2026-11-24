import { useEffect, useState } from 'react';
import type { ChoiceOption, CustomPipelinePreview, CustomPipelineSettings, PipelineDetailView, StageCell } from '../../../shared/types';
import { api, qs } from '../api';
import type { Ctx } from '../ctx';

interface Build { baseId: string; name: string; settings: CustomPipelineSettings | null }

function Sel({ id, label, value, options, onChange }: { id: string; label: string; value: string; options: ChoiceOption[]; onChange: (v: string) => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label className="lbl" htmlFor={id}>{label}</label>
      <select id={id} className="field" style={{ minHeight: 40 }} value={value} onChange={(e) => onChange(e.target.value)} data-testid={id}>
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </div>
  );
}

const Cell = ({ c }: { c: StageCell }) => (
  <td style={{ verticalAlign: 'top', padding: '8px 6px' }}><span className={c.changed ? 'comp comp-chg' : 'comp'} data-changed={c.changed ? '1' : '0'}>{c.value}</span></td>
);

/** SC-07 独自のパイプラインを作るカード（Main.dc.html 308〜341 行）。出来上がりと選べるかどうかは、バックエンドが返す（BR-13） */
export function BuildCard({ ctx, onSaved, onCancel }: { ctx: Ctx; onSaved: (dm: PipelineDetailView) => void; onCancel: () => void }) {
  const [b, setB] = useState<Build>({ baseId: 'parent_child', name: '', settings: null });
  const [pv, setPv] = useState<CustomPipelinePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const s = b.settings;
  const query = qs({ baseId: b.baseId, name: b.name, collectionId: s?.collectionId, filter: s?.filter, retrieve: s?.retrieve, rerank: s ? String(s.rerank) : undefined, context: s?.context });

  useEffect(() => {
    let live = true;
    api.get<CustomPipelinePreview>(`/api/custom-pipelines/preview${query}`).then((p) => {
      if (!live) return;
      setPv(p);
      // 複製元を選んだとき（設定が空）は、複製元の手法を入れる
      if (!b.settings) setB((x) => ({ ...x, settings: p.settings }));
    }).catch(ctx.err);
    return () => { live = false; };
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<CustomPipelineSettings>) => setB((x) => ({ ...x, settings: x.settings ? { ...x.settings, ...patch } : x.settings }));
  const save = async () => {
    if (!s || !pv || pv.error) return;
    setBusy(true);
    try {
      const dm = await api.post<PipelineDetailView>('/api/custom-pipelines', { name: b.name.trim(), baseId: b.baseId, ...s });
      ctx.ok(`独自のパイプライン「${dm.name}」を保存しました。`);
      onSaved(dm);
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };
  const showErr = !!pv?.error && !!b.name.trim();

  return (
    <div className="card" style={{ flex: 'none', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14, borderColor: '#C5D6D2', background: '#F4F7F5' }} data-testid="build-card">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center' }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>独自のパイプラインを作る</h3>
        <span style={{ fontSize: 12, color: '#5E554A' }}>複製元が前提のパイプラインになります。保存した定義は変えられません（変えるときは、それを複製元にして作ります）。</span>
      </div>
      {pv && s && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px', alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label className="lbl" htmlFor="bd-base">複製元</label>
              <select id="bd-base" className="field" style={{ minHeight: 40 }} value={b.baseId} onChange={(e) => setB((x) => ({ ...x, baseId: e.target.value, settings: null }))} data-testid="bd-base">
                {pv.bases.map((o) => <option key={o.pipelineId} value={o.pipelineId}>{o.label}</option>)}
              </select>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 220px' }}>
              <label className="lbl" htmlFor="bd-name">名前</label>
              <input id="bd-name" type="text" className="field" style={{ minHeight: 40 }} value={b.name} maxLength={60} placeholder="例: 絞り込み＋再ランキング"
                onChange={(e) => setB((x) => ({ ...x, name: e.target.value }))} data-testid="bd-name" />
            </div>
            <Sel id="bd-coll" label="コレクション" value={s.collectionId} options={pv.options.collectionId} onChange={(v) => set({ collectionId: v })} />
            <Sel id="bd-filter" label="絞り込み" value={s.filter} options={pv.options.filter} onChange={(v) => set({ filter: v as CustomPipelineSettings['filter'] })} />
            <Sel id="bd-retrieve" label="候補の取得" value={s.retrieve} options={pv.options.retrieve} onChange={(v) => set({ retrieve: v as CustomPipelineSettings['retrieve'] })} />
            <Sel id="bd-rerank" label="採点し直し" value={s.rerank ? 'yes' : 'no'} options={pv.options.rerank} onChange={(v) => set({ rerank: v === 'yes' })} />
            <Sel id="bd-context" label="渡す文脈" value={s.context} options={pv.options.context} onChange={(v) => set({ context: v as CustomPipelineSettings['context'] })} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="lbl">出来上がり（色付き＝複製元から変えたところ）</span>
            <div className="card tblbox">
              <table className="tbl">
                <thead>
                  <tr><th colSpan={4} style={{ textAlign: 'center', color: '#2B2620' }}>蓄積フェーズ</th><th colSpan={5} style={{ textAlign: 'center', borderLeft: '1px solid #DDD6CA', color: '#2B2620' }}>推論フェーズ</th></tr>
                  <tr><th>読み込み</th><th>分割</th><th>索引</th><th>コレクション</th><th style={{ borderLeft: '1px solid #DDD6CA' }}>振り分け</th><th>絞り込み</th><th>候補の取得</th><th>採点し直し</th><th>渡す文脈</th></tr>
                </thead>
                <tbody><tr data-testid="build-preview">
                  {[pv.cells.load, pv.cells.split, pv.cells.index, pv.cells.collection, pv.cells.route, pv.cells.filter, pv.cells.retrieve, pv.cells.rerank, pv.cells.context].map((c, i) => <Cell key={i} c={c} />)}
                </tr></tbody>
              </table>
            </div>
          </div>
        </>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', alignItems: 'center', justifyContent: 'flex-end' }}>
        {showErr && <span style={{ marginRight: 'auto', fontSize: 12, color: '#7E2A12' }} data-testid="build-error">{pv?.error}</span>}
        <button type="button" className="btn btn-sm" onClick={onCancel} data-testid="build-cancel">取り消す</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => { void save(); }} disabled={busy || !pv || !!pv.error} data-testid="build-save">保存する</button>
      </div>
    </div>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import type { ChunkCountView, ChunkSize, CollectionInput, CollectionListView, CollectionPreview, CollectionView, EmbeddingModel, JobAccepted, LoadMode, Provider } from '../../../shared/types';
import { PROVIDER_LABEL } from '../../../shared/types';
import { api, qs } from '../api';
import { Pill, Segment, readyCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { dt } from '../format';

/** コレクションを SC-05 のどの項目で開くか（docs/design-features.md SC-05 のツリー） */
function storeOf(c: CollectionView): { store: string; name: string } {
  if (c.kindLabel.includes('FTS5')) return { store: 'SQLite3', name: c.collectionId };
  if (c.kindLabel.startsWith('文書ストア')) return { store: 'SQLite3', name: 'nodes' };
  if (c.kindLabel.startsWith('SQLite3 のテーブル')) return { store: 'SQLite3', name: 'xl_tables' };
  return { store: 'Chroma', name: c.collectionId };
}

/** SC-06 コレクション（Main.dc.html 219〜299 行） */
export function CollectionScreen({ ctx }: { ctx: Ctx }) {
  const [sub, setSub] = useState<'coll' | 'chunks'>('coll');
  const seg = <div><Segment label="コレクション" items={[['coll', '一覧'], ['chunks', 'チャンク数', '文書ごと・コレクションごとのチャンク数。合計の行は、一覧の「保存件数」と一致します。「—」は、その文書が入らないコレクション（flat_* には txt だけが入る）か、削除した文書です。']]} value={sub} onChange={setSub} testId="coll-seg" /></div>;
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {sub === 'coll' ? <CollList ctx={ctx} seg={seg} /> : <>{seg}<ChunkCounts ctx={ctx} /></>}
    </section>
  );
}

/** 一覧。上の 1 行に、セグメント（seg）と、追加するときの既定の埋め込みのモデルを並べる */
function CollList({ ctx, seg }: { ctx: Ctx; seg: ReactNode }) {
  const [list, setList] = useState<CollectionListView | null>(null);
  const [form, setForm] = useState<Omit<CollectionInput, 'model'>>({ load: 'converted', split: 'heading', size: 1500, meta: true, fts: true });
  // 埋め込みのモデルは、選ぶまでは設定のモデル（追加するときの既定。FR-62）
  const [picked, setPicked] = useState<EmbeddingModel | null>(null);
  const model = picked ?? (list?.embedding.model as EmbeddingModel | undefined) ?? 'text-embedding-3-small';
  const [preview, setPreview] = useState<CollectionPreview | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => { try { setList(await api.get<CollectionListView>('/api/collections')); } catch (e) { ctx.err(e); } };
  useEffect(() => { void load(); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const heading = form.split === 'heading';
    api.get<CollectionPreview>(`/api/collections/preview${qs({ load: form.load, split: form.split, size: form.size, meta: heading && form.meta, fts: heading && form.fts, model })}`)
      .then(setPreview).catch(ctx.err);
  }, [form, list, model]); // eslint-disable-line react-hooks/exhaustive-deps

  const accepted = () => { ctx.ok('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。'); ctx.refreshStatus(); };
  const create = async () => {
    setBusy(true);
    const heading = form.split === 'heading';
    try { await api.post<JobAccepted>('/api/collections', { ...form, meta: heading && form.meta, fts: heading && form.fts, model }); accepted(); await load(); }
    catch (e) { ctx.err(e); } finally { setBusy(false); }
  };
  const rebuild = async (id: string) => {
    setBusy(true);
    try { await api.post<JobAccepted>(`/api/collections/${encodeURIComponent(id)}/rebuild`); accepted(); await load(); }
    catch (e) { ctx.err(e); } finally { setBusy(false); }
  };

  const heading = form.split === 'heading';
  const e = list?.embedding;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24 }}>
        {seg}
        <div style={{ display: 'inline-flex', alignItems: 'baseline', gap: 10, fontSize: 13, whiteSpace: 'nowrap' }}>
          <span className="lbl">追加するときの既定の埋め込みのモデル（設定のタブ）</span>
          <span className="mono" style={{ fontSize: 13, fontWeight: 500 }} data-testid="coll-embedding">{e ? `${PROVIDER_LABEL[e.provider as Provider] ?? e.provider} / ${e.model} · ${e.dimensions} 次元` : '—'}</span>
          <button type="button" className="btn-link" style={{ minHeight: 0, padding: 0 }} onClick={() => ctx.goto('conn')} data-testid="open-settings">設定で変える</button>
        </div>
      </div>
      <div className="card" style={{ padding: '14px 18px', display: 'flex', flexWrap: 'wrap', gap: '12px 16px', alignItems: 'flex-end' }}>
        <div style={{ flex: '1 0 100%', display: 'flex', alignItems: 'center', gap: 12 }}>
          <h3 style={{ margin: '0 auto 0 0', fontSize: 15 }}>コレクションを追加</h3>
          {preview?.error && <span style={{ fontSize: 12, color: '#7E2A12' }} data-testid="coll-add-error">{preview.error}</span>}
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || !preview || !!preview.error} onClick={() => { void create(); }} data-testid="coll-create">作成する</button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="nc-load">読み込み</label>
          <select id="nc-load" className="field" style={{ minHeight: 40 }} value={form.load} onChange={(ev) => setForm({ ...form, load: ev.target.value as LoadMode })} data-testid="coll-add-load">
            <option value="txt">txt のみ</option><option value="converted">txt＋Markdown 変換</option></select></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="nc-split">分割</label>
          <select id="nc-split" className="field" style={{ minHeight: 40 }} value={form.split} onChange={(ev) => setForm({ ...form, split: ev.target.value as 'para' | 'heading' })} data-testid="coll-add-split">
            <option value="para">段落優先</option><option value="heading">見出しで節＋見出しのパス</option></select></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="nc-size">大きさ</label>
          <select id="nc-size" className="field" style={{ minHeight: 40 }} value={form.size} onChange={(ev) => setForm({ ...form, size: Number(ev.target.value) as ChunkSize })} data-testid="coll-add-size">
            <option value={200}>200 字</option><option value={500}>500 字</option><option value={1000}>1,000 字</option><option value={1500}>1,500 字</option></select></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><label className="lbl" htmlFor="nc-model">埋め込みのモデル</label>
          <select id="nc-model" className="field mono" style={{ minHeight: 40, fontSize: 13 }} value={model} onChange={(ev) => setPicked(ev.target.value as EmbeddingModel)} data-testid="coll-add-model">
            <option value="text-embedding-3-small">text-embedding-3-small（1536 次元）</option><option value="text-embedding-3-large">text-embedding-3-large（3072 次元）</option></select></div>
        {heading && (
          <>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, minHeight: 40, cursor: 'pointer' }}><input type="checkbox" checked={form.meta} onChange={() => setForm({ ...form, meta: !form.meta })} style={{ width: 18, height: 18 }} data-testid="coll-add-meta" />施行日のメタデータ</label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, minHeight: 40, cursor: 'pointer' }}><input type="checkbox" checked={form.fts} onChange={() => setForm({ ...form, fts: !form.fts })} style={{ width: 18, height: 18 }} data-testid="coll-add-fts" />キーワード検索用（FTS5）</label>
          </>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 'auto', alignItems: 'flex-end' }}>
          <span style={{ fontSize: 12, color: '#5E554A', minHeight: 40, display: 'inline-flex', alignItems: 'center' }}>名前 <strong className="mono" style={{ color: '#2B2620', marginLeft: 4 }} data-testid="coll-add-name">{preview ? `${preview.name}${preview.ftsName ? `（＋${preview.ftsName}）` : ''}` : '—'}</strong></span>
        </div>
      </div>
      <div className="card tblbox sticky-head">
        <table className="tbl">
          <thead><tr><th>コレクション</th><th>種類</th><th>パイプライン</th><th className="num">保存件数</th><th>準備</th><th title="そのコレクションの投入・再計算・質問に使うモデルです。名前の末尾が _large なら text-embedding-3-large、それ以外は text-embedding-3-small で、設定のタブで変えても変わりません">埋め込みのモデル</th><th>作成日時</th><th><span className="sr-only-x">操作</span></th></tr></thead>
          <tbody>
            {(list?.collections ?? []).map((c) => {
              const made = c.builtAt !== null;
              return (
                <tr key={c.collectionId} className={made ? '' : 'row-mute'} data-testid={`coll-row-${c.collectionId}`} data-ready={c.readiness}>
                  <td className="mono"><strong>{c.collectionId}</strong></td>
                  <td style={{ color: '#5E554A' }}>{c.kindLabel}</td>
                  <td className="mono" style={{ color: '#5E554A', whiteSpace: 'normal', maxWidth: 320 }} data-testid="coll-used">{[...c.usedByBuiltin, ...c.usedByCustom].join('、') || '—'}</td>
                  <td className="num" style={{ fontWeight: 700 }} data-testid="coll-count">{c.count === null ? '—' : `${c.count.toLocaleString('ja-JP')}${c.countNote}`}</td>
                  <td><Pill cls={readyCls(c.readiness)}>{c.readiness}</Pill></td>
                  <td className="mono" style={{ color: '#5E554A', whiteSpace: 'nowrap' }} data-testid="coll-recorded">
                    {c.embeddingModel ? `${c.embeddingModel} · ${c.dimensions} 次元` : '—（ベクトルなし）'}</td>
                  <td className="mono">{dt(c.builtAt)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {c.canView && <button type="button" className="btn-link" style={{ marginRight: 8 }} onClick={() => ctx.goto('db', { store: storeOf(c) })} data-testid={`coll-view-${c.collectionId}`}>データ参照</button>}
                    {c.action ? (
                      <button type="button" className="btn btn-sm" disabled={busy || !!c.blockedReason} onClick={() => { void rebuild(c.collectionId); }}
                        aria-label={`${c.collectionId} を${c.action}`} title={c.blockedReason ?? (c.action === '再計算' ? '同じモデルで中身を作り直します' : undefined)} data-testid={`coll-rebuild-${c.collectionId}`}>{c.action}</button>
                    ) : <span style={{ color: '#6F665A', fontSize: 13 }} data-testid={`coll-with-${c.collectionId}`}>{c.withPrimary} と一緒に{made ? '再計算' : '作成'}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="card" style={{ padding: '16px 20px', display: 'flex', flexWrap: 'wrap', gap: '8px 32px', alignItems: 'baseline' }}>
        <div style={{ marginRight: 'auto' }}><h3 style={{ margin: '0 0 4px', fontSize: 15 }}>文書ストアの件数</h3><p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>SQLite3 の nodes テーブル、種類ごとの件数。chunk は、ベクトルのコレクションの保存件数を足した値と一致します。</p></div>
        {(list?.nodeKinds ?? []).map((k) => <div key={k.kind} style={{ display: 'flex', gap: 10, alignItems: 'baseline' }} data-testid={`node-kind-${k.kind}`}><span className="mono">{k.kind}</span><span className="num" style={{ fontSize: 22, fontWeight: 700 }}>{k.count.toLocaleString('ja-JP')}</span></div>)}
      </div>
    </div>
  );
}

function ChunkCounts({ ctx }: { ctx: Ctx }) {
  const [cc, setCc] = useState<ChunkCountView | null>(null);
  useEffect(() => { api.get<ChunkCountView>('/api/collections/chunk-counts').then(setCc).catch(ctx.err); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card tblbox sticky-head">
        <table className="tbl" data-testid="chunk-table">
          <thead><tr><th>文書</th><th>形式</th>{(cc?.columns ?? []).map((c) => <th key={c} className="num mono">{c}</th>)}</tr></thead>
          <tbody>
            <tr data-testid="chunk-total"><td style={{ fontWeight: 700 }}>合計</td><td />{(cc?.totals ?? []).map((v, i) => <td key={i} className="num" style={{ fontWeight: 700, background: '#F7F4EE' }}>{v.toLocaleString('ja-JP')}</td>)}</tr>
            {(cc?.rows ?? []).map((r) => (
              <tr key={r.docId} data-testid="chunk-row" data-doc={r.name}>
                <td style={{ fontWeight: 500, minWidth: 260 }}>{r.name}</td><td><span className="mono">{r.docType}</span></td>
                {r.counts.map((v, i) => <td key={i} className={v ? 'num' : 'num dzero'}>{v ? v.toLocaleString('ja-JP') : '—'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

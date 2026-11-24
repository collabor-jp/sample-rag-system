import { Fragment, useEffect, useState } from 'react';
import type { StoreContentView, StoreTreeView } from '../../../shared/types';
import { api } from '../api';
import type { Ctx } from '../ctx';

/** SC-05 データ管理（開発者向け）（Main.dc.html 848〜897 行） */
export function StoreScreen({ ctx }: { ctx: Ctx }) {
  const [tree, setTree] = useState<StoreTreeView | null>(null);
  const [content, setContent] = useState<StoreContentView | null>(null);
  const sel = ctx.nav.store ?? { store: 'SQLite3', name: 'documents' };
  // ストアのタブ。開いているもののストアに合わせる（コレクションの［データ参照］から開いたときも）
  const [cur, setCur] = useState(sel.store);
  // 本文を開いている行（表を切り替えたら閉じる。B-065）と、メタデータを出すか（B-066）
  const [openRows, setOpenRows] = useState<Set<number>>(new Set());
  const [metaOpen, setMetaOpen] = useState(false);
  useEffect(() => { setOpenRows(new Set()); }, [sel.store, sel.name]);
  const toggleRow = (i: number) => setOpenRows((o) => { const n = new Set(o); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  useEffect(() => { setCur(sel.store); }, [sel.store]);
  const pickStore = (store: string) => {
    setCur(store);
    const first = tree?.stores.find((g) => g.store === store)?.groups.flatMap((k) => k.items).find((t) => !t.disabled);
    if (first) ctx.setNav({ store: { store: first.store, name: first.name } });
  };

  useEffect(() => { api.get<StoreTreeView>('/api/stores').then(setTree).catch(ctx.err); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.get<StoreContentView>(`/api/stores/${encodeURIComponent(sel.store)}/${encodeURIComponent(sel.name)}`).then(setContent).catch(ctx.err);
  }, [sel.store, sel.name]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="card" style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* ストアのタブは、左のツリーと右の表を包むカードの上端に置く */}
      <div role="tablist" aria-label="ストア" style={{ flex: 'none', display: 'flex', padding: '0 12px', borderBottom: '1px solid #DDD6CA' }}>
        {(tree?.stores ?? []).map((g) => (
          <button key={g.store} type="button" role="tab" aria-selected={g.store === cur} className={g.store === cur ? 'tab tab-on' : 'tab'}
            onClick={() => pickStore(g.store)} data-testid={`store-tab-${g.store}`}>
            {g.store}<span className="mono" style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: '#5E554A' }}>{g.path}</span>
          </button>
        ))}
      </div>
      <div style={{ flex: '1 1 0', minHeight: 0, display: 'flex', alignItems: 'stretch' }}>
        <nav aria-label="データストア" style={{ flex: '0 0 300px', minHeight: 0, overflowY: 'auto', padding: 8, borderRight: '1px solid #DDD6CA', display: 'flex', flexDirection: 'column', gap: 2 }} data-testid="store-tree">
          {(tree?.stores ?? []).filter((g) => g.store === cur).flatMap((g) => g.groups).map((k) => (
            <div key={k.label}>
              <div className="lbl" style={{ padding: '6px 12px 2px 16px' }}>{k.label}</div>
              {k.items.map((t) => {
                const on = t.store === sel.store && t.name === sel.name;
                return (
                  <button key={t.name} type="button" className={on ? 'dbbtn dbbtn-on' : 'dbbtn'} style={{ paddingLeft: 28 }} disabled={t.disabled}
                    onClick={() => ctx.setNav({ store: { store: t.store, name: t.name } })} data-testid={`store-item-${t.store}/${t.name}`}>
                    <span className="mono" style={{ fontSize: 13 }}>{t.name}</span>
                    <span className="num" style={{ fontSize: 12, color: '#5E554A' }}>{t.disabled ? '未作成' : t.rows === null ? '' : t.rows.toLocaleString('ja-JP')}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {content && (
            <>
              <div style={{ flex: 'none', padding: '16px 20px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, color: '#5E554A' }}>{content.store} › {content.kind}</div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                  <h3 style={{ margin: 0, fontSize: 16 }} className="mono" data-testid="store-name">{content.name}</h3><span style={{ fontSize: 12, color: '#5E554A' }}>{content.rows.toLocaleString('ja-JP')} 件</span>
                  {content.meta.length > 0 && (
                    <button type="button" className="btn-link" style={{ marginLeft: 'auto', padding: 0, minHeight: 0, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      onClick={() => setMetaOpen(!metaOpen)} aria-expanded={metaOpen} data-testid="store-meta-toggle">
                      <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={metaOpen ? 'M1 5h8' : 'M1 5h8M5 1v8'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>詳細情報
                    </button>
                  )}
                </div>
                {content.description && <p style={{ margin: 0, fontSize: 13, color: '#433B32', lineHeight: 1.6 }} data-testid="store-desc">{content.description}</p>}
                {content.meta.length > 0 && metaOpen && (
                  <dl style={{ margin: 0, alignSelf: 'flex-end', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '4px 16px', fontSize: 11 }} data-testid="store-meta">
                    {content.meta.map((x) => <div key={x.key} style={{ display: 'flex', gap: 6 }}><dt className="mono" style={{ color: '#5E554A' }}>{x.key}</dt><dd className="mono" style={{ margin: 0, fontWeight: 500 }}>{x.value}</dd></div>)}
                  </dl>
                )}
              </div>
              <div className="tblbox" style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', borderTop: '1px solid #DDD6CA' }} data-testid="store-table-box">
                <table className="tbl" data-testid="store-table">
                  <thead><tr>{content.columns.map((c) => <th key={c} className="mono" style={{ position: 'sticky', top: 0 }}>{c}</th>)}</tr></thead>
                  <tbody>
                    {content.data.map((r, i) => {
                      // 本文のある行（Chroma のコレクションと nodes）は、行を押すとすぐ下に本文を開く（B-065）
                      const text = content.rowTexts?.[i];
                      const has = !!text, open = has && openRows.has(i);
                      return (
                        <Fragment key={i}>
                          <tr className={open ? 'row-on' : ''} style={has ? { cursor: 'pointer' } : undefined} onClick={has ? () => toggleRow(i) : undefined} data-testid="store-row" data-open={has ? String(open) : undefined}>
                            {r.map((v, j) => (
                              <td key={j} className="mono" style={{ verticalAlign: 'top', maxWidth: 360, lineHeight: 1.6 }}>
                                {has && j === 0
                                  // 行の押下に任せる（キーボードで開けるようにボタンにし、クリックは行へ伝わる）
                                  ? <button type="button" className="btn-link mono" style={{ padding: 0, minHeight: 0, textAlign: 'left', fontSize: 'inherit', color: 'inherit', display: 'inline-flex', alignItems: 'baseline', gap: 6 }} aria-expanded={open} aria-label={`${v} の本文を${open ? '閉じる' : '開く'}`} data-testid="store-row-toggle">
                                      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}><path d={open ? 'M1 5h8' : 'M1 5h8M5 1v8'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>{v}</button>
                                  : v}
                              </td>
                            ))}
                          </tr>
                          {open && (
                            <tr className="row-detail"><td colSpan={content.columns.length} style={{ padding: 0, background: '#F4F7F5', borderBottom: '2px solid #C5D6D2' }}>
                              <div style={{ padding: '12px 20px 16px', display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="store-row-text">
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'baseline', fontSize: 12, color: '#5E554A' }}><strong style={{ fontSize: 13, color: '#2B2620' }}>チャンクの本文</strong><span>nodes の text を切らずに出します</span><span style={{ marginLeft: 'auto' }}>{text.length.toLocaleString('ja-JP')} 字</span></div>
                                <p style={{ margin: 0, fontSize: 13, color: '#2B2620', lineHeight: 1.7, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} data-testid="store-row-body">{text}</p>
                              </div>
                            </td></tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

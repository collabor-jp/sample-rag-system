import { Fragment, useEffect, useState } from 'react';
import type { DocumentListView, DocumentSourceView, DocumentView, JobAccepted, SourceKind } from '../../../shared/types';
import { api } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SourcePicker } from '../components/SourcePicker';
import { Pill, docCls, useTooltip } from '../components/ui';
import type { Ctx } from '../ctx';
import { dt } from '../format';

const plus = (open: boolean) => (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 10 10" fill="none" style={{ flex: 'none' }}>
    <path d={open ? 'M1 5h8' : 'M1 5h8M5 1v8'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

/** SC-00 データ（Main.dc.html 151〜220 行・860〜919 行）。読み込み元を 1 段め、その下の文書を 2 段めにした表（B-056） */
export function DataScreen({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<DocumentListView | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [delTarget, setDelTarget] = useState<DocumentView | null>(null);
  const [rmTarget, setRmTarget] = useState<DocumentSourceView | null>(null);
  const [picker, setPicker] = useState<SourceKind | null>(null);
  const tt = useTooltip();

  const load = async () => {
    try { setList(await api.get<DocumentListView>('/api/documents')); } catch (e) { ctx.err(e); }
  };
  useEffect(() => { void load(); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: number) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ingest = async (src: DocumentSourceView) => {
    setBusy(true);
    try {
      await api.post<JobAccepted>(`/api/sources/${src.sourceId}/ingest`);
      ctx.ok('処理を受け付けました（処理のタブで進み具合とログを確かめられます）。');
      ctx.refreshStatus();
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!delTarget) return;
    setBusy(true);
    try {
      await api.del<DocumentView>(`/api/documents/${encodeURIComponent(delTarget.docId)}`);
      ctx.ok(`「${delTarget.name}」を、すべてのコレクションから削除しました。`);
      setDelTarget(null);
      await load();
    } catch (e) { ctx.err(e); setDelTarget(null); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!rmTarget) return;
    setBusy(true);
    try {
      const r = await api.del<{ removedDocs: number }>(`/api/sources/${rmTarget.sourceId}`);
      ctx.ok(`「${rmTarget.label}」の読み込み元を解除し、文書 ${r.removedDocs} 件のチャンクを、すべてのコレクションから削除しました。`);
      setRmTarget(null);
      await load();
    } catch (e) { ctx.err(e); setRmTarget(null); } finally { setBusy(false); }
  };
  const added = async (src: DocumentSourceView) => {
    setPicker(null);
    setOpen((o) => new Set(o).add(src.sourceId));
    ctx.ok(`「${src.label}」を読み込み元に追加しました（文書 ${src.documents.length} 件・未登録）。［登録］で投入します。`);
    await load();
  };

  const s = list?.summary;
  const pills: [string, number | undefined, string][] = [
    ['文書', s?.total, 'b-mute'], ['利用中', s?.registered, 'b-ok'], ['利用中（要再登録）', s?.stale, 'b-warn'], ['未登録', s?.unregistered, 'b-info'],
  ];
  const sources = list?.sources ?? [];
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', borderBottom: '1px solid #DDD6CA' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 15 }}>読み込み元と文書</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {pills.map(([l, v, cls]) => (
                <span key={l} className={`badge ${cls}`} data-testid="summary-card" data-label={l}>{l}<strong className="num" style={{ fontWeight: 700 }} data-testid={`summary-${l}`}>{v ?? '—'}</strong></span>
              ))}
            </div>
          </div>
          <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setPicker('folder')} data-testid="add-folder">フォルダーを追加</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setPicker('file')} data-testid="add-file">ファイルを追加</button>
          </div>
        </div>
        {list && !sources.length && (
          <p style={{ margin: 16, padding: 16, borderRadius: 8, background: '#F7F4EE', fontSize: 14, color: '#5E554A' }} data-testid="no-sources">
            読み込み元がありません。［フォルダーを追加］か［ファイルを追加］で、文書のあるフォルダー・ファイルを選んでください。
          </p>
        )}
        {sources.length > 0 && (
          <div className="tblbox sticky-head">
            <table className="tbl">
              <thead><tr><th>読み込み元・文書</th><th>形式</th><th>Markdown変換</th><th>利用状態</th><th>投入日時</th><th><span className="sr-only-x">操作</span></th></tr></thead>
              <tbody>
                {sources.map((src) => {
                  const isOpen = open.has(src.sourceId);
                  const t = src.tally;
                  const tally: [string, number, string][] = [['利用中', t.registered, 'b-ok'], ['利用中（要再登録）', t.stale, 'b-warn'], ['未登録', t.unregistered, 'b-info']];
                  const pending = t.stale + t.unregistered;
                  return (
                    <Fragment key={src.sourceId}>
                      <tr className={isOpen ? 'row-on' : ''} data-testid="source-row" data-source={src.label}>
                        <td style={{ minWidth: 280 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <button type="button" className="btn-link" style={{ padding: 0, minHeight: 0, textAlign: 'left', fontSize: 14, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                              onClick={() => toggle(src.sourceId)} aria-expanded={isOpen} aria-label={`${src.label}${isOpen ? ' の文書を閉じる' : ' の文書を開く'}`} data-testid="source-toggle">
                              {plus(isOpen)}{src.label}
                            </button>
                            <Pill cls={src.kind === 'folder' ? 'b-info' : 'b-mute'}>{src.kind === 'folder' ? 'フォルダー' : 'ファイル'}</Pill>
                          </div>
                          <div className="mono" style={{ paddingLeft: 18, marginTop: 2, color: '#5E554A', wordBreak: 'break-all' }}>{src.path}</div>
                        </td>
                        <td style={{ color: '#5E554A', whiteSpace: 'nowrap' }}>文書 {src.documents.length} 件</td>
                        <td />
                        <td><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{tally.filter(([, n]) => n).map(([l, n, cls]) => <Pill key={l} cls={cls}>{l} {n}</Pill>)}</div></td>
                        <td />
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button type="button" className="btn btn-sm btn-primary" disabled={!src.canIngest || busy} onClick={() => { void ingest(src); }}
                              aria-label={`${src.label} の文書を登録`} data-testid="source-ingest"
                              {...tt.bind(`ingest-${src.sourceId}`, pending ? `未登録・利用中（要再登録）の ${pending} 件を投入します` : '投入する文書はありません')}>登録</button>
                            <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setRmTarget(src)}
                              aria-label={`${src.label} の読み込み元を解除`} data-testid="source-remove">解除</button>
                          </div>
                        </td>
                      </tr>
                      {isOpen && src.documents.map((d) => (
                        <tr key={d.docId} style={{ background: '#F7F4EE' }} data-testid="doc-row" data-doc={d.name}>
                          <td style={{ paddingLeft: 42, fontWeight: 500 }}>{d.name}</td>
                          <td><span className="mono">{d.docType}</span></td>
                          <td>{d.markdown === '—' ? '—' : <Pill cls={d.markdown === '不要' ? 'b-mute' : 'b-ok'}>{d.markdown}</Pill>}</td>
                          <td><Pill cls={docCls(d.status)} testId="doc-status">{d.status}</Pill></td>
                          <td className="mono" style={{ color: '#5E554A' }}>{dt(d.ingestedAt)}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <button type="button" className="btn btn-sm btn-danger" disabled={!d.canDelete || busy} onClick={() => setDelTarget(d)}
                              aria-label={`${d.name} を削除`} data-testid="doc-delete">削除</button>
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {tt.node}
      {delTarget && (
        <ConfirmDialog title="文書を削除しますか" okLabel="削除する" busy={busy}
          body={`「${delTarget.name}」のチャンクを、すべてのコレクションから削除します。元のファイルは消えません。`}
          onOk={() => { void del(); }} onCancel={() => setDelTarget(null)} />
      )}
      {rmTarget && (
        <ConfirmDialog title="読み込み元を解除しますか" okLabel="解除する" busy={busy}
          body={`「${rmTarget.label}」の読み込み元を解除し、その下の文書 ${rmTarget.documents.length} 件のチャンクを、すべてのコレクションから削除します。元のファイルは消えません。`}
          onOk={() => { void remove(); }} onCancel={() => setRmTarget(null)} />
      )}
      {picker && <SourcePicker kind={picker} onAdded={(src) => { void added(src); }} onCancel={() => setPicker(null)} />}
    </section>
  );
}

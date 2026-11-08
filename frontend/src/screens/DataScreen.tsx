import { useEffect, useState } from 'react';
import type { DocumentListView, DocumentView, JobAccepted } from '../../../shared/types';
import { api } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Pill, SectionHead, docCls } from '../components/ui';
import type { Ctx } from '../ctx';
import { dt } from '../format';

/** SC-00 データ（Main.dc.html 129〜171 行・677〜688 行） */
export function DataScreen({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<DocumentListView | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<DocumentView | null>(null);

  const load = async () => {
    try { setList(await api.get<DocumentListView>('/api/documents')); } catch (e) { ctx.err(e); }
  };
  useEffect(() => { void load(); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const ingest = async () => {
    setBusy(true);
    try {
      await api.post<JobAccepted>('/api/documents/ingest');
      ctx.ok('処理を受け付けました（処理ステータスのタブで進み具合を確かめられます）。');
      ctx.refreshStatus();
    } catch (e) { ctx.err(e); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api.del<DocumentView>(`/api/documents/${encodeURIComponent(target.docId)}`);
      ctx.ok(`「${target.name}」を、すべてのコレクションから削除しました。`);
      setTarget(null);
      await load();
    } catch (e) { ctx.err(e); setTarget(null); } finally { setBusy(false); }
  };

  const s = list?.summary;
  const cards: [string, number | undefined][] = [['文書', s?.total], ['使用中', s?.inUse], ['更新あり', s?.updated], ['未利用', s?.unused]];
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <SectionHead title="文書" desc={`data/corpus/ の ${s?.total ?? 0} 文書。文書とコレクションは、すべてのパイプラインで共有します。txt 以外は Markdown 変換した文書を投入します。`}>
        <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} onClick={() => { void ingest(); }} disabled={busy} data-testid="ingest-button">未利用の文書を投入する</button>
      </SectionHead>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
        {cards.map(([l, v]) => (
          <div key={l} className="card" style={{ padding: '8px 16px', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }} data-testid="summary-card" data-label={l}>
            <span className="lbl" style={{ fontSize: 13 }}>{l}</span>
            <span className="num" style={{ fontSize: 18, fontWeight: 700 }} data-testid={`summary-${l}`}>{v ?? '—'}</span>
          </div>
        ))}
      </div>
      <div className="card tblbox">
        <table className="tbl">
          <thead><tr><th>文書</th><th>形式</th><th>状態</th><th>Markdown変換</th><th>投入日時</th><th><span className="sr-only-x">操作</span></th></tr></thead>
          <tbody>
            {(list?.documents ?? []).map((d) => (
              <tr key={d.docId} data-testid="doc-row" data-doc={d.name}>
                <td style={{ fontWeight: 500 }}>{d.name}</td>
                <td><span className="mono">{d.docType}</span></td>
                <td><Pill cls={docCls(d.status)} testId="doc-status">{d.status}</Pill></td>
                <td>{d.markdown === '—' ? '—' : <Pill cls={d.markdown === '不要' ? 'b-mute' : 'b-ok'}>{d.markdown}</Pill>}</td>
                <td className="mono" style={{ color: '#55585F' }}>{dt(d.ingestedAt)}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button type="button" className="btn btn-sm btn-danger" disabled={!d.canDelete || busy} onClick={() => setTarget(d)}
                    aria-label={`${d.name} を削除`} data-testid="doc-delete">削除</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {target && (
        <ConfirmDialog title="文書を削除しますか" okLabel="削除する" busy={busy}
          body={`「${target.name}」のチャンクを、すべてのコレクションから削除します。data/corpus/ のファイルは消えません。`}
          onOk={() => { void del(); }} onCancel={() => setTarget(null)} />
      )}
    </section>
  );
}

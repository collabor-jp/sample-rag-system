import { useEffect, useState } from 'react';
import type { DocumentSourceView, FsListView, SourceKind } from '../../../shared/types';
import { api, ApiError } from '../api';
import { Pill } from './ui';

/**
 * 読み込み元を追加するダイアログ（Main.dc.html 886〜919 行。B-056）。
 * ブラウザのファイルの選択ではパスが渡らないので、PC のフォルダーはバックエンドがたどって返す（GET /api/fs）
 */
export function SourcePicker({ kind, onAdded, onCancel }: { kind: SourceKind; onAdded: (src: DocumentSourceView) => void; onCancel: () => void }) {
  const [view, setView] = useState<FsListView | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const isFolder = kind === 'folder';

  const go = async (path?: string) => {
    try {
      setView(await api.get<FsListView>(`/api/fs${path ? `?path=${encodeURIComponent(path)}` : ''}`));
      setSel(null);
      setErr('');
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); }
  };
  useEffect(() => { void go(); }, []);

  const ok = async () => {
    const path = isFolder ? view?.path : sel;
    if (!path) return;
    setBusy(true);
    try { onAdded(await api.post<DocumentSourceView>('/api/sources', { kind, path })); } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(false); }
  };

  const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  const folderName = view ? baseName(view.path) : '';
  const nFiles = view?.files.length ?? 0;
  const selName = sel ? baseName(sel) : '';
  const selText = isFolder
    ? (nFiles ? `追加するフォルダー：${folderName}（直下のファイル ${nFiles} 件）` : 'このフォルダーの直下には、読み込めるファイルがありません。')
    : (sel ? `追加するファイル：${folderName}/${selName}` : 'ファイルを選んでください。');
  const empty = view && !view.dirs.length && !view.files.length;
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(43, 38, 32, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 10 }}>
      <div role="dialog" aria-modal="true" aria-labelledby="dlgpk" className="card" data-testid="source-picker"
        style={{ width: '100%', maxWidth: 640, padding: 24, display: 'flex', flexDirection: 'column', gap: 14, boxShadow: '0 12px 40px rgba(43,38,32,0.2)' }}>
        <h2 id="dlgpk" style={{ margin: 0, fontSize: 17 }}>{isFolder ? 'フォルダーを追加' : 'ファイルを追加'}</h2>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: '#5E554A' }}>
          {isFolder
            ? '追加するフォルダーを開いて、［このフォルダーを追加］を押します。読むのはフォルダーの直下のファイル（txt・docx・xlsx・pptx・pdf）だけで、サブフォルダーの中は読みません。'
            : '追加するファイルを選んで、［このファイルを追加］を押します。読み込めるファイル（txt・docx・xlsx・pptx・pdf）だけを表示します。'}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn btn-sm" disabled={!view?.parent} onClick={() => { if (view?.parent) void go(view.parent); }} aria-label="1 つ上のフォルダーへ" data-testid="picker-up">上へ</button>
          <span className="mono" style={{ flex: '1 1 auto', minWidth: 0, padding: '8px 10px', borderRadius: 8, background: '#F7F4EE', color: '#433B32', wordBreak: 'break-all' }} data-testid="picker-path">{view?.path ?? ''}</span>
        </div>
        <div style={{ height: 300, overflowY: 'auto', border: '1px solid #DDD6CA', borderRadius: 8, padding: 4 }}>
          {empty && <p style={{ margin: 0, padding: 12, fontSize: 13, color: '#6F665A' }}>このフォルダーには、フォルダーも読み込めるファイルもありません。</p>}
          {view?.dirs.map((d) => (
            <button key={d.path} type="button" className="pk" onClick={() => { void go(d.path); }} aria-label={`${d.name} を開く`} data-testid="picker-dir" data-name={d.name}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}><Pill cls="b-info">フォルダー</Pill><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span></span>
              <span className="mono" style={{ color: '#6F665A' }}>{d.fileCount ? `ファイル ${d.fileCount} 件` : ''}</span>
            </button>
          ))}
          {view?.files.map((f) => (
            <button key={f.path} type="button" className={!isFolder && sel === f.path ? 'pk pk-on' : 'pk'} disabled={isFolder} onClick={() => { setSel(f.path); setErr(''); }}
              aria-label={`${f.name} を選ぶ`} data-testid="picker-file" data-name={f.name}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}><Pill cls="b-mute">{f.docType}</Pill><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span></span>
              <span />
            </button>
          ))}
        </div>
        {err && <p role="alert" style={{ margin: 0, padding: '10px 12px', borderRadius: 8, background: '#F6E1D9', color: '#9A3418', fontSize: 13, lineHeight: 1.6 }} data-testid="picker-error">{err}</p>}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span style={{ fontSize: 13, color: '#433B32', minWidth: 0 }} data-testid="picker-selection">{view ? selText : ''}</span>
          <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onCancel} data-testid="picker-cancel">キャンセル</button>
            <button type="button" className="btn btn-primary" disabled={busy || (isFolder ? !nFiles : !sel)} onClick={() => { void ok(); }} data-testid="picker-ok">
              {isFolder ? 'このフォルダーを追加' : 'このファイルを追加'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { DocumentSourceView, FsListView, QuestionSetDetailView, SourceKind } from '../../../shared/types';
import { api, ApiError } from '../api';
import { Pill } from './ui';

/** 読み込み元の追加のダイアログを次に開く場所（前に追加したものの 1 つ上。B-059）。画面の中だけで覚え、ページを読み込み直すとホームフォルダーに戻る */
let lastDir: string | null = null;

/**
 * 読み込み元を追加するダイアログ（B-056）と、評価セットの CSV をインポートするダイアログ（kind が csv。B-057）。
 * ブラウザのファイルの選択ではパスが渡らないので、PC のフォルダーはバックエンドがたどって返す（GET /api/fs）
 */
export function SourcePicker({ kind, onAdded, onImported, onCancel }: {
  kind: SourceKind | 'csv'; onAdded?: (src: DocumentSourceView) => void; onImported?: (set: QuestionSetDetailView) => void; onCancel: () => void;
}) {
  const [view, setView] = useState<FsListView | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const isFolder = kind === 'folder';
  const isCsv = kind === 'csv';

  const go = async (path?: string): Promise<boolean> => {
    try {
      const q = new URLSearchParams();
      if (path) q.set('path', path);
      if (isCsv) q.set('kind', 'csv');
      setView(await api.get<FsListView>(`/api/fs${q.toString() ? `?${q.toString()}` : ''}`));
      setSel(null);
      setErr('');
      return true;
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); return false; }
  };
  // 前の場所が消えていたら、ホームフォルダーから開く
  useEffect(() => { void (async () => { if (isCsv || !lastDir || !(await go(lastDir))) await go(); })(); }, []);

  const ok = async () => {
    const path = isFolder ? view?.path : sel;
    if (!path) return;
    setBusy(true);
    try {
      if (isCsv) onImported?.(await api.post<QuestionSetDetailView>('/api/question-sets/import', { path }));
      else {
        const src = await api.post<DocumentSourceView>('/api/sources', { kind, path });
        lastDir = isFolder ? (view?.parent ?? view?.path ?? null) : (view?.path ?? null);
        onAdded?.(src);
      }
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(false); }
  };

  const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  const folderName = view ? baseName(view.path) : '';
  const nFiles = view?.files.length ?? 0;
  const selName = sel ? baseName(sel) : '';
  const csvName = selName.replace(/\.csv$/i, '');
  const selText = isCsv ? (sel ? `インポートする CSV：${selName} → 評価セット「${csvName}」` : 'CSV を選んでください。') : isFolder
    ? (nFiles ? `追加するフォルダー：${folderName}（直下のファイル ${nFiles} 件）` : 'このフォルダーの直下には、読み込めるファイルがありません。')
    : (sel ? `追加するファイル：${folderName}/${selName}` : 'ファイルを選んでください。');
  const empty = view && !view.dirs.length && !view.files.length;
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(43, 38, 32, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 10 }}>
      <div role="dialog" aria-modal="true" aria-labelledby="dlgpk" className="card" data-testid="source-picker"
        style={{ width: '100%', maxWidth: 640, padding: 24, display: 'flex', flexDirection: 'column', gap: 14, boxShadow: '0 12px 40px rgba(43,38,32,0.2)' }}>
        <h2 id="dlgpk" style={{ margin: 0, fontSize: 17 }}>{isCsv ? 'インポート（CSV）' : isFolder ? 'フォルダーを追加' : 'ファイルを追加'}</h2>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: '#5E554A' }}>
          {isCsv
            ? 'インポートする CSV を選んで、［この CSV をインポート］を押します。評価セットの行が 1 つ増えます。列は corpus_golden_set.csv と同じ（質問ID・質問の種類・基礎の単元で答えられるか・質問・正解の根拠・回答の要点・備考）で、問題数は 1〜200 問です。取り込んだ評価セットは「確定」になり、名前はファイル名から付けます（同じ名前があれば次の版）。CSV のファイルは書き換えません（BR-06）。'
            : isFolder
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
              {isCsv ? 'この CSV をインポート' : isFolder ? 'このフォルダーを追加' : 'このファイルを追加'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

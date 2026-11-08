import type { LlmModel, StatusView } from '../../../shared/types';
import { Pill } from './ui';

export type Tab = 'data' | 'method' | 'compare' | 'jobs' | 'db' | 'coll';
export const TABS: [Tab, string][] = [
  ['data', 'データ'], ['method', 'パイプライン'], ['compare', 'パイプラインの比較'],
  ['jobs', '処理ステータス'], ['db', 'データ管理（開発者向け）'], ['coll', 'コレクション'],
];
export type ConnState = '未確認' | '確認中…' | 'OK' | '失敗';

function connCls(s: ConnState) { return s === 'OK' ? 'b-ok' : s === '確認中…' ? 'b-info' : s === '失敗' ? 'b-err' : 'b-mute'; }

export function Header({ status, tab, onTab, open, onToggle, embConn, llmConn, onCheck, onModel, modelBusy }: {
  status: StatusView | null; tab: Tab; onTab: (t: Tab) => void; open: boolean; onToggle: () => void;
  embConn: ConnState; llmConn: ConnState; onCheck: () => void; onModel: (m: LlmModel) => void; modelBusy: boolean;
}) {
  const run = status?.runningJob;
  const runLabel = run ? `処理中: ${run.kind} ${run.target} ${run.done}/${run.total}` : '';
  const activeName = status?.activePipeline.name ?? '—';
  return (
    <header style={{ flex: 'none', background: '#FFFFFF', borderBottom: '1px solid #E1E1DC' }}>
      {open && (
        <div style={{ maxWidth: 1360, margin: '0 auto', padding: '14px 24px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px 24px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 'auto' }}>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#1F4FBF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 8l-9-5-9 5 9 5 9-5z" /><path d="M3 8v8l9 5 9-5V8" /><path d="M12 13v8" /></svg>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: '0.02em' }}>備品管理 RAG</h1>
          </div>
          {run && (
            <span className="badge b-info" style={{ fontSize: 13, padding: '7px 10px' }} data-testid="running-job">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.6" /></svg>
              {runLabel}
            </span>
          )}
          <dl style={{ margin: 0, display: 'flex', flexWrap: 'wrap', gap: '8px 20px', fontSize: 13 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><dt style={{ color: '#55585F' }}>使用中のパイプライン</dt><dd style={{ margin: 0, fontWeight: 600 }} data-testid="header-active">{activeName}</dd></div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><dt style={{ color: '#55585F' }}>埋め込み</dt><dd style={{ margin: 0, fontWeight: 600 }} className="mono">{status ? `${status.embeddingProvider === 'openai' ? 'OpenAI' : status.embeddingProvider} / ${status.embeddingModel}` : '—'}</dd></div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <dt style={{ color: '#55585F' }}><label htmlFor="llm-model">LLM</label></dt>
              <dd style={{ margin: 0 }}>
                <select id="llm-model" className="field mono" style={{ minHeight: 30, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}
                  value={status?.llmModel ?? ''} disabled={!status || modelBusy} onChange={(e) => onModel(e.target.value as LlmModel)} data-testid="header-llm-model">
                  {(status?.llmModels ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </dd>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><dt style={{ color: '#55585F' }}>埋め込みの接続</dt><dd style={{ margin: 0 }}><Pill cls={connCls(embConn)} testId="conn-embedding">{embConn}</Pill></dd></div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><dt style={{ color: '#55585F' }}>LLM の接続</dt><dd style={{ margin: 0 }}><Pill cls={connCls(llmConn)} testId="conn-llm">{llmConn}</Pill></dd></div>
          </dl>
          <button type="button" className="btn btn-sm" onClick={onCheck} disabled={embConn === '確認中…'} data-testid="conn-check">接続を確かめる</button>
        </div>
      )}
      <div style={{ maxWidth: 1360, margin: '0 auto', padding: '0 12px', display: 'flex', alignItems: 'center', gap: 12 }}>
        {!open && <strong style={{ flex: 'none', fontSize: 14, paddingLeft: 12 }}>備品管理 RAG</strong>}
        <nav aria-label="タブ" style={{ flex: 1, minWidth: 0, display: 'flex', overflowX: 'auto' }}>
          {TABS.map(([k, l]) => (
            <button key={k} type="button" className={tab === k ? 'tab tab-on' : 'tab'} onClick={() => onTab(k)} data-testid={`tab-${k}`}>{l}</button>
          ))}
        </nav>
        {!open && (
          <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#55585F' }}>
            {run && <span className="badge b-info" data-testid="running-job">{runLabel}</span>}
            <span>使用中のパイプライン <strong style={{ color: '#1B1C1E' }}>{activeName}</strong></span>
          </div>
        )}
        <button type="button" className="btn-link" style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 4, color: '#55585F' }}
          onClick={onToggle} aria-expanded={open} aria-label={open ? 'ヘッダーを折りたたむ' : 'ヘッダーを展開する'} data-testid="head-toggle">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: `rotate(${open ? 0 : 180}deg)`, transition: 'transform 0.15s' }}><path d="M6 15l6-6 6 6" /></svg>
          <span style={{ fontSize: 12 }}>{open ? '折りたたむ' : '展開'}</span>
        </button>
      </div>
    </header>
  );
}

export function MismatchBanner({ status }: { status: StatusView | null }) {
  if (!status || status.mismatches.length === 0) return null;
  return (
    <div role="alert" data-testid="mismatch-banner" style={{ flex: 'none', background: '#FBE5E3', borderBottom: '1px solid #EFC1BC', color: '#8E1C16' }}>
      {status.mismatches.map((m) => (
        <div key={m.collectionId} style={{ maxWidth: 1360, margin: '0 auto', padding: '12px 24px', fontSize: 14, display: 'flex', gap: 10, alignItems: 'center' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
          {m.message}
        </div>
      ))}
    </div>
  );
}

export type Message = { kind: 'ok' | 'err'; text: string } | null;

export function Footer({ message }: { message: Message }) {
  return (
    <footer style={{ flex: 'none', background: '#FFFFFF', borderTop: '1px solid #E1E1DC' }}>
      <div role="status" data-testid="footer-message" data-kind={message?.kind ?? ''}
        className={message ? (message.kind === 'ok' ? 'msg-ok' : 'msg-err') : ''}
        style={{ maxWidth: 1360, margin: '0 auto', padding: '12px 24px', fontSize: 13, minHeight: 20 }}>{message?.text ?? '　'}</div>
    </footer>
  );
}

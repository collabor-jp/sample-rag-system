import { useId, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react';
import type { Delta, DocumentStatus, JobStatus } from '../../../shared/types';

export function Pill({ cls, children, testId, mono, title }: { cls: string; children: ReactNode; testId?: string; mono?: boolean; title?: string }) {
  return <span className={`badge ${cls}${mono ? ' mono' : ''}`} data-testid={testId} title={title}>{children}</span>;
}

const READY_CLS: Record<string, string> = {
  '準備済み': 'b-ok', 'コレクション未作成': 'b-warn', 'モデル不一致': 'b-err', '未作成': 'b-mute',
};
export function readyCls(r: string): string { return READY_CLS[r] ?? 'b-mute'; }

const DOC_CLS: Record<DocumentStatus, string> = { '利用中': 'b-ok', '利用中（要再登録）': 'b-warn', '未登録': 'b-info' };
export function docCls(s: DocumentStatus): string { return DOC_CLS[s]; }

const JOB_CLS: Record<JobStatus, string> = { '待ち': 'b-mute', '実行中': 'b-info', '完了': 'b-ok', '失敗': 'b-err' };
export function jobCls(s: JobStatus): string { return JOB_CLS[s]; }

export function deltaCls(d: Delta | null | undefined): string {
  if (!d) return 'dzero';
  return d.tone === 'good' ? 'dpos' : d.tone === 'bad' ? 'dneg' : 'dzero';
}

/**
 * マウスを載せたとき・キーボードで選んだときに、要素の下に説明を出す（.tooltip）。
 * ブラウザ標準の title は出るまで待ち時間があり、出ない環境もあるため使わない。
 * 位置は画面に対して固定し、横スクロールする親（ヘッダーのタブの列）で切れないようにする
 */
export function useTooltip() {
  const id = useId();
  const [tip, setTip] = useState<{ key: string; text: string; left: number; top: number } | null>(null);
  const bind = (key: string, text?: string) => {
    if (!text) return {};
    const show = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      setTip({ key, text, left: Math.max(8, Math.min(r.left, window.innerWidth - 368)), top: r.bottom + 6 });
    };
    return {
      onMouseEnter: (e: MouseEvent<HTMLElement>) => show(e.currentTarget),
      onFocus: (e: FocusEvent<HTMLElement>) => show(e.currentTarget),
      onMouseLeave: () => setTip(null), onBlur: () => setTip(null),
      'aria-describedby': tip?.key === key ? id : undefined,
    };
  };
  const node = tip && <div id={id} role="tooltip" className="tooltip" style={{ left: tip.left, top: tip.top }} data-testid="tooltip">{tip.text}</div>;
  return { bind, node };
}

export function Segment<T extends string>({ items, value, onChange, label, testId }: {
  /** [値, 表示, マウスを載せたときのツールチップ（省略可）] */
  items: [T, string, string?][]; value: T; onChange: (v: T) => void; label: string; testId?: string;
}) {
  const tt = useTooltip();
  return (
    <div role="tablist" aria-label={label} data-testid={testId}
      style={{ display: 'inline-flex', alignSelf: 'flex-start', gap: 2, padding: 4, borderRadius: 10, background: '#E8E2D7' }}>
      {items.map(([k, l, tip]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} {...tt.bind(k, tip)}
          className={value === k ? 'seg seg-on' : 'seg'} onClick={() => onChange(k)} data-testid={testId ? `${testId}-${k}` : undefined}>{l}</button>
      ))}
      {tt.node}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p style={{ margin: 0, padding: '16px 20px', fontSize: 13, color: '#5E554A' }}>{children}</p>;
}

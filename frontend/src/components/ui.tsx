import type { ReactNode } from 'react';
import type { Delta, DocumentStatus, JobStatus } from '../../../shared/types';

export function Pill({ cls, children, testId, mono }: { cls: string; children: ReactNode; testId?: string; mono?: boolean }) {
  return <span className={`badge ${cls}${mono ? ' mono' : ''}`} data-testid={testId}>{children}</span>;
}

const READY_CLS: Record<string, string> = {
  '準備済み': 'b-ok', 'コレクション未作成': 'b-warn', 'モデル不一致': 'b-err', '未作成': 'b-mute',
};
export function readyCls(r: string): string { return READY_CLS[r] ?? 'b-mute'; }

const DOC_CLS: Record<DocumentStatus, string> = { '使用中': 'b-ok', '更新あり': 'b-warn', '未利用': 'b-info' };
export function docCls(s: DocumentStatus): string { return DOC_CLS[s]; }

const JOB_CLS: Record<JobStatus, string> = { '待ち': 'b-mute', '実行中': 'b-info', '完了': 'b-ok', '失敗': 'b-err' };
export function jobCls(s: JobStatus): string { return JOB_CLS[s]; }

export function deltaCls(d: Delta | null | undefined): string {
  if (!d) return 'dzero';
  return d.tone === 'good' ? 'dpos' : d.tone === 'bad' ? 'dneg' : 'dzero';
}

export function Segment<T extends string>({ items, value, onChange, label, testId }: {
  items: [T, string][]; value: T; onChange: (v: T) => void; label: string; testId?: string;
}) {
  return (
    <div role="tablist" aria-label={label} data-testid={testId}
      style={{ display: 'inline-flex', alignSelf: 'flex-start', gap: 2, padding: 4, borderRadius: 10, background: '#E8E8E3' }}>
      {items.map(([k, l]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k}
          className={value === k ? 'seg seg-on' : 'seg'} onClick={() => onChange(k)} data-testid={testId ? `${testId}-${k}` : undefined}>{l}</button>
      ))}
    </div>
  );
}

export function SectionHead({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '12px 24px' }}>
      <div style={{ marginRight: 'auto' }}>
        <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>{title}</h2>
        {desc && <p style={{ margin: 0, fontSize: 13, color: '#55585F', lineHeight: 1.6 }}>{desc}</p>}
      </div>
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p style={{ margin: 0, padding: '16px 20px', fontSize: 13, color: '#55585F' }}>{children}</p>;
}

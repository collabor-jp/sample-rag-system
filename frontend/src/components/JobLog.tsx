import { useEffect, useRef, useState } from 'react';
import type { JobLogLevel, JobLogView, JobStatus } from '../../../shared/types';
import { api, qs } from '../api';
import { clock } from '../format';

const LINE_CLS: Record<JobLogLevel, string> = { INFO: 'log-line', WARN: 'log-line log-warn', ERROR: 'log-line log-err', STACK: 'log-line log-stack' };
const NOTE: Partial<Record<JobStatus, string>> = { 実行中: '実行中は新しい行が下に足されます（tail -f と同じ見え方）', 待ち: '始まると、ここに行が足されます' };

/** SC-04 の行の下に開く処理のログ（FR-73。Main.dc.html 695〜705 行）。待ち・実行中は 1 秒ごとに続きの行を取って下に足す */
export function JobLog({ jobId, status, onError }: { jobId: number; status: JobStatus; onError: (e: unknown) => void }) {
  const [lines, setLines] = useState<JobLogView[]>([]);
  const last = useRef(0);
  const active = status === '待ち' || status === '実行中';

  useEffect(() => {
    let stop = false;
    const pull = () => api.get<JobLogView[]>(`/api/jobs/${jobId}/logs${qs({ after: last.current || undefined })}`).then((more) => {
      if (stop || !more.length) return;
      last.current = more[more.length - 1].seq;
      setLines((prev) => [...prev, ...more]);
    }).catch(onError);
    void pull();
    // 完了・失敗に変わった直後の最後の行も取るため、状態が変わるたびにも 1 回取る
    const timer = active ? setInterval(() => { void pull(); }, 1000) : undefined;
    return () => { stop = true; if (timer) clearInterval(timer); };
  }, [jobId, active]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div style={{ padding: '12px 20px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'baseline', fontSize: 12, color: '#5E554A' }}>
        <strong style={{ fontSize: 13, color: '#2B2620' }}>処理のログ</strong><span>{NOTE[status] ?? ''}</span>
        <span style={{ marginLeft: 'auto' }}><span data-testid="job-log-count">{lines.length}</span> 行</span>
      </div>
      <div className="log" role="log" aria-live="polite" aria-label={`処理 ${jobId} のログ`} data-testid="job-log"><div>
        {lines.map((l) => (
          <div key={l.seq} className={LINE_CLS[l.level]} data-testid="job-log-line" data-level={l.level}>
            {l.level === 'STACK' ? l.text : `${clock(l.at)}  ${l.level.padEnd(5)} ${l.text}`}
          </div>
        ))}
      </div></div>
      <p style={{ margin: 0, fontSize: 12, color: '#5E554A' }}>質問・回答・チャンクの本文は出しません（評価は質問の番号で出します）。API キーに似た文字列は伏せ字にします。</p>
    </div>
  );
}

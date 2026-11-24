import { useEffect, useState } from 'react';
import type { PipelineDetailView, PipelineRowView } from '../../../shared/types';
import { api } from '../api';
import { PipelineTable } from '../components/PipelineTable';
import type { Ctx } from '../ctx';
import { PipelineViewScreen } from './PipelineViewScreen';

/** 明細の取り直し（SC-01・SC-07 で共通） */
export function useDetail(ctx: Ctx) {
  const { detail } = ctx.nav;
  const [dm, setDm] = useState<PipelineDetailView | null>(null);
  const load = async () => {
    if (!detail) { setDm(null); return; }
    try { setDm(await api.get<PipelineDetailView>(`/api/pipelines/${encodeURIComponent(detail)}`)); } catch (e) { ctx.err(e); }
  };
  useEffect(() => { void load(); }, [detail, ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { dm, reload: load };
}

/** SC-01 既定のパイプライン（Main.dc.html 259〜308 行）。明細から SC-02 を開く */
export function PipelineScreen({ ctx }: { ctx: Ctx }) {
  const { detail, view } = ctx.nav;
  const [rows, setRows] = useState<PipelineRowView[]>([]);
  const { dm, reload } = useDetail(ctx);

  useEffect(() => {
    api.get<PipelineRowView[]>('/api/pipelines').then(setRows).catch(ctx.err);
  }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (view && detail && dm) return <PipelineViewScreen ctx={ctx} detail={dm} backLabel="既定のパイプライン" onChanged={() => { void reload(); }} />;

  return (
    <section style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 24px', alignItems: 'flex-end' }}>
        <span style={{ marginRight: 'auto', fontSize: 12, color: '#5E554A' }}>RAG の手法の見本です。変えられません。手法を選び直して使うときは、独自のパイプラインのタブで作ります。</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#5E554A' }}><span className="comp comp-chg" style={{ minWidth: 0, padding: '3px 8px' }}>色付き</span>＝前提のパイプラインから変えたところ</span>
      </div>
      <PipelineTable rows={rows} detail={detail} dm={dm} testId="pipeline-table-box" showNeeded={false}
        onToggle={(id) => ctx.setNav({ detail: detail === id ? null : id, view: null })}
        onEval={() => ctx.setNav({ view: 'eval' })} onAsk={() => ctx.setNav({ view: 'ask' })} />
    </section>
  );
}

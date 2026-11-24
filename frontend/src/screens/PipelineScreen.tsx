import { useEffect, useState } from 'react';
import type { PipelineDetailView, PipelineRowView } from '../../../shared/types';
import { api } from '../api';
import { BuildCard } from '../components/BuildCard';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PipelineTable } from '../components/PipelineTable';
import type { Ctx } from '../ctx';
import { PipelineViewScreen } from './PipelineViewScreen';

/** 明細の取り直し */
function useDetail(ctx: Ctx) {
  const { detail } = ctx.nav;
  const [dm, setDm] = useState<PipelineDetailView | null>(null);
  const load = async () => {
    if (!detail) { setDm(null); return; }
    try { setDm(await api.get<PipelineDetailView>(`/api/pipelines/${encodeURIComponent(detail)}`)); } catch (e) { ctx.err(e); }
  };
  useEffect(() => { void load(); }, [detail, ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { dm, reload: load };
}

/**
 * パイプラインのタブ（Main.dc.html 300〜423 行）。SC-01 既定のパイプラインと SC-07 独自のパイプラインを 1 つの表に 2 段で出し、
 * 独自のパイプラインを作る・削除する。明細から SC-02 を開く
 */
export function PipelineScreen({ ctx }: { ctx: Ctx }) {
  const { detail, view } = ctx.nav;
  const [builtins, setBuiltins] = useState<PipelineRowView[]>([]);
  const [customs, setCustoms] = useState<PipelineRowView[] | null>(null);
  const [building, setBuilding] = useState(false);
  const [deleting, setDeleting] = useState<PipelineDetailView | null>(null);
  const [busy, setBusy] = useState(false);
  const { dm, reload } = useDetail(ctx);

  const loadCustoms = async () => { try { setCustoms(await api.get<PipelineRowView[]>('/api/custom-pipelines')); } catch (e) { ctx.err(e); } };
  useEffect(() => {
    api.get<PipelineRowView[]>('/api/pipelines').then(setBuiltins).catch(ctx.err);
    void loadCustoms();
  }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (view && detail && dm) return <PipelineViewScreen ctx={ctx} detail={dm} backLabel="パイプライン" onChanged={() => { void reload(); }} />;

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.del(`/api/custom-pipelines/${encodeURIComponent(deleting.pipelineId)}`);
      ctx.ok(`独自のパイプライン「${deleting.name}」を削除しました。`);
      ctx.setNav({ detail: null });
      await loadCustoms();
    } catch (e) { ctx.err(e); } finally { setBusy(false); setDeleting(null); }
  };

  return (
    <section style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 24px', alignItems: 'center' }}>
        <span style={{ marginRight: 'auto', fontSize: 12, color: '#5E554A', maxWidth: 760, lineHeight: 1.6 }}>既定のパイプラインは RAG の手法の見本で、変えられません。手法を選び直すときは、既定か独自のパイプラインを複製して独自のパイプラインを作ります。</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#5E554A' }}><span className="comp comp-chg" style={{ minWidth: 0, padding: '3px 8px' }}>色付き</span>＝前提のパイプラインから変えたところ</span>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => { setBuilding(true); ctx.setNav({ detail: null }); }} disabled={building} data-testid="open-build">独自のパイプラインを作る</button>
      </div>
      {building && <BuildCard ctx={ctx} onCancel={() => setBuilding(false)}
        onSaved={(d) => { setBuilding(false); ctx.setNav({ detail: d.pipelineId, view: null }); void loadCustoms(); }} />}
      <PipelineTable detail={detail} dm={dm}
        groups={[
          { key: 'builtin', title: '既定のパイプライン', note: 'RAG の手法の見本（変えられません）', rows: builtins },
          { key: 'custom', title: '独自のパイプライン', note: '既定か独自のパイプラインを複製し、手法を選び直したもの（保存した定義は変えられず、評価したものは削除できません）', rows: customs ?? [],
            empty: customs ? 'まだ独自のパイプラインはありません。［独自のパイプラインを作る］で、既定のパイプラインを複製して作ります。' : undefined },
        ]}
        onToggle={(id) => ctx.setNav({ detail: detail === id ? null : id, view: null })}
        onEval={() => ctx.setNav({ view: 'eval' })} onAsk={() => ctx.setNav({ view: 'ask' })} onDelete={() => setDeleting(dm)} />
      {deleting && <ConfirmDialog title="独自のパイプラインを削除しますか" body={`「${deleting.name}」を一覧から削除します。まだ評価していないので、評価の記録は消えません。`}
        okLabel="削除する" busy={busy} onOk={() => { void remove(); }} onCancel={() => setDeleting(null)} />}
    </section>
  );
}

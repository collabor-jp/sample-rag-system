import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionCheckResult, EvaluationView, JobView, LlmModel, StatusView } from '../../shared/types';
import { api, errorMessage, qs } from './api';
import { Footer, Header, MismatchBanner, type ConnState, type Message, type Tab } from './components/Header';
import type { Ctx, Nav } from './ctx';
import { DataScreen } from './screens/DataScreen';
import { PipelineScreen } from './screens/PipelineScreen';
import { CustomPipelineScreen } from './screens/CustomPipelineScreen';
import { CompareScreen } from './screens/CompareScreen';
import { JobsScreen } from './screens/JobsScreen';
import { StoreScreen } from './screens/StoreScreen';
import { CollectionScreen } from './screens/CollectionScreen';

const INITIAL_NAV: Nav = { detail: null, view: null, jobKind: '', jobPipeline: '', store: null, compareKeys: null };

/** 処理が完了・失敗したときのフッターの文（MSG-11・22・31・32、失敗は処理のエラー） */
async function doneMessage(j: JobView): Promise<Message> {
  if (j.status === '失敗') return { kind: 'err', text: j.message || `${j.kind}の処理に失敗しました。` };
  if (j.kind === '投入') {
    const m = j.target.match(/（(\d+) 件）/);
    return { kind: 'ok', text: `投入が完了しました（${m ? m[1] : '1'} 件 × すべてのコレクション）。` };
  }
  if (j.kind === '作成') return { kind: 'ok', text: `コレクション「${j.collectionId ?? j.target}」の作成が完了しました。` };
  if (j.kind === '再計算') return { kind: 'ok', text: `コレクション「${j.collectionId ?? j.target}」の再計算が完了しました。` };
  try {
    const ev = await api.get<EvaluationView>(`/api/pipelines/${encodeURIComponent(j.pipelineId ?? '')}/evaluation${qs({ collectionId: j.collectionId })}`);
    const run = ev.runs[0];
    return { kind: 'ok', text: `評価が完了しました（実行 #${run ? run.runId : '?'}・${ev.name}）。` };
  } catch {
    return { kind: 'ok', text: `評価が完了しました（${j.target}）。` };
  }
}

export default function App() {
  const [tab, setTab] = useState<Tab>('data');
  const [nav, setNavState] = useState<Nav>(INITIAL_NAV);
  const [status, setStatus] = useState<StatusView | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [tick, setTick] = useState(0);
  const [headOpen, setHeadOpen] = useState(true);
  const [embConn, setEmbConn] = useState<ConnState>('未確認');
  const [llmConn, setLlmConn] = useState<ConnState>('未確認');
  const [modelBusy, setModelBusy] = useState(false);
  const watched = useRef<Map<number, JobView['status']>>(new Map());

  const ok = useCallback((text: string) => setMessage({ kind: 'ok', text }), []);
  const err = useCallback((e: unknown) => setMessage({ kind: 'err', text: errorMessage(e) }), []);

  const pollJobs = useCallback(async () => {
    const jobs = await api.get<JobView[]>('/api/jobs');
    for (const j of jobs) {
      const prev = watched.current.get(j.jobId);
      if ((j.status === '待ち' || j.status === '実行中')) watched.current.set(j.jobId, j.status);
      else if (prev === '待ち' || prev === '実行中') {
        watched.current.delete(j.jobId);
        setMessage(await doneMessage(j));
      }
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await api.get<StatusView>('/api/status');
      setStatus(s);
      await pollJobs();
      return s;
    } catch (e) {
      err(e);
      return null;
    }
  }, [err, pollJobs]);

  useEffect(() => { void refreshStatus(); }, [refreshStatus]);

  // 処理が待ち・実行中の間は 2 秒ごとに取り直す
  const busy = !!status && (status.hasPendingJobs || !!status.runningJob);
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => { void refreshStatus().then(() => setTick((t) => t + 1)); }, 2000);
    return () => clearInterval(id);
  }, [busy, refreshStatus]);

  // 処理がないときも、ほかの画面や API から受け付けた処理に気づけるよう、ときどき状態を取り直す
  useEffect(() => {
    if (busy) return;
    const id = setInterval(() => { void refreshStatus(); }, 3000);
    return () => clearInterval(id);
  }, [busy, refreshStatus]);
  // 処理が終わった直後にも 1 回取り直す
  const wasBusy = useRef(false);
  useEffect(() => { if (wasBusy.current && !busy) setTick((t) => t + 1); wasBusy.current = busy; }, [busy]);

  const setNav = useCallback((patch: Partial<Nav>) => setNavState((n) => ({ ...n, ...patch })), []);
  const goto = useCallback((t: Tab, patch?: Partial<Nav>) => { if (patch) setNav(patch); setTab(t); }, [setNav]);

  const onTab = (t: Tab) => { if (t === 'method' || t === 'custom') setNav({ view: null, detail: null }); setTab(t); };

  const onCheck = async () => {
    setEmbConn('確認中…'); setLlmConn('確認中…');
    try {
      const r = await api.post<ConnectionCheckResult>('/api/connection-check');
      setEmbConn(r.embedding); setLlmConn(r.llm);
      if (r.embedding === 'OK' && r.llm === 'OK') ok('埋め込みと LLM の接続を確かめました（どちらも OK）。');
      else setMessage({ kind: 'err', text: r.error ?? '接続を確かめられませんでした。' });
    } catch (e) {
      setEmbConn('失敗'); setLlmConn('失敗'); err(e);
    }
  };

  const onModel = async (m: LlmModel) => {
    setModelBusy(true);
    try {
      const s = await api.put<StatusView>('/api/settings/llm-model', { llmModel: m });
      setStatus(s);
      ok(`LLM のモデルを「${m}」に切り替えました。`);
    } catch (e) { err(e); } finally { setModelBusy(false); }
  };

  const ctx: Ctx = { tick, nav, setNav, goto, ok, err, refreshStatus: () => { void refreshStatus(); } };

  return (
    <div style={{ height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', fontFamily: "'M PLUS 1p', sans-serif", color: '#2B2620', background: '#EEEAE2' }}>
      <Header status={status} tab={tab} onTab={onTab} open={headOpen} onToggle={() => setHeadOpen((o) => !o)}
        embConn={embConn} llmConn={llmConn} onCheck={() => { void onCheck(); }} onModel={(m) => { void onModel(m); }} modelBusy={modelBusy} />
      <MismatchBanner status={status} />
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {/* データ管理とパイプラインの一覧は画面の高さに収め、表の中だけでスクロールする（低い画面では 520px を下限に全体がスクロール） */}
        <main style={{ width: '100%', maxWidth: 1360, margin: '0 auto', padding: 24, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 20, ...(tab === 'db' || ((tab === 'method' || tab === 'custom') && !nav.view) ? { flex: '1 1 0', minHeight: 520 } : { flex: 'none' }) }}>
          {tab === 'data' && <DataScreen ctx={ctx} />}
          {tab === 'method' && <PipelineScreen ctx={ctx} />}
          {tab === 'custom' && <CustomPipelineScreen ctx={ctx} />}
          {tab === 'compare' && <CompareScreen ctx={ctx} />}
          {tab === 'jobs' && <JobsScreen ctx={ctx} />}
          {tab === 'db' && <StoreScreen ctx={ctx} />}
          {tab === 'coll' && <CollectionScreen ctx={ctx} />}
        </main>
      </div>
      <Footer message={message} />
    </div>
  );
}

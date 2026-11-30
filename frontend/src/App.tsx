import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionCheckResult, ConnectionTarget, EvaluationView, JobView, Provider, StatusView } from '../../shared/types';
import { api, errorMessage, qs } from './api';
import { Footer, Header, TABS, type Message, type Tab } from './components/Header';
import type { Ctx, Nav } from './ctx';
import { DataScreen } from './screens/DataScreen';
import { PipelineScreen } from './screens/PipelineScreen';
import { CompareScreen } from './screens/CompareScreen';
import { AskScreen } from './screens/AskScreen';
import { JobsScreen } from './screens/JobsScreen';
import { StoreScreen } from './screens/StoreScreen';
import { CollectionScreen } from './screens/CollectionScreen';
import { SettingsScreen, type ConnInfo } from './screens/SettingsScreen';

/** 開いているタブはブラウザーのタブごとに覚え、読み込み直しても同じタブを開く（URL は変えない） */
const TAB_KEY = 'tab';
function savedTab(): Tab {
  try {
    const t = sessionStorage.getItem(TAB_KEY);
    if (TABS.some(([k]) => k === t)) return t as Tab;
  } catch { /* 読めないときは既定のタブ */ }
  return 'data';
}

const INITIAL_NAV: Nav = { detail: null, view: null, jobKind: '', jobPipeline: '', store: null, compareKeys: null, questionSetId: null, compareQuestionSetId: null, questionSetOpen: null };

/** 処理が完了・失敗したときのフッターの文（MSG-11・22・31・32、失敗は処理のエラー） */
async function doneMessage(j: JobView): Promise<Message> {
  if (j.status === '失敗') return { kind: 'err', text: j.message || `${j.kind}の処理に失敗しました。` };
  if (j.kind === '投入') {
    const m = j.target.match(/（(\d+) 件）/);
    return { kind: 'ok', text: `投入が完了しました（${m ? m[1] : '1'} 件 × すべてのコレクション）。` };
  }
  if (j.kind === '作成') return { kind: 'ok', text: `コレクション「${j.collectionId ?? j.target}」の作成が完了しました。` };
  if (j.kind === '再計算') return { kind: 'ok', text: `コレクション「${j.collectionId ?? j.target}」の再計算が完了しました。` };
  if (j.kind === '質問の作成') return { kind: 'ok', text: `質問の作成が完了しました。「${j.target}」の下書きを確かめて、［確定する］を押してください。` };
  try {
    const ev = await api.get<EvaluationView>(`/api/pipelines/${encodeURIComponent(j.pipelineId ?? '')}/evaluation${qs({ collectionId: j.collectionId })}`);
    const run = ev.runs[0];
    return { kind: 'ok', text: `評価が完了しました（実行 #${run ? run.runId : '?'}・${ev.name}）。` };
  } catch {
    return { kind: 'ok', text: `評価が完了しました（${j.target}）。` };
  }
}

export default function App() {
  const [tab, setTab] = useState<Tab>(savedTab);
  const [nav, setNavState] = useState<Nav>(INITIAL_NAV);
  const [status, setStatus] = useState<StatusView | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [tick, setTick] = useState(0);
  const [headOpen, setHeadOpen] = useState(true);
  // 接続の状態はヘッダーと SC-08 の両方に出すので、ここで接続先ごとに持つ（ヘッダーは使っている接続先の状態）
  const NOT_CHECKED: ConnInfo = { state: '未確認', message: '［接続を確かめる］で、小さな呼び出しを 1 回して確かめます（費用はごくわずかです）。', at: null };
  const [conn, setConn] = useState<Record<Provider, ConnInfo>>({ openai: NOT_CHECKED, azure: NOT_CHECKED, anthropic: NOT_CHECKED, foundry: NOT_CHECKED });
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

  useEffect(() => { try { sessionStorage.setItem(TAB_KEY, tab); } catch { /* 覚えられなくても動く */ } }, [tab]);

  const setNav = useCallback((patch: Partial<Nav>) => setNavState((n) => ({ ...n, ...patch })), []);
  const goto = useCallback((t: Tab, patch?: Partial<Nav>) => { if (patch) setNav(patch); setTab(t); }, [setNav]);

  const onTab = (t: Tab) => { if (t === 'method') setNav({ view: null, detail: null }); setTab(t); };

  const setOne = (p: Provider, info: ConnInfo) => setConn((c) => ({ ...c, [p]: info }));
  const onCheck = async (t: ConnectionTarget, p: Provider) => {
    setOne(p, { ...conn[p], state: '確認中…' });
    try {
      const r = await api.post<ConnectionCheckResult>('/api/connection-check', { target: t, provider: p });
      const st = (t === 'llm' ? r.llm : r.embedding) ?? '失敗';
      setOne(p, { state: st, message: r.messages[t] ?? '', at: r.checkedAt });
      if (st === 'OK') ok(`${t === 'llm' ? 'LLM ' : '埋め込み'}の接続を確かめました（OK）。`);
      else setMessage({ kind: 'err', text: r.messages[t] ?? '接続を確かめられませんでした。' });
    } catch (e) {
      setOne(p, { state: '失敗', message: errorMessage(e), at: null }); err(e);
    }
  };
  /** キーやモデルを変えたら、その接続は確かめ直すまで「未確認」に戻す */
  const resetConn = (p: Provider) => setOne(p, NOT_CHECKED);

  const ctx: Ctx = { tick, nav, setNav, goto, ok, err, refreshStatus: () => { void refreshStatus(); } };

  return (
    <div style={{ height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', fontFamily: "'M PLUS 1p', sans-serif", color: '#2B2620', background: '#EEEAE2' }}>
      <Header status={status} tab={tab} onTab={onTab} open={headOpen} onToggle={() => setHeadOpen((o) => !o)}
        embConn={conn[status?.embeddingProvider ?? 'openai'].state} llmConn={conn[status?.llmProvider ?? 'anthropic'].state} />
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {/* データ管理とパイプラインの一覧は画面の高さに収め、表の中だけでスクロールする（低い画面では 520px を下限に全体がスクロール） */}
        <main style={{ width: '100%', maxWidth: 1360, margin: '0 auto', padding: 24, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 20, ...(tab === 'db' || (tab === 'method' && !nav.view) ? { flex: '1 1 0', minHeight: 520 } : { flex: 'none' }) }}>
          {tab === 'data' && <DataScreen ctx={ctx} />}
          {tab === 'method' && <PipelineScreen ctx={ctx} />}
          {tab === 'compare' && <CompareScreen ctx={ctx} />}
          {tab === 'ask' && <AskScreen ctx={ctx} />}
          {tab === 'jobs' && <JobsScreen ctx={ctx} />}
          {tab === 'db' && <StoreScreen ctx={ctx} />}
          {tab === 'coll' && <CollectionScreen ctx={ctx} />}
          {tab === 'conn' && <SettingsScreen ctx={ctx} conn={conn} onCheck={(t, p) => { void onCheck(t, p); }} onChanged={resetConn} />}
        </main>
      </div>
      <Footer message={message} />
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { ConnectionTarget, LlmProvider, Provider, SettingsView } from '../../../shared/types';
import { PROVIDER_LABEL, PROVIDERS } from '../../../shared/types';
import { api } from '../api';
import { connCls, type ConnState } from '../components/Header';
import { Pill, Segment } from '../components/ui';
import type { Ctx } from '../ctx';
import { clock } from '../format';

export interface ConnInfo { state: ConnState; message: string; at: string | null }

/** 接続先のタブの名前とキーの名前（B-071）。Azure は .env の AOAI_* を表示するだけ（BR-34・B-072） */
const TAB: Record<Provider, { label: string; env: string }> = {
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY' },
  azure: { label: 'AOAI', env: 'AOAI_API_KEY' },
  anthropic: { label: 'Anthropic', env: 'ANTHROPIC_API_KEY' },
  foundry: { label: 'AOAI', env: 'AOAI_API_KEY' },
};
const FRAMES: { target: ConnectionTarget; title: string; use: string }[] = [
  { target: 'embedding', title: '埋め込み', use: '' },
  { target: 'llm', title: 'LLM', use: '回答・採点・再ランキング・要約・抜き出し' },
];
// 画面での形の確かめ。バックエンドでも同じ形を確かめる（FR-97）
const KEY_FORM = /^[A-Za-z0-9_-]{10,300}$/;
const isAzure = (p: Provider) => p === 'azure' || p === 'foundry';

/** SC-08 設定（Main.dc.html の「設定（SC-08）」）。埋め込みと LLM の枠に、接続先のタブ・キー（AOAI は接続情報の表示）・接続・切り替えとモデルをまとめる */
export function SettingsScreen({ ctx, conn, onCheck, onChanged }: {
  ctx: Ctx; conn: Record<Provider, ConnInfo>; onCheck: (t: ConnectionTarget, p: Provider) => void; onChanged: (p: Provider) => void;
}) {
  const [view, setView] = useState<SettingsView | null>(null);
  const [keyIn, setKeyIn] = useState<Record<Provider, string>>({ openai: '', azure: '', anthropic: '', foundry: '' });
  // 表示している接続先のタブ。開いたときは使っている接続先
  const [shown, setShown] = useState<Record<ConnectionTarget, Provider> | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => api.get<SettingsView>('/api/settings').then((v) => { setView(v); setShown((s) => s ?? { ...v.providers }); }).catch(ctx.err);
  useEffect(() => { void load(); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (p: Provider, body: Record<string, string>, clear: () => void) => {
    setSaving(true);
    try {
      setView(await api.put<SettingsView>('/api/settings/keys', body));
      clear();
      onChanged(p);
      ctx.refreshStatus();
      ctx.ok(`${TAB[p].label} の接続情報を保存しました。接続を確かめてください。`);
    } catch (e) { ctx.err(e); } finally { setSaving(false); }
  };
  const use = async (target: ConnectionTarget, p: Provider) => {
    setSaving(true);
    try {
      setView(await api.put<SettingsView>('/api/settings/provider', { target, provider: p }));
      ctx.refreshStatus();
      ctx.ok(`${target === 'llm' ? 'LLM' : '埋め込み'}の接続先を「${TAB[p].label}」に切り替えました。接続を確かめてください。`);
    } catch (e) { ctx.err(e); } finally { setSaving(false); }
  };
  const setLlm = async (m: string, p: LlmProvider) => {
    try {
      await api.put('/api/settings/llm-model', { llmModel: m, provider: p });
      await load();
      onChanged(p);
      ctx.refreshStatus();
      ctx.ok(`LLM のモデルを「${m}」に切り替えました。`);
    } catch (e) { ctx.err(e); }
  };
  // 作成済みのコレクションは変わらず費用もかからないので、確認ダイアログを出さずに切り替える（FR-98・B-063）
  const setEmb = async (to: string) => {
    setSaving(true);
    try {
      const v = await api.put<SettingsView>('/api/settings/embedding-model', { embeddingModel: to });
      setView(v);
      onChanged(v.providers.embedding);
      ctx.refreshStatus();
      ctx.ok(`コレクションを追加するときの埋め込みのモデルを「${to}」にしました。作成済みのコレクションは変わりません。`);
    } catch (e) { ctx.err(e); } finally { setSaving(false); }
  };

  if (!view || !shown) return null;
  const busy = view.busy;
  return (
    <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 16, alignItems: 'start' }}>
      {busy && (
        <p role="alert" data-testid="settings-busy" style={{ gridColumn: '1 / -1', margin: 0, padding: '10px 14px', borderRadius: 8, background: '#F5E6C8', color: '#7A4E08', fontSize: 13 }}>
          処理の実行中・待ちがあるあいだは、API キー・エンドポイントと、埋め込みの接続先・モデルを変えられません（BR-28）。処理のタブで終わるのを待ってください。</p>
      )}
      {FRAMES.map((f) => {
        const active = view.providers[f.target];
        const p = shown[f.target];
        const t = TAB[p];
        const set = view.keys[p];
        const az = isAzure(p);
        const ep = az ? view.azure.endpoint : null;
        const llmView = view.llm[f.target === 'llm' ? (p as LlmProvider) : 'anthropic'];
        const ready = set && (!az || (!!ep && (p !== 'foundry' || view.llm.foundry.models.length > 0)));
        const v = keyIn[p];
        const badForm = !!v && !KEY_FORM.test(v);
        const info = conn[p];
        const isLlm = f.target === 'llm';
        const locked = !isLlm && busy;
        return (
          <div key={f.target} className="card" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }} data-testid={`settings-frame-${f.target}`}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>{f.title}</h3>
              {f.use && <span style={{ fontSize: 12, color: '#5E554A' }}>{f.use}</span>}
              <span style={{ marginLeft: 'auto' }}><Pill cls="b-mute" testId={`settings-active-${f.target}`}>使用中：{PROVIDER_LABEL[active]}</Pill></span>
            </div>

            <Segment label={`${f.title}の接続先`} value={p} onChange={(to) => setShown({ ...shown, [f.target]: to })} testId={`settings-tab-${f.target}`}
              items={PROVIDERS[f.target].map((q) => [q, `${TAB[q].label}${q === active ? '（使用中）' : ''}`] as [Provider, string])} />

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '14px 16px', border: '1px solid #E9E3D9', borderRadius: 10 }} data-testid={`settings-card-${p}`}>
              {az
                ? <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid={`azure-info-${p}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="lbl">エンドポイント</span><span className="mono" style={{ fontSize: 11, color: '#5E554A' }}>AOAI_ENDPOINT</span>
                      <span style={{ marginLeft: 'auto' }}><Pill cls={ep ? 'b-mute' : 'b-warn'} mono={!!ep} testId={`endpoint-state-${p}`}>{ep ?? '未設定'}</Pill></span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="lbl">api-version</span><span className="mono" style={{ fontSize: 11, color: '#5E554A' }}>AOAI_API_VERSION</span>
                      <span style={{ marginLeft: 'auto' }}><Pill cls={view.azure.apiVersion ? 'b-mute' : 'b-warn'} mono={!!view.azure.apiVersion} testId={`api-version-${p}`}>{view.azure.apiVersion ?? '未設定'}</Pill></span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="lbl">API キー</span><span className="mono" style={{ fontSize: 11, color: '#5E554A' }}>AOAI_API_KEY</span>
                      <span style={{ marginLeft: 'auto' }}><Pill cls={set ? 'b-ok' : 'b-warn'} testId={`key-state-${p}`}>{set ? '設定済み' : '未設定'}</Pill></span>
                    </div>
                    <span style={{ fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>社内のゲートウェイに、Azure OpenAI の形で接続します（埋め込みと LLM で共通）。.env の AOAI_* に書き、バックエンドを起動し直すと反映します。画面からは変えられません。</span>
                  </div>
                : <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <label className="lbl" htmlFor={`key-${p}`}>API キー</label><span className="mono" style={{ fontSize: 11, color: '#5E554A' }}>{t.env}</span>
                      <span style={{ marginLeft: 'auto' }}><Pill cls={set ? 'b-ok' : 'b-warn'} testId={`key-state-${p}`}>{set ? '設定済み' : '未設定'}</Pill></span>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input id={`key-${p}`} type="password" autoComplete="off" className="field" style={{ flex: 1, minWidth: 0 }}
                        placeholder={set ? '新しいキーを入れると置き換えます' : 'キーを入れてください'} value={v} disabled={busy}
                        onChange={(e) => setKeyIn((k) => ({ ...k, [p]: e.target.value.trim() }))} data-testid={`key-input-${p}`} />
                      <button type="button" className="btn" disabled={!v || badForm || busy || saving} data-testid={`key-save-${p}`}
                        onClick={() => { void save(p, { [p]: v }, () => setKeyIn((k) => ({ ...k, [p]: '' }))); }}>保存する</button>
                    </div>
                    {badForm
                      ? <span style={{ fontSize: 12, color: '#7E2A12' }}>API キーの形が正しくありません（英数字と「-」「_」だけで、10〜300 字）。</span>
                      : <span style={{ fontSize: 12, color: '#5E554A' }}>.env に書きます。今の値は画面に出しません。</span>}
                  </div>}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 12, borderTop: '1px solid #E9E3D9' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span className="lbl" style={{ marginRight: 'auto' }}>接続（{t.label}）</span>
                  <span style={{ fontSize: 12, color: '#5E554A' }}>最後に確かめた日時 <span className="mono">{info.at ? `${info.at.slice(0, 10)} ${clock(info.at)}` : '—'}</span></span>
                  <button type="button" className="btn" disabled={info.state === '確認中…'} onClick={() => onCheck(f.target, p)} data-testid={`conn-check-${f.target}`}>接続を確かめる</button>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minHeight: 28 }}>
                  <Pill cls={connCls(info.state)} testId={`conn-state-${f.target}`}>{info.state}</Pill>
                  <span style={{ fontSize: 13, lineHeight: 1.6, color: info.state === '失敗' ? '#7E2A12' : '#433B32' }} data-testid={`conn-message-${f.target}`}>{info.state === '確認中…' ? '' : info.message}</span>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 12, borderTop: '1px solid #E9E3D9' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  {p === active
                    ? <><Pill cls="b-ok">使用中</Pill><span style={{ fontSize: 13, color: '#433B32' }}>この接続先を使っています。</span></>
                    : <>
                        <button type="button" className="btn" disabled={!ready || locked || saving} onClick={() => { void use(f.target, p); }} data-testid={`use-${p}`}>この接続先を使う</button>
                        <span style={{ fontSize: 12, color: '#5E554A' }}>{!ready ? (az ? '.env に AOAI_ENDPOINT と AOAI_API_KEY を書くと使えます。' : 'キーを保存すると使えます。') : locked ? '処理が終わると切り替えられます。' : ''}</span>
                      </>}
                </div>
                {p === 'foundry' && (
                  <span style={{ fontSize: 12, lineHeight: 1.6, color: '#7A4E08' }}>Azure ではサーバー側のフォールバックが使えません。Sonnet・Opus が安全の判定で断ったときは、別のモデルで続けずに失敗します。</span>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label className="lbl" htmlFor={`model-${f.target}`}>モデル</label>
              {isLlm
                ? <select id={`model-${f.target}`} className="field" style={{ minHeight: 40 }} value={llmView.model ?? ''} disabled={!llmView.models.length}
                    onChange={(e) => { void setLlm(e.target.value, p as LlmProvider); }} data-testid="settings-llm-model">
                    {llmView.models.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                : <select id={`model-${f.target}`} className="field" style={{ minHeight: 40 }} value={view.embeddingModel} disabled={locked || saving}
                    onChange={(e) => { if (e.target.value !== view.embeddingModel) void setEmb(e.target.value); }} data-testid="settings-embedding-model">
                    {view.embeddingModels.map((m) => <option key={m.model} value={m.model}>{m.model}（{m.dimensions} 次元）</option>)}
                  </select>}
              <span style={{ fontSize: 12, lineHeight: 1.6, color: '#5E554A' }}>
                {isLlm ? (p === 'foundry' ? 'AOAI_DEPLOYMENTS のデプロイから選びます。選ぶと .env の AOAI_DEPLOYMENT に書き、すぐに切り替わります。評価の実行には、そのとき使ったデプロイ名を記録します。'
                  : '選ぶとすぐに切り替わります。評価の実行には、そのとき使ったモデルを記録します。')
                  : 'コレクションを追加するときの、埋め込みのモデルの既定です。作成済みのコレクションのモデルは変わりません（モデルはコレクションの名前で決まります。接続先を変えても同じモデルとして使えます）。'}</span>
            </div>
          </div>
        );
      })}
    </section>
  );
}

import { useEffect, useState } from 'react';
import type { ConnectionTarget, LlmModel, SettingsView } from '../../../shared/types';
import { api } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { connCls, type ConnState } from '../components/Header';
import { Pill } from '../components/ui';
import type { Ctx } from '../ctx';
import { clock } from '../format';

export interface ConnInfo { state: ConnState; message: string; at: string | null }

type Provider = 'anthropic' | 'openai';
const CARDS: { key: Provider; target: ConnectionTarget; title: string; use: string; env: string }[] = [
  { key: 'openai', target: 'embedding', title: 'OpenAI', use: '埋め込み', env: 'OPENAI_API_KEY' },
  { key: 'anthropic', target: 'llm', title: 'Anthropic', use: 'LLM（回答・採点・再ランキング・要約・抜き出し）', env: 'ANTHROPIC_API_KEY' },
];
// 画面での形の確かめ。バックエンドでも同じ形を確かめる（FR-97）
const KEY_FORM = /^[A-Za-z0-9_-]{10,300}$/;

/** SC-08 設定（Main.dc.html 755〜789 行）。API キーごとに、キー・モデル・接続をまとめる */
export function SettingsScreen({ ctx, conn, onCheck, onChanged }: {
  ctx: Ctx; conn: Record<ConnectionTarget, ConnInfo>; onCheck: (t: ConnectionTarget) => void; onChanged: (t: ConnectionTarget) => void;
}) {
  const [view, setView] = useState<SettingsView | null>(null);
  const [keyIn, setKeyIn] = useState<Record<Provider, string>>({ anthropic: '', openai: '' });
  const [embTo, setEmbTo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => api.get<SettingsView>('/api/settings').then(setView).catch(ctx.err);
  useEffect(() => { void load(); }, [ctx.tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveKey = async (c: (typeof CARDS)[number]) => {
    setSaving(true);
    try {
      setView(await api.put<SettingsView>('/api/settings/keys', { [c.key]: keyIn[c.key] }));
      setKeyIn((k) => ({ ...k, [c.key]: '' }));
      onChanged(c.target);
      ctx.ok(`${c.title} の API キーを保存しました。接続を確かめてください。`);
    } catch (e) { ctx.err(e); } finally { setSaving(false); }
  };
  const setLlm = async (m: LlmModel) => {
    try {
      await api.put('/api/settings/llm-model', { llmModel: m });
      await load();
      onChanged('llm');
      ctx.refreshStatus();
      ctx.ok(`LLM のモデルを「${m}」に切り替えました。`);
    } catch (e) { ctx.err(e); }
  };
  const setEmb = async () => {
    const to = embTo as string;
    setSaving(true);
    try {
      setView(await api.put<SettingsView>('/api/settings/embedding-model', { embeddingModel: to }));
      onChanged('embedding');
      ctx.refreshStatus();
      ctx.ok(`埋め込みのモデルを「${to}」に切り替えました。作成済みのコレクションを、コレクションのタブで［再計算］してください。`);
    } catch (e) { ctx.err(e); } finally { setSaving(false); setEmbTo(null); }
  };

  if (!view) return null;
  const busy = view.busy;
  return (
    <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 16, alignItems: 'start' }}>
      {busy && (
        <p role="alert" data-testid="settings-busy" style={{ gridColumn: '1 / -1', margin: 0, padding: '10px 14px', borderRadius: 8, background: '#F5E6C8', color: '#7A4E08', fontSize: 13 }}>
          処理の実行中・待ちがあるあいだは、API キーと埋め込みのモデルを変えられません（BR-28）。処理のタブで終わるのを待ってください。</p>
      )}
      {CARDS.map((c) => {
        const set = view.keys[c.key];
        const v = keyIn[c.key];
        const badForm = !!v && !KEY_FORM.test(v);
        const info = conn[c.target];
        const isLlm = c.target === 'llm';
        return (
          <div key={c.key} className="card" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }} data-testid={`settings-card-${c.key}`}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}><h3 style={{ margin: 0, fontSize: 15 }}>{c.title}</h3><span style={{ fontSize: 12, color: '#5E554A' }}>{c.use}</span></div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label className="lbl" htmlFor={`key-${c.key}`}>API キー</label><span className="mono" style={{ fontSize: 11, color: '#5E554A' }}>{c.env}</span>
                <span style={{ marginLeft: 'auto' }}><Pill cls={set ? 'b-ok' : 'b-warn'} testId={`key-state-${c.key}`}>{set ? '設定済み' : '未設定'}</Pill></span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input id={`key-${c.key}`} type="password" autoComplete="off" className="field" style={{ flex: 1, minWidth: 0 }}
                  placeholder={set ? '新しいキーを入れると置き換えます' : 'キーを入れてください'} value={v} disabled={busy}
                  onChange={(e) => setKeyIn((k) => ({ ...k, [c.key]: e.target.value.trim() }))} data-testid={`key-input-${c.key}`} />
                <button type="button" className="btn" disabled={!v || badForm || busy || saving} onClick={() => { void saveKey(c); }} data-testid={`key-save-${c.key}`}>保存する</button>
              </div>
              {badForm
                ? <span style={{ fontSize: 12, color: '#7E2A12' }}>API キーの形が正しくありません（英数字と「-」「_」だけで、10〜300 字）。</span>
                : <span style={{ fontSize: 12, color: '#5E554A' }}>.env に書きます。今の値は画面に出しません。</span>}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label className="lbl" htmlFor={`model-${c.key}`}>モデル</label>
              {isLlm
                ? <select id={`model-${c.key}`} className="field" style={{ minHeight: 40 }} value={view.llmModel} onChange={(e) => { void setLlm(e.target.value as LlmModel); }} data-testid="settings-llm-model">
                    {view.llmModels.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                : <select id={`model-${c.key}`} className="field" style={{ minHeight: 40 }} value={view.embeddingModel} disabled={busy}
                    onChange={(e) => { if (e.target.value !== view.embeddingModel) setEmbTo(e.target.value); }} data-testid="settings-embedding-model">
                    {view.embeddingModels.map((m) => <option key={m.model} value={m.model}>{m.model}（{m.dimensions} 次元）</option>)}
                  </select>}
              <span style={{ fontSize: 12, lineHeight: 1.6, color: isLlm ? '#5E554A' : '#7A4E08' }}>
                {isLlm ? '選ぶとすぐに切り替わります。評価の実行には、そのとき使ったモデルを記録します。'
                  : `変えると、作成済みのコレクション（今は ${view.builtVectorCollections} 件）がすべてモデル不一致になり、コレクションのタブで［再計算］するまで使えません（埋め込みの費用がかかります）。`}</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 12, borderTop: '1px solid #E9E3D9' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="lbl" style={{ marginRight: 'auto' }}>接続</span>
                <span style={{ fontSize: 12, color: '#5E554A' }}>最後に確かめた日時 <span className="mono">{info.at ? `${info.at.slice(0, 10)} ${clock(info.at)}` : '—'}</span></span>
                <button type="button" className="btn" disabled={info.state === '確認中…'} onClick={() => onCheck(c.target)} data-testid={`conn-check-${c.target}`}>接続を確かめる</button>
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minHeight: 28 }}>
                <Pill cls={connCls(info.state)} testId={`conn-state-${c.target}`}>{info.state}</Pill>
                <span style={{ fontSize: 13, lineHeight: 1.6, color: info.state === '失敗' ? '#7E2A12' : '#433B32' }} data-testid={`conn-message-${c.target}`}>{info.state === '確認中…' ? '' : info.message}</span>
              </div>
            </div>
          </div>
        );
      })}
      {embTo && (
        <ConfirmDialog title="埋め込みのモデルを変えますか" okLabel="変える" tone="primary" busy={saving} onCancel={() => setEmbTo(null)} onOk={() => { void setEmb(); }}
          body={`${view.embeddingModel} から ${embTo} に変えます。作成済みのコレクション ${view.builtVectorCollections} 件がモデル不一致になり、コレクションのタブで［再計算］するまで、それを使うパイプラインで質問・評価・投入ができません。再計算には埋め込みの費用がかかります。`} />
      )}
    </section>
  );
}

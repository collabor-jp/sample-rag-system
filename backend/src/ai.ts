import Anthropic from '@anthropic-ai/sdk';
import OpenAI, { AzureOpenAI } from 'openai';
import type { ConnectionCheckResult, ConnectionTarget, EmbeddingProvider, LlmModel, LlmProvider, Provider } from '../../shared/types.js';
import { PROVIDER_LABEL } from '../../shared/types.js';
import { now } from './dates.js';
import { CONFIG, dimsOf } from './config.js';
import { getSetting } from './db.js';
import { AiError } from './errors.js';
import { MSG } from './messages.js';

// 埋め込み（OpenAI か Azure OpenAI）と LLM（Anthropic か Azure 上の Claude）の呼び出しを 1 か所にまとめる。
// 接続先は CONFIG.embeddingProvider・llmProvider（FR-103）。Azure は、埋め込みも LLM も社内のゲートウェイ（AOAI）に
// Azure OpenAI の形で接続し、接続情報は .env の AOAI_* を共通で使う（BR-34・B-072）。
// 呼び出し回数とトークン数は Meter に数える。AI_PROVIDER=fake のときは決まった応答を返す（テスト用）。

export const LLM_MODELS: LlmModel[] = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
export const DEFAULT_LLM_MODEL: LlmModel = 'claude-haiku-5-5';

export type Task = 'answer' | 'grade' | 'faith' | 'rerank' | 'route_table' | 'sql' | 'route_graph' | 'route_type'
  | 'represent' | 'summarize' | 'extract' | 'ping' | 'qplan' | 'qgen' | 'kcheck';

export class Meter {
  calls = 0;
  /** 埋め込みの呼び出し回数（処理のログ用。LLM の呼び出し回数には含めない） */
  embedCalls = 0;
  tokens = 0;
}

/** LLM のデプロイの一覧（AOAI_DEPLOYMENTS。なければ AOAI_DEPLOYMENT）。コンマ区切りで、前後の空白は除く */
export function aoaiDeployments(): string[] {
  return (process.env.AOAI_DEPLOYMENTS || process.env.AOAI_DEPLOYMENT || '').split(',').map((x) => x.trim()).filter(Boolean);
}
/** AOAI のエンドポイントとキーがどちらもあるか */
export const aoaiConfigured = (): boolean => !!process.env.AOAI_ENDPOINT && !!process.env.AOAI_API_KEY;

/** 接続先の選べるモデル。Azure はデプロイ名、Anthropic は Claude の 3 つ */
export const llmModelsOf = (p: LlmProvider): string[] => (p === 'foundry' ? aoaiDeployments() : LLM_MODELS);

/** 接続先の使うモデル。Azure は AOAI_DEPLOYMENT（一覧にないときは一覧の先頭、どちらもないときは空）、Anthropic は設定の llm_model */
export function getLlmModel(p: LlmProvider = CONFIG.llmProvider): string {
  if (p === 'foundry') {
    const list = aoaiDeployments();
    const v = process.env.AOAI_DEPLOYMENT?.trim();
    return v && list.includes(v) ? v : list[0] ?? '';
  }
  const v = getSetting('llm_model') as LlmModel | undefined;
  return v && LLM_MODELS.includes(v) ? v : DEFAULT_LLM_MODEL;
}

// ===== 仮の AI の失敗（FAKE_FAIL_AFTER 回の呼び出しの後に失敗させる） =====
let fakeCalls = 0;
function fakeGate(kind: 'llm' | 'embedding'): void {
  fakeCalls++;
  const limit = process.env.FAKE_FAIL_AFTER ? Number(process.env.FAKE_FAIL_AFTER) : NaN;
  if (!Number.isNaN(limit) && fakeCalls > limit) {
    throw new AiError(kind, kind === 'llm' ? MSG.E41('FakeError: 500') : MSG.E42('FakeError: 500'));
  }
}
/** 仮の AI の 1 回の呼び出しに待ち時間を入れる（FAKE_DELAY_MS。実行中の画面の動きをテストで見るため） */
function fakeDelay(): Promise<void> {
  const ms = Number(process.env.FAKE_DELAY_MS ?? 0);
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}
export function resetFakeCalls(): void {
  fakeCalls = 0;
}

// ===== 埋め込み =====
/** AOAI の api-version の既定（GA） */
const DEFAULT_AOAI_API_VERSION = '2024-10-21';
let openaiClients: Partial<Record<EmbeddingProvider, OpenAI>> = {};
/**
 * 接続先のクライアント。キーやエンドポイントがないと例外を投げる（呼び出しの失敗として MSG-E41・E42 にする）。
 * Azure は deployment を指定せず、呼び出しの model（埋め込みはモデル名、LLM はデプロイ名）でデプロイを決める。埋め込みと LLM で同じクライアントを使う
 */
const openaiClient = (p: EmbeddingProvider): OpenAI => (openaiClients[p] ??= p === 'azure'
  ? new AzureOpenAI({ endpoint: process.env.AOAI_ENDPOINT || undefined, apiKey: process.env.AOAI_API_KEY ?? '', apiVersion: process.env.AOAI_API_VERSION || DEFAULT_AOAI_API_VERSION })
  : new OpenAI({ apiKey: process.env.OPENAI_API_KEY ?? '' }));

/** API キーを SC-08 で変えたとき、次の呼び出しから新しい接続情報で接続し直す */
export function resetClients(): void {
  openaiClients = {};
  anthropicClient = undefined;
}

function describeOpenAiError(e: unknown): string {
  if (e instanceof OpenAI.RateLimitError) return 'RateLimitError: 429 Too Many Requests';
  if (e instanceof OpenAI.AuthenticationError) return 'AuthenticationError: 401';
  if (e instanceof OpenAI.APIConnectionError) return 'APIConnectionError';
  if (e instanceof OpenAI.APIError) return `APIError: ${e.status ?? ''}`.trim();
  if (e instanceof OpenAI.OpenAIError) return 'OpenAIError: 接続情報が足りません';
  return e instanceof Error ? e.name : 'Error';
}

function fakeEmbedding(text: string, dims: number): number[] {
  const v = new Array<number>(dims).fill(0);
  const s = text.replace(/\s+/g, '');
  for (let i = 0; i + 3 <= s.length; i++) {
    let h = 2166136261;
    for (let k = i; k < i + 3; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 16777619); }
    v[(h >>> 0) % dims] += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

/** 埋め込む。モデルは、入れる先・探す先のコレクションのモデル（BR-02）。接続先は省くと使っている接続先（接続の確認だけが別の接続先を渡す） */
export async function embed(texts: string[], model: string, meter?: Meter, provider: EmbeddingProvider = CONFIG.embeddingProvider): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 96) {
    const part = texts.slice(i, i + 96).map((t) => t.slice(0, 8000) || ' ');
    if (meter) meter.embedCalls++;
    if (CONFIG.aiProvider === 'fake') {
      fakeGate('embedding');
      await fakeDelay();
      out.push(...part.map((t) => fakeEmbedding(t, dimsOf(model))));
      continue;
    }
    try {
      const res = await openaiClient(provider).embeddings.create({ model, input: part });
      out.push(...res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding));
      if (meter) meter.tokens += res.usage?.total_tokens ?? 0;
    } catch (e) {
      throw new AiError('embedding', MSG.E42(describeOpenAiError(e)), e);
    }
  }
  return out;
}

// ===== LLM =====
let anthropicClient: Anthropic | undefined;
const anthropic = (): Anthropic => (anthropicClient ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY ?? '' }));

function describeAnthropicError(e: unknown): string {
  if (e instanceof Anthropic.RateLimitError) return 'RateLimitError: 429 Too Many Requests';
  if (e instanceof Anthropic.AuthenticationError) return 'AuthenticationError: 401';
  if (e instanceof Anthropic.NotFoundError) return 'NotFoundError: 404';
  if (e instanceof Anthropic.BadRequestError) return 'BadRequestError: 400';
  if (e instanceof Anthropic.APIConnectionError) return 'APIConnectionError';
  if (e instanceof Anthropic.APIError) return `APIError: ${e.status ?? ''}`.trim();
  if (e instanceof AiError) return e.message;
  if (e instanceof Anthropic.AnthropicError) return 'AnthropicError: 接続情報が足りません';
  return e instanceof Error ? e.name : 'Error';
}

// 判定・採点・再ランキングは考える量を減らして速く安くする。回答・要約・抜き出しは medium
const EFFORT: Record<Task, 'low' | 'medium'> = {
  answer: 'medium', represent: 'medium', summarize: 'medium', extract: 'medium', qgen: 'medium', qplan: 'low', kcheck: 'low',
  grade: 'low', faith: 'low', rerank: 'low', route_table: 'low', sql: 'low', route_graph: 'low', route_type: 'low', ping: 'low',
};

export interface CompleteOptions {
  task: Task;
  system: string;
  user: string;
  meter?: Meter;
  maxTokens?: number;
  /** 省くと使っている接続先（接続の確認だけが別の接続先を渡す） */
  provider?: LlmProvider;
}

export async function complete(o: CompleteOptions): Promise<string> {
  if (o.meter) o.meter.calls++;
  if (CONFIG.aiProvider === 'fake') {
    fakeGate('llm');
    await fakeDelay();
    const text = fakeComplete(o.task, o.user);
    if (o.meter) o.meter.tokens += Math.ceil((o.system.length + o.user.length + text.length) / 2);
    return text;
  }
  const provider = o.provider ?? CONFIG.llmProvider;
  const model = getLlmModel(provider);
  const maxTokens = o.maxTokens ?? (o.task === 'answer' ? 16000 : 4096);
  if (provider === 'foundry') return completeAzure(o, model, maxTokens);
  try {
    let content: { type: string; text?: string }[];
    let stopReason: string | null;
    let tokens = 0;
    if (model === 'claude-haiku-5-5') {
      const res = await anthropic().messages.create({
        model, max_tokens: maxTokens, system: o.system, output_config: { effort: EFFORT[o.task] },
        messages: [{ role: 'user', content: o.user }],
      });
      content = res.content; stopReason = res.stop_reason;
      tokens = res.usage.input_tokens + res.usage.output_tokens;
    } else {
      // Opus 5.5・Sonnet 5.5 は、安全の判定で断られたときに別のモデルで続ける（server-side fallback）
      const res = await anthropic().beta.messages.create({
        model, max_tokens: maxTokens, system: o.system, output_config: { effort: EFFORT[o.task] },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        messages: [{ role: 'user', content: o.user }],
      });
      content = res.content; stopReason = res.stop_reason;
      tokens = res.usage.input_tokens + res.usage.output_tokens;
    }
    if (o.meter) o.meter.tokens += tokens;
    if (stopReason === 'refusal') throw new AiError('llm', MSG.E41('RefusalError: refusal'));
    return content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim();
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError('llm', MSG.E41(describeAnthropicError(e)), e);
  }
}

/** Azure（AOAI）の Claude を Azure OpenAI の形（chat.completions）で呼ぶ。effort とサーバー側のフォールバックは付けない（B-072） */
async function completeAzure(o: CompleteOptions, deployment: string, maxTokens: number): Promise<string> {
  if (!deployment) throw new AiError('llm', MSG.E41('AOAI_DEPLOYMENTS が未設定です'));
  try {
    const res = await openaiClient('azure').chat.completions.create({
      model: deployment, max_tokens: maxTokens,
      messages: [{ role: 'system', content: o.system }, { role: 'user', content: o.user }],
    });
    if (o.meter) o.meter.tokens += res.usage?.total_tokens ?? 0;
    const choice = res.choices[0];
    if (choice?.finish_reason === 'content_filter') throw new AiError('llm', MSG.E41('RefusalError: content_filter'));
    return (choice?.message.content ?? '').trim();
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError('llm', MSG.E41(describeOpenAiError(e)), e);
  }
}

/** LLM の応答から最初の JSON を取り出す。読めなければ fallback */
export function parseJson<T>(text: string, fallback: T): T {
  const m = text.match(/[[{][\s\S]*[\]}]/);
  if (!m) return fallback;
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return fallback;
  }
}

/** 接続の確認（FR-99）。target を省くと両方を確かめる。provider を省くと使っている接続先 */
export async function checkConnection(target?: ConnectionTarget, provider?: Provider): Promise<ConnectionCheckResult> {
  const result: ConnectionCheckResult = { embedding: null, llm: null, error: null, messages: { embedding: null, llm: null }, checkedAt: now() };
  if (target !== 'llm') {
    try {
      const [v] = await embed(['接続の確認'], CONFIG.embeddingModel, undefined, (provider as EmbeddingProvider | undefined) ?? CONFIG.embeddingProvider);
      result.embedding = 'OK';
      result.messages.embedding = `${v.length} 次元のベクトルが返りました。`;
    } catch (e) {
      result.embedding = '失敗';
      result.error = result.messages.embedding = (e as Error).message;
    }
  }
  if (target !== 'embedding') {
    try {
      const p = (provider as LlmProvider | undefined) ?? CONFIG.llmProvider;
      await complete({ task: 'ping', system: '「OK」とだけ答えてください。', user: '接続の確認', maxTokens: 16, provider: p });
      result.llm = 'OK';
      result.messages.llm = `${PROVIDER_LABEL[p]} の ${getLlmModel(p)} から応答が返りました。`;
    } catch (e) {
      result.llm = '失敗';
      result.messages.llm = (e as Error).message;
      result.error = result.error ?? result.messages.llm;
    }
  }
  return result;
}

// ===== 仮の AI の応答（docs/implementation.md 5.3） =====
function section(user: string, name: string): string {
  const m = user.match(new RegExp(`# ${name}\\n([\\s\\S]*?)(?:\\n# |$)`));
  return m ? m[1].trim() : '';
}
const words = (s: string) => Array.from(new Set(s.match(/[一-龠々ァ-ヶーA-Za-z0-9]{3,}/g) ?? []));

function fakeComplete(task: Task, user: string): string {
  switch (task) {
    case 'answer': {
      const src = section(user, '根拠');
      const first = src.split(/\n\[\d+\]/)[0].replace(/^\[\d+\][^\n]*\n?/, '').replace(/^\[[^\]]*\]\s*/, '').trim();
      if (!first) return '情報がありません。';
      const sentence = first.split(/(?<=。)/)[0];
      return sentence.slice(0, 300);
    }
    case 'grade': {
      const points = section(user, '回答の要点').split('\n').map((l) => l.replace(/^-\s*/, '').replace(/\s/g, '')).filter(Boolean);
      const answer = section(user, '回答').replace(/\s/g, '');
      const ok = points.length > 0 && points.every((p) => answer.includes(p));
      return JSON.stringify({ correct: ok, reason: ok ? '回答の要点をすべて満たす。' : '回答の要点の一部を満たさない。' });
    }
    case 'faith':
      return '{"score": 1}';
    case 'rerank': {
      const n = (section(user, '候補').match(/^\[\d+\]/gm) ?? []).length;
      return JSON.stringify({ scores: Array.from({ length: n }, (_, i) => ({ index: i + 1, score: Math.round((1 / (i + 1)) * 100) / 100 })) });
    }
    case 'route_table':
      return /すべて|一覧|挙げ/.test(section(user, '質問')) ? '表' : '文書';
    case 'sql': {
      const t = section(user, 'テーブル').match(/xl_\d+/);
      return t ? `SELECT * FROM ${t[0]} LIMIT 50` : 'SELECT 1';
    }
    case 'route_graph':
      return /全体|まとめ|すべて/.test(section(user, '質問')) ? '全体' : '局所';
    case 'route_type': {
      const q = section(user, '質問');
      if (/すべて挙げ|一覧/.test(q)) return 'H';
      if (/順に|変わったこと|まとめ/.test(q)) return 'I';
      if (/どこに|委託先|業者|どこに頼/.test(q)) return 'J';
      return 'その他';
    }
    case 'represent': {
      const t = section(user, '原文');
      const hasTable = /\|.*\|/.test(t);
      return JSON.stringify({ summary: t.slice(0, 80), questions: [`${t.replace(/^\[[^\]]*\]\s*/, '').slice(0, 30)}とは？`], table: hasTable ? t.slice(0, 80) : null });
    }
    case 'summarize':
      return section(user, '本文').replace(/\s+/g, ' ').slice(0, 160) || '（要約なし）';
    case 'extract': {
      const w = words(section(user, '本文')).slice(0, 4);
      return JSON.stringify({
        entities: w.map((name) => ({ name, type: '備品', description: `${name}に関する記述` })),
        relations: w.slice(1).map((name, i) => ({ source: w[i], target: name, relation: '関係' })),
      });
    }
    case 'ping':
      return 'OK';
    case 'qplan': return fakePlan(user);
    case 'qgen': return fakeGenerate(user);
    case 'kcheck': {
      // 「私用」を含む K の質問だけ、最初の段落に答えがありそうと判定する（AC-102 を確かめるため）
      const first = (user.split('\n# 段落\n')[1] ?? '').match(/^\[1\] (\S+)\n([^\n]+)/);
      return JSON.stringify(/私用/.test(section(user, '質問')) && first ? { found: true, index: 1, text: first[2].slice(0, 60) } : { found: false });
    }
  }
}

/** 文書の題名と見出しの一覧から、質問の種類ごとに文書を順に割り当てる（I・J・L は 2 本） */
function fakePlan(user: string): string {
  const docs = (section(user, '文書').match(/^- [^：\n]+/gm) ?? []).map((l) => l.slice(2));
  const counts = section(user, '問題数').split('\n').map((l) => l.match(/^(.+)：(\d+)$/)).filter((m): m is RegExpMatchArray => !!m);
  let k = 0;
  const plan: Record<string, string[][]> = {};
  for (const [, cat, n] of counts) {
    plan[cat] = Array.from({ length: Number(n) }, () => {
      const two = /^[IJL]/.test(cat) && docs.length > 1;
      const pick = two ? [docs[k % docs.length], docs[(k + 1) % docs.length]] : [docs[k % docs.length]];
      k += pick.length;
      return pick;
    });
  }
  return JSON.stringify({ plan });
}

/** 渡した文書の本文の行を、そのまま正解の根拠の抜き出し文にする（照合が通るように） */
function fakeGenerate(user: string): string {
  const cat = section(user, '質問の種類');
  const n = Number(section(user, '問題数')) || 1;
  const docs = user.split('\n<<<文書 ').slice(1).map((b) => {
    const id = b.slice(0, b.indexOf('>>>'));
    const all = b.slice(b.indexOf('\n') + 1).split('\n').map((l) => l.trim());
    const text = all.filter((l) => l.length >= 12 && !/^[#|>-]/.test(l));
    // 表しかない文書（Excel など）は、表の行をそのまま使う
    return { id, lines: text.length ? text : all.filter((l) => /^\|.*\|$/.test(l) && !/^\|[\s|:-]+\|$/.test(l)) };
  });
  const questions = Array.from({ length: n }, (_, i) => {
    if (cat.startsWith('K')) {
      return { question: i % 2 === 0 ? '借りた備品を、私用に使ってもよいですか。' : '借りた備品を、海外の取引先に貸してもよいですか。', points: ['情報がありません'], evidence: [], note: '' };
    }
    const use = /^[IJL]/.test(cat) && docs.length > 1 ? docs : [docs[i % Math.max(1, docs.length)]].filter(Boolean);
    const ev = use.map((d) => ({ docId: d.id, quote: (d.lines[i % Math.max(1, d.lines.length)] ?? '').slice(0, 40) })).filter((e) => e.quote);
    const head = ev[0]?.quote.slice(0, 15) ?? '';
    return { question: `「${head}」について、どう決まっていますか。`, points: ev.length ? [ev[0].quote.slice(0, 8)] : ['（要点）'], evidence: ev, note: '' };
  });
  return JSON.stringify({ questions });
}

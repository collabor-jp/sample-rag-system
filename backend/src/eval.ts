import crypto from 'node:crypto';
import fs from 'node:fs';
import { parse } from 'csv-parse/sync';
import type { JobLogLevel, QuestionCategory, SourceView } from '../../shared/types.js';
import { complete, getLlmModel, parseJson } from './ai.js';
import path from 'node:path';
import { ROOT } from './config.js';
import { today } from './dates.js';
import * as D from './db.js';
import { AppError, JobError } from './errors.js';
import { ingestedDocs } from './ingest.js';
import type { Source } from './pipelines/common.js';
import { type PipelineDef, runAsk } from './pipelines/index.js';

// 評価の質問セット（data/eval/golden_set.csv）を読むのは、このファイルだけ（BR-12）

export const CATEGORIES: QuestionCategory[] = ['A 手順', 'B 条件・例外', 'C 版・時点', 'D 広さの違い', 'E 言い換え', 'F 表の読み取り',
  'G 番号・名前', 'H 表の条件検索', 'I 横断のまとめ', 'J 関係', 'K 未記載', 'L 食い違い'];

export interface Question { id: string; category: QuestionCategory; isBasic: boolean; question: string; evidence: { docId: string; quote: string }[]; points: string[] }

/** 評価の質問セットのパス（環境変数 EVAL_PATH。既定は data/eval/golden_set.csv） */
export const EVAL_PATH = path.resolve(process.env.EVAL_PATH ?? path.join(ROOT, 'data/eval/golden_set.csv'));
export const evalFileName = () => `eval/${path.basename(EVAL_PATH)}`;

const HEADER = ['質問ID', '質問の種類', '基礎の単元で答えられるか', '質問', '正解の根拠', '回答の要点', '備考'];

/** 読み込みと検査（形式 → 値の型 → 主キーの重複 → 件数）。問題はまとめて返す */
export function loadQuestions(): Question[] {
  let rows: Record<string, string>[];
  try {
    rows = parse(fs.readFileSync(EVAL_PATH, 'utf8'), { bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[];
  } catch (e) {
    throw new JobError(`評価の質問セットを読めませんでした（${(e as Error).message}）。`);
  }
  const problems: string[] = [];
  const cols = rows.length ? Object.keys(rows[0]) : [];
  for (const h of HEADER) if (!cols.includes(h)) problems.push(`列「${h}」がありません`);
  const seen = new Set<string>();
  const qs: Question[] = [];
  rows.forEach((r, i) => {
    const line = i + 2;
    const cat = r['質問の種類'] as QuestionCategory;
    if (!CATEGORIES.includes(cat)) problems.push(`${line} 行目：質問の種類「${r['質問の種類']}」が 12 の種類にありません`);
    if (!['はい', 'いいえ'].includes(r['基礎の単元で答えられるか'])) problems.push(`${line} 行目：基礎の単元で答えられるかが「はい」「いいえ」ではありません`);
    if (seen.has(r['質問ID'])) problems.push(`${line} 行目：質問ID「${r['質問ID']}」が重複しています`);
    seen.add(r['質問ID']);
    qs.push({
      id: r['質問ID'], category: cat, isBasic: r['基礎の単元で答えられるか'] === 'はい', question: r['質問'],
      evidence: (r['正解の根拠'] ?? '').split('|').map((x) => x.trim()).filter(Boolean).map((x) => {
        const k = x.indexOf('#');
        return { docId: k >= 0 ? x.slice(0, k).trim() : x, quote: k >= 0 ? x.slice(k + 1).trim() : '' };
      }),
      points: (r['回答の要点'] ?? '').split('|').map((x) => x.trim()).filter(Boolean),
    });
  });
  if (qs.length !== 48) problems.push(`質問の数が ${qs.length} 問です（48 問が必要）`);
  for (const c of CATEGORIES) {
    const n = qs.filter((q) => q.category === c).length;
    if (n !== 4) problems.push(`質問の種類「${c}」が ${n} 問です（4 問が必要）`);
  }
  if (problems.length) throw new JobError(`評価の質問セットに問題があります：${problems.join('／')}`);
  return qs;
}

export function corpusDigest(): string {
  const s = ingestedDocs().map((d) => `${d.docId}:${d.sha256}`).sort().join('\n');
  return crypto.createHash('sha256').update(s).digest('hex');
}

const squash = (s: string) => s.replace(/\s+/g, '');
export const toSourceView = (s: Source, i: number): SourceView => ({
  rank: i + 1, docId: s.docId, docName: s.docName, headingPath: s.headingPath,
  excerpt: (() => { const t = s.text.replace(/^\[[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim(); return t.length > 200 ? `${t.slice(0, 200)}…` : t; })(),
  score: s.score,
});

/** 根拠の取得率と順位：同じ文書のチャンクで、正解の根拠の抜き出し文を空白を除いて含むもの【推測】 */
export function overlap(q: Question, sources: Source[]): { recall: number | null; rr: number | null } {
  if (q.category === 'K 未記載' || !q.evidence.length) return { recall: null, rr: null };
  const hit = (e: Question['evidence'][number], s: Source) => s.docId === e.docId && (!e.quote || squash(s.text).includes(squash(e.quote)));
  const found = q.evidence.filter((e) => sources.some((s) => hit(e, s))).length;
  const first = sources.findIndex((s) => q.evidence.some((e) => hit(e, s)));
  return { recall: found / q.evidence.length, rr: first >= 0 ? 1 / (first + 1) : 0 };
}

/** 評価の処理（FR-31）。1 問ごとに回答・採点・忠実性を記録する */
export async function runEvaluation(jobId: number, p: PipelineDef, collectionId: string, onProgress: (done: number, total: number) => void,
  log: (text: string, level?: JobLogLevel) => void): Promise<number> {
  const qs = loadQuestions();
  const runId = D.insertRun({ pipelineId: p.id, collectionId, jobId, corpusDigest: corpusDigest(), llmModel: getLlmModel() });
  // 質問・回答・根拠の本文はログに書かず、質問の番号だけを書く（AC-66）
  log(`評価の質問セット ${qs.length} 問・LLM のモデル ${getLlmModel()}・評価の実行 ${runId}`);
  const res: { correct: boolean; isBasic: boolean; recall: number | null; rr: number | null; faith: number; lat: number; calls: number; tok: number }[] = [];
  try {
    onProgress(0, qs.length);
    for (const [i, q] of qs.entries()) {
      let answer = '';
      let sources: Source[] = [];
      let lat = 0;
      let calls = 0;
      let tok = 0;
      let isNoInfo = false;
      let failReason = '';
      try {
        const out = await runAsk(p, collectionId, q.question, today());
        ({ answer, sources, isNoInfo } = out);
        lat = out.latencySec; calls = out.llmCalls; tok = out.tokens;
      } catch (e) {
        // 表の SQL の失敗（MSG-E44）は、その質問を誤答として記録して続ける
        if (e instanceof AppError) { failReason = e.message; answer = ''; } else throw e;
      }
      let correct = false;
      let reason = failReason;
      if (!failReason) {
        if (q.category === 'K 未記載') {
          correct = isNoInfo;
          reason = correct ? '根拠に答えがないため「情報がありません」と答えた。' : '根拠に答えがないのに、「情報がありません」と答えなかった。';
        } else {
          const g = parseJson<{ correct?: boolean; reason?: string }>(await complete({
            task: 'grade', maxTokens: 1024,
            system: 'あなたは回答の採点者です。回答が「回答の要点」のすべてを満たしているかを判定し、JSON だけで返してください。{"correct": true または false, "reason": "判定の理由を日本語の 1 文で"}',
            user: `# 質問\n${q.question}\n\n# 回答の要点\n${q.points.map((x) => `- ${x}`).join('\n')}\n\n# 回答\n${answer}`,
          }), {});
          correct = !!g.correct;
          reason = g.reason ?? (correct ? '回答の要点をすべて満たす。' : '回答の要点の一部を満たさない。');
        }
      }
      let faith = 1;
      if (!failReason && !isNoInfo && sources.length) {
        const f = parseJson<{ score?: number }>(await complete({
          task: 'faith', maxTokens: 512,
          system: 'あなたは回答の忠実性を判定します。回答の主張のうち、根拠に書かれているものの割合を 0〜1 で判定し、JSON だけで返してください。{"score": 0.8}',
          user: `# 根拠\n${sources.map((s, k) => `[${k + 1}] ${s.text.slice(0, 2000)}`).join('\n\n')}\n\n# 回答\n${answer}`,
        }), {});
        faith = Math.min(1, Math.max(0, Number(f.score ?? 0)));
      }
      const { recall, rr } = overlap(q, sources);
      D.insertResult({
        runId, questionId: q.id, category: q.category, isBasic: q.isBasic, correct, reason, recall, reciprocalRank: rr, faithfulness: faith,
        latencySec: lat, llmCalls: calls, tokens: tok, answer, sourcesJson: JSON.stringify(sources.map(toSourceView)),
      });
      res.push({ correct, isBasic: q.isBasic, recall, rr, faith, lat, calls, tok });
      // SQL のエラーの文は質問の語を含みうるので、ログには書かない
      if (failReason) log(`[${i + 1}/${qs.length}] ${q.id} 表の質問の SQL を実行できず、誤答として記録`, 'WARN');
      else log(`[${i + 1}/${qs.length}] ${q.id} 回答 ${lat} 秒・LLM ${calls} 回・根拠 ${sources.length} 件 → ${correct ? '正答' : '誤答'}`);
      onProgress(i + 1, qs.length);
    }
  } catch (e) {
    D.finishRun(runId, '失敗');
    throw e;
  }
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const withEv = res.filter((r) => r.recall !== null);
  log(`評価の集計 正答 ${res.filter((r) => r.correct).length}/${res.length} 問・正答率 ${r1((res.filter((r) => r.correct).length / res.length) * 100)}%`);
  D.finishRun(runId, '完了', {
    accuracy: r1((res.filter((r) => r.correct).length / res.length) * 100),
    basicAccuracy: r1((res.filter((r) => r.isBasic && r.correct).length / Math.max(1, res.filter((r) => r.isBasic).length)) * 100),
    recall: r1(avg(withEv.map((r) => r.recall as number)) * 100),
    mrr: r2(avg(withEv.map((r) => r.rr as number))),
    faithfulness: r2(avg(res.map((r) => r.faith))),
    avgLatencySec: r1(avg(res.map((r) => r.lat))),
    avgLlmCalls: r1(avg(res.map((r) => r.calls))),
    avgTokens: Math.round(avg(res.map((r) => r.tok))),
  });
  return runId;
}

/** 画面に出す質問の文（評価の結果の表・データ管理の表示用。答えの列は返さない） */
export function questionList(): { id: string; category: QuestionCategory; isBasic: boolean; question: string }[] {
  try {
    return loadQuestions().map((q) => ({ id: q.id, category: q.category, isBasic: q.isBasic, question: q.question }));
  } catch {
    return [];
  }
}

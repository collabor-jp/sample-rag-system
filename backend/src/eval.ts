import crypto from 'node:crypto';
import type { JobLogLevel, QuestionCategory, SourceView } from '../../shared/types.js';
import { complete, getLlmModel, parseJson } from './ai.js';
import { modelOfCollection } from './config.js';
import { today } from './dates.js';
import * as D from './db.js';
import { AppError, JobError } from './errors.js';
import { hasVectors, ingestedDocs } from './ingest.js';
import type { Source } from './pipelines/common.js';
import { defaultCollection, neededFor, type PipelineDef, runAsk } from './pipelines/index.js';
import { CATEGORIES, parseEvidence } from './questionSets.js';

// 評価セットの答え（正解の根拠・回答の要点）を読むのは、このファイルと questionSets.ts だけ（BR-12）
export { CATEGORIES, EVAL_PATH, evalFileName } from './questionSets.js';

export interface Question { id: string; category: QuestionCategory; isBasic: boolean; question: string; evidence: { docId: string; quote: string }[]; points: string[] }

/** 評価に使う評価セットの質問（確定したもの。受け付けるときに確かめ済み） */
export function loadQuestions(questionSetId: number): Question[] {
  const qs = D.questionsOf(questionSetId);
  if (!qs.length) throw new JobError('評価セットに質問がありません。');
  return qs.map((q) => ({
    id: q.questionId, category: q.category, isBasic: q.isBasic, question: q.question,
    evidence: JSON.parse(q.evidenceJson) as { docId: string; quote: string }[], points: JSON.parse(q.pointsJson) as string[],
  }));
}
export { parseEvidence };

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

/** 評価に使うベクトルのコレクションの埋め込みのモデル（違うものは「・」でつなぐ。B-063）。選んだコレクションは、既定のコレクションの代わりに使う */
function embeddingModelOf(p: PipelineDef, collectionId: string): string | null {
  const ids = new Set(neededFor(p));
  if (collectionId) { ids.delete(defaultCollection(p)); ids.add(collectionId); }
  const models = new Set([...ids].map((id) => D.getCollection(id)).filter((c) => c && hasVectors(c)).map((c) => modelOfCollection(c as NonNullable<typeof c>)));
  return models.size ? [...models].sort().join('・') : null;
}

/** 評価の処理（FR-31）。1 問ごとに回答・採点・忠実性を記録する */
export async function runEvaluation(jobId: number, p: PipelineDef, collectionId: string, questionSetId: number, onProgress: (done: number, total: number) => void,
  log: (text: string, level?: JobLogLevel) => void): Promise<number> {
  const qs = loadQuestions(questionSetId);
  const runId = D.insertRun({ pipelineId: p.id, collectionId, jobId, corpusDigest: corpusDigest(), llmModel: getLlmModel(), embeddingModel: embeddingModelOf(p, collectionId), questionSetId });
  // 質問・回答・根拠の本文はログに書かず、質問の番号だけを書く（AC-66）
  log(`評価セット ${qs.length} 問・LLM のモデル ${getLlmModel()}・評価の実行 ${runId}`);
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
    // 基礎の問がない評価セットでは出さない（0 ÷ 1 の 0% と読ませないため。B-073）
    basicAccuracy: res.some((r) => r.isBasic) ? r1((res.filter((r) => r.isBasic && r.correct).length / res.filter((r) => r.isBasic).length) * 100) : null,
    recall: r1(avg(withEv.map((r) => r.recall as number)) * 100),
    mrr: r2(avg(withEv.map((r) => r.rr as number))),
    faithfulness: r2(avg(res.map((r) => r.faith))),
    avgLatencySec: r1(avg(res.map((r) => r.lat))),
    avgLlmCalls: r1(avg(res.map((r) => r.calls))),
    avgTokens: Math.round(avg(res.map((r) => r.tok))),
  });
  return runId;
}

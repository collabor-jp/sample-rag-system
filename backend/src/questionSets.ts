import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import type {
  ContextView, Evidence, GenerateInput, JobAccepted, JobLogLevel, KCheck, QuestionCategory, QuestionCheck, QuestionInput, QuestionRecord,
  QuestionSetDetailView, QuestionSetListView, QuestionSetOption, QuestionSetRecord, QuestionSetRowView, QuestionView,
} from '../../shared/types.js';
import { complete, type Meter, parseJson } from './ai.js';
import { ROOT } from './config.js';
import { isSymlink, readAsMarkdown, resolveUnderRoot } from './convert/index.js';
import * as D from './db.js';
import { badRequest, JobError, notFound, notReady, ruleViolation } from './errors.js';
import { docPath, scanDocuments, type ScannedDoc } from './ingest.js';
import { enqueue } from './jobs.js';
import { MSG } from './messages.js';

// 評価セット（B-057）。評価セットの答え（正解の根拠・回答の要点）を読むのは、このファイルと eval.ts だけ（BR-12）

export const CATEGORIES: QuestionCategory[] = ['A 手順', 'B 条件・例外', 'C 版・時点', 'D 広さの違い', 'E 言い換え', 'F 表の読み取り',
  'G 番号・名前', 'H 表の条件検索', 'I 横断のまとめ', 'J 関係', 'K 未記載', 'L 食い違い'];
const isK = (c: QuestionCategory) => c === 'K 未記載';
/** 2 本の文書から作る質問の種類（横断のまとめ・関係・食い違い） */
const isPair = (c: QuestionCategory) => ['I 横断のまとめ', 'J 関係', 'L 食い違い'].includes(c);
/** 既定の読み込み元（FR-09）。自動で選ぶ文書からは外す（質問は業務データから作る） */
const DEFAULT_SOURCE_FOLDER = 'corpus';

/** 既定の評価セットの CSV（環境変数 EVAL_PATH。既定は data/eval/corpus_golden_set.csv） */
export const EVAL_PATH = path.resolve(process.env.EVAL_PATH ?? path.join(ROOT, 'data/eval/corpus_golden_set.csv'));
export const evalFileName = () => `eval/${path.basename(EVAL_PATH)}`;

type NewQuestion = Omit<QuestionRecord, 'questionSetId' | 'seq'>;
const labelOf = (s: QuestionSetRecord) => `${s.name} 版 ${s.version}`;
const squash = (s: string) => s.replace(/\s+/g, '');

// ===== CSV の読み込み（FR-36・FR-37） =====
const HEADER = ['質問ID', '質問の種類', '基礎の単元で答えられるか', '質問', '正解の根拠', '回答の要点', '備考'];

export function parseEvidence(raw: string): Evidence[] {
  return raw.split('|').map((x) => x.trim()).filter(Boolean).map((x) => {
    const k = x.indexOf('#');
    return { docId: k >= 0 ? x.slice(0, k).trim() : x, quote: k >= 0 ? x.slice(k + 1).trim() : '' };
  });
}

/** 検査の順：形式（見出しの列）→ 値の型 → 主キーの重複 → 件数。問題はまとめて返す */
export function parseQuestionCsv(text: string): { questions: NewQuestion[]; problems: string[] } {
  let rows: Record<string, string>[];
  try {
    rows = parse(text, { bom: true, columns: true, skip_empty_lines: true }) as Record<string, string>[];
  } catch (e) {
    return { questions: [], problems: [`CSV として読めません（${(e as Error).message.split('\n')[0]}）`] };
  }
  const problems: string[] = [];
  const cols = rows.length ? Object.keys(rows[0]) : [];
  for (const h of HEADER) if (!cols.includes(h)) problems.push(`列「${h}」がありません`);
  if (problems.length) return { questions: [], problems };
  const seen = new Set<string>();
  const questions: NewQuestion[] = [];
  rows.forEach((r, i) => {
    const line = i + 2;
    const cat = r['質問の種類'] as QuestionCategory;
    if (!CATEGORIES.includes(cat)) problems.push(`${line} 行目：質問の種類「${r['質問の種類']}」が 12 の種類にありません`);
    if (!['はい', 'いいえ'].includes(r['基礎の単元で答えられるか'])) problems.push(`${line} 行目：基礎の単元で答えられるかが「はい」「いいえ」ではありません`);
    if (!r['質問ID']) problems.push(`${line} 行目：質問ID がありません`);
    if (seen.has(r['質問ID'])) problems.push(`${line} 行目：質問ID「${r['質問ID']}」が重複しています`);
    if (!r['質問'] || r['質問'].length > 1000) problems.push(`${line} 行目：質問が空か、1,000 字を超えています`);
    seen.add(r['質問ID']);
    questions.push({
      questionId: r['質問ID'], category: cat, isBasic: r['基礎の単元で答えられるか'] === 'はい', question: r['質問'],
      pointsJson: JSON.stringify((r['回答の要点'] ?? '').split('|').map((x) => x.trim()).filter(Boolean)),
      evidenceJson: JSON.stringify(parseEvidence(r['正解の根拠'] ?? '')), note: r['備考'] ?? '', kCheckJson: null,
    });
  });
  if (questions.length < 1 || questions.length > 200) problems.push(`質問の数が ${questions.length} 問です（1〜200 問）`);
  return { questions, problems };
}

/** データ管理（開発者向け）で見せる CSV の質問の文（答えの列は返さない） */
export function csvQuestionList(): { id: string; category: string; isBasic: boolean; question: string }[] {
  try {
    return parseQuestionCsv(fs.readFileSync(EVAL_PATH, 'utf8')).questions.map((q) => ({ id: q.questionId, category: q.category, isBasic: q.isBasic, question: q.question }));
  } catch {
    return [];
  }
}

/** 初めて起動したとき、corpus_golden_set.csv を「corpus_golden_set」版 1 として取り込み、それまでの評価の実行を結び付ける（FR-37） */
export function ensureDefaultQuestionSet(): void {
  if (!D.questionSetsTableIsNew || D.listQuestionSets().length || !fs.existsSync(EVAL_PATH)) return;
  const { questions, problems } = parseQuestionCsv(fs.readFileSync(EVAL_PATH, 'utf8'));
  if (problems.length) {
    console.warn(`[question-sets] 既定の評価セットを取り込めませんでした（問題 ${problems.length} 件）`);
    return;
  }
  const set = D.insertQuestionSet({
    name: path.basename(EVAL_PATH, '.csv'), origin: 'csv', status: '確定', source: `${path.relative(ROOT, EVAL_PATH)}（初めて起動したときに取り込み）`,
    docsJson: '[]', autoDocs: false,
  }, questions);
  D.attachRunsToSet(set.questionSetId);
}

export async function importCsv(raw: unknown): Promise<QuestionSetDetailView> {
  if (typeof raw !== 'string' || !raw) throw badRequest(MSG.E02, ['path は CSV の場所の文字']);
  const real = resolveUnderRoot(raw);
  if (!real || isSymlink(path.resolve(raw)) || !real.toLowerCase().endsWith('.csv') || !fs.statSync(real).isFile()) throw badRequest(MSG.E56);
  const { questions, problems } = parseQuestionCsv(fs.readFileSync(real, 'utf8'));
  if (problems.length) throw ruleViolation(MSG.E61(problems.slice(0, 10).join('／') + (problems.length > 10 ? `ほか ${problems.length - 10} 件` : '')));
  const set = D.insertQuestionSet({ name: path.basename(real).replace(/\.csv$/i, ''), origin: 'csv', status: '確定', source: real, docsJson: '[]', autoDocs: false }, questions);
  return detailView(set.questionSetId);
}

/** CSV の 1 つの欄（, " 改行を含むときは引用符で囲む） */
const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** 評価セットを corpus_golden_set.csv と同じ列の CSV にする（FR-100）。ファイルには書かず、ダウンロードの中身だけを返す */
export function exportCsv(rawId: unknown): { fileName: string; body: string } {
  const s = getSet(rawId);
  const rows = D.questionsOf(s.questionSetId).map((q) => [
    q.questionId, q.category, q.isBasic ? 'はい' : 'いいえ', q.question,
    evidenceOf(q).map((e) => `${e.docId}#${e.quote}`).join(' | '), (JSON.parse(q.pointsJson) as string[]).join(' | '), q.note,
  ]);
  const body = '\uFEFF' + [HEADER, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return { fileName: `${s.name}_v${s.version}.csv`, body };
}

// ===== 登録した文書の今の中身（BR-33） =====
const textCache = new Map<string, { sha: string; text: string; flat: string }>();
/** 登録した文書（利用中・利用中（要再登録））で、ファイルが今あるもの */
const registeredDocs = (): Map<string, ScannedDoc> => new Map(scanDocuments().filter((d) => d.status !== '未登録' && d.currentSha).map((d) => [d.record.docId, d]));

/** 文書の今のファイルを Markdown 変換した本文（ハッシュが同じあいだは覚えておく） */
async function docText(d: ScannedDoc): Promise<{ text: string; flat: string }> {
  const sha = d.currentSha as string;
  const hit = textCache.get(d.record.docId);
  if (hit && hit.sha === sha) return hit;
  const text = await readAsMarkdown(docPath(d.record.docId), d.record.docType);
  const v = { sha, text, flat: squash(text) };
  textCache.set(d.record.docId, v);
  return v;
}

const evidenceOf = (q: QuestionRecord): Evidence[] => JSON.parse(q.evidenceJson) as Evidence[];
const kCheckOf = (q: QuestionRecord): KCheck | null => (q.kCheckJson ? (JSON.parse(q.kCheckJson) as KCheck) : null);

/** 質問ごとの要確認の理由（なければ入れない） */
async function checkReasons(qs: QuestionRecord[], docs = registeredDocs()): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const q of qs) {
    if (isK(q.category)) {
      const k = kCheckOf(q);
      if (k?.state === 'found') out.set(q.questionId, `全文書を検索すると、文書「${k.docId}」に答えがありそうです（「${k.text}」）。書かれていないと確かめたら［書かれていないと確かめた］を押すか、質問を直してください。`);
      continue;
    }
    const ev = evidenceOf(q);
    if (!ev.length) { out.set(q.questionId, '正解の根拠がありません（K 未記載のほかは 1 件以上必要です）。'); continue; }
    for (const e of ev) {
      const d = docs.get(e.docId);
      if (!d) { out.set(q.questionId, `根拠の文書「${e.docId}」が、登録した文書にありません。`); break; }
      if (!e.quote) { out.set(q.questionId, `根拠「${e.docId}」に抜き出し文がありません。`); break; }
      if (!(await docText(d)).flat.includes(squash(e.quote))) { out.set(q.questionId, `根拠の文が、文書「${e.docId}」の今の中身に見つかりません。`); break; }
    }
  }
  return out;
}

/** 評価を受け付ける前に確かめる（BR-31・BR-33）。評価に使う評価セットを返す */
export async function setForEvaluation(raw: unknown): Promise<QuestionSetRecord> {
  const set = raw === undefined || raw === null || raw === '' ? defaultSet() : getSet(raw);
  if (!set) throw notFound();
  if (set.status !== '確定') throw ruleViolation(MSG.E59);
  const bad = await checkReasons(D.questionsOf(set.questionSetId));
  if (bad.size) throw ruleViolation(MSG.E60(labelOf(set), [...bad.keys()]));
  return set;
}

/** 評価セットを省いたときに使うもの：確定したもののうち、いちばん先に作ったもの */
export const defaultSet = (): QuestionSetRecord | undefined => D.listQuestionSets().find((s) => s.status === '確定');
function getSet(raw: unknown): QuestionSetRecord {
  const id = Number(raw);
  const s = Number.isInteger(id) ? D.getQuestionSet(id) : undefined;
  if (!s) throw notFound();
  return s;
}
export const optionOf = (s: QuestionSetRecord, checkCount = 0): QuestionSetOption => ({
  questionSetId: s.questionSetId, label: labelOf(s), checkCount, evaluated: D.countDoneRunsOfSet(s.questionSetId) > 0,
  optionLabel: `${s.name}（版 ${s.version}・${D.countQuestions(s.questionSetId)} 問${checkCount ? `・要確認 ${checkCount}` : ''}）`,
});
export const setLabel = (id: number | null) => { const s = id === null ? undefined : D.getQuestionSet(id); return s ? labelOf(s) : '—'; };

// ===== 一覧と明細（FR-35・FR-39） =====
async function rowOf(s: QuestionSetRecord, docs: Map<string, ScannedDoc>): Promise<QuestionSetRowView & { _checks: Map<string, string> }> {
  const qs = D.questionsOf(s.questionSetId);
  const checks = await checkReasons(qs, docs);
  const runCount = D.countRunsOfSet(s.questionSetId);
  const busy = D.hasActiveEvalJobs();
  return {
    questionSetId: s.questionSetId, name: s.name, version: s.version, label: labelOf(s), origin: s.origin === 'csv' ? 'CSV' : 'LLM', status: s.status,
    source: s.source, createdAt: s.createdAt.slice(0, 16), questionCount: qs.length, checkCount: checks.size, runCount,
    canNewVersion: s.status === '確定', canDelete: runCount === 0 && !busy, deleteReason: runCount > 0 ? MSG.E58 : busy ? MSG.E62 : null, _checks: checks,
    canRun: s.status === '確定' && !checks.size,
    runReason: s.status !== '確定' ? '下書きでは評価できません。［確定する］で確定してください' : checks.size ? '要確認の質問があるため評価できません。［編集］で直してください' : null,
  };
}

export async function listView(): Promise<QuestionSetListView> {
  const docs = registeredDocs();
  const rows = await Promise.all(D.listQuestionSets().map((s) => rowOf(s, docs)));
  const sets = rows.map(({ _checks, ...r }) => r);
  return {
    summary: { total: sets.length, fixed: sets.filter((s) => s.status === '確定').length, draft: sets.filter((s) => s.status === '下書き').length, check: sets.reduce((a, s) => a + s.checkCount, 0) },
    sets,
    options: D.listQuestionSets().filter((s) => s.status === '確定').map((s) => optionOf(s, sets.find((x) => x.questionSetId === s.questionSetId)?.checkCount ?? 0)),
  };
}

function checkLabel(q: QuestionRecord, reason: string | undefined): QuestionCheck {
  if (reason) return '要確認';
  if (!isK(q.category)) return '照合済み';
  const k = kCheckOf(q);
  return k?.state === 'confirmed' ? '確かめ済み' : k?.state === 'none' ? '答えなし（検索）' : '対象外';
}

export async function detailView(rawId: unknown): Promise<QuestionSetDetailView> {
  const s = getSet(rawId);
  const { _checks, ...row } = await rowOf(s, registeredDocs());
  const qs = D.questionsOf(s.questionSetId);
  const questions: QuestionView[] = qs.map((q) => {
    const k = kCheckOf(q);
    return {
      seq: q.seq, questionId: q.questionId, category: q.category, isBasic: q.isBasic, question: q.question, points: JSON.parse(q.pointsJson) as string[],
      evidence: evidenceOf(q), note: q.note, check: checkLabel(q, _checks.get(q.questionId)), checkReason: _checks.get(q.questionId) ?? null,
      kFound: k?.state === 'found' ? { docId: k.docId, text: k.text } : null,
    };
  });
  const draft = s.status === '下書き';
  return {
    ...row, docs: JSON.parse(s.docsJson) as string[], autoDocs: s.autoDocs,
    categories: CATEGORIES.map((c) => ({ category: c, count: qs.filter((q) => q.category === c).length })), questions,
    canEdit: draft, canConfirm: draft && qs.length > 0 && _checks.size === 0,
    confirmReason: !draft ? null : !qs.length ? '質問がありません。' : _checks.size ? MSG.E60(labelOf(s), [..._checks.keys()]) : null,
    nextVersion: D.nextVersionOf(s.name),
  };
}

// ===== 質問を直す（FR-39。下書きだけ。BR-31） =====
function draftOrThrow(rawId: unknown): QuestionSetRecord {
  const s = getSet(rawId);
  if (s.status !== '下書き') throw ruleViolation(MSG.E57);
  return s;
}
function questionOrThrow(s: QuestionSetRecord, questionId: string): QuestionRecord {
  const q = D.questionsOf(s.questionSetId).find((x) => x.questionId === questionId);
  if (!q) throw notFound();
  return q;
}

/** 入力の形を確かめて、保存する形にする。基礎の問は、正解の根拠がすべて txt のとき */
function questionFrom(input: Partial<QuestionInput>): Omit<NewQuestion, 'kCheckJson'> {
  const id = typeof input.questionId === 'string' ? input.questionId.trim() : '';
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  const points = Array.isArray(input.points) ? input.points.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean) : [];
  const evidence = Array.isArray(input.evidence) ? input.evidence.filter((e): e is Evidence => !!e && typeof e.docId === 'string' && typeof e.quote === 'string')
    .map((e) => ({ docId: e.docId.trim(), quote: e.quote.trim() })) : [];
  const cat = input.category as QuestionCategory;
  const ok = id && id.length <= 20 && CATEGORIES.includes(cat) && question && question.length <= 1000 && points.length
    && evidence.every((e) => e.docId && e.quote) && (isK(cat) || evidence.length > 0);
  if (!ok) throw badRequest(MSG.E64);
  return {
    questionId: id, category: cat, question, pointsJson: JSON.stringify(points), evidenceJson: JSON.stringify(evidence),
    isBasic: evidence.length > 0 && evidence.every((e) => /\.txt$/i.test(e.docId)), note: typeof input.note === 'string' ? input.note.trim() : '',
  };
}

export async function addQuestion(rawId: unknown, input: Partial<QuestionInput>): Promise<QuestionSetDetailView> {
  const s = draftOrThrow(rawId);
  const q = questionFrom(input);
  if (D.questionsOf(s.questionSetId).some((x) => x.questionId === q.questionId)) throw ruleViolation(MSG.E63(q.questionId));
  D.addQuestion(s.questionSetId, { ...q, kCheckJson: isK(q.category) ? JSON.stringify(await kSearch(q.question)) : null });
  return detailView(s.questionSetId);
}

export async function updateQuestion(rawId: unknown, questionId: string, input: Partial<QuestionInput>): Promise<QuestionSetDetailView> {
  const s = draftOrThrow(rawId);
  const old = questionOrThrow(s, questionId);
  const q = questionFrom(input);
  if (q.questionId !== questionId && D.questionsOf(s.questionSetId).some((x) => x.questionId === q.questionId)) throw ruleViolation(MSG.E63(q.questionId));
  // K 未記載の質問の文を変えたとき（K に変えたときを含む）は、全文書を検索し直す（BR-33）
  const same = isK(old.category) && old.question === q.question;
  const kCheckJson = !isK(q.category) ? null : same ? old.kCheckJson : JSON.stringify(await kSearch(q.question));
  D.updateQuestion(s.questionSetId, questionId, { ...q, kCheckJson });
  return detailView(s.questionSetId);
}

export async function removeQuestion(rawId: unknown, questionId: string): Promise<QuestionSetDetailView> {
  const s = draftOrThrow(rawId);
  questionOrThrow(s, questionId);
  D.deleteQuestion(s.questionSetId, questionId);
  return detailView(s.questionSetId);
}

/** K 未記載の要確認を、担当が「書かれていない」と確かめたものにする */
export async function confirmK(rawId: unknown, questionId: string): Promise<QuestionSetDetailView> {
  const s = draftOrThrow(rawId);
  const q = questionOrThrow(s, questionId);
  if (!isK(q.category)) throw notFound();
  D.setKCheck(s.questionSetId, questionId, JSON.stringify({ state: 'confirmed' } satisfies KCheck));
  return detailView(s.questionSetId);
}

export async function confirmSet(rawId: unknown): Promise<QuestionSetDetailView> {
  const s = draftOrThrow(rawId);
  const qs = D.questionsOf(s.questionSetId);
  if (!qs.length) throw ruleViolation(MSG.E64);
  const bad = await checkReasons(qs);
  if (bad.size) throw ruleViolation(MSG.E60(labelOf(s), [...bad.keys()]));
  D.setQuestionSetStatus(s.questionSetId, '確定');
  return detailView(s.questionSetId);
}

/** 確定した評価セットを写して、版を 1 つ上げた下書きを作る（もとの版は変えない。BR-31） */
export async function newVersion(rawId: unknown): Promise<QuestionSetDetailView> {
  const s = getSet(rawId);
  if (s.status !== '確定') throw ruleViolation(MSG.E57);
  const qs = D.questionsOf(s.questionSetId).map(({ questionSetId, seq, ...q }) => q);
  const n = D.insertQuestionSet({ name: s.name, origin: s.origin, status: '下書き', source: `「${labelOf(s)}」から`, docsJson: s.docsJson, autoDocs: s.autoDocs }, qs);
  return detailView(n.questionSetId);
}

export function deleteSet(rawId: unknown): void {
  const s = getSet(rawId);
  if (D.countRunsOfSet(s.questionSetId)) throw ruleViolation(MSG.E58);
  if (D.hasActiveEvalJobs()) throw ruleViolation(MSG.E62);
  D.deleteQuestionSet(s.questionSetId);
}

// ===== 根拠の前後（FR-39） =====
const plain = (s: string) => s.replace(/^#{1,6}\s*/, '').replace(/^>\s*/, '').replace(/\\([.\-#*_()[\]+!|])/g, '$1');

export async function contextView(rawId: unknown, questionId: string, which: unknown): Promise<ContextView> {
  const s = getSet(rawId);
  const q = questionOrThrow(s, questionId);
  const k = kCheckOf(q);
  const target = which === 'k' ? (k?.state === 'found' ? { docId: k.docId, quote: k.text } : undefined) : evidenceOf(q)[Number(which)];
  if (!target) throw notFound();
  const none: ContextView = { docId: target.docId, found: false, heading: '', before: '', pre: '', match: '', post: '', after: '' };
  const d = registeredDocs().get(target.docId);
  if (!d) return none;
  const lines = (await docText(d)).text.split('\n').map((l) => l.trim()).filter(Boolean);
  const i = lines.findIndex((l) => squash(l).includes(squash(target.quote)));
  if (i < 0) return none;
  let heading = '';
  for (let j = i; j >= 0; j--) if (/^#{1,6}\s/.test(lines[j])) { heading = plain(lines[j]); break; }
  const line = lines[i];
  const p = line.indexOf(target.quote);
  const cut = (x: string) => (x.length > 300 ? `${x.slice(0, 300)}…` : x);
  const before = i > 0 ? plain(lines[i - 1]) : '';
  return {
    docId: target.docId, found: true, heading, before: before === heading ? '' : cut(before),
    pre: p >= 0 ? plain(line.slice(0, p)) : '', match: p >= 0 ? target.quote : plain(line), post: p >= 0 ? line.slice(p + target.quote.length) : '',
    after: i + 1 < lines.length ? cut(plain(lines[i + 1])) : '',
  };
}

// ===== K 未記載の確認（BR-33） =====
const bigrams = (s: string) => { const t = squash(s).replace(/[、。！？「」（）・,.?!]/g, ''); const out = new Set<string>(); for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2)); return out; };

/** 全文書の段落から質問に近いものを 5 つ選び、答えが書かれているかを LLM に判定させる（LLM 1 回） */
async function kSearch(question: string, meter?: Meter): Promise<KCheck> {
  const qb = bigrams(question);
  const paras: { docId: string; text: string; score: number }[] = [];
  for (const d of registeredDocs().values()) {
    for (const l of (await docText(d)).text.split('\n')) {
      const t = l.trim();
      if (t.length < 10 || /^#{1,6}\s/.test(t)) continue;
      const pb = bigrams(t);
      let hit = 0;
      for (const b of qb) if (pb.has(b)) hit++;
      if (hit) paras.push({ docId: d.record.docId, text: t.slice(0, 400), score: hit / Math.max(1, qb.size) });
    }
  }
  const top = paras.sort((a, b) => b.score - a.score).slice(0, 5);
  if (!top.length) return { state: 'none' };
  const r = parseJson<{ found?: boolean; index?: number; text?: string }>(await complete({
    task: 'kcheck', meter, maxTokens: 512,
    system: 'あなたは評価セットの確認係です。質問への答えが、次の段落のどれかに書かれているかを判定し、JSON だけで返してください。{"found": true または false, "index": 答えのある段落の番号, "text": "答えになっている文（段落からそのまま抜き出す）"}',
    user: `# 質問\n${question}\n\n# 段落\n${top.map((p, i) => `[${i + 1}] ${p.docId}\n${p.text}`).join('\n\n')}`,
  }), {});
  const hit = r.found && Number.isInteger(r.index) ? top[(r.index as number) - 1] : undefined;
  return hit ? { state: 'found', docId: hit.docId, text: (r.text || hit.text).slice(0, 200) } : { state: 'none' };
}

// ===== 質問の作成（FR-38） =====
interface GenerateParams { name: string; auto: boolean; counts: Record<string, number>; docIds: string[] }

export function startGenerate(input: Partial<GenerateInput>): JobAccepted {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) throw badRequest(MSG.E48);
  const docs = registeredDocs();
  let params: GenerateParams;
  if (Array.isArray(input.docIds)) {
    const ids = [...new Set(input.docIds.filter((x): x is string => typeof x === 'string'))];
    const counts: Record<string, number> = {};
    for (const c of CATEGORIES) {
      const v = (input.counts ?? {})[c] ?? 0;
      if (!Number.isInteger(v) || v < 0 || v > 8) throw badRequest(MSG.E65);
      if (v) counts[c] = v;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (ids.length < 1 || ids.length > 10 || total < 1 || total > 48) throw badRequest(MSG.E65);
    if (ids.some((id) => !docs.has(id))) throw notFound();
    params = { name, auto: false, counts, docIds: ids };
  } else {
    const total = input.total ?? 24;
    if (total !== 24 && total !== 48) throw badRequest(MSG.E65);
    if (![...docs.values()].some((d) => !d.record.docId.startsWith(`${DEFAULT_SOURCE_FOLDER}/`))) throw notReady(MSG.E66);
    params = { name, auto: true, counts: Object.fromEntries(CATEGORIES.map((c) => [c, total / 12])), docIds: [] };
  }
  const kinds = Object.keys(params.counts).length;
  const steps = (params.auto ? 1 : 0) + kinds + (params.counts['K 未記載'] ?? 0);
  return { jobId: enqueue('質問の作成', name, null, null, steps, 'POST /api/question-sets/generate', null, { questionParamsJson: JSON.stringify(params) }).jobId };
}

const headingsOf = (text: string) => text.split('\n').filter((l) => /^#{1,6}\s/.test(l)).map((l) => plain(l.trim())).slice(0, 8);

/** 処理「質問の作成」の中身。質問・回答の本文はログに書かない（件数だけ） */
export async function runGenerate(paramsJson: string, progress: (done: number, total: number) => void, log: (text: string, level?: JobLogLevel) => void, meter: Meter): Promise<void> {
  const params = JSON.parse(paramsJson) as GenerateParams;
  const docs = registeredDocs();
  const cands = params.auto ? [...docs.values()].filter((d) => !d.record.docId.startsWith(`${DEFAULT_SOURCE_FOLDER}/`)) : params.docIds.map((id) => docs.get(id));
  if (!cands.length || cands.some((d) => !d)) throw new JobError(MSG.E66);
  const pool = cands as ScannedDoc[];
  const ids = pool.map((d) => d.record.docId);
  const cats = CATEGORIES.filter((c) => (params.counts[c] ?? 0) > 0);
  const total = (params.auto ? 1 : 0) + cats.length + (params.counts['K 未記載'] ?? 0);
  let done = 0;
  const step = () => progress(++done, total);
  progress(0, total);

  // (1) 質問の種類ごとに、1 問あたり 1〜2 本の文書を割り当てる
  const plan = new Map<QuestionCategory, string[][]>();
  let rr = 0;
  const roundRobin = (c: QuestionCategory) => { const n = isPair(c) && ids.length > 1 ? 2 : 1; const pick = Array.from({ length: n }, (_, k) => ids[(rr + k) % ids.length]); rr += n; return pick; };
  if (params.auto) {
    const list = await Promise.all(pool.map(async (d) => `- ${d.record.docId}：${headingsOf((await docText(d)).text).join(' / ') || d.record.title}`));
    const r = parseJson<{ plan?: Record<string, unknown> }>(await complete({
      task: 'qplan', meter, maxTokens: 4096,
      system: '評価セットを作るために、質問の種類ごとに、質問 1 問あたり 1〜2 本の文書を選んでください（I 横断のまとめ・J 関係・L 食い違いは 2 本。C 版・時点は版が複数ある文書、F・H は表のある文書、L は規程と現場の運用メモの組を優先）。文書の ID は一覧のとおりに書き、JSON だけで返してください。{"plan": {"A 手順": [["文書の ID"], ["文書の ID"]], ...}}',
      user: `# 問題数\n${cats.map((c) => `${c}：${params.counts[c]}`).join('\n')}\n\n# 文書\n${list.join('\n')}`,
    }), {});
    for (const c of cats) {
      const got = Array.isArray(r.plan?.[c]) ? (r.plan?.[c] as unknown[]) : [];
      const valid = got.map((g) => (Array.isArray(g) ? g.filter((x): x is string => typeof x === 'string' && ids.includes(x)).slice(0, 2) : [])).filter((g) => g.length);
      plan.set(c, Array.from({ length: params.counts[c] }, (_, i) => valid[i] ?? roundRobin(c)));
    }
    log(`文書を選ぶ 候補 ${ids.length} 本`);
    step();
  } else {
    for (const c of cats) plan.set(c, Array.from({ length: params.counts[c] }, () => roundRobin(c)));
  }

  // (2) 質問の種類ごとに、選んだ文書の本文を渡して下書きを作る
  const out: NewQuestion[] = [];
  for (const c of cats) {
    const use = [...new Set((plan.get(c) ?? []).flat())];
    const bodies = await Promise.all(use.map(async (id) => `\n<<<文書 ${id}>>>\n${(await docText(docs.get(id) as ScannedDoc)).text.slice(0, 8000)}`));
    const n = params.counts[c];
    const r = parseJson<{ questions?: { question?: unknown; points?: unknown; evidence?: unknown; note?: unknown }[] }>(await complete({
      task: 'qgen', meter, maxTokens: 8000,
      system: `社内の備品管理の文書から、RAG を評価する質問を作ります。質問の種類「${c}」の質問を ${n} 問作ってください。正解の根拠の抜き出し文（quote）は、文書の本文からそのまま写してください（言い換えない）。${isK(c) ? 'K 未記載は、文書に書かれていないことを問う質問で、正解の根拠は空にし、回答の要点は「情報がありません」にします。' : ''}JSON だけで返してください。{"questions": [{"question": "質問", "points": ["回答の要点"], "evidence": [{"docId": "文書の ID", "quote": "抜き出し文"}], "note": "備考"}]}`,
      user: `# 質問の種類\n${c}\n\n# 問題数\n${n}\n\n# 文書${bodies.join('\n')}`,
    }), {});
    const qs = (r.questions ?? []).slice(0, n);
    qs.forEach((g, i) => {
      const question = typeof g.question === 'string' ? g.question.trim().slice(0, 1000) : '';
      if (!question) return;
      const points = Array.isArray(g.points) ? g.points.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
      const ev = isK(c) || !Array.isArray(g.evidence) ? [] : (g.evidence as { docId?: unknown; quote?: unknown }[])
        .filter((e) => typeof e?.docId === 'string' && use.includes(e.docId) && typeof e.quote === 'string' && !!e.quote.trim())
        .map((e) => ({ docId: e.docId as string, quote: (e.quote as string).trim() }));
      out.push({
        questionId: `${c.charAt(0)}${i + 1}`, category: c, isBasic: ev.length > 0 && ev.every((e) => /\.txt$/i.test(e.docId)), question,
        pointsJson: JSON.stringify(points.length ? points : ['（要点を入れてください）']), evidenceJson: JSON.stringify(ev),
        note: typeof g.note === 'string' ? g.note : '', kCheckJson: null,
      });
    });
    log(`下書き ${c} ${qs.length}/${n} 問`);
    step();
  }
  if (!out.length) throw new JobError(MSG.E67);

  // (3) K 未記載は、全文書を検索して答えがありそうかを確かめる
  let found = 0;
  for (const q of out.filter((x) => isK(x.category))) {
    const k = await kSearch(q.question, meter);
    if (k.state === 'found') found++;
    q.kCheckJson = JSON.stringify(k);
    step();
  }
  if (out.some((x) => isK(x.category))) log(`K 未記載の確認 答えがありそう ${found} 問`, found ? 'WARN' : 'INFO');
  const used = [...new Set([...plan.values()].flat(2))];
  const set = D.insertQuestionSet({
    name: params.name, origin: 'llm', status: '下書き', source: `${params.auto ? '自動で選んだ文書' : '選んだ文書'} ${used.length} 本から作成`,
    docsJson: JSON.stringify(used), autoDocs: params.auto,
  }, out);
  log(`下書きの評価セット「${labelOf(set)}」 ${out.length} 問・文書 ${used.length} 本`);
}

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { AskResult } from '../shared/types';
import { ROOT } from './env';
import { Stack, waitIdle } from './helpers';

// 実際の LLM・埋め込みを呼ぶ（費用がかかる）。LLM_E2E=1 と .env の接続情報があるときだけ動かす
const enabled = process.env.LLM_E2E === '1' && fs.existsSync(path.join(ROOT, '.env'));
test.skip(!enabled, 'LLM_E2E=1 と .env の接続情報があるときだけ動かす（実際の API を呼ぶため）');
test.describe.configure({ mode: 'serial', timeout: 1_800_000 });

let s: Stack;
test.beforeAll(async () => {
  test.setTimeout(1_800_000);
  s = await new Stack('llm', 3301, 8301).start({ AI_PROVIDER: 'real', ENV_PATH: path.join(ROOT, '.env') });
  await s.api.post('/api/documents/ingest');
  await waitIdle(s.api, 1_700_000);
  for (const c of ['md_500', 'md_500_fts', 'pc_child', 'pc_parent', 'flat_500']) await s.api.post(`/api/collections/${c}/rebuild`);
  await waitIdle(s.api, 1_700_000);
});
test.afterAll(async () => { await s?.stop(); });

const ask = async (pipelineId: string, question: string): Promise<AskResult> => {
  const r = await s.api.post(`/api/pipelines/${pipelineId}/ask`, { data: { question } });
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
};

test('AC-01 K1〜K4（未記載）の質問に「情報がありません」と答える', async () => {
  for (const q of ['社用車を借りられる期間は何日ですか。', 'プロジェクターのランプの交換に、1回いくらかかりますか。', '大阪の拠点の保管場所はどこですか。', '名古屋物流センターの複合機のリース料は、月にいくらですか。']) {
    const a = await ask('parent_child', q);
    expect(a.answer, q).toContain('情報がありません');
  }
});

test('AC-09 L1 に「いいえ」と答え、引継ぎメモの「翌朝 9 時まで」が前任者の運用であることを添える', async () => {
  const a = await ask('parent_child', '東京工場で、プロジェクターを夕方に借りて翌朝に返してもいいですか。');
  expect(a.answer.trim().startsWith('いいえ')).toBe(true);
  expect(a.answer).toMatch(/翌朝\s*9\s*時/);
  expect(a.answer).toMatch(/前任者|引継ぎメモ/);
});

test('AC-69 「ノートPCをなくしたら最初に何をする？」に 1 時間以内に情報システム課に電話すると答え、根拠に 2 つの文書が出る', async () => {
  const a = await ask('parent_child', 'ノートPCをなくしたら最初に何をする？');
  expect(a.answer).toMatch(/1\s*時間以内/);
  expect(a.answer).toContain('情報システム課');
  expect(a.answer).toContain('電話');
  const names = a.sources.map((x) => x.docName);
  expect(names).toContain('よくある問い合わせと回答.txt');
  expect(names).toContain('お知らせ_ノートPCを持ち出すときの注意.txt');
});

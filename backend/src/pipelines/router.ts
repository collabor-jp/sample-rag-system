import { complete } from '../ai.js';
import { ROUTE_TYPE_SYSTEM } from './prompts.js';

export const ROUTER_TARGETS: Record<string, string> = { H: 'routed_sql', I: 'raptor', J: 'graphrag' };
export const ROUTER_DEFAULT = 'parent_child';

/** 改善 12 router：質問の種類を判定し、振り分け先のパイプラインの ID を返す */
export async function routeOf(question: string, meter: import('../ai.js').Meter): Promise<string> {
  const t = (await complete({ task: 'route_type', system: ROUTE_TYPE_SYSTEM, user: `# 質問\n${question}`, meter, maxTokens: 64 })).trim();
  const key = t.slice(0, 1);
  return ROUTER_TARGETS[key] ?? ROUTER_DEFAULT;
}

/**
 * このシステムのポートの決め方（docs/implementation.md「ポート」）。
 * ポート = 46000 + 系統 × 10 + 役割。5 桁で「46・系統 2 桁・役割 1 桁」と読める
 * - 系統：0 = アプリ本体、1 = テストの主の構成、2〜 = テストで別に立てる構成（e2e/helpers.ts の Stack）
 * - 役割：0 = フロントエンド、1 = バックエンド、2 = Chroma
 * 他の業務アプリが使いやすい既定の番号（3000 番台・5173・8000 番台）と、OS が一時的に割り当てる番号（49152 以上）を避ける
 */
export const PORT_BASE = 46000;
export const ROLES = { frontend: 0, backend: 1, chroma: 2 } as const;
export type PortRole = keyof typeof ROLES;

export const APP_SYSTEM = 0;
export const TEST_SYSTEM = 1;

export const portOf = (system: number, role: PortRole): number => PORT_BASE + system * 10 + ROLES[role];

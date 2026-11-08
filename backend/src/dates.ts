// 日付は YYYY-MM-DD、日時は YYYY-MM-DD HH:MM:SS の文字列で扱う。toISOString は UTC になり 1 日ずれるので使わない。
const pad = (n: number) => String(n).padStart(2, '0');

export function today(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function now(d: Date = new Date()): string {
  return `${today(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return today(new Date(y, m - 1, d + days));
}

/** Chroma のメタデータで範囲を絞るための YYYYMMDD の整数 */
export function dateInt(date: string | null, fallback: number): number {
  return date ? Number(date.replace(/-/g, '')) : fallback;
}

export const NO_END = 99991231;
export const NO_START = 0;

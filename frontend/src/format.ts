// 表示の整形。値の計算はバックエンドが行い、ここでは形だけを整える
export function pct(v: number | null | undefined): string {
  return v === null || v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(1)}%`;
}
export function num(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : Math.round(v).toLocaleString('ja-JP');
}
export function dec2(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : v.toFixed(2);
}
export function sec(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `${v.toFixed(1)} 秒`;
}
export function times(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `${v.toFixed(1)} 回`;
}
/** 'YYYY-MM-DD HH:MM:SS' → 'YYYY-MM-DD HH:MM' */
export function dt(v: string | null | undefined): string {
  return v ? v.slice(0, 16) : '—';
}
/** 'YYYY-MM-DD HH:MM:SS' → 'HH:MM:SS' */
export function clock(v: string | null | undefined): string {
  return v ? (v.length > 8 ? v.slice(11, 19) : v) : '—';
}

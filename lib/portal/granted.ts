/**
 * ポータル案件が「交付済」になった日（YYYY-MM-DD）。
 * 前に記録した日があればそのまま（このあと効果報告などに状態が変わっても残す）。
 * 初めて交付済を見たときは、ポータルの状態の更新日（無ければ取り込んだ日・日本時間）
 */
export function grantedOn(prev: string | null, status: string | null, statusUpdatedOn: string | null, nowIso: string): string | null {
  if (prev) return prev;
  if (!/交付済/.test(status ?? '')) return null;
  return statusUpdatedOn ?? new Date(new Date(nowIso).getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

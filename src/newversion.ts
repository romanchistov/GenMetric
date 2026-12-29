/**
 * Вышла ли версия новее (Александр, Роман 29.12.2026, спека
 * 2026-12-29-versiya-1.2.2). Без зависимостей: проверяет test_page.mjs.
 */
export const LATEST_URL = "https://api.github.com/repos/romanchistov/GenMetric/releases/latest";

const parts = (v: string): number[] | null => {
  const m = /^v?(\d+(?:\.\d+){1,3})$/.exec(v.trim());
  return m ? m[1].split(".").map(Number) : null;
};

/** «v1.10» новее «1.9.2». Непонятный номер — не новее: лучше промолчать. */
export function isNewer(tag: string, own: string): boolean {
  const a = parts(tag), b = parts(own);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

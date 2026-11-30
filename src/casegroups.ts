/**
 * «Дела прихода» по архивным делам (Олег 30.11.2026, Бэклог р. 3 п. 53: «ну
 * как бы физически то дело одно … Предлагаю группировать, типа: Ф.1049 Оп.5
 * Д.2369 — 1799 — 1800»). В программе дело — год + реквизиты, поэтому одно
 * архивное дело — строка на каждый год. Здесь строки с одинаковыми
 * реквизитами (всё, кроме года) собираются в одну группу с годами.
 * Чистая функция — проверяется в scripts/test_count.mjs.
 */

/** Реквизиты строки «Дел прихода» — те же поля, что у `Case`. */
export type CaseReqs = {
  year: number | null;
  archive?: string | null; fond?: string | null; opis?: string | null; delo?: string | null;
  church?: string | null; village?: string | null; uyezd?: string | null; guberniya?: string | null;
};

export type CaseGroup<R> = { key: string; first: R; rows: R[]; entries: number; years: string };

const REQ_KEYS = ["archive", "fond", "opis", "delo", "church", "village", "uyezd", "guberniya"] as const;

/** «1799–1801, 1805» — подряд идущие годы одним промежутком; без года — «без года». */
export function yearsText(years: (number | null)[]): string {
  const known = [...new Set(years.filter((y): y is number => y !== null))].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < known.length; i++) {
    let j = i;
    while (j + 1 < known.length && known[j + 1] === known[j] + 1) j++;
    runs.push(j > i ? `${known[i]}–${known[j]}` : `${known[i]}`);
    i = j;
  }
  if (years.some((y) => y === null)) runs.push("без года");
  return runs.join(", ");
}

/** Группы в порядке первого появления; внутри — по годам. */
export function groupCases<R extends { case: CaseReqs; entries: number }>(rows: R[]): CaseGroup<R>[] {
  const groups = new Map<string, CaseGroup<R>>();
  for (const row of rows) {
    const key = REQ_KEYS.map((k) => (row.case[k] ?? "").trim()).join("|");
    const g = groups.get(key);
    if (g) {
      g.rows.push(row);
      g.entries += row.entries;
    } else {
      groups.set(key, { key, first: row, rows: [row], entries: row.entries, years: "" });
    }
  }
  for (const g of groups.values()) {
    g.rows.sort((a, b) => (a.case.year ?? Infinity) - (b.case.year ?? Infinity));
    g.years = yearsText(g.rows.map((r) => r.case.year));
  }
  return [...groups.values()];
}

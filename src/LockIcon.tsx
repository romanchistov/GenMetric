/**
 * Замок поля — свой рисунок (Нинель 23.12.2026, Бэклог р. 3 п. 220). Символы
 * замка рисует шрифт системы: на Windows открытый виден, а у Apple он почти
 * не отличался от закрытого. Здесь дужка открытого откинута вбок — одинаково
 * на обеих системах.
 */
export default function LockIcon({ on }: { on: boolean }) {
  return (
    <svg className="lockicon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={on ? "M5 11V7.5a4 4 0 0 1 8 0V11" : "M13 11V7.5a4 4 0 0 1 8 0V9.5"}
            fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <rect x="2" y="10.5" width="14" height="11" rx="1.8" fill="currentColor" />
    </svg>
  );
}

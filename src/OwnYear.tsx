/**
 * Свой год рождения или смерти (Алексей, 28.12.2026, п. 262): взрослого
 * присоединяют к православию, и рядом с днём рождения в книге написан год.
 * Изначально — ссылка «год…» в просвете после дня, без своей строки; щелчок
 * открывает поле после месяца события. undefined — закрыто, год события
 * обычный; null — открыто и пусто.
 */
import { useEffect, useRef } from "react";
import NumberField from "./NumberField";
import type { OwnYear as Value } from "./count";

type LinkProps = { value: Value; title: string; onChange: (v: Value) => void };

/** «год…» после дня события; открыто — ссылки нет. */
export function OwnYearLink({ value, title, onChange }: LinkProps) {
  if (value !== undefined) return null;
  return (
    <span className="ownyear">
      <button type="button" className="linkish" data-own-year="open" tabIndex={-1} title={title}
              onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(null)}>
        год…
      </button>
    </span>
  );
}

type FieldProps = {
  label: string;
  value: Value;
  /** Год книги — больше него год события не набирается. */
  bookYear: number | null;
  onChange: (v: Value) => void;
};

export function OwnYearField({ label, value, bookYear, onChange }: FieldProps) {
  const input = useRef<HTMLInputElement>(null);
  // Пусто — открыл щелчок. Подставленный месяц при этом убран: курсор сначала
  // в него, оттуда Enter — в год. У записи на правке год уже стоит.
  useEffect(() => {
    if (value !== null) return;
    const month = input.current?.closest(".row")?.querySelectorAll<HTMLInputElement>("input")[1];
    (month && month.value === "" ? month : input.current)?.focus();
  }, [value === undefined]);
  if (value === undefined) return null;
  return (
    <>
      <NumberField label={label} value={value} onChange={(v) => onChange(v)} min={1700} max={bookYear ?? 1930} noEmptyStep
                   inputRef={input} attrs={{ "data-own-year-input": "" }} />
      <span className="ownyear">
        <button type="button" className="linkish" data-own-year="close" tabIndex={-1} aria-label="Убрать год" title="Убрать: год — как у книги"
                onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(undefined)}>
          ×
        </button>
      </span>
    </>
  );
}

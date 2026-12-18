import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Modal from "./Modal";
import { report, warn } from "./errors";
import { dirtyForms } from "./dirty";

/**
 * Архивные дела в окне (схема 15, спека 2026-12-01-dela-arhivnye; Роман
 * 01.12.2026). Дело — архивное дело; год и раздел — у записи. Здесь: тип
 * строки списка (`arch_list`), строка «Дело: …» над формой и выбор дела у
 * записи на правке. Логика — `src-tauri/core/src/cases.rs`.
 */

export type ArchCase = {
  id: number;
  archive: string | null;
  fond: string | null;
  opis: string | null;
  delo: string | null;
  church: string | null;
  village: string | null;
  uyezd: string | null;
  guberniya: string | null;
  title: string | null;
  title_manual: boolean;
  /** Дело набрано (схема 17): на «Делах» — в свёрнутой группе «Готовые». */
  done?: boolean;
  /** Документ (схема 18): пусто — метрическая книга, «list» — список. */
  doc_kind?: string | null;
  /** Наименование и год списка. */
  list_title?: string | null;
  list_year?: number | null;
  /** Волость села (схема 19, п. 191). */
  volost?: string | null;
};

/** Дело — документ-список (вкладка «Список»), а не метрическая книга. */
export const isList = (c: ArchCase) => c.doc_kind === "list";

export type YearCount = { year: number | null; births: number; marriages: number; deaths: number };

/** Строка списка дел: дело, название для показа, годы с числом записей. */
export type ArchRow = { case: ArchCase; shown: string; years: YearCount[]; entries: number };

/** Шифр: «Ф.1049 Оп.5 Д.2369». */
export function cipher(c: ArchCase): string {
  return ([["Ф.", c.fond], ["Оп.", c.opis], ["Д.", c.delo]] as const)
    .filter(([, v]) => (v ?? "").trim()).map(([k, v]) => `${k}${(v ?? "").trim()}`).join(" ");
}

const SECTION_WORD = { 1: "Рождения", 2: "Браки", 3: "Смерти", 4: "Список" } as const;
const COUNT_OF = { 1: "births", 2: "marriages", 3: "deaths" } as const;

/** Год, с которого форма начинает в этом деле: последний год с записями
 *  раздела, нет их — последний год дела, нет и его — null. */
export function startYear(row: ArchRow | undefined, section: 1 | 2 | 3): number | null {
  if (!row) return null;
  const own = row.years.filter((y) => y.year !== null && y[COUNT_OF[section]] > 0);
  const any = row.years.filter((y) => y.year !== null);
  return (own[own.length - 1] ?? any[any.length - 1])?.year ?? null;
}

/** Название с разделами, где есть записи, — только для списка над формой
 *  (Олег и Роман 04.12.2026, п. 87: на «Делах» — без разделов, «в
 *  выпадающем списке … дописывалось как ранее»): «Горелое 1858, рождения,
 *  браки, смерти». Название дела в базе не меняется. */
export function withSections(row: ArchRow): string {
  const words = ([["рождения", "births"], ["браки", "marriages"], ["смерти", "deaths"]] as const)
    .filter(([, k]) => row.years.some((y) => y[k] > 0)).map(([w]) => w);
  return words.length ? `${row.shown}, ${words.join(", ")}` : row.shown;
}

/** Ключ настройки прихода: дело вкладки (спека п. 13). */
export const tabKey = (section: 1 | 2 | 3 | 4) => `tab_case_${section}`;

/**
 * Строка «Дело: <название>» над формой (спека п. 12; Роман 01.12.2026:
 * «выбрать нельзя, но показать нужно, домохозяйка должна быть уверенной, что
 * записи записываются куда надо»). Дел больше одного — выпадающий список.
 * Смена дела при несохранённом в форме — отказ, как при открытии записи.
 */
/** Годы дела с записями (по порядку). */
function yearsWithEntries(row: ArchRow): YearCount[] {
  return row.years.filter((y) => y.year !== null && y.births + y.marriages + y.deaths > 0);
}

/** Строка года многолетнего дела (Роман 14.12.2026, Бэклог р. 3 п. 118):
 *  «Жары 1820, рождения, браки, смерти» — место и год, разделы этого года.
 *  Название, поправленное руками, — целиком, год — после тире. */
export function yearLabel(row: ArchRow, y: YearCount): string {
  const c = row.case;
  const place = (c.village ?? "").trim() || (c.church ?? "").trim() || "Дело";
  const head = c.title_manual ? `${row.shown} — ${y.year}` : `${place} ${y.year}`;
  const words = ([["рождения", "births"], ["браки", "marriages"], ["смерти", "deaths"]] as const)
    .filter(([, k]) => y[k] > 0).map(([w]) => w);
  return words.length ? `${head}, ${words.join(", ")}` : head;
}

/** Строки списка «Дело:»: однолетнее дело — одна строка (значение «id|»),
 *  многолетнее — строка на каждый год с записями («id|год»); год формы без
 *  записей (начат «+») — своей строкой, чтобы список стоял на нём. */
export function caseOptions(rows: ArchRow[], value: number, year: number | null): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const r of rows) {
    const ys = yearsWithEntries(r);
    if (ys.length < 2) {
      out.push({ value: `${r.case.id}|`, label: withSections(r) });
      continue;
    }
    const mine = r.case.id === value && year !== null && !ys.some((y) => y.year === year);
    const all = mine ? [...ys, { year, births: 0, marriages: 0, deaths: 0 }].sort((a, b) => a.year! - b.year!) : ys;
    for (const y of all) out.push({ value: `${r.case.id}|${y.year}`, label: yearLabel(r, y) });
  }
  return out;
}

/** Какая строка выбрана: строка года формы, нет её — строка дела. */
export function caseValue(options: { value: string }[], value: number, year: number | null): string {
  const exact = `${value}|${year ?? ""}`;
  if (options.some((o) => o.value === exact)) return exact;
  return options.find((o) => o.value.startsWith(`${value}|`))?.value ?? `${value}|`;
}

export function CaseLine({ section, rows, value, year = null, onChange }: {
  section: 1 | 2 | 3 | 4; rows: ArchRow[]; value: number; year?: number | null;
  onChange: (id: number, year?: number) => void;
}) {
  const row = rows.find((r) => r.case.id === value);
  // Все дела — по годам (порядок `arch_list`, п. 86) на каждой вкладке
  // (Олег 07.12.2026, п. 91: на «Браках» и «Смертях» дела с записями этой
  // вкладки стояли первыми, и список выглядел не по годам). Многолетнее
  // дело — строкой на каждый год (п. 118): выбор года — это дело и этот
  // год на форме, как выбор отдельного дела года.
  const options = section === 4 ? rows.map((r) => ({ value: `${r.case.id}|`, label: withSections(r) }))
    : caseOptions(rows, value, year);
  const selected = caseValue(options, value, year);
  return (
    <div className="caseline" data-case-line={section}>
      <span className="caseline-label">Дело:</span>{" "}
      {options.length > 1 ? (
        <select data-case-select value={selected} title="Дело, в которое ложатся новые записи этой вкладки"
                onChange={(e) => {
                  const form = SECTION_WORD[section];
                  if (dirtyForms().includes(form)) {
                    warn(`В форме «${form}» есть несохранённое`,
                         "сохраните или очистите набранное — и выберите другое дело");
                    e.currentTarget.value = selected;
                    return;
                  }
                  const [id, y] = e.target.value.split("|");
                  onChange(Number(id), y ? Number(y) : undefined);
                }}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <b data-case-title>{row ? withSections(row) : ""}</b>
      )}
    </div>
  );
}

/**
 * Дело записи на правке (спека п. 17): «Дело: … — изменить»; «изменить» —
 * выбор другого дела. Выбранное уходит в `entry_save` (`arch`) при
 * сохранении записи; дело вкладки при этом не меняется.
 */
export function EntryCase({ entryId, value, onChange }: {
  entryId: number; value: number | null; onChange: (id: number | null) => void;
}) {
  const [own, setOwn] = useState<number | null>(null);
  const [rows, setRows] = useState<ArchRow[]>([]);
  const [edit, setEdit] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    invoke<number | null>("entry_arch", { id: entryId })
      .then((c) => { if (alive) setOwn(c); })
      .catch((e) => report("Не удалось прочитать дело записи", e));
    invoke<ArchRow[]>("arch_list")
      .then((r) => { if (alive) setRows(r.filter((x) => !isList(x.case))); })
      .catch((e) => report("Не удалось прочитать дела прихода", e));
    return () => { alive = false; };
  }, [entryId]);
  if (own === null) return null;
  const shown = rows.find((r) => r.case.id === (value ?? own))?.shown ?? "";
  return (
    <span className="entryreqs" data-entry-reqs>
      {" "}Дело: <b>{shown}</b>{value !== null ? " (перейдёт при сохранении)" : ""}
      {rows.length > 1 && <>{" "}
        <button type="button" className="linkish" data-entry-reqs-edit onMouseDown={(e) => e.preventDefault()}
                onClick={() => setEdit(value ?? own)}>изменить</button></>}
      {edit !== null && (
        <Modal title="Дело этой записи" kind="entry-reqs" onClose={() => setEdit(null)}>
          <p className="hint">Запись перейдёт в выбранное дело при «Сохранить изменения». Дело для новых записей — над формой.</p>
          <div className="caselist-pick">
            {rows.map((r) => (
              <label key={r.case.id} className="parishitem">
                <input type="radio" name="entry-case" checked={edit === r.case.id} data-entry-case={r.case.id}
                       onChange={() => setEdit(r.case.id)} />
                <span><b>{r.shown}</b><span className="fieldhint">{cipher(r.case) || "без шифра"}</span></span>
              </label>
            ))}
          </div>
          <div className="modalbar">
            <button type="button" className="primary" data-entry-reqs-ok data-autofocus onClick={() => {
              onChange(edit === own ? null : edit); setEdit(null);
            }}>Готово</button>
            <button type="button" className="toggle" onClick={() => setEdit(null)}>Отмена (Esc)</button>
          </div>
        </Modal>
      )}
    </span>
  );
}

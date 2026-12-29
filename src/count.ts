/**
 * Раскладка счёта родившихся по полу ребёнка.
 *
 * В книге и в Excel две колонки — «счёт родившихся мужеска пола» и «женска
 * пола», а в форме ввода поле одно, как в Excel. Раскладывать по колонкам
 * обязана программа, как это делает макрос.
 *
 * До 13.09.2026 форма всегда писала счёт в мужскую колонку. Половина записей
 * ложилась с неверным номером, на экране это не видно, выгрузка в Familio
 * ушла бы с ошибкой. Нашлось при наборе настоящих сканов, не заказчиком.
 *
 * Функция вынесена отдельно и без зависимостей нарочно: её проверяет
 * scripts/test_count.mjs напрямую, а не через интерфейс.
 */

export type Sex = "М" | "Ж";

export type CountColumns = {
  no_male: number | null;
  no_female: number | null;
};

/**
 * Возвращает колонки для сохранения или null, если пол неизвестен, а счёт
 * есть — тогда сохранять нельзя, надо спросить человека. Угадывать запрещено:
 * именно догадка и была поломкой.
 */
export function splitCount(count: number | null, sex: Sex | null): CountColumns | null {
  if (count === null) return { no_male: null, no_female: null };
  if (sex === "М") return { no_male: count, no_female: null };
  if (sex === "Ж") return { no_male: null, no_female: count };
  return null;
}

/** Пояснение к слову «сквозной» у поля «Счёт» (Роман 07.12.2026: «чтобы
 *  пользователь как-то понимал что сквозной счет уже включился»). */
export const THROUGH_TITLE = "В этом году номера мальчиков и девочек идут подряд — так набраны записи. "
  + "Чтобы вернуть счёт по полу, поправьте номер руками";

/** Пол записи по колонке её номера; номера нет — null. */
export function columnSex(row: Counted): Sex | null {
  return row.no_male !== null ? "М" : row.no_female !== null ? "Ж" : null;
}

/**
 * Номер записи на правке, когда у неё сменился пол (Роман 07.12.2026, п. 92:
 * «Евдокия» → «Евдоким» — колонка стала мужской, а число осталось из счёта
 * девочек). Номер предыдущей по книге записи нового пола + 1, такой нет — 1.
 * В сквозном году номер общий — не меняется. Другие записи не трогаются.
 * Порядок книги — `book` (у всех записей), иначе порядок ввода (список
 * «Набрано» — от последней записи к первой).
 */
export function countOnSexChange(saved: (Counted & { id: number; book?: number })[], id: number, sex: Sex,
                                  current: number | null): number | null {
  if (isThrough(saved)) return current;
  const byBook = saved.every((e) => e.book !== undefined);
  const at = (e: { book?: number }, i: number) => byBook ? e.book! : saved.length - i;
  const me = saved.findIndex((e) => e.id === id);
  if (me < 0) return current;
  const mine = at(saved[me], me);
  let best: { at: number; no: number } | null = null;
  saved.forEach((e, i) => {
    const no = sex === "М" ? e.no_male : e.no_female;
    if (e.id === id || no === null || at(e, i) >= mine) return;
    if (!best || at(e, i) > best.at) best = { at: at(e, i), no };
  });
  return best === null ? 1 : (best as { no: number }).no + 1;
}

/**
 * Пол строки списка «Набрано» — для цвета (задача 4, 19.11.2026: мужчины
 * голубые, женщины розовые). Сначала пол человека, если он известен
 * (умерший), потом колонка номера: счёт ложится в неё по полу (splitCount).
 * Нет ни того ни другого — null, строка без цвета.
 */
export function rowSex(row: Counted, gender?: string | null): Sex | null {
  if (gender === "М" || gender === "Ж") return gender;
  if (row.no_male !== null) return "М";
  if (row.no_female !== null) return "Ж";
  return null;
}

/** Класс строки «Набрано» по полу: sex-m, sex-f или пусто. */
export function rowSexClass(row: Counted, gender?: string | null): string {
  const s = rowSex(row, gender);
  return s === "М" ? "sex-m" : s === "Ж" ? "sex-f" : "";
}

/** Обряд через Новый год (28.09.2026) — см. NextYear.tsx. */
/** Показывать ли вопрос: месяц обряда раньше месяца события. */
export function riteBeforeEvent(eventMonth: number | null, riteMonth: number | null): boolean {
  return eventMonth !== null && riteMonth !== null && riteMonth < eventMonth;
}

/**
 * Год события (рождения, смерти). «Год» на форме — год книги: у Романа он
 * один на запись (скриншот «МК Ввод» 28.09.2026), а в книгу года Y запись
 * попадает по обряду. Поэтому при «декабрь → январь» в предыдущем году —
 * событие, а обряд остаётся в году книги (ревьюер #38). Только если человек
 * отметил: угадывать нельзя.
 */
export function eventYearOf(year: number | null, eventMonth: number | null, riteMonth: number | null,
                            prev: boolean, own?: OwnYear): number | null {
  if (typeof own === "number") return own;
  if (year === null) return null;
  return prev && riteBeforeEvent(eventMonth, riteMonth) ? year - 1 : year;
}

/**
 * Свой год события — «другой год» (OwnYear.tsx, п. 262, 28.12.2026):
 * взрослого присоединили в 1913 году, а родился он в 1895-м. undefined —
 * поле закрыто, null — открыто и пусто.
 */
export type OwnYear = number | null | undefined;
type Years = { event_month: number | null; event_year: number | null; rite_month?: number | null; rite_year?: number | null };

/** «Событие было в предыдущем году» у сохранённой записи (NextYear.tsx). */
export function prevYearOf(e: Years): boolean {
  return e.rite_year != null && e.event_year === e.rite_year - 1 && riteBeforeEvent(e.event_month, e.rite_month ?? null);
}
/** Свой год сохранённой записи: не год книги и не «в предыдущем году». */
export function ownYearOf(e: Years): number | undefined {
  return e.event_year === null || e.rite_year == null || e.event_year === e.rite_year || prevYearOf(e) ? undefined : e.event_year;
}
/** Месяц события для следующей записи: у записи со своим годом он к книге
 *  не относится — берётся месяц обряда. */
export function nextEventMonth(e: Years): number | null {
  return ownYearOf(e) !== undefined ? e.rite_month ?? null : e.event_month;
}
/** Почему свой год сохранять нельзя; null — можно. */
export function ownYearWrong(own: OwnYear, book: number | null): string | null {
  if (own === undefined) return null;
  if (own === null) return "поле года пусто — наберите год или уберите поле крестиком";
  return own < 1700 || (book !== null && own > book) ? `год «${own}» не подходит — он не раньше 1700 и не позже года книги` : null;
}

/** Запись списка «Набрано», сколько от неё нужно счёту. Список идёт от
 *  последней записи к первой. */
export type Counted = { no_male: number | null; no_female: number | null };

/**
 * Сквозной счёт года (спека 2026-12-04-skvoznoj-schyot, Роман 04.12.2026:
 * «по умолчанию было как сейчас, но если человек сам руками … меняет его
 * на сквозной, то он должен переключаться»): в году не меньше двух
 * номеров каждого пола, и ни один номер не стоит и у мальчика, и у девочки.
 * В книге с раздельным счётом номера повторяются (мальчик 1, девочка 1).
 * По два номера (ревьюер 04.12.2026): «мальчик 1, девочка 2» бывает и в
 * раздельной книге (девочка 1 — в прошлом году), а ошибочный сквозной
 * номер держит себя сам — совпадений больше не будет.
 *
 * Совпадений нет и в раздельной книге, начатой с середины: мальчики 40–48,
 * девочки 31–36 (п. 267, 29.12.2026) — девочке предлагался 49. Поэтому смотрим,
 * чей ряд идёт подряд: в сквозной книге соседние записи — соседние номера, кем бы
 * ни были, в раздельной — только у своего пола. Подряд не идёт ничего (набирают
 * выборочно) — сквозной, если номера хотя бы не скачут назад.
 */
export function isThrough(saved: Counted[]): boolean {
  const m = new Set<number>(), f = new Set<number>();
  for (const e of saved) {
    if (e.no_male !== null) m.add(e.no_male);
    if (e.no_female !== null) f.add(e.no_female);
  }
  if (m.size < 2 || f.size < 2) return false;
  for (const n of m) if (f.has(n)) return false;
  const all = saved.flatMap((e) => (e.no_male ?? e.no_female) === null ? [] : [(e.no_male ?? e.no_female)!]);
  const men = saved.flatMap((e) => e.no_male === null ? [] : [e.no_male]);
  const women = saved.flatMap((e) => e.no_male !== null || e.no_female === null ? [] : [e.no_female]);
  const inRow = (nos: number[]) => nos.filter((n, i) => i > 0 && Math.abs(n - nos[i - 1]) === 1).length;
  const joined = inRow(all), apart = inRow(men) + inRow(women);
  if (joined !== apart || apart > 0) return joined > apart;
  return all.every((n, i) => i === 0 || n < all[i - 1]) || all.every((n, i) => i === 0 || n > all[i - 1]);
}

/**
 * Следующий номер записи — по полу (Роман 08.10.2026: «выбираем точный
 * вариант с привязкой к полу»).
 *
 * Счёт родившихся и умерших идёт раздельно по мальчикам и девочкам. «+1 к
 * прошлому номеру» на его данных попадает в 55 % записей, «+1 к номеру того
 * же пола» — в 99 %. Пол известен — берём наибольший номер этого пола в году
 * книги; записей этого пола нет — 1: год начинается с первого номера. Пол
 * ещё не известен (имя не набрано) — считаем, что он тот же, что у последней
 * записи; когда имя наберут, номер поправится.
 *
 * Наибольший, а не «у последней набранной»: добрали пропущенную запись № 3
 * после № 40 — следующему положен 41, а не 4 (ревьюер 08.10.2026). Замер на
 * данных заказчика сделан так же.
 *
 * Год пуст (записей с номером нет) — 1 при любом поле: «Счёт — должно
 * автоматически сбрасываться на 1» (Роман 16.10.2026). До этого при
 * неизвестном поле поле оставалось пустым.
 */
export function nextCount(saved: Counted[], sex: Sex | null): number {
  const numbered = saved.filter((e) => e.no_male !== null || e.no_female !== null);
  if (isThrough(numbered)) {
    let top = 0;
    for (const e of numbered) top = Math.max(top, e.no_male ?? 0, e.no_female ?? 0);
    return top + 1;
  }
  let of: Sex | null = sex;
  if (of === null) {
    const last = numbered[0];
    if (!last) return 1;
    of = last.no_male !== null ? "М" : "Ж";
  }
  let top = 0;
  for (const e of numbered) top = Math.max(top, (of === "М" ? e.no_male : e.no_female) ?? 0);
  return top + 1;
}

/** Место, где счёт не сходится: слова и записи, к которым ведёт щелчок. */
export type CountGap = { text: string; open: number[] };
export type CountGapRow = { who: Sex | null; gaps: CountGap[]; more: number };
type Numbered = Counted & { id: number; book?: number };
const GAPS_SHOWN = 5;

/** Пропуски и повторы одного ряда номеров. */
function gapsOf(rows: { id: number; no: number }[]): { from: number; to: number; before: number }[] {
  const out: { from: number; to: number; before: number }[] = [];
  const sorted = [...rows].sort((a, b) => a.no - b.no);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].no > sorted[i - 1].no + 1) out.push({ from: sorted[i - 1].no + 1, to: sorted[i].no - 1, before: sorted[i - 1].id });
  return out;
}

/**
 * Проверка счёта (Данила 28.12.2026, п. 258): пропущенные и повторные номера
 * года. Ряд — по полу; `oneRow` (браки) и сквозной счёт — один. Один общий
 * номер снимает «сквозной» (isThrough), и по полу вышли бы сплошные дыры,
 * поэтому берётся тот счёт, в котором расхождений меньше. Набирают из книги
 * выборочно (дыр больше трети набранного) — пропуски не называются.
 */
export function countGaps(saved: Numbered[], oneRow = false): CountGapRow[] {
  const all = saved.map((e) => ({ id: e.id, at: e.book ?? e.id, m: e.no_male, f: e.no_female }))
    .sort((a, b) => a.at - b.at || a.id - b.id);
  const list = (pick: (e: typeof all[number]) => number | null) =>
    all.flatMap((e) => { const no = pick(e); return no === null ? [] : [{ id: e.id, no }]; });
  const repeats = (rows: { id: number; no: number }[]) => {
    const by = new Map<number, number[]>();
    for (const r of rows) by.set(r.no, [...(by.get(r.no) ?? []), r.id]);
    return [...by].filter(([, ids]) => ids.length > 1).sort((a, b) => a[0] - b[0]);
  };
  const wrong = (rows: { id: number; no: number }[]) => gapsOf(rows).length + repeats(rows).length;
  const one = list((e) => e.m ?? e.f), men = list((e) => e.m), women = list((e) => e.f);
  const apart = wrong(men) + wrong(women), joined = wrong(one);
  const single = oneRow || (men.length > 0 && women.length > 0 && (joined < apart || (joined === apart && isThrough(saved))));
  const rows: [Sex | null, { id: number; no: number }[]][] = single ? [[null, one]] : [["М", men], ["Ж", women]];
  return rows.flatMap(([who, nums]) => {
    const holes = gapsOf(nums);
    const found = [
      ...(holes.length > 1 && holes.length * 3 > nums.length ? [] : holes)
        .map((g) => ({ no: g.from, text: `нет № ${g.from === g.to ? g.from : `${g.from}–${g.to}`}`, open: [g.before] })),
      ...repeats(nums).map(([no, ids]) => ({ no, text: `${ids.length === 2 ? "дважды" : `${ids.length} ${ids.length < 5 ? "раза" : "раз"}`} № ${no}`, open: ids })),
    ].sort((a, b) => a.no - b.no);
    return found.length ? [{ who, gaps: found.slice(0, GAPS_SHOWN).map(({ text, open }) => ({ text, open })), more: Math.max(0, found.length - GAPS_SHOWN) }] : [];
  });
}

import CountGaps from "./CountGaps";
import DeleteEntry from "./DeleteEntry";
import { FormTurn, useFormTurn } from "./formturn";
import { FormNew, FormYear } from "./formyear";
import { EntryCase } from "./cases";
import { SAVE_KEY } from "./keys";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScanLink, useEntryScan, useScan } from "./scan";
import { invoke } from "@tauri-apps/api/core";
import { type Parsed, type PersonHint } from "./IofField";
import PersonBlock, { docDropped, EMPTY_PERSON, usePlaceRenamed, type Person, nameSurnameNow, nameSurnameOf, appendNote } from "./PersonBlock";
import NumberField from "./NumberField";
import PageField from "./PageField";
import ClergyBlock from "./ClergyBlock";
import ConfessorBlock, { CONFESSOR_FOLD } from "./ConfessorBlock";
import Suggest from "./Suggest";
import { EntryOrderToggle, shownOrder, useEntryOrder } from "./entryorder";
import { useFormClergy } from "./clergy";
import { useFullIof } from "./FullIof";
import { columnSex, countOnSexChange, eventYearOf, isThrough, nextCount, nextEventMonth, ownYearOf, ownYearWrong, prevYearOf, riteBeforeEvent, rowSexClass, splitCount, THROUGH_TITLE, type OwnYear as OwnYearValue, type Sex } from "./count";
import { knownPages, pageOverflow, turnPage } from "./page";
import { bookMonth, eventMonthFrom, followEvent, monthOnYearChange, NO_WAIT, settleMonths } from "./month";
import { placeCardFirst } from "./placefield";
import { parseAge } from "./age";
import { focusNextField } from "./focus";
import NextYear from "./NextYear";
import { OwnYearField, OwnYearLink } from "./OwnYear";
import { dismissWarn, report, warn } from "./errors";
import { setClearer, setDirty } from "./dirty";
import { editEnded, notFromReview } from "./reviewback";
import { useEscCancel } from "./editesc";
import { ask } from "./ask";
import { feminineSurname, husbandSurnameUsable, masculineSurname, maskFragment, nameLost, titleCase, dayMonth } from "./names";
import type { FormProps } from "./formprops";
import { useFillDown } from "./fill";
import { useNewYear } from "./newyear";
import { AUTO_BURIAL, useParishFlag } from "./flags";
import { FoldLine, FoldLink, foldSummary, useFold } from "./Fold";
import { staleGuard } from "./staleguard";

/**
 * Форма ввода записи о смерти (27.09.2026) — по образцу рождений и браков.
 *
 * СОСТАВ ВЗЯТ ИЗ ЛИСТА «3» EXCEL РОМАНА (824 записи):
 *
 *   Стр., Счёт умерших (мужеска / женска пола — раздельно, как у рождений),
 *   дата смерти и дата погребения (погребение есть у всех 824);
 *   умерший — НП, Звание, ИОФ, Прим. = от чего умер, Лет;
 *   родитель или супруг — НП, Звание, ИОФ (565 записей, чаще отец младенца);
 *   церковнослужители 1–3 (общие для всех разделов).
 *
 * Вероисповедания у умерших в его данных нет ни в одной записи — поля нет.
 *
 * ПРИЧИНА СМЕРТИ в Excel стоит в «Прим.»; здесь — своё поле с подсказками
 * (перечень death_cause, 76 значений в поставке, пополняется при сохранении):
 * в шаблоне Familio это отдельная колонка.
 *
 * ВОЗРАСТ набирается как в книге: «5», «3 мес», «2 нед», «1,5 мес» —
 * см. age.ts. Счёт ставится сам, по полу умершего, и клавиши его обходят
 * (как в рождениях, 08.10.2026). Возраст стоит над причиной —
 * так идёт запись в книге (Роман 30.09.2026), в Excel было наоборот.
 *
 * ЛИЧНОСТЬ НЕ УСТАНОВЛЕНА (Роман 30.09.2026): «в метрических книгах регулярно
 * встречаются записи о найденных телах без имени», а сверка ИОФ не давала
 * сохранить запись. Флажок в заголовке «Умерший» убирает поле ИОФ; пол
 * тогда выбирается кнопками, «тело неизвестного человека мужеского пола»
 * пишется в звание. Отдельно не хранится: умерший без имени и есть такая
 * запись — при «Открыть» флажок восстанавливается по пустому ИОФ.
 */

const KIN_DEFAULT = "отец";
/** Родство у умершей жены (Роман 20.10.2026: «на „супруг“ или „муж“»; в закрытом перечне родства — «супруг»). */
const KIN_HUSBAND = "супруг";

type Deceased = Person & { cause: string; age: string };
type Relative = Person & { kinship: string };

const NEW_DECEASED: Deceased = { ...EMPTY_PERSON, cause: "", age: "" };
const NEW_RELATIVE: Relative = { ...EMPTY_PERSON, kinship: KIN_DEFAULT };

type Brief = {
  scan_file?: string | null;
  /** Место в порядке книги (задача 19, `book_order`). */
  book?: number;
  id: number; page: string | null; no_male: number | null; no_female: number | null;
  event_day: number | null; event_month: number | null; event_year: number | null;
  rite_day?: number | null;
  rite_month: number | null; rite_year: number | null; deceased: string | null; clergy_noname: boolean;
  // Пол умершего — цвет строки «Набрано» (задача 4, 19.11.2026).
  deceased_gender?: string | null;
  /** «отец …» / «мать …» — родитель в строке младенца (Роман 30.11.2026). */
  deceased_parent?: string | null;
};

type MentionOut = {
  role_code: string; surname: string | null; first_name: string | null; patronymic: string | null;
  gender: string | null; rank: string | null; confession: string | null; place: string | null;
  note: string | null; kinship: string | null; age_text: string | null; death_cause: string | null;
};
type EntryFull = {
  scan_file?: string | null;
  /** Архивное дело записи (схема 15). */
  arch?: number | null;
  id: number; page: string | null; no_male: number | null; no_female: number | null;
  event_day: number | null; event_month: number | null; event_year: number | null;
  rite_day: number | null; rite_month: number | null; rite_year: number | null;
  note: string | null; persons: MentionOut[];
  burial_place?: string | null;
};

/** Пол родственника по родству: «отец» — М, «мать» — Ж, иначе по имени. */
function kinGender(k: string): "М" | "Ж" | undefined {
  const v = k.trim().toLowerCase();
  if (["отец", "брат", "дядя", "дед", "супруг", "муж", "сын"].includes(v)) return "М";
  if (["мать", "сестра", "тетка", "тётка", "бабка", "супруга", "жена", "дочь"].includes(v)) return "Ж";
  return undefined;
}

export default function DeathForm({ mkCase, visible, onSaved, workYear, openReq, onOpened, onNewYear, onYear }: FormProps & { visible: boolean }) {
  // Год на форме сменили на год без записей — форма встаёт на него с
  // (с 24.11.2026 — только эта форма, другие стоят, где были; Роман)
  // чистого листа, а если у года нет папки сканов — окно выбора папки
  // (Роман 19.10.2026, спека 2026-10-19-oshibki-svyazej-i-dovodka, Ж2.7).
  const scanCtx = useScan();
  const savedList = useRef<HTMLTableElement>(null);
  const [page, setPage] = useState<string | null>(null);
  const [year, setYear] = useState<number | null>(mkCase.year ?? null);
  const [count, setCount] = useState<number | null>(null);
  const [deathDay, setDeathDay] = useState<number | null>(null);
  const [deathMonth, setDeathMonth] = useState<number | null>(null);
  const [burialDay, setBurialDay] = useState<number | null>(null);
  const [burialMonth, setBurialMonth] = useState<number | null>(null);
  // Погребение в следующем году — отмечает человек (NextYear.tsx).
  const [burialNextYear, setBurialNextYear] = useState(false);
  // Свой год смерти — «другой год» (OwnYear.tsx, п. 262).
  const [ownYear, setOwnYear] = useState<OwnYearValue>(undefined);
  /** Месяц смерти, набранный руками. */
  function changeDeathMonth(v: number | null) {
    monthManual.current = true;
    setDeathMonth(v);
    // Месяц обряда за ним не идёт (Роман 12.10.2026: «если я вручную меняю
    // месяц рождения (например, ребенок родился в конце предыдущего месяца),
    // то месяц крещения при этом не должен меняться автоматически вслед за
    // ним»). Два исключения: пустой месяц обряда заполняется (первая запись
    // книги), и обряд не остаётся раньше события — месяц события подняли выше
    // месяца обряда, значит, перешли к другому месяцу книги.
    const was = monthsNow.current.riteMonth;
    // Свой год (п. 262): месяц события к книге не относится, обряд за ним не идёт.
    const follow = autoMonths() && !burialMonthManual.current && ownYear === undefined;
    if (follow && was === null) riteFilled.current = true;
    const next = followEvent(was, v, follow, riteFilled.current);
    // Обряд перешёл вслед за событием — это решение человека: правило по дню
    // обряда его уже не отменяет. Заполнение пустого — не решение.
    if (was !== null && next !== was && !riteFilled.current) burialMonthManual.current = true;
    setBurialMonth(next);
  }
  // --- Месяц сам (Роман 09.10.2026, month.ts) ---
  // День погребения меньше, чем в последней записи года, — следующий месяц;
  // день смерти больше дня погребения — смерть в предыдущем месяце (с
  // 12.10.2026 правило считает по дню обряда). Месяц, набранный руками, до
  // сохранения не трогаем; запись на правке — тоже.
  const monthManual = useRef(false);
  const burialMonthManual = useRef(false);
  const autoMonths = () => editingRef.current === null;
  // Цифра, которая может быть началом двузначного дня, месяц не двигает:
  // решение — на второй цифре, при уходе из поля или при сохранении.
  const monthPending = useRef(NO_WAIT);
  /** Месяц обряда был пуст и заполнен из месяца события в этой же записи. */
  const riteFilled = useRef(false);
  // Дни и месяцы «на сейчас» — не из замыкания: Ctrl+Enter в поле дня сначала
  // уводит из него фокус (решение принято, месяц изменён), а сохранение в том
  // же событии ещё видит прежний месяц — и записало бы его (стенд 10.10.2026).
  const monthsNow = useRef({ eventDay: deathDay, eventMonth: deathMonth, riteDay: burialDay, riteMonth: burialMonth });
  monthsNow.current = { eventDay: deathDay, eventMonth: deathMonth, riteDay: burialDay, riteMonth: burialMonth };
  function settle(touched: "event" | "rite" | null, typed: { eventDay?: number | null; riteDay?: number | null } = {}) {
    const now = { ...monthsNow.current, ...typed };
    const out = settleMonths(now, savedRef.current[0], { event: monthManual.current, rite: burialMonthManual.current },
                             touched, monthPending.current);
    monthPending.current = out.pending;
    monthsNow.current = { eventDay: out.eventDay, eventMonth: out.eventMonth, riteDay: out.riteDay, riteMonth: out.riteMonth };
    if (out.eventMonth !== now.eventMonth) setDeathMonth(out.eventMonth);
    if (out.riteMonth !== now.riteMonth) setBurialMonth(out.riteMonth);
    return out;
  }
  function typeDeathDay(v: number | null) {
    setDeathDay(v);
    if (autoMonths()) settle("event", { eventDay: v });
  }
  function typeBurialDay(v: number | null) {
    setBurialDay(v);
    if (autoMonths()) settle("rite", { riteDay: v });
  }
  /** «Другой год»: месяц события к книге больше не относится — подставленный
   *  убирается, чтобы его набрали. Крестик возвращает прежнее правило. */
  const handMonth = useRef<number | null>(null);
  function changeOwnYear(v: OwnYearValue) {
    setOwnYear(v);
    if (!autoMonths() || (v === undefined) === (ownYear === undefined)) return;
    if (v !== undefined) {
      // Набранный руками месяц остаётся и при крестике возвращается.
      handMonth.current = monthManual.current ? deathMonth : null;
      if (!monthManual.current) setDeathMonth(null);
      monthManual.current = true;
    } else {
      monthManual.current = handMonth.current !== null;
      if (handMonth.current !== null) setDeathMonth(handMonth.current);
      else if (burialMonth !== null) setDeathMonth(eventMonthFrom(burialMonth, deathDay, burialDay));
    }
  }
  /** Ушли из поля дня обряда — отложенное решение о месяце принимается. Из
   *  поля дня события уход ничего не решает: день обряда ещё впереди. */
  function leaveDay() {
    if (autoMonths()) settle(null);
  }
  /** Месяц, который программа переключила сама, подсвечен (Роман 12.10.2026:
   *  «ненавязчивое уведомление… о том, что месяц изменился»): он не тот, что
   *  в последней записи, и набран не руками. */
  function monthAuto() {
    const last = saved[0];
    if (editingId !== null || !last || (deathDay === null && burialDay === null)) return { event: false, rite: false };
    return {
      event: !monthManual.current && deathMonth !== null && nextEventMonth(last) !== null && deathMonth !== nextEventMonth(last),
      rite: !burialMonthManual.current && burialMonth !== null && bookMonth(last) !== null && burialMonth !== bookMonth(last),
    };
  }
  function typeBurialMonth(v: number | null) {
    burialMonthManual.current = true;
    riteFilled.current = false;
    setBurialMonth(v);
    // Месяц события считается от месяца обряда — и от набранного руками тоже.
    // Кроме перехода через год: событие в декабре, обряд поправили на январь
    // — декабрь остаётся, отметку «в предыдущем году» ставит человек.
    if (autoMonths() && !monthManual.current && v !== null && !(v === 1 && deathMonth === 12))
      setDeathMonth(eventMonthFrom(v, deathDay, burialDay));
  }
  useEffect(() => {
    if (!riteBeforeEvent(deathMonth, burialMonth)) setBurialNextYear(false);
  }, [deathMonth, burialMonth]);

  const [dead, setDead] = useState<Deceased>(NEW_DECEASED);
  const [nameless, setNameless] = useState(false);
  const [rel, setRel] = useState<Relative>(NEW_RELATIVE);
  // Свидетели смерти (Роман 06.11.2026): в ранних книгах (1800 год) дат
  // иногда нет, а два свидетеля есть. Блок изначально свёрнут.
  const [wit1, setWit1] = useState<Person>(EMPTY_PERSON);
  const [wit2, setWit2] = useState<Person>(EMPTY_PERSON);
  // Третий свидетель — кнопкой «Добавить свидетеля», как третий восприемник
  // (Александр, чат 14.12.2026; Бэклог р. 1 п. 26): в книгах бывает три.
  const [wit3, setWit3] = useState<Person>(EMPTY_PERSON);
  const [witCount, setWitCount] = useState(2);
  // Кто исповедовал и где погребён (п. 113, 23.12.2026): первый в следующую
  // запись не переходит, второе ставится само, если включена галочка.
  const [conf, setConf] = useState<Person>(EMPTY_PERSON);
  const [burialPlace, setBurialPlace] = useState("");
  // Место работы на сейчас: запись из «Поиска» открывается, когда форма уже
  // продолжила с места, а обработчик помнит её ещё пустой — «Отменить»
  // возвращало пустое (проверяющий 23.12.2026).
  const workNow = useRef({ page, count, year, deathMonth, burialMonth, burialPlace });
  workNow.current = { page, count, year, deathMonth, burialMonth, burialPlace };
  // «Само» (Роман 23.12.2026: у одних кладбище одно, у других — у каждой
  // деревни своё): самое частое место дела рядом с годом формы — только в
  // новую запись и пока поле не тронуто руками (стёртое — тоже руками).
  const [autoBurial, setAutoBurial] = useParishFlag(AUTO_BURIAL, "место погребения само", false);
  const burialByHand = useRef(false);
  const burialSeq = useRef(0);
  const burialPending = useRef<Promise<string>>(Promise.resolve(""));
  const [burialTurn, setBurialTurn] = useState(0);
  function typeBurial(v: string) {
    if (v !== burialPlace) burialByHand.current = true;
    setBurialPlace(v);
  }
  // Пол умершего руками — только когда по имени его не понять. От него
  // зависит колонка счёта, как у рождений.
  const [sexManual, setSexManual] = useState<Sex | null>(null);
  const [askSex, setAskSex] = useState(false);

  const clergyState = useFormClergy();
  const [clergy1, clergy2, clergy3] = clergyState.people;

  const [turn, nextTurn] = useFormTurn();
  const [editingId, setEditingId] = useState<number | null>(null);
  // Год скана этой вкладки — год новой записи формы (Бэклог р. 3 п. 16).
  // Недонабранный год (1, 19, 190) скан не дёргает.
  useEffect(() => {
    if (editingId === null && year !== null && year >= 1700 && year <= 1930) onYear?.(3, year);
  }, [year, editingId, onYear]);
  /** Реквизиты записи на правке, изменённые «изменить» (задача 16): уходят
   *  в `entry_save` как `reqs`. Другая запись или конец правки — сброс. */
  const [reqsEdit, setReqsEdit] = useState<number | null>(null);
  useEffect(() => { setReqsEdit(null); }, [editingId]);
  const editingRef = useRef(editingId);
  editingRef.current = editingId;
  /** Год, сохранённый на «Деле», пока запись была открыта на правку: после
   *  правки форма встаёт на него, а не на год до правки. */
  const yearWhileEditing = useRef<number | null>(null);
  /** Год, на который встали во время правки, — новый: после правки форма с чистого листа. */
  const freshWhileEditing = useRef(false);
  const beforeEdit = useRef<{ page: string | null; count: number | null; year: number | null;
                               deathMonth: number | null; burialMonth: number | null; burialPlace: string; byHand: boolean } | null>(null);
  // «Где погребён» само — см. `autoBurial`.
  useEffect(() => {
    if (!visible) return; // вернулись на вкладку — заново: место могли исправить заменой
    const mine = ++burialSeq.current;
    if (editingId !== null || burialByHand.current) return;
    burialPending.current = autoBurial && year !== null
      ? invoke<string | null>("burial_default", { arch: mkCase.id, year }).then((v) => v ?? "")
        .catch((e) => { report("Не удалось подобрать место погребения", e); return ""; })
      : Promise.resolve("");
    void burialPending.current.then((v) => {
      if (mine === burialSeq.current && !burialByHand.current && !beforeEdit.current) setBurialPlace(v);
    });
  }, [autoBurial, year, editingId, burialTurn, mkCase.id, visible]);
  const [saved, setSaved] = useState<Brief[]>([]);
  const knownSheets = useMemo(() => knownPages(saved), [saved]);
  // «Набрано» по вводу или по книге (задача 19): saved — всегда по вводу.
  const [byBook, setByBook] = useEntryOrder();
  const shown = useMemo(() => shownOrder(saved, byBook), [saved, byBook]);
  useFillDown(savedList, [saved.length]);
  const yearHand = useNewYear(year, editingId !== null, onNewYear, scanCtx.askDir);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  // Год на форме изменён, месяц руками не набирали: когда пришёл список
  // записей нового года, месяц считается заново — по его последней записи, а
  // в году без записей, следующем за прежним, это январь (month.ts). До
  // 10.10.2026 месяц оставался от прежнего года, пока день не наберут заново.
  const monthYear = useRef<number | null>(null);
  const savedYear = useRef<number | null>(null);
  useEffect(() => {
    if (year === null || year < 1700 || savedYear.current !== year || !autoMonths()) return;
    const prev = monthYear.current;
    const bothManual = monthManual.current && burialMonthManual.current;
    const guess = bothManual ? null : monthOnYearChange(prev, year, saved[0], burialDay ?? deathDay);
    // Год без записей, про который сказать нечего, точкой отсчёта не
    // становится: опечатка в годе (1889 → 1891 → 1890) иначе отнимала январь.
    if (prev === null || bothManual || saved[0] || guess !== null) monthYear.current = year;
    if (bothManual || guess === null) return;
    // Правило считает месяц обряда; месяц события — от него: и когда месяц
    // обряда уже тот, месяц события мог остаться от прежнего года.
    monthPending.current = NO_WAIT;
    riteFilled.current = false;
    const rite = burialMonthManual.current ? burialMonth : guess;
    if (rite !== burialMonth) setBurialMonth(rite);
    const event = monthManual.current ? deathMonth : eventMonthFrom(rite, deathDay, burialDay);
    if (event !== deathMonth) setDeathMonth(event);
  }, [saved]);
  const [busy, setBusy] = useState(false);
  // Скан записи: новая получает открытый разворот, запись на правке — свой (scan.tsx).
  const root = useRef<HTMLDivElement>(null);
  // Страница идёт за сканом при перелистывании на один файл (Роман 14.10.2026).
  const entryScan = useEntryScan(editingId !== null, year, (by) => setPage((p) => turnPage(p, by) ?? p), root,
    // Задача 20: «файл → страница» по набранным записям (список — новые сначала).
    { known: knownSheets, set: (p) => setPage(p) });
  const countField = useRef<HTMLInputElement>(null);
  const dayField = useRef<HTMLInputElement>(null);
  const placeDefaults = { guberniya: mkCase.guberniya ?? "", uyezd: mkCase.uyezd ?? "" };

  // Список «Набрано» — записи года книги, который стоит на форме: после
  // импорта из Excel в приходе тысячи записей (спека 2026-10-02, п. 3.4).
  useEffect(() => { refresh(); }, [year]);

  // Восстановление места работы — один раз при открытии формы, по последней
  // записи раздела в приходе, какого бы года она ни была.
  useEffect(() => {
    // Год выбран в списке «Дело:» (п. 118) — место работы в этом году.
    invoke<Brief[]>("entry_list", { section: 3, year: mkCase.pickedYear ?? null, last: true, arch: mkCase.id })
      .then((rows) => {
        // Дело без записей раздела (новое дело) — месяцы январь, не пусто (Роман
        // 03.12.2026, Бэклог р. 3 п. 73); страница и счёт не трогаются.
        if (rows[0]) resume(rows[0]);
        else if (!beforeEdit.current) { setDeathMonth((v) => v ?? 1); setBurialMonth((v) => v ?? 1); }
      })
      .catch((e) => report("Не удалось узнать, на чём остановились", e));
  }, []);

  const listSeq = useRef(0);
  function refresh() {
    // Год набирают по цифре — ответ на прежний год отбрасывается.
    const mine = ++listSeq.current;
    invoke<Brief[]>("entry_list", { section: 3, year, last: false, arch: mkCase.id })
      .then((rows) => {
        if (mine !== listSeq.current) return;
        savedYear.current = year;
        setSaved(rows);
        if (pageFromList.current) {
          pageFromList.current = false;
          if (rows[0]?.page) { setPage(rows[0].page); entryScan.align(rows[0].scan_file); }
        }
      })
      .catch((e) => report("Не удалось прочитать список набранных смертей", e));
  }

  /** Продолжить с места: страница, год, счёт, месяцы. Причт — общий. */
  /** Форма уже встала на новый год с чистого листа (окно при запуске
   *  встало на начатый пустой год): «продолжить с места» прежнего года
   *  её не возвращает — у Романа 20.10.2026 форма рождений после
   *  перезапуска оставалась на 1901 при пустом деле 1902, и смена года
   *  ничего не делала (спека 2026-10-20-dosye-i-dovodka, п. 2). */
  const placedFresh = useRef(false);
  /** Вернулись на год с записями — страница из его последней записи (долг п. 77). */
  const pageFromList = useRef(false);
  function resume(last: Brief) {
    if (placedFresh.current) return;
    // Место работы — сразу в `workNow`, до перерисовки: запись из «Поиска»
    // открывается тем же мигом. Уже открыта — место не в неё, а новой.
    const fill = (w: typeof workNow.current) => ({ ...w,
      page: w.page ?? last.page, year: last.rite_year ?? last.event_year ?? w.year,
      deathMonth: w.deathMonth ?? nextEventMonth(last), burialMonth: w.burialMonth ?? last.rite_month,
      });
    if (beforeEdit.current) { beforeEdit.current = { ...beforeEdit.current, ...fill(beforeEdit.current) }; return; }
    workNow.current = fill(workNow.current);
    // Скан — на файл этой записи, раз страница от неё (задача 20).
    setPage((v) => { if (v === null) entryScan.align(last.scan_file); return v ?? last.page; });
    if ((last.rite_year ?? last.event_year) !== null) setYear(last.rite_year ?? last.event_year);
    // Счёт ставит себе сам — по списку записей года (эффект ниже).
    setDeathMonth((v) => v ?? nextEventMonth(last));
    setBurialMonth((v) => v ?? last.rite_month);
  }

  function renamePlace(oldName: string, newName: string) {
    const fix = <T extends Person>(p: T): T => (p.place === oldName ? { ...p, place: newName } : p);
    setDead(fix); setRel(fix); setWit1(fix); setWit2(fix); setWit3(fix);
  }
  usePlaceRenamed(renamePlace);

  function pickInto<T extends Person>(set: (fn: (p: T) => T) => void) {
    return (hint: PersonHint) =>
      set((p) => ({ ...p, place: hint.place ?? p.place, rank: hint.rank ?? p.rank }));
  }

  /**
   * Выбрали умершего из подсказки: если это ребёнок из записи о рождении
   * этого прихода, родственник — его отец из той записи (Роман 28.09.2026).
   *
   * Осторожно, чтобы не записать чужого отца (проверяющий и ревьюер #38):
   * - только в пустого родственника (ИОФ, НП, звание пусты, родство «отец»
   *   или пусто) или в того, кого подставили сами прошлым выбором;
   * - если в приходе несколько рождений с таким именем — не угадываем,
   *   говорим выбрать самому;
   * - ответ, пришедший после смены записи или другого выбора, отбрасывается.
   */
  const pickSeq = useRef(0);
  const autoRel = useRef<string | null>(null);
  const autoPlace = useRef<string | null>(null);
  const autoRank = useRef<string | null>(null);
  /** НП и звание, пришедшие с выбранным из подсказки взрослым, и родственник,
   *  каким его подставили, — чтобы убрать их вместе с именем (п. 217). */
  const picked = useRef<{ place: string | null; rank: string | null } | null>(null);
  const autoRelWas = useRef<Relative>(NEW_RELATIVE);
  /** НП умершего, набранный человеком (не подставленный программой). */
  const placeTyped = autoPlace.current !== null && dead.place === autoPlace.current ? null : dead.place;
  // НП умершего — в НП родственника (Роман 06.10.2026 — у младенца; 07.10 —
  // у любого умершего: на его данных НП совпадают в 562 парах из 565). В
  // пустое поле или поверх подставленного раньше; только при наборе новой
  // записи.
  const relPlaceManual = useRef(false);
  const prevDeadPlace = useRef("");
  useEffect(() => {
    const prev = prevDeadPlace.current;
    prevDeadPlace.current = dead.place;
    if (editingId !== null || relPlaceManual.current) return;
    // Только в пустое поле или вслед за собой же: НП родителя, пришедший из
    // записи о рождении (выбор младенца из подсказки), не подменяется.
    setRel((r) => (r.place !== dead.place && (r.place === "" || r.place === prev) ? { ...r, place: dead.place } : r));
  }, [dead.place, editingId]);

  // --- Одно слово в ИОФ умершего — младенец (Роман 07.10.2026) ---
  // «Если при вводе ИОФ умершего заполняется только одно слово (имя),
  // программа должна интерпретировать эту запись как смерть ребенка» — в
  // пустое звание идёт «сын младенец» или «дочь младенец» по полу. На его
  // данных так у 520 из 563 умерших с одним словом. При уходе из поля, а не
  // на каждую букву: пока набирают «Иван Петров», после «Иван» это ещё не
  // младенец. Дописали отчество — подставленное убирается. Звание, тронутое
  // руками, не трогаем; запись на правке — тоже.
  const latestDead = useRef(dead);
  latestDead.current = dead;
  const deadGone = useRef(staleGuard()).current;
  const confGone = useRef(staleGuard()).current;
  const rankManual = useRef(false);
  /** ИОФ ребёнка, выбранного из рождений: «Дарья Иная» с «ИФ» — тоже младенец,
   *  и звание ему остаётся (п. 270). */
  const childPicked = useRef<string | null>(null);
  const BABY = { "М": "сын младенец", "Ж": "дочь младенец" } as const;
  const BABY_MAX_YEARS = 8;
  /** Какое звание положено по правилу: строка, "" — убрать наше, null — не трогать. */
  function babyRankFor(d: Deceased, sex: Sex | null): string | null {
    if (editingId !== null || nameless || rankManual.current) return null;
    // Наше звание — подставленное программой; и «сын/дочь младенец», если
    // уход из поля его уже снял, пока шло сохранение (гонка Ctrl+Enter).
    const ours = (autoRank.current !== null && d.rank === autoRank.current)
      || (Object.values(BABY).includes(d.rank as never) && latestDead.current.rank === "" && rankCleared);
    if (d.rank.trim() && !ours) return null;
    // Возраст в годах от восьми — уже не младенец («Марфа», 70 лет):
    // подставленное убираем и не возвращаем.
    const grown = (parseAge(d.age)?.years ?? 0) >= BABY_MAX_YEARS;
    const oneWord = d.iof.trim() !== "" && !/\s/.test(d.iof.trim()) && !grown;
    if (oneWord && sex) return BABY[sex] === d.rank ? null : BABY[sex];
    // Больше одного слова (или пусто) — наше «младенец» уже не к месту; звание
    // от выбранного из подсказки ребёнка (у него отец в записи) остаётся.
    return ours && Object.values(BABY).includes(d.rank as never) && !oneWord && autoRel.current === null
      && (grown || childPicked.current !== d.iof.trim()) ? "" : null;
  }
  /** Имя умершего стёрли — уходит и то, что программа подставила по нему
   *  (Нинель 23.12.2026, п. 217): одно «дочь младенец» в пустой форме не
   *  давало открыть другое дело. Набранное руками остаётся. */
  function deadErased() {
    if (editingId !== null) return;
    pickSeq.current++; // запоздавший ответ об отце пустой форме не нужен
    const rank = autoRank.current ?? picked.current?.rank ?? null;
    const place = autoPlace.current ?? picked.current?.place ?? null;
    const parent = autoRel.current, was = autoRelWas.current;
    autoRank.current = autoPlace.current = autoRel.current = picked.current = null;
    setDead((s) => ({ ...s, rank: rank !== null && s.rank === rank ? "" : s.rank,
                      place: place !== null && s.place === place ? "" : s.place }));
    // У подставленного родителя поправленное руками остаётся.
    if (parent !== null) setRel((r) => (r.iof !== parent ? r : {
      ...r, iof: "", parsed: null, nameSurname: false,
      kinship: r.kinship === was.kinship ? KIN_DEFAULT : r.kinship,
      place: r.place === was.place ? "" : r.place,
      rank: r.rank === was.rank ? "" : r.rank,
    }));
  }
  async function deadLeft() {
    const text = latestDead.current.iof.trim();
    if (!text) { deadErased(); return; }
    let sex: Sex | null = sexManual;
    try {
      const p = await invoke<Parsed>("parse_iof", { text, nameSurname: nameSurnameNow(latestDead.current) });
      sex = (p.gender as Sex | null) ?? sexManual;
    } catch (e) {
      report("Не удалось разобрать имя умершего", e);
      return;
    }
    const d = latestDead.current;
    if (d.iof.trim() !== text) return; // пока ждали, набрали другое
    const rank = babyRankFor(d, sex);
    if (rank === null) return;
    autoRank.current = rank || null;
    // Звание сняла программа — подсветить, чтобы это было видно (п. 132).
    setRankCleared(rank === "");
    setDead((s) => (s.iof.trim() === text ? { ...s, rank } : s));
  }
  const [rankCleared, setRankCleared] = useState(false);

  // --- Фамилия мужа — умершей жене (Олег 30.11.2026, Бэклог р. 3 п. 48) ---
  // Как фамилия отца матери в «Рождениях»: родство «супруг»/«муж», у
  // умершей имя и отчество без фамилии, у мужа фамилия есть — дописываем с
  // женским окончанием. При уходе из ИОФ родственника и при сохранении;
  // стёрли дописанное — второй раз не дописываем. Только в новой записи.
  const latestRel = useRef(rel);
  latestRel.current = rel;
  const wifeSurnameDone = useRef<string | null>(null);
  const isSpouse = (kin: string) => /^(супруг|муж)$/i.test(kin.trim());
  /** Фамилия, которую надо дописать умершей, или null. */
  const husbandsSurnameFor = (d: Person, r: Relative, dp: Parsed | null, rp: Parsed | null): string | null => {
    if (editingId !== null || !isSpouse(r.kinship) || wifeSurnameDone.current === d.iof.trim()) return null;
    const husband = rp?.surname?.trim();
    const female = ((dp?.gender as Sex | null | undefined) ?? sexManual) === "Ж";
    if (!husbandSurnameUsable(husband) || !female || !dp || !dp.known_name || dp.name_missing || dp.surname || dp.patr_unknown) return null;
    return feminineSurname(husband);
  };
  /** Идущее дописывание: Ctrl+Enter из ИОФ мужа и уводит фокус, и
   *  сохраняет — сохранение его дожидается (как `motherLeaving` в «Рождениях»). */
  const relLeaving = useRef<Promise<void> | null>(null);
  function relLeftNow() {
    const run = relLeft();
    relLeaving.current = run;
    void run.finally(() => { if (relLeaving.current === run) relLeaving.current = null; });
  }
  async function relLeft() {
    const text = latestDead.current.iof.trim(), relText = latestRel.current.iof.trim();
    if (editingId !== null || !text || !relText || !isSpouse(latestRel.current.kinship)) return;
    let dp: Parsed, rp: Parsed;
    try {
      [dp, rp] = await Promise.all([
        invoke<Parsed>("parse_iof", { text, nameSurname: nameSurnameNow(latestDead.current) }),
        invoke<Parsed>("parse_iof", { text: relText, nameSurname: nameSurnameNow(latestRel.current) }),
      ]);
    } catch (e) {
      report("Не удалось разобрать имя, отчество и фамилию", e);
      return;
    }
    if (latestDead.current.iof.trim() !== text || document.querySelector(".modal")) return;
    const surname = husbandsSurnameFor(latestDead.current, latestRel.current, dp, rp);
    if (!surname) return;
    wifeSurnameDone.current = text;
    const sole = !dp.patronymic;
    setDead((s) => (s.iof.trim() === text ? { ...s, iof: `${text} ${surname}`, parsed: null, nameSurname: sole || s.nameSurname } : s));
  }

  // Пол выбрали кнопками (имени нет в словаре) — ухода из ИОФ при этом нет.
  useEffect(() => { if (sexManual) void deadLeft(); }, [sexManual]);
  // Возраст взрослого — подставленное «младенец» уходит; решается при уходе
  // из поля «Возраст» (и при сохранении), а не на каждую цифру: «13 дней»
  // на «13» выглядело как 13 лет, и звание стиралось молча (Роман 11.11.2026, п. 132).

  // --- Счёт сам, по полу — как в рождениях (count.ts, nextCount) ---
  const countManual = useRef(false);
  function typeCount(v: number | null) {
    countManual.current = true;
    setCount(v);
  }
  const deadSex: Sex | null = (nameless ? null : (dead.parsed?.gender as Sex | null | undefined) ?? null) ?? sexManual;
  // Умершая — «жена» (звание набрано или пришло с персоной): родственник —
  // муж, а не «отец» (Роман 20.10.2026). Только в новой записи и пока родство
  // не меняли руками; «жену» стёрли — снова «отец».
  const kinByRank = useRef(false);
  useEffect(() => {
    if (editingId !== null) return;
    const wife = /(^|\s)жена(\s|$)/i.test((dead.rank ?? "").trim());
    setRel((r) => {
      const kin = r.kinship.trim();
      if (wife && (kin === "" || kin === KIN_DEFAULT) && !kinByRank.current) {
        kinByRank.current = true;
        return { ...r, kinship: KIN_HUSBAND };
      }
      if (!wife && kinByRank.current && kin === KIN_HUSBAND) {
        kinByRank.current = false;
        return { ...r, kinship: KIN_DEFAULT };
      }
      if (kin !== KIN_HUSBAND) kinByRank.current = false;
      return r;
    });
  }, [dead.rank, editingId]);
  const fullDead = useFullIof(dead.iof, deadSex, rel.kinship.trim().toLowerCase().startsWith("отец") ? rel.iof : "", nameSurnameNow(rel));
  // Родственник «мать» с фамилией — фамилия ребёнку по матери, тоже только
  // показ (Олег 30.11.2026, п. 48; решение Романа 16.10.2026: в базе — как в книге).
  const motherSurname = rel.kinship.trim().toLowerCase().startsWith("мать") ? rel.parsed?.surname?.split("(")[0].trim() : null;
  const deadWord = dead.iof.trim();
  const fullByMother = motherSurname && deadSex && deadWord && !/\s/.test(deadWord) && !deadWord.includes("*")
    ? `${dead.parsed?.first_name_modern ?? deadWord} ${deadSex === "Ж" ? feminineSurname(motherSurname) : masculineSurname(motherSurname)}`
    : null;
  useEffect(() => {
    if (editingId !== null || countManual.current) return;
    // Год пуст — 1 при любом поле (Роман 16.10.2026), а не номер прошлого
    // года (проверяющий 08.10.2026).
    setCount(nextCount(saved, deadSex));
  }, [saved, deadSex, editingId]);
  // Запись на правке: сменился пол умершего — номер из счёта нового пола
  // (как в «Рождениях», п. 92), пока номер не трогали руками.
  const editSex = useRef<Sex | null>(null);
  useEffect(() => {
    if (editingId === null || countManual.current || !deadSex || deadSex === editSex.current) return;
    if (editSex.current !== null) setCount((c) => countOnSexChange(saved, editingId, deadSex, c));
    editSex.current = deadSex;
  }, [deadSex, editingId]);

  // Предохранитель «забытая страница» — по сохранённым записям года.
  const pageGuard = editingId === null ? pageOverflow(saved.map((e) => e.page), page) : null;

  /** НП родственника пуст или подставлен программой от умершего — такого
   *  родственника выбор ребёнка из подсказки вправе заполнить отцом. Без
   *  этого отец не подставлялся, когда НП умершего набран до выбора ребёнка
   *  (ревьюер 08.10.2026): подставленный нами же НП выглядел «занятым». */
  const relPlaceFree = (r: Relative) =>
    !r.place.trim() || (!relPlaceManual.current && r.place === latestDead.current.place);

  /** Родственник пуст или подставлен прошлым выбором — его заменит родитель
   *  выбранного ребёнка. */
  const relTaken = () => (rel.iof.trim() === "" && relPlaceFree(rel) && !rel.rank.trim()
      && (!rel.kinship.trim() || rel.kinship.trim() === KIN_DEFAULT))
    || (autoRel.current !== null && rel.iof === autoRel.current);
  /** Мать ребёнка встанет родственником или уже стоит, с той же фамилией. */
  const motherInForm = (k: NonNullable<PersonHint["infant"]>) => {
    if (relTaken()) return true;
    const bare = (t: string | null | undefined) => (t ?? "").split("(")[0].trim().toLowerCase();
    // Разобранная фамилия, а не последнее слово: «Марфа Иванова» без «ИФ» — отчество.
    return rel.kinship.trim().toLowerCase().startsWith("мать") && !!bare(k.parent_surname) && bare(rel.parsed?.surname) === bare(k.parent_surname);
  };

  function pickDeceased(hint: PersonHint) {
    picked.current = hint.infant ? null : {
      // Стояло то же самое — наше, только если его и поставил прошлый выбор.
      place: hint.place && (hint.place !== dead.place || hint.place === picked.current?.place) ? hint.place : null,
      rank: hint.rank && (hint.rank !== dead.rank || hint.rank === picked.current?.rank) ? hint.rank : null,
    };
    childPicked.current = hint.infant ? hint.iof.trim() : null;
    pickInto(setDead)(hint);
    const mine = ++pickSeq.current;
    // Выбран конкретный ребёнок (строка «младенец» с родителем) — гадать не
    // нужно: родитель известен из его записи о рождении (Роман 30.09.2026).
    if (hint.infant) {
      const k = hint.infant;
      const wasAuto = autoRel.current;
      const wasPlace = autoPlace.current;
      // Младенец живёт у родителя — его НП. Набранный руками НП не трогается;
      // подставленный прошлым выбором — заменяется (как у родственника).
      // «Подставлено нами» запоминается, только если подстановка была: иначе
      // совпавшее по тексту набранное руками затёрлось бы следующим выбором
      // (ревьюер, 01.10.2026).
      const placeOurs = !dead.place.trim() || (wasPlace !== null && dead.place === wasPlace);
      if (placeOurs) setDead((d) => ({ ...d, place: k.place ?? "" }));
      autoPlace.current = placeOurs ? k.place ?? null : null;
      // Звание младенца — по полу ребёнка из записи о рождении (ошибка из
      // ответа Романа 03.10.2026: «поле „Звание“ … остается пустым»). В его
      // Excel у детей почти всегда так: «сын младенец» 268, «дочь младенец»
      // 253. Набранное руками не трогаем; подставленное прошлым выбором — меняем.
      const babyRank = hint.gender === "М" ? "сын младенец" : hint.gender === "Ж" ? "дочь младенец" : null;
      const rankOurs = !dead.rank.trim() || (autoRank.current !== null && dead.rank === autoRank.current);
      if (rankOurs && babyRank) {
        setDead((d) => ({ ...d, rank: babyRank }));
        autoRank.current = babyRank;
      } else if (!rankOurs) {
        autoRank.current = null;
      }
      const relOurs = relTaken();
      if (!relOurs) {
        autoRel.current = null;
        return;
      }
      if (!k.parent) {
        // Родителя в записи о рождении нет — подставленного раньше убираем.
        if (wasAuto !== null) setRel({ ...NEW_RELATIVE });
        autoRel.current = null;
        return;
      }
      setRel({
        ...NEW_RELATIVE, kinship: k.kin ?? KIN_DEFAULT, iof: k.parent, parsed: null,
        nameSurname: !!k.parent_name_surname, place: k.place ?? "", rank: k.rank ?? "",
      });
      autoRel.current = k.parent;
      autoRelWas.current = { ...NEW_RELATIVE, kinship: k.kin ?? KIN_DEFAULT, place: k.place ?? "", rank: k.rank ?? "" };
      return;
    }
    // Выбрали не младенца — НП, подставленный от родителя прошлого младенца,
    // этому человеку не принадлежит.
    const stalePlace = autoPlace.current;
    if (stalePlace !== null && !hint.place)
      setDead((d) => (d.place === stalePlace ? { ...d, place: "" } : d));
    // То же со званием «сын/дочь младенец» от прошлого выбора (проверяющий 03.10.2026).
    const staleRank = autoRank.current;
    if (staleRank !== null && !hint.rank)
      setDead((d) => (d.rank === staleRank ? { ...d, rank: "" } : d));
    autoPlace.current = null;
    autoRank.current = null;
    invoke<{ iof: string; place: string | null; rank: string | null; births: number; name_surname?: boolean } | null>(
      "birth_father", { iof: hint.iof, year, place: hint.place ? null : placeTyped?.trim() || null })
      .then((f) => {
        if (mine !== pickSeq.current) return;
        const wasAuto = autoRel.current;
        const replaceable = (r: Relative) =>
          (r.iof.trim() === "" && relPlaceFree(r) && !r.rank.trim()
            && (!r.kinship.trim() || r.kinship.trim() === KIN_DEFAULT))
          || (wasAuto !== null && r.iof === wasAuto);
        if (!f || f.births > 1) {
          // Отца не знаем — подставленного прошлым выбором убираем.
          if (wasAuto !== null)
            setRel((r) => (r.iof === wasAuto ? { ...NEW_RELATIVE } : r));
          autoRel.current = null;
          if (f && f.births > 1)
            warn(`В приходе ${f.births} записи о рождении «${hint.iof}»`,
                 "отец не подставлен — выберите его сами, чтобы не записать чужого");
          return;
        }
        setRel((r) => (replaceable(r) ? {
          ...NEW_RELATIVE, kinship: KIN_DEFAULT, iof: f.iof, parsed: null, nameSurname: !!f.name_surname,
          place: f.place ?? "", rank: f.rank ?? "",
        } : r));
        autoRel.current = f.iof;
        autoRelWas.current = { ...NEW_RELATIVE, place: f.place ?? "", rank: f.rank ?? "" };
      })
      .catch((e) => report("Не удалось найти отца по записи о рождении", e));
  }

  async function withParsed<T extends Person>(p: T): Promise<T> {
    // Обрывок имени со звёздочками — «***», обрывок в примечание (Роман
    // 16.10.2026): Ctrl+Enter прямо из поля ухода не даёт.
    const masked = maskFragment(p.iof);
    if (masked) p = { ...p, iof: masked.text, parsed: null, note: appendNote(p.note, masked.note) };
    // Ctrl+Enter прямо из поля ИОФ: до заглавных букв (уход из поля) дело
    // не дошло — ставим их здесь, иначе в базу легло бы «иван петров».
    const iof = titleCase(p.iof);
    if (iof !== p.iof) return { ...p, iof, parsed: await invoke<Parsed>("parse_iof", { text: iof, nameSurname: nameSurnameNow({ ...p, iof }) }) };
    // Разбор — всегда заново, из того текста, что сейчас в поле (Нинель
    // 23.11.2026, п. 9): первая запись после запуска уходила с причтом
    // «только звание» — готовый разбор у персоны был, но не от её ИОФ.
    if (!p.iof.trim()) return p;
    return { ...p, parsed: await invoke<Parsed>("parse_iof", { text: p.iof, nameSurname: nameSurnameNow(p) }) };
  }

  function payload(role: string, order: number, p: Person, extra: Record<string, unknown> = {},
                   gender?: string | null) {
    return {
      role_code: role, sort_order: order,
      surname: p.parsed?.surname ?? null, first_name: p.parsed?.first_name ?? null,
      patronymic: p.parsed?.patronymic ?? null, surname_modern: null,
      first_name_modern: p.parsed?.first_name_modern ?? null,
      patronymic_modern: p.parsed?.patronymic_modern ?? null, maiden_surname: null,
      gender: gender ?? p.parsed?.gender ?? null, rank: p.rank || null,
      confession: p.confession || null, place: p.place || null, note: p.note || null, doc_dropped: docDropped(p),
      uncertain: null, ...extra,
    };
  }

  /** Сохранили раньше, чем место подставилось, — дождаться его. */
  async function burialToSave(): Promise<string> {
    return editingId !== null || burialByHand.current ? burialPlace : burialPending.current;
  }
  // Второй Ctrl+Enter, пока первый ждёт базу, записал бы человека дважды:
  // `busy` встаёт только перед самой записью (ревьюер 23.12.2026).
  const saving = useRef(false);
  async function save() {
    if (saving.current) return;
    saving.current = true;
    try { await saveNow(); } finally { saving.current = false; }
  }
  async function saveNow() {
    // Новый пункт в поле, из которого сохраняют, — сначала его карточка.
    if (await placeCardFirst()) return;
    // Месяц, отложенный на первой цифре дня: Ctrl+Enter прямо из поля дня
    // ухода из поля не даёт — решаем сейчас и пишем решённое.
    const months = autoMonths() ? settle(null) : { eventMonth: deathMonth, riteMonth: burialMonth };
    let d = dead, r = rel, cl = [clergy1, clergy2, clergy3];
    // Ctrl+Enter из ИОФ мужа: дописывание фамилии жене идёт — дождаться и
    // взять умершую с ним (стенд s114).
    if (relLeaving.current) {
      await relLeaving.current;
      await new Promise((ok) => setTimeout(ok, 0));
      d = latestDead.current;
    }
    let c0 = conf;
    const burial = await burialToSave();
    let ws = witCount >= 3 ? [wit1, wit2, wit3] : [wit1, wit2];
    try {
      // Свёрнутый родственник: поля ИОФ на экране нет, разбор мог устареть.
      if (relFolded) r = { ...r, parsed: null };
      if (confFolded) c0 = { ...c0, parsed: null };
      if (witFolded) ws = ws.map((w) => ({ ...w, parsed: null }));
      [d, r] = await Promise.all([withParsed(d), withParsed(r)]) as [Deceased, Relative];
      c0 = await withParsed(c0);
      ws = await Promise.all(ws.map(withParsed));
      cl = await Promise.all(cl.map(withParsed));
    } catch (e) {
      report("Не удалось разобрать имена перед сохранением", e);
      return;
    }
    const named: [string, Person][] = [
      ["умершего", d], ["родственника", r], ["исповедовавшего", c0], ...ws.map((w) => ["свидетеля", w] as [string, Person]),
      ...cl.map((c) => ["причта", c] as [string, Person]),
    ];
    // Без имени сверять нечего — «Имя причта «null»» (п. 164, 16.11.2026).
    const unknown = named.find(([, p]) => p.iof.trim() && p.parsed?.first_name && !p.parsed.known_name);
    if (unknown) {
      warn(`Имя ${unknown[0]} «${unknown[1].parsed?.first_name}» не сверено со справочником`,
           unknown[0] === "причта"
             ? "нажмите «Изменить» у причта и выйдите из поля ИОФ — откроется окно сверки"
             : "выйдите из поля ИОФ — откроется окно сверки и предложит имя из справочника (свёрнутый блок сначала разверните)");
      return;
    }
    // Имя видно в форме, а разбор его потерял (Нинель 23.11.2026, п. 9) —
    // не писать человека «только званием» молча.
    const lost = named.find(([, p]) => nameLost(p.iof, p.parsed));
    if (lost) {
      warn(`Имя ${lost[0]} «${lost[1].iof.trim()}» не разобрано — запись не сохранена`,
           "чтобы имя не пропало, программа остановилась; нажмите сохранение ещё раз");
      return;
    }
    if (!d.iof.trim() && !nameless) {
      warn("Запись пустая", "не заполнено имя умершего; если имени нет в книге — отметьте «личность не установлена»");
      return;
    }
    if (year === null) {
      warn("Не указан год", "год записи стоит в первой строке формы — заполните его один раз, дальше он держится сам");
      root.current?.querySelector<HTMLInputElement>(".row.tight input")?.focus();
      return;
    }
    const wrongYear = ownYearWrong(ownYear, year);
    if (wrongYear) {
      warn("Проверьте год смерти", wrongYear);
      root.current?.querySelector<HTMLInputElement>("[data-own-year-input]")?.focus();
      return;
    }
    // Подставленный месяц убран вместе с открытием года — пустой молча не пишем.
    if (editingId === null && ownYear !== undefined && deathDay !== null && deathMonth === null) {
      warn("Нет месяца смерти", "день и год набраны, а месяц пуст");
      root.current?.querySelectorAll<HTMLInputElement>(".row.wrap input")[1]?.focus();
      return;
    }
    const sex: Sex | null = (d.parsed?.gender as Sex | null | undefined) ?? sexManual;
    // Ctrl+Enter прямо из ИОФ: ухода из поля не было — правило младенца
    // применяем здесь же, итог не зависит от клавиши сохранения.
    const babyRank = babyRankFor(d, sex);
    if (babyRank !== null) d = { ...d, rank: babyRank };
    // Ctrl+Enter из ИОФ родственника: ухода не было — фамилия мужа здесь же.
    {
      const surname = husbandsSurnameFor(d, r, d.parsed ?? null, r.parsed ?? null);
      if (surname) {
        const full = `${d.iof.trim()} ${surname}`, sole = !d.parsed?.patronymic || !!d.nameSurname;
        let parsed: Parsed;
        try {
          parsed = await invoke<Parsed>("parse_iof", { text: full, nameSurname: sole });
        } catch (e) {
          report("Не удалось разобрать имена перед сохранением", e);
          return;
        }
        wifeSurnameDone.current = d.iof.trim();
        d = { ...d, iof: full, nameSurname: sole, parsed };
        setDead((s) => ({ ...s, iof: full, nameSurname: sole, parsed: d.parsed }));
      }
    }
    // И счёт: разбор пола мог ещё не дойти до поля — считаем тем же правилом.
    const auto = editingId === null && !countManual.current ? nextCount(saved, sex)
      // Правка: пол сменили и сразу Ctrl+Enter — номер тем же правилом (п. 92).
      : editingId !== null && !countManual.current && sex && editSex.current && sex !== editSex.current
        ? countOnSexChange(saved, editingId, sex, count) : null;
    const columns = splitCount(auto ?? count, sex);
    if (columns === null) {
      const buttons = root.current?.querySelector<HTMLButtonElement>(".sexpick button");
      if (buttons) {
        setAskSex(true);
        buttons.focus();
      } else {
        // Кнопок нет, пока имя не разобрано (сразу после «Открыть») — сказать.
        warn("Не понять пол умершего", "выйдите из поля ИОФ умершего — появится выбор «мужской / женский»; от пола зависит колонка счёта");
      }
      return;
    }
    const age = parseAge(d.age);
    const persons: ReturnType<typeof payload>[] = [
      payload("deceased", 10, d, {
        age_text: d.age.trim() || null,
        age_years: age?.years ?? null, age_months: age?.months ?? null,
        age_weeks: age?.weeks ?? null, age_days: age?.days ?? null,
        death_cause: d.cause.trim() || null,
      }, sex),
    ];
    // Родственник пишется, только если есть имя: в Excel у 259 из 824 его нет.
    if (r.iof.trim())
      persons.push(payload("deceased_relative", 40, r, { kinship: r.kinship.trim() || null }, kinGender(r.kinship)));
    if (c0.iof.trim() || (editingId !== null && c0.rank.trim())) persons.push(payload("confessor", 50, c0, {}, "М"));
    ws.forEach((w, i) => { if (w.iof.trim()) persons.push(payload(`death_witness${i + 1}`, 60 + i * 10, w)); });
    // Звание без имени (п. 9) пересохранение на правке не стирает — пометка
    // остаётся; в новую запись оно не пишется (ревьюер 23.11.2026).
    cl.forEach((c, i) => { if (c.iof.trim() || (editingId !== null && c.rank.trim())) persons.push(payload(`clergy${i + 1}`, 100 + i * 10, c, {}, "М")); });

    setBusy(true);
    try {
      const done = await invoke<{ id: number; case_id: number; new_case_year: number | null;
                                  fallback_case: boolean; fallback_year: number | null; year_other: string | null }>("entry_save", {
        // Дело (схема 15): новая запись — дело вкладки, правка — своё или
        // выбранное «изменить».
        arch: editingId !== null ? reqsEdit : mkCase.id,
        entry: {
          scan_file: entryScan.forSave(),
          id: editingId, case_id: mkCase.id, section: 3, page,
          no_male: columns.no_male, no_female: columns.no_female,
          event_day: deathDay, event_month: months.eventMonth,
          event_year: eventYearOf(year, months.eventMonth, months.riteMonth, burialNextYear, ownYear),
          rite_day: burialDay, rite_month: months.riteMonth,
          rite_year: year,
          note: null, uncertain: null, burial_place: burial.trim() || null, persons,
        },
      });
      clergyState.bump();
      dismissWarn();
      // Запись без года, а её дело убрано: легла в первое дело прихода — не молча.
      if (done.fallback_case)
        warn("Запись без года привязана к другому делу",
             `дела, с которым работала форма, больше нет — запись легла в дело ${
               done.fallback_year !== null ? `${done.fallback_year} года` : "без года"}; поставьте ей год, и она перейдёт в своё`);
      onSaved(done.case_id);
      if (editingId === null) scanCtx.rowSaved(3);
      // Новая запись — сразу в список: счёт следующей считается по нему, а
      // перечитать список может не удаться (ревьюер 08.10.2026).
      if (editingId === null)
        setSaved((l) => [{ id: done.id, page, no_male: columns.no_male, no_female: columns.no_female,
                           event_day: deathDay, event_month: months.eventMonth, event_year: ownYear ?? null,
                           rite_day: burialDay, rite_month: months.riteMonth, rite_year: year, deceased: d.iof.trim() || null,
                           clergy_noname: false, deceased_gender: sex }, ...l]);
      if (editingId !== null) restoreAfterEdit();
      else next();
      refresh();
    } catch (e) {
      report(editingId ? "Не удалось сохранить изменения" : "Не удалось сохранить запись о смерти", e);
    } finally {
      setBusy(false);
    }
  }

  // Экран «Дело» сохранён с годом — форма встаёт на него; запись, открытую
  // на правку, это не трогает. «Открыть запись» из списка на сверку — сюда же.
  /** Новый год без записей — форма с чистого листа (Роман 16.10.2026): и
   *  сразу, и после правки, прерванной сменой года (проверяющий 19.10.2026). */
  function startFresh(y: number) {
    placedFresh.current = true;
    setPage(null);
    countManual.current = false;
    setCount(1);
    setDeathDay(null);
    setBurialDay(null);
    monthManual.current = false;
    burialMonthManual.current = false;
    monthPending.current = NO_WAIT;
    riteFilled.current = false;
    monthYear.current = y;
    setDeathMonth(1);
    setBurialMonth(1);
    setBurialNextYear(false);
    setOwnYear(undefined);
  }
  useEffect(() => {
    if (!workYear) return;
    // Год сменили в другой форме — эта остаётся, где была (Роман 24.11.2026).
    if (workYear.section !== 3) return;
    // Запись открыта на правку — год у неё свой; новый год дела форма
    // подхватит, когда правка закончится (restoreAfterEdit).
    if (editingId === null) setYear(workYear.year);
    else { yearWhileEditing.current = workYear.year; freshWhileEditing.current = !!workYear.fresh || !!workYear.freshSections?.includes(3); }
    // Год без записей — форма с чистого листа (Роман 16.10.2026).
    // Год без записей в этом разделе — с чистого листа; с записями — со
    // страницы последней из них (долг п. 77).
    const freshHere = workYear.fresh || !!workYear.freshSections?.includes(3);
    if (freshHere && editingId === null) startFresh(workYear.year);
    // Только смена года из формы (`newYear` несёт `freshSections`): «Сохранить
    // дело» на экране «Дело» набранную страницу не трогает (ревьюер 20.10.2026).
    else if (editingId === null && workYear.freshSections) {
      pageFromList.current = true;
      // Год на этой форме уже тот (его сменили здесь же): список сам не
      // перечитается — перечитать, чтобы взять страницу.
      if (workYear.year === year) refresh();
    }
  }, [workYear?.n]);
  useEffect(() => {
    if (!openReq || openReq.section !== 3) return;
    void openEntry(openReq.id);
    // Запрос исполнен — снять: форма, созданная заново при смене дела, не
    // открывала бы эту запись снова (Олег 22.12.2026, п. 210).
    onOpened?.();
  }, [openReq?.n]);

  // Несохранённое — для смены прихода: окно «Приходы» не даст потерять молча.
  useEffect(() => {
    setDirty("Смерти", formDirty() || editingId !== null);
    return () => setDirty("Смерти", false);
  });
  // «Очистить» в окне «Приходы» (Роман 03.11.2026): правка — как «Отменить»,
  // новая запись — как «следующая».
  useEffect(() => {
    setClearer("Смерти", () => { notFromReview(); if (editingId !== null) cancelEdit(); else next(); });
    return () => setClearer("Смерти", null);
  });

  function formDirty(): boolean {
    // День — тоже набранное, как в рождениях и браках (до 10.10.2026 здесь
    // его не было: «Открыть» из поиска молча стирало набранный день смерти).
    return [dead, rel, conf, wit1, wit2, wit3].some((p) => p.iof.trim() || p.place.trim() || p.rank.trim())
      || dead.cause.trim().length > 0 || dead.age.trim().length > 0 || nameless
      || deathDay !== null || burialDay !== null || ownYear !== undefined || (burialByHand.current && burialPlace.trim().length > 0);
  }

  async function openEntry(id: number) {
    if (editingId !== null && editingId !== id) {
      warn("Сначала сохраните изменения или нажмите «Отменить»", "открыта другая запись — её правки иначе пропадут");
      return;
    }
    if (editingId === null && formDirty()) {
      warn("Сначала сохраните или очистите набранное",
           "открыть запись для правки можно только с пустой формы — иначе набранное пропадёт");
      return;
    }
    try {
      const e = await invoke<EntryFull>("entry_load", { id });
      nextTurn();
      childPicked.current = null;
      pickSeq.current++;
      autoRel.current = null;
      autoPlace.current = null;
    autoRank.current = null;
    picked.current = null;
      if (editingId === null)
        beforeEdit.current = { ...workNow.current, byHand: burialByHand.current };
      const iof = (m: MentionOut) => [m.first_name, m.patronymic, m.surname].filter(Boolean).join(" ");
      const person = (m: MentionOut | undefined, base: Person): Person =>
        m ? { ...base, iof: iof(m), parsed: null, nameSurname: nameSurnameOf(m), place: m.place ?? "", rank: m.rank ?? "",
              confession: m.confession ?? "", note: m.note ?? "" } : { ...base, note: "" };
      const by = (role: string) => e.persons.find((m) => m.role_code === role);
      const dm = by("deceased");
      const rm = by("deceased_relative");
      setPage(e.page);
      setCount(e.no_male ?? e.no_female ?? null);
      countManual.current = false;
      // Пол при открытии — у человека, колонка номера — только без него (проверяющий 07.12).
      editSex.current = ((dm?.gender as Sex | null | undefined) ?? null) ?? columnSex(e);
      setDeathDay(e.event_day); setDeathMonth(e.event_month);
      setBurialDay(e.rite_day); setBurialMonth(e.rite_month);
      setBurialNextYear(prevYearOf(e));
      setOwnYear(ownYearOf(e));
      // Год формы — год книги, то есть год погребения.
      if ((e.rite_year ?? e.event_year) !== null) setYear(e.rite_year ?? e.event_year);
      deadGone.disarm();
      confGone.disarm();
      setDead({ ...person(dm, NEW_DECEASED), cause: dm?.death_cause ?? "", age: dm?.age_text ?? "" });
      setRankCleared(false);
      setNameless(!!dm && !iof(dm));
      setSexManual((dm?.gender as Sex | null | undefined) ?? null);
      setAskSex(false);
      setRel({ ...person(rm, NEW_RELATIVE), kinship: rm ? rm.kinship ?? "" : KIN_DEFAULT });
      setConf(person(by("confessor"), EMPTY_PERSON));
      setBurialPlace(e.burial_place ?? "");
      setWit1(person(by("death_witness1"), EMPTY_PERSON));
      setWit2(person(by("death_witness2"), EMPTY_PERSON));
      setWit3(person(by("death_witness3"), EMPTY_PERSON));
      setWitCount(by("death_witness3") ? 3 : 2);
      clergyState.open([person(by("clergy1"), EMPTY_PERSON), person(by("clergy2"), EMPTY_PERSON),
                        person(by("clergy3"), EMPTY_PERSON)]);
      setEditingId(e.id);
      // Пустое «Прим.» прошлой записи не остаётся открытым (ревьюер 21.12.2026).
      setDeadNoteClose((n) => n + 1);
      // После того как запись встала в форму: при ошибке выше «свой» файл
      // остался бы от записи, которая так и не открылась.
      entryScan.opened(e.scan_file ?? null, e.rite_year ?? e.event_year ?? null, e.arch ?? null);
      window.scrollTo({ top: 0 });
      // В день смерти, а не в «Счёт»: счёт теперь вне обхода клавишами.
      dayField.current?.focus();
    } catch (err) {
      report("Не удалось открыть запись о смерти", err);
    }
  }

  /** Что за запись — для вопроса «Удалить запись?» (11.11.2026). */
  function deletedWhat(): string {
    const e = saved.find((x) => x.id === editingId);
    if (!e) return "смерть";
    const no = e.no_male ?? ("no_female" in e ? (e as { no_female: number | null }).no_female : null);
    return ["смерть", e.page ? `стр. ${e.page}` : "", no !== null ? `№ ${no}` : "", (e.deceased) || ""].filter(Boolean).join(", ");
  }

  /** «Отменить» правку: и жёлтый отказ, просивший её закончить, больше не нужен (п. 210). */
  function cancelEdit() {
    dismissWarn();
    restoreAfterEdit();
  }
  useEscCancel(root, editingId, cancelEdit);
  function restoreAfterEdit() {
    const ended = editingId;
    const b = beforeEdit.current;
    beforeEdit.current = null;
    entryScan.closed();
    setEditingId(null);
    next();
    if (b) {
      setPage(b.page); setCount(b.count); setYear(yearWhileEditing.current ?? b.year);
      setDeathMonth(b.deathMonth); setBurialMonth(b.burialMonth);
      setBurialPlace(b.burialPlace); burialByHand.current = b.byHand;
    }
    if (b && freshWhileEditing.current && yearWhileEditing.current !== null) startFresh(yearWhileEditing.current);
    freshWhileEditing.current = false;
    yearWhileEditing.current = null;
    clergyState.close();
    // Запись открыта из «Списка на сверку…» — назад к нему (п. 110).
    editEnded(ended);
  }

  /** Следующая запись: страница, год, счёт, месяцы и причт остаются. */
  function next() {
    deadGone.arm(latestDead.current.iof);
    confGone.arm(conf.iof);
    nextTurn();
    childPicked.current = null;
    setDeadNoteClose((n) => n + 1);
    pickSeq.current++;
    autoRel.current = null;
    autoPlace.current = null;
    autoRank.current = null;
    picked.current = null;
    wifeSurnameDone.current = null; // следующая «Мария Иванова» — с фамилией своего мужа (проверяющий 30.11.2026)
    relPlaceManual.current = false;
    rankManual.current = false;
    countManual.current = false;
    monthManual.current = false;
    burialMonthManual.current = false;
    monthPending.current = NO_WAIT;
    riteFilled.current = false;
    setBurialNextYear(false);
    if (ownYear !== undefined) {
      const rite = monthsNow.current.riteMonth;
      setDeathMonth(rite);
      // Уход из дня обряда ниже (фокус — в первое поле) решал бы по дням сохранённой записи.
      monthsNow.current = { eventDay: null, eventMonth: rite, riteDay: null, riteMonth: rite };
    }
    setOwnYear(undefined);
    setDead({ ...NEW_DECEASED });
    setRankCleared(false);
    setNameless(false);
    setRel({ ...NEW_RELATIVE });
    setConf({ ...EMPTY_PERSON });
    burialByHand.current = false;
    setBurialPlace("");
    setBurialTurn((n) => n + 1);
    setWit1({ ...EMPTY_PERSON });
    setWit2({ ...EMPTY_PERSON });
    setWit3({ ...EMPTY_PERSON });
    setWitCount(2);
    setSexManual(null);
    setAskSex(false);
    setDeathDay(null);
    setBurialDay(null);
    dayField.current?.focus();
    dayField.current?.select();
  }

  function hotkeys(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !busy) {
      e.preventDefault();
      void save();
    }
  }

  const parsedSex = nameless ? undefined : dead.parsed?.gender as Sex | null | undefined;

  /** Флажок «личность не установлена»: ИОФ и подставленный по нему отец уходят. */
  function changeNameless(v: boolean) {
    setNameless(v);
    if (!v) return;
    pickSeq.current++;
    setDead((s) => ({ ...s, iof: "", parsed: null }));
    const wasAuto = autoRel.current;
    if (wasAuto !== null) setRel((r) => (r.iof === wasAuto ? { ...NEW_RELATIVE } : r));
    autoRel.current = null;
    autoPlace.current = null;
    autoRank.current = null;
    picked.current = null;
  }

  // --- «Незаконнорожденный» у умершего (Роман 12.11.2026) ---
  // Как в «Рождениях»: флажок пишет пометку в примечание — здесь в «Прим.»
  // умершего (у записи о смерти своего примечания нет); отмечен, если
  // пометка там есть. Пол — по имени, без имени — по выбранному руками.
  const ILLEGIT = /^незаконнорожденн(ый|ая)$/i;
  const deadNoteParts = (dead.note ?? "").split(";").map((t) => t.trim()).filter(Boolean);
  const illegitimate = deadNoteParts.some((t) => ILLEGIT.test(t));
  // Флажок отмечен и при открытом пустом «Прим.» умершего (п. 208, Роман
  // 21.12.2026): стёрли пометку, чтобы написать своё, — поле осталось, и
  // флажок тоже. Своё примечание без пометки — флажок снят (ревьюер).
  const [deadNoteShown, setDeadNoteShown] = useState(false);
  const [deadNoteClose, setDeadNoteClose] = useState(0);
  // Флажок = «Прим.» умершего открыто (Роман 21.12.2026, п. 208); снятие
  // закрывает поле, своё примечание — после вопроса.
  async function setIllegitimate(on: boolean) {
    if (on) {
      setDead((d) => {
        const rest = (d.note ?? "").split(";").map((t) => t.trim()).filter((t) => t && !ILLEGIT.test(t));
        return { ...d, note: [...rest, deadSex === "Ж" ? "незаконнорожденная" : "незаконнорожденный"].join("; ") };
      });
      return;
    }
    const rest = deadNoteParts.filter((t) => !ILLEGIT.test(t));
    if (rest.length && !(await ask(`Убрать примечание «${rest.join("; ")}»?`, { yes: "Убрать" }))) return;
    setDead((d) => ({ ...d, note: "" }));
    setDeadNoteClose((n) => n + 1);
  }
  // Пометка следует за полом: флажок поставили до имени, потом набрали
  // «Мария» — «незаконнорожденная». Запись на правке не трогаем.
  useEffect(() => {
    if (editingId === null && illegitimate && deadSex) void setIllegitimate(true);
  }, [deadSex]);
  const illegitBox = (
    <label className="unknownbox" title="Открывает «Прим.» умершего с пометкой «незаконнорожденный» — её можно стереть и написать своё примечание">
      <input type="checkbox" checked={illegitimate || deadNoteShown} tabIndex={-1} data-illegitimate
             onChange={(e) => void setIllegitimate(e.target.checked)} />
      незаконнорожд./прим.
    </label>
  );

  const namelessBox = (
    <label className="unknownbox" title="Имени в книге нет — запись сохранится без ИОФ">
      {/* Вне обхода Tab: нужен редко, мышью (Роман 03.10.2026). */}
      <input type="checkbox" checked={nameless} tabIndex={-1}
             onChange={(e) => changeNameless(e.target.checked)}
             onKeyDown={(e) => {
               // Не data-field: иначе Enter заходил бы на флажок в каждой записи.
               // Enter с флажка — в первое поле блока (НП или ИОФ).
               if (e.key === "Enter") {
                 e.preventDefault();
                 e.currentTarget.closest("section")?.querySelector<HTMLInputElement>("input[data-field]")?.focus();
               }
             }} />
      личность не установлена
    </label>
  );
  const ageParsed = parseAge(dead.age);

  const deadExtra = (
    <>
      <div className="field">
        <label title="Как в книге: 5, 3 мес, 2 нед, 1,5 мес, 5 дней">Возраст</label>
        <div className="fieldbody">
          <input data-field className="age" value={dead.age} autoComplete="off" spellCheck={false}
                 title="Как в книге: 5 (лет), 3 мес, 2 нед, 1,5 мес, 5 дней"
                 onChange={(e) => setDead((s) => ({ ...s, age: e.target.value }))}
                 onBlur={() => void deadLeft()}
                 onKeyDown={(e) => {
                   // Ctrl+Enter — сохранение, а не переход к полю: переход
                   // запускал правило ухода параллельно сохранению, и звание
                   // младенца при «13» сохранялось (проверяющий 11.11.2026).
                   if (e.ctrlKey || e.metaKey) return;
                   if (e.key === "Enter" || e.key === "ArrowDown") {
                     e.preventDefault();
                     focusNextField(e.currentTarget, e.shiftKey && e.key === "Enter" ? -1 : 1);
                   } else if (e.key === "ArrowUp") {
                     e.preventDefault();
                     focusNextField(e.currentTarget, -1);
                   }
                 }} />
          {dead.age.trim() && !ageParsed && (
            <div className="fieldhint">не разобрано — сохранится как написано</div>
          )}
        </div>
      </div>
      <Suggest label="Причина" kind="death_cause" value={dead.cause} browse
               onChange={(cause) => setDead((s) => ({ ...s, cause }))} />
      {/* Запасной выбор пола (п. 120): пока имя не сверено, пол спросит окно. */}
      {(nameless || (dead.iof.trim() && dead.parsed && (dead.parsed.known_name || dead.parsed.name_missing) && !parsedSex)) && (
        <div className="field sexline">
          <label>Пол</label>
          <div className={"fieldbody sexpick" + (askSex ? " ask" : "")}>
            <button type="button" className={sexManual === "М" ? "on" : ""}
                    onClick={() => { setSexManual("М"); setAskSex(false); }}>мужской</button>
            <button type="button" className={sexManual === "Ж" ? "on" : ""}
                    onClick={() => { setSexManual("Ж"); setAskSex(false); }}>женский</button>
            <span className="fieldhint">
              {askSex
                ? "Не сохранено: выберите пол — от него зависит колонка счёта"
                : nameless ? "от пола зависит колонка счёта"
                : "имени нет в словаре — от пола зависит колонка счёта"}
            </span>
          </div>
        </div>
      )}
    </>
  );

  const common = { placeDefaults, onPlaceRenamed: renamePlace, rankKind: "rank" as const };
  // Сворачиваемый блок (Роман 03.10.2026): помнится в приходе. Умерший не
  // сворачивается — без него записи нет.
  const [relFolded, foldRel] = useFold("death_relative", "Родственник");
  // Свидетели — изначально свёрнуты: в записях конца XIX века их нет (Роман
  // 06.11.2026: «по умолчанию эти поля должны быть свёрнуты»).
  const [witFolded, foldWit] = useFold("death_witnesses", "Свидетели", true);
  // Изначально свёрнуты и эти: набирают их не все (п. 113).
  const [confFolded, foldConf] = useFold(CONFESSOR_FOLD, "Кто исповедовал", true);
  const [burialFolded, foldBurial] = useFold("death_burial_place", "Где погребён", true);

  // Строки «Набрано» перерисовываются, только когда изменились они сами, а не
  // на каждую букву в форме: на старом компьютере набор отставал тем больше,
  // чем больше набрано (Олег 30.12.2026, п. 279).
  const openLatest = useRef(openEntry);
  openLatest.current = openEntry;
  const savedRows = useMemo(() => shown.map((e) => (
      <tr key={e.id} className={[rowSexClass(e, e.deceased_gender), e.id === editingId ? "editing" : ""].filter(Boolean).join(" ")}>
        <td>
          {e.no_male !== null ? `№ м. ${e.no_male}` : e.no_female !== null ? `№ ж. ${e.no_female}` : "без №"}
          {" · "}{dayMonth(e.event_day, e.event_month)}{ownYearOf(e) !== undefined && `.${ownYearOf(e)}`} · {e.deceased || "личность не установлена"}
          {/* Младенец (умерший без отчества) — с родителем, как в «Рождениях»
              (Роман 30.11.2026); родителя без отчества у умершего отдаёт запрос. */}
          {e.deceased_parent && e.deceased && <span className="sub"> · {e.deceased_parent}</span>}
        </td>
        <td>стр. {e.page ?? "—"}</td>
        <td>
          <button type="button" className="linkish" onClick={() => { notFromReview(); void openLatest.current(e.id); }}>
            {e.clergy_noname ? "Открыть — причт без имени" : "Открыть"}
          </button>
          <ScanLink file={e.scan_file} year={e.rite_year ?? e.event_year ?? null} />
        </td>
      </tr>
  )), [shown, editingId]);

  return (
    <FormYear.Provider value={year}>
    <FormNew.Provider value={editingId === null}>
    <FormTurn.Provider value={turn}>
    <div onKeyDown={hotkeys} ref={root} className="death formroot" data-form-name="Смерти">
      {/* Предохранитель «забытая страница» (Роман 07.10.2026): не останавливает
          набор и пропадает сам, когда страницу сменили. */}
      {pageGuard && (
        <div className="pagewarn" data-page-guard>
          <b>Вы не забыли сменить номер страницы?</b> На странице «{page}» уже записей: {pageGuard.onPage},
          обычно — около {Math.round(pageGuard.usual)}.
        </div>
      )}
      {editingId !== null && (
        <div className="editbar">
          <b>Правка записи</b> — сохранённая запись о смерти открыта в форме. «Сохранить
          изменения» перепишет её; «Отменить» оставит как была.
          {entryScan.bar}
          {editingId !== null && <EntryCase entryId={editingId} value={reqsEdit} onChange={setReqsEdit} />}
          <button type="button" className="toggle" onClick={cancelEdit}>Отменить (Esc)</button>
        </div>
      )}
      <section>
        <div className="row tight">
          <NumberField label="Год" value={year} onChange={(v) => yearHand.byHand(v, setYear)} min={1700} max={1930} noEmptyStep
                       onLeave={yearHand.leave} />
          <PageField label="Стр." value={page} onChange={setPage} />
          {/* Вне обхода клавишами: счёт ставится сам, по полу умершего (Роман
              08.10.2026). Мышью и кнопками «+/−» поправить можно. */}
          <NumberField label="Счёт" note={isThrough(saved) ? "сквозной" : null} noteTitle={THROUGH_TITLE}
                       value={count} onChange={typeCount} min={1} inputRef={countField} noTab />
        </div>
        {entryScan.pageHint(page)}
        <div className="row wrap">
          <NumberField label="Смерть, день" value={deathDay} onChange={typeDeathDay} min={1} max={31} inputRef={dayField} />
          <OwnYearLink value={ownYear} title="Другой год смерти — если он написан в книге" onChange={changeOwnYear} />
          {/* Месяцы ставятся сами и стоят вне обхода клавишами, как «Счёт» (Роман
              12.10.2026). Пустой месяц — у первой записи книги — в обходе
              остаётся: иначе до него только мышью. */}
          <NumberField label="месяц" value={deathMonth} onChange={changeDeathMonth} min={1} max={12}
                       noTab={deathMonth !== null} auto={monthAuto().event} />
          <OwnYearField label="Год смерти" value={ownYear} bookYear={year} onChange={changeOwnYear} />
          <NumberField label="Погреб., день" onLeave={leaveDay} value={burialDay} onChange={typeBurialDay} min={1} max={31} />
          <NumberField label="месяц" value={burialMonth} onChange={typeBurialMonth} min={1} max={12}
                       noTab={burialMonth !== null} auto={monthAuto().rite} />
        </div>
        {ownYear === undefined && <NextYear eventMonth={deathMonth} riteMonth={burialMonth} year={year} rite="погребение"
                  checked={burialNextYear} onChange={setBurialNextYear} />}
      </section>

      <div className="cols">
        <PersonBlock title="Умерший" person={dead}
                     onChange={(p) => {
                       // Умерший, ушедший с сохранённой записью, не возвращается
                       // запоздавшей правкой блока (п. 45, `staleguard.ts`).
                       if (deadGone.drop(p.iof)) return;
                       // Звание тронуто руками — правило младенца больше не вмешивается.
                       const prev = latestDead.current;
                       if (p.rank !== prev.rank) { rankManual.current = true; setRankCleared(false); }
                       // Блок отдаёт персону целиком, а звание и НП форма могла
                       // только что подставить сама (ещё до перерисовки): то, что
                       // блок не менял, берём из текущего состояния, а не из его
                       // копии — иначе ответ разбора имени затёр бы подставленное.
                       setDead((s) => ({
                         ...s, ...p,
                         rank: p.rank === prev.rank ? s.rank : p.rank,
                         place: p.place === prev.place ? s.place : p.place,
                       }));
                     }}
                     onIofLeave={() => void deadLeft()}
                     gender={parsedSex ?? sexManual ?? undefined}
                     genderGuessed={!!parsedSex}
                     onPickPerson={pickDeceased} motherInForm={motherInForm} preferInfant infantRows infantYear={year}
                     // НП, который программа сама подставила от родителя прошлого
                     // выбора, список не сужает: выбрали не ту «Евдокию» — нужная
                     // из другой деревни должна остаться в списке (ревьюер 03.10.2026).
                     infantPlace={placeTyped}
                     {...common} extra={deadExtra}
                     // Полное ИОФ младенца по родственнику «отец» — только показ.
                     modernOverride={fullDead ?? fullByMother}
                     noIof={nameless} titleAfter={<>{illegitBox}{namelessBox}</>} noNoteLink rankAuto={rankCleared}
                     onNoteShown={setDeadNoteShown} noteClose={deadNoteClose} />
        {relFolded && (
          <FoldLine block="death_relative" title="Родственник" summary={foldSummary([rel])} onOpen={() => foldRel(false)} />
        )}
        <PersonBlock hidden={relFolded} title="Родственник" person={rel}
                     titleAfter={<FoldLink block="death_relative" onFold={() => foldRel(true)} />}
                     onChange={(p) => {
                       // НП родственника, набранный руками, от умершего больше не подменяется.
                       if (p.place !== rel.place) relPlaceManual.current = p.place !== "";
                       setRel((s) => ({ ...s, ...p }));
                     }}
                     gender={kinGender(rel.kinship)} onPickPerson={pickInto(setRel)} {...common}
                     onIofLeave={relLeftNow}
                     // Звание само — как отцу в «Рождениях» (Олег 30.11.2026, п. 48).
                     defaultRank={editingId === null ? "deceased" : undefined}
                     before={
                       <Suggest label="Родство" kind="kinship" value={rel.kinship} browse skipFilled
                                onChange={(kinship) => setRel((s) => ({ ...s, kinship }))} />
                     } />
      </div>

      {/* Порядок блоков один и тот же, свёрнуты они или нет; соседние
          свёрнутые строки встают в ряд, сколько помещается (п. 113). */}
      <div className="foldrow">
        {confFolded && (
          <FoldLine block={CONFESSOR_FOLD} title="Кто исповедовал" summary={foldSummary([conf])} onOpen={() => foldConf(false)} />
        )}
        <ConfessorBlock person={conf} onChange={(p) => { if (!confGone.drop(p.iof)) setConf(p); }}
                        onPick={(p) => { confGone.disarm(); setConf(p); }} onTyped={() => confGone.disarm()}
                        clergy={[clergy1, clergy2, clergy3]}
                        reloadKey={clergyState.savedTimes} hidden={confFolded} onFold={() => foldConf(true)} />
        {burialFolded && (
          <FoldLine block="death_burial_place" title="Где погребён" summary={burialPlace.trim()} onOpen={() => foldBurial(false)} />
        )}
        <section className="person burialplace" hidden={burialFolded} data-burial-place>
          <Suggest label="Где погребён" kind="burial_place" value={burialPlace} browse onChange={typeBurial} />
          <label className="unknownbox autorank"
                 title="Включено — в новую запись сразу вписывается самое частое место погребения этого дела">
            <input type="checkbox" checked={autoBurial} tabIndex={-1} data-auto-burial
                   onChange={(e) => setAutoBurial(e.target.checked)} />
            само
          </label>
          <FoldLink block="death_burial_place" onFold={() => foldBurial(true)} />
        </section>
        {witFolded && (
          <FoldLine block="death_witnesses" title="Свидетели" summary={foldSummary([wit1, wit2, wit3])} onOpen={() => foldWit(false)} />
        )}
        <div className="cols" hidden={witFolded} data-death-witnesses>
          {([[wit1, setWit1], [wit2, setWit2], [wit3, setWit3]] as const).slice(0, witCount).map(([w, set], i) => (
            <PersonBlock key={i} title={`Свидетель ${i + 1}`} person={w}
                         onChange={(p) => set((s) => ({ ...s, ...p }))}
                         onPickPerson={pickInto(set)} {...common}
                         titleAfter={i === 0 ? <FoldLink block="death_witnesses" onFold={() => foldWit(true)} /> : undefined} />
          ))}
        </div>
        {witCount < 3 && (
          <div className="addrow" hidden={witFolded}>
            <button type="button" className="toggle" data-add-death-witness onClick={() => setWitCount(3)}>
              Добавить свидетеля
            </button>
          </div>
        )}
      </div>
      <ClergyBlock
        people={[clergy1, clergy2, clergy3]}
        onChange={(i, p) => clergyState.setAt(i, p)}
        reloadKey={clergyState.savedTimes}
      />

      <div className={editingId !== null ? "savebar editing" : "savebar"}>
        <button className="primary" data-save onClick={save} disabled={busy} title={SAVE_KEY}>
          {busy ? "Сохраняю…" : editingId !== null ? "Сохранить изменения" : "Сохранить и следующая"}
          <span className="kbd">{SAVE_KEY}</span>
        </button>
        {editingId !== null && (
          <DeleteEntry id={editingId} what={deletedWhat()}
                       onDeleted={() => { restoreAfterEdit(); refresh(); onSaved(mkCase.id); }} />
        )}
      </div>

      {saved.length > 0 && (
        <section>
          <h2 className="savedhead"><span>Набрано смертей: {saved.length}{year !== null && <span className="ofyear"> — за {year} год</span>}</span>
            <EntryOrderToggle byBook={byBook} onChange={setByBook} /></h2>
          <CountGaps saved={saved} who={{ М: "Мужчины", Ж: "Женщины" }} onOpen={(id) => { if (id === editingId) return; notFromReview(); void openEntry(id); }} />
          <p className="hint">Нажмите «Открыть», чтобы поправить запись. Форма при этом должна быть пустой.</p>
          <table className="facts saved" ref={savedList}>
            <tbody>
              {savedRows}
            </tbody>
          </table>
        </section>
      )}
    </div>
    </FormTurn.Provider>
    </FormNew.Provider>
    </FormYear.Provider>
  );
}

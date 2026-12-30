import CountGaps from "./CountGaps";
import DeleteEntry from "./DeleteEntry";
import { FormTurn, useFormTurn } from "./formturn";
import { FormNew, FormYear } from "./formyear";
import { EntryCase } from "./cases";
import { SAVE_KEY } from "./keys";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScanLink, useEntryScan, useScan } from "./scan";
import { invoke } from "@tauri-apps/api/core";
import IofField, { type Parsed, type PersonHint, type Wife } from "./IofField";
import PersonBlock, { docDropped, EMPTY_PERSON, usePlaceRenamed, appendNote, markDocNotes, staleDocNotes, type DocFor, type Person, nameSurnameNow, nameSurnameOf } from "./PersonBlock";
import { focusNextField } from "./focus";
import NumberField from "./NumberField";
import PageField from "./PageField";
import ClergyBlock from "./ClergyBlock";
import NextYear from "./NextYear";
import { OwnYearField, OwnYearLink } from "./OwnYear";
import { useFormClergy } from "./clergy";
import { columnSex, countOnSexChange, eventYearOf, isThrough, nextCount, nextEventMonth, ownYearOf, ownYearWrong, prevYearOf, riteBeforeEvent, rowSexClass, splitCount, THROUGH_TITLE, type OwnYear as OwnYearValue, type Sex } from "./count";
import { knownPages, pageOverflow, turnPage } from "./page";
import { bookMonth, eventMonthFrom, followEvent, monthOnYearChange, NO_WAIT, settleMonths } from "./month";
import { placeCardFirst } from "./placefield";
import { AUTO_RANK_GODPARENT, useParishFlag } from "./flags";
import { dismissWarn, report, warn } from "./errors";
import { setClearer, setDirty } from "./dirty";
import { editEnded, notFromReview } from "./reviewback";
import { useEscCancel } from "./editesc";
import { ask } from "./ask";
import { feminineSurname, husbandSurnameUsable, masculineSurname, maskFragment, wifeWithHusbandSurname, nameLost, rankForRole, titleCase, dayMonth } from "./names";
import type { FormProps } from "./formprops";
import { useFillDown } from "./fill";
import { useNewYear } from "./newyear";
import { FoldLine, FoldLink, foldSummary, useFold } from "./Fold";
import Suggest from "./Suggest";
import { EntryOrderToggle, shownOrder, useEntryOrder } from "./entryorder";
import { kinExtra, kinFilled, kinOf, kinOfBirth, kinPlace, kinSex, NEW_KIN, withKinPlace, type Kin } from "./kin";
import { useFullIof } from "./FullIof";
import { staleGuard } from "./staleguard";

/**
 * Форма ввода записи о рождении.
 *
 * ПОРЯДОК ПОЛЕЙ ВЗЯТ ИЗ ФОРМЫ ВВОДА EXCEL, лист «МК Ввод» при Части = 1:
 *
 *   Стр., Счёт родившихся, День рождения, Месяц рождения,
 *   День крещения, Месяц крещения, ребёнок,
 *   отец (ИОФ, НП, Звание, Вероисповедания, Прим.),
 *   мать (ИОФ, НП, Звание, Вероисповедания, Прим., Девичья фамилия),
 *   восприемник 1 (ИОФ, НП, Звание, Прим.),
 *   восприемник 2 (ИОФ, НП, Звание, Прим.)
 *
 * Это ключевое требование заказчика: работа не будет принята, если порядок
 * отличается. Прежняя попытка выстроить поля «по порядку чтения записи»
 * (НП, звание, ИОФ) отвергнута 17.08.2026.
 *
 * Счёт — одно поле, как в Excel. Разделение на «счёт М» и «счёт Ж» было
 * нашей самодеятельностью, заказчик просил вернуть одно. С 08.10.2026 поле
 * заполняется само — следующим номером по полу ребёнка (count.ts, nextCount),
 * и клавиши перехода его обходят.
 *
 * МАТЬ ЗАПОЛНЯЕТСЯ САМА: населённый пункт наследуется от отца, звание —
 * «законная жена его». На 294 записях его работы совпадение 292 и 293 раза
 * соответственно. Проверено на сборке 14.08: править не приходилось ни разу.
 */

const MOTHER_RANK = "законная жена его";

// В работе Романа по Борисоглебскому приходу вероисповедание родителей стоит
// «православного» во всех 4885 упоминаниях. Заказчик 24.08.2026:
// «вероисповедания должно быть по-умолчанию заполнено». Поле остаётся
// обычным — исправить можно всегда.
const CONFESSION = "православного";

const NEW_FATHER = { ...EMPTY_PERSON, confession: CONFESSION };
// Звание матери не с самого начала, а когда появится отец: в записи без
// отца (незаконнорождённые) «законная жена его» и НП приходилось стирать
// (Роман, приоритет № 3 от 23.09.2026). Подстановка — в setFather.
const NEW_MOTHER = { ...EMPTY_PERSON, confession: CONFESSION };

/** Тот же отец в поле: регистр, конечный «ъ» и пробелы не в счёт; к прежнему
 *  ИОФ дописали слово (фамилию) — тоже он (п. 215). */
const sameFather = (was: string, now: string): boolean => {
  const plain = (s: string) => s.trim().toLowerCase().split(/\s+/).map((w) => w.replace(/ъ$/, "")).join(" ");
  const a = plain(was), b = plain(now);
  return b === a || b.startsWith(`${a} `);
};

type Brief = {
  scan_file?: string | null;
  /** Место в порядке книги (задача 19, `book_order`). */
  book?: number;
  id: number;
  page: string | null;
  no_male: number | null;
  no_female: number | null;
  event_day: number | null;
  event_month: number | null;
  event_year: number | null;
  rite_day?: number | null;
  rite_month: number | null;
  rite_year: number | null;
  child: string | null;
  father: string | null;
  clergy_noname: boolean;
};

type PersonPayload = {
  role_code: string;
  sort_order: number;
  surname: string | null;
  first_name: string | null;
  patronymic: string | null;
  surname_modern: string | null;
  first_name_modern: string | null;
  patronymic_modern: string | null;
  maiden_surname: string | null;
  gender: string | null;
  rank: string | null;
  confession: string | null;
  place: string | null;
  note: string | null;
  /** Пометку из памяти стёрли руками (п. 115). */
  doc_dropped?: boolean;
  uncertain: string | null;
  /** Родственник восприемника или родителя (задача 7). */
  kinship?: string | null;
  kin_of?: string | null;
};

export default function BirthForm({ mkCase, onSaved, workYear, openReq, onOpened, onNewYear, onYear }: FormProps) {
  // Год на форме сменили на год без записей — форма встаёт на него с
  // (с 24.11.2026 — только эта форма, другие стоят, где были; Роман)
  // чистого листа, а если у года нет папки сканов — окно выбора папки
  // (Роман 19.10.2026, спека 2026-10-19-oshibki-svyazej-i-dovodka, Ж2.7).
  const scanCtx = useScan();
  const savedList = useRef<HTMLTableElement>(null);
  // Страница — текст: «938об-939» (заказчик 21.09.2026), в базе колонка TEXT.
  const [page, setPage] = useState<string | null>(null);
  // Год — на форме, а не только в деле: «он меняется в процессе индексации»
  // (заказчик 21.09.2026). Начинается с года дела, дальше держится между
  // записями, как страница, и восстанавливается после перезапуска.
  const [year, setYear] = useState<number | null>(mkCase.year ?? null);
  const [count, setCount] = useState<number | null>(null);
  const [birthDay, setBirthDay] = useState<number | null>(null);
  const [birthMonth, setBirthMonth] = useState<number | null>(null);
  const [riteDay, setRiteDay] = useState<number | null>(null);
  const [riteMonth, setRiteMonth] = useState<number | null>(null);
  // Крещение в следующем году — отмечает человек (NextYear.tsx).
  const [riteNextYear, setRiteNextYear] = useState(false);
  // Свой год рождения — «другой год» (OwnYear.tsx, п. 262).
  const [ownYear, setOwnYear] = useState<OwnYearValue>(undefined);
  /** Месяц рождения, набранный руками. */
  function changeBirthMonth(v: number | null) {
    monthManual.current = true;
    setBirthMonth(v);
    // Месяц обряда за ним не идёт (Роман 12.10.2026: «если я вручную меняю
    // месяц рождения (например, ребенок родился в конце предыдущего месяца),
    // то месяц крещения при этом не должен меняться автоматически вслед за
    // ним»). Два исключения: пустой месяц обряда заполняется (первая запись
    // книги), и обряд не остаётся раньше события — месяц события подняли выше
    // месяца обряда, значит, перешли к другому месяцу книги.
    const was = monthsNow.current.riteMonth;
    // Свой год (п. 262): месяц события к книге не относится, обряд за ним не идёт.
    const follow = autoMonths() && !riteMonthManual.current && ownYear === undefined;
    if (follow && was === null) riteFilled.current = true;
    const next = followEvent(was, v, follow, riteFilled.current);
    // Обряд перешёл вслед за событием — это решение человека: правило по дню
    // обряда его уже не отменяет. Заполнение пустого — не решение.
    if (was !== null && next !== was && !riteFilled.current) riteMonthManual.current = true;
    setRiteMonth(next);
  }
  // --- Месяц сам (Роман 09.10.2026, month.ts) ---
  // День крещения меньше, чем в последней записи года, — следующий месяц;
  // день рождения больше дня крещения — рождение в предыдущем месяце (с
  // 12.10.2026 правило считает по дню обряда). Месяц, набранный руками, до
  // сохранения не трогаем; запись на правке — тоже.
  const monthManual = useRef(false);
  const riteMonthManual = useRef(false);
  const autoMonths = () => editingRef.current === null;
  // Цифра, которая может быть началом двузначного дня, месяц не двигает:
  // решение — на второй цифре, при уходе из поля или при сохранении.
  const monthPending = useRef(NO_WAIT);
  /** Месяц обряда был пуст и заполнен из месяца события в этой же записи. */
  const riteFilled = useRef(false);
  // Дни и месяцы «на сейчас» — не из замыкания: Ctrl+Enter в поле дня сначала
  // уводит из него фокус (решение принято, месяц изменён), а сохранение в том
  // же событии ещё видит прежний месяц — и записало бы его (стенд 10.10.2026).
  const monthsNow = useRef({ eventDay: birthDay, eventMonth: birthMonth, riteDay: riteDay, riteMonth: riteMonth });
  monthsNow.current = { eventDay: birthDay, eventMonth: birthMonth, riteDay: riteDay, riteMonth: riteMonth };
  function settle(touched: "event" | "rite" | null, typed: { eventDay?: number | null; riteDay?: number | null } = {}) {
    const now = { ...monthsNow.current, ...typed };
    const out = settleMonths(now, savedRef.current[0], { event: monthManual.current, rite: riteMonthManual.current },
                             touched, monthPending.current);
    monthPending.current = out.pending;
    monthsNow.current = { eventDay: out.eventDay, eventMonth: out.eventMonth, riteDay: out.riteDay, riteMonth: out.riteMonth };
    if (out.eventMonth !== now.eventMonth) setBirthMonth(out.eventMonth);
    if (out.riteMonth !== now.riteMonth) setRiteMonth(out.riteMonth);
    return out;
  }
  function typeBirthDay(v: number | null) {
    setBirthDay(v);
    if (autoMonths()) settle("event", { eventDay: v });
  }
  function typeRiteDay(v: number | null) {
    setRiteDay(v);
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
      handMonth.current = monthManual.current ? birthMonth : null;
      if (!monthManual.current) setBirthMonth(null);
      monthManual.current = true;
    } else {
      monthManual.current = handMonth.current !== null;
      if (handMonth.current !== null) setBirthMonth(handMonth.current);
      else if (riteMonth !== null) setBirthMonth(eventMonthFrom(riteMonth, birthDay, riteDay));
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
    if (editingId !== null || !last || (birthDay === null && riteDay === null)) return { event: false, rite: false };
    return {
      event: !monthManual.current && birthMonth !== null && nextEventMonth(last) !== null && birthMonth !== nextEventMonth(last),
      rite: !riteMonthManual.current && riteMonth !== null && bookMonth(last) !== null && riteMonth !== bookMonth(last),
    };
  }
  function typeRiteMonth(v: number | null) {
    riteMonthManual.current = true;
    riteFilled.current = false;
    setRiteMonth(v);
    // Месяц события считается от месяца обряда — и от набранного руками тоже.
    // Кроме перехода через год: событие в декабре, обряд поправили на январь
    // — декабрь остаётся, отметку «в предыдущем году» ставит человек.
    if (autoMonths() && !monthManual.current && v !== null && !(v === 1 && birthMonth === 12))
      setBirthMonth(eventMonthFrom(v, birthDay, riteDay));
  }
  // Месяцы больше не «декабрь → январь» — отметка «в предыдущем году»
  // теряет смысл и снимается, чтобы не всплыть отмеченной позже.
  useEffect(() => {
    if (!riteBeforeEvent(birthMonth, riteMonth)) setRiteNextYear(false);
  }, [birthMonth, riteMonth]);

  const [child, setChild] = useState("");
  const [childParsed, setChildParsed] = useState<Parsed | null>(null);
  /** «ИФ» у ребёнка: запись на правке с фамилией ребёнка без отчества. */
  const [childIF, setChildIF] = useState(false);
  /** Флажок «ИФ» у ребёнка виден всю правку записи, где он был (ревьюер
   *  07.12.2026: снятый по ошибке иначе не вернуть). */
  const [childIFBox, setChildIFBox] = useState(false);
  // Примечание записи: у ребёнка нет своего «Прим.», и пометка «Имя в
  // документе: …» после сверки идёт сюда (entry.note).
  const [entryNote, setEntryNote] = useState("");
  const childDocFor = useRef<DocFor>({});
  const motherIof = useRef<HTMLInputElement>(null);
  const god1Iof = useRef<HTMLInputElement>(null);

  /** Пункт переименован в карточке — то же название у всех персон записи. */
  function renamePlace(oldName: string, newName: string) {
    const fix = (p: Person) => (p.place === oldName ? { ...p, place: newName } : p);
    for (const set of [setFatherState, setMother, setGod1, setGod2, setGod3, setGod4])
      set((p: Person) => fix(p));
    if (copiedPlace.current === oldName) copiedPlace.current = newName;
  }
  usePlaceRenamed(renamePlace);
  const placeDefaults = { guberniya: mkCase.guberniya ?? "", uyezd: mkCase.uyezd ?? "" };
  // Пол ребёнка, указанный руками — только когда по имени его не понять.
  // Пол из разбора имени важнее: он есть у 99,7% имён на данных Романа.
  const [childSexManual, setChildSexManual] = useState<Sex | null>(null);
  // Пытались сохранить, а пол ребёнка неизвестен: подсветить выбор у поля.
  // Полоса ошибок для этого не годится — она просит прислать текст ошибки.
  const [askSex, setAskSex] = useState(false);
  const [fatherRaw, setFatherState] = useState<Person>(NEW_FATHER);
  const [motherRaw, setMother] = useState<Person>(NEW_MOTHER);
  const [god1Raw, setGod1] = useState<Person>(EMPTY_PERSON);
  const [god2Raw, setGod2] = useState<Person>(EMPTY_PERSON);
  // Восприемников по умолчанию два, кнопкой — до четырёх: «такое встречается
  // в метриках, и в шаблоне Familio присутствует 4 восприемника» (21.09.2026).
  const [god3Raw, setGod3] = useState<Person>(EMPTY_PERSON);
  const [god4Raw, setGod4] = useState<Person>(EMPTY_PERSON);
  const [godCount, setGodCount] = useState(2);
  // Родственник восприемника или родителя № * и № ** (задача 7).
  const [kin1, setKin1] = useState<Kin>(NEW_KIN);
  const [kin2, setKin2] = useState<Kin>(NEW_KIN);
  /** Восприемник набран с нуля (не выбран из подсказки) и без НП — НП отца
   *  (Роман 11.11.2026: «чаще всего восприемники местные»). При уходе из ИОФ,
   *  только в новой записи; поле НП в обходе клавишами остаётся — его видно
   *  и можно сразу переписать. */
  const godPicked = useRef([false, false, false, false]);
  const fatherNow = useRef<Person>(NEW_FATHER);
  function godPlaceFromFather(i: number, set: React.Dispatch<React.SetStateAction<Person>>) {
    return () => {
      if (editingId !== null || godPicked.current[i]) return;
      const place = fatherNow.current.place.trim();
      if (!place) return;
      set((g) => (g.iof.trim() && !g.place.trim() ? { ...g, place } : g));
      // Блок выделит подставленное в поле НП (п. 147).
      return place;
    };
  }
  function godChange(i: number, set: React.Dispatch<React.SetStateAction<Person>>) {
    return (p: Person) => {
      if (!p.iof.trim()) godPicked.current[i] = false;
      set(p);
    };
  }
  function godPick(i: number, set: React.Dispatch<React.SetStateAction<Person>>) {
    return (hint: PersonHint) => {
      godPicked.current[i] = true;
      pickInto(set)(hint);
    };
  }

  // Причт держится между записями: в книге он один на весь разворот, а часто
  // и на всё дело. Очищать его каждую запись — заставлять набирать заново.
  // С 27.09.2026 причт общий для всех разделов — см. clergy.tsx.
  const clergyState = useFormClergy();
  const [clergy1Raw, clergy2Raw, clergy3Raw] = clergyState.people;
  // Вне save() персоны — как есть; save() работает с разобранными копиями.
  fatherNow.current = fatherRaw;
  const father = fatherRaw, mother = motherRaw, god1 = god1Raw, god2 = god2Raw,
        god3 = god3Raw, god4 = god4Raw, clergy1 = clergy1Raw, clergy2 = clergy2Raw,
        clergy3 = clergy3Raw;

  // Правка сохранённой записи: id открытой записи или null — новая.
  // Заказчик 22.09.2026 индексирует в программе по-настоящему; до этого
  // единственный способ поправить запись был перенабрать её.
  const [turn, nextTurn] = useFormTurn();
  const [editingId, setEditingId] = useState<number | null>(null);
  // Год скана этой вкладки — год новой записи формы (Бэклог р. 3 п. 16).
  // Недонабранный год (1, 19, 190) скан не дёргает.
  useEffect(() => {
    if (editingId === null && year !== null && year >= 1700 && year <= 1930) onYear?.(1, year);
  }, [year, editingId, onYear]);
  /** Реквизиты записи на правке, изменённые «изменить» (задача 16): уходят
   *  в `entry_save` как `reqs`. Другая запись или конец правки — сброс. */
  const [reqsEdit, setReqsEdit] = useState<number | null>(null);
  useEffect(() => { setReqsEdit(null); }, [editingId]);
  // Где стояли до правки: страница, счёт, год, месяцы. После правки старой
  // записи форма возвращается сюда, а не к странице той записи.
  // Причт — тоже: в открытой записи он может быть другим (или пустым у
  // пострадавших записей), а после правки следующие записи должны идти
  // с прежним (ревьюер 22.09.2026).
  /** Год, сохранённый на «Деле», пока запись была открыта на правку: после
   *  правки форма встаёт на него, а не на год до правки. */
  const yearWhileEditing = useRef<number | null>(null);
  /** Год, на который встали во время правки, — новый: после правки форма с чистого листа. */
  const freshWhileEditing = useRef(false);
  const beforeEdit = useRef<{ page: string | null; count: number | null; year: number | null;
                               birthMonth: number | null; riteMonth: number | null } | null>(null);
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
    const bothManual = monthManual.current && riteMonthManual.current;
    const guess = bothManual ? null : monthOnYearChange(prev, year, saved[0], riteDay ?? birthDay);
    // Год без записей, про который сказать нечего, точкой отсчёта не
    // становится: опечатка в годе (1889 → 1891 → 1890) иначе отнимала январь.
    if (prev === null || bothManual || saved[0] || guess !== null) monthYear.current = year;
    if (bothManual || guess === null) return;
    // Правило считает месяц обряда; месяц события — от него: и когда месяц
    // обряда уже тот, месяц события мог остаться от прежнего года.
    monthPending.current = NO_WAIT;
    riteFilled.current = false;
    const rite = riteMonthManual.current ? riteMonth : guess;
    if (rite !== riteMonth) setRiteMonth(rite);
    const event = monthManual.current ? birthMonth : eventMonthFrom(rite, birthDay, riteDay);
    if (event !== birthMonth) setBirthMonth(event);
  }, [saved]);
  const editingRef = useRef(editingId);
  editingRef.current = editingId;
  const [busy, setBusy] = useState(false);
  // Скан записи: новая получает открытый разворот, запись на правке — свой (scan.tsx).
  const root = useRef<HTMLDivElement>(null);
  // Страница идёт за сканом при перелистывании на один файл (Роман 14.10.2026).
  const entryScan = useEntryScan(editingId !== null, year, (by) => setPage((p) => turnPage(p, by) ?? p), root,
    // Задача 20: «файл → страница» по набранным записям (список — новые сначала).
    { known: knownSheets, set: (p) => setPage(p) });
  const countField = useRef<HTMLInputElement>(null);
  const dayField = useRef<HTMLInputElement>(null);
  // Поиск внутри своей формы: рядом в DOM скрытые браки и смерти со своими
  // «.sexpick» и «Год» (проверяющий 27.09.2026).

  // Список «Набрано» — записи года книги, который стоит на форме: после
  // импорта из Excel в приходе тысячи записей (спека 2026-10-02, п. 3.4).
  useEffect(() => { refresh(); }, [year]);

  // Восстановление места работы — один раз при открытии формы, по последней
  // записи раздела в приходе, какого бы года она ни была.
  useEffect(() => {
    // Год выбран в списке «Дело:» (п. 118) — место работы в этом году.
    invoke<Brief[]>("entry_list", { section: 1, year: mkCase.pickedYear ?? null, last: true, arch: mkCase.id })
      .then((rows) => {
        // Дело без записей раздела (новое дело) — месяцы январь, не пусто (Роман
        // 03.12.2026, Бэклог р. 3 п. 73); страница и счёт не трогаются.
        if (rows[0]) resume(rows[0]);
        else { setBirthMonth((v) => v ?? 1); setRiteMonth((v) => v ?? 1); }
      })
      .catch((e) => report("Не удалось узнать, на чём остановились", e));
  }, []);

  const listSeq = useRef(0);
  function refresh() {
    // Год набирают по цифре — ответ на прежний год отбрасывается.
    const mine = ++listSeq.current;
    invoke<Brief[]>("entry_list", { section: 1, year, last: false, arch: mkCase.id })
      .then((rows) => {
        if (mine !== listSeq.current) return;
        savedYear.current = year;
        setSaved(rows);
        if (pageFromList.current) {
          pageFromList.current = false;
          if (rows[0]?.page) { setPage(rows[0].page); entryScan.align(rows[0].scan_file); }
        }
      })
      .catch((e) => report("Не удалось прочитать список набранных записей", e));
  }

  /**
   * Продолжить с того места, где остановились: страница, счёт и месяцы —
   * из последней сохранённой записи дела, как после «Сохранить и следующая».
   * Заказчик 15.09.2026: «при новом открытии приложения все поля не заполнены,
   * но программа должна запоминать, над чем я работал — стр., счёт, месяц».
   * Только в пустую форму: набранное до перезапуска не трогаем.
   */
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
    // Через функциональный setState: resume вызывается из ответа на запрос
    // первого рендера, и замкнутые page/count там всегда пусты — проверка
    // «форма пуста» через них была бы мёртвой (проверяющий 18.09.2026).
    // Скан — на файл этой записи, раз страница от неё (задача 20).
    setPage((v) => { if (v === null) entryScan.align(last.scan_file); return v ?? last.page; });
    if ((last.rite_year ?? last.event_year) !== null) setYear(last.rite_year ?? last.event_year);
    // Причт восстанавливает общий ClergyProvider (27.09.2026). Счёт ставит
    // себе сам — по списку записей года (эффект ниже).
    setBirthMonth((v) => v ?? nextEventMonth(last));
    setRiteMonth((v) => v ?? last.rite_month);
  }

  /**
   * Правка отца руками.
   *
   * Населённый пункт матери повторяет отцовский: на 294 записях его работы
   * совпало 292 раза. Раньше это работало только при выборе отца из базы,
   * а при наборе НП руками — нет. Заказчик 24.08.2026: «при заполнении НП
   * для отца, НП матери должен автоматически заполняться».
   *
   * Свой НП матери не затирается: как только он отличается от отцовского,
   * значит его поставили руками, и трогать его нельзя.
   */
  // НП матери, скопированный от отца, — чтобы при стирании отца убрать
  // именно его, а не набранный руками (проверяющий 24.09.2026: уходил любой
  // НП матери, совпадающий с отцовским, и при перенаборе не возвращался).
  const copiedPlace = useRef<string | null>(null);

  /** Мать, подставленная по отцу, и сам этот отец (п. 215, 22.12.2026): отца
   *  сменили — его жена уходит, иначе она сохранялась женой нового. `out` —
   *  убрана, вернётся, если ИОФ отца снова станет прежним. */
  const autoMother = useRef<{ father: string; iof: string; nameSurname: boolean; place: string; rank: string;
                              confession: string; confessionBefore: string; out: boolean;
                              /** Какой мать была перед уходом и что осталось в полях после него:
                               *  вернётся с правками человека (ревьюер 23.12.2026). */
                              kept?: Person; left?: Person;
                              /** Поле отца опустошали: набирают заново, и дописанная фамилия — уже
                               *  другой человек, тёзка (проверяющий 23.12.2026). */
                              erased?: boolean } | null>(null);
  /** Отец другой — подставленную мать убрать; прежний вернулся — вернуть. */
  function motherFollowsFather(next: Person) {
    const auto = autoMother.current;
    if (!auto || editingId !== null) return;
    const now = next.iof.trim();
    // Окно сверки заменило написание — человек тот же.
    if (now && !auto.out && document.querySelector(".modal")) { auto.father = now; return; }
    if (!now) auto.erased = true;
    const same = sameFather(auto.father, now) && (!auto.erased || sameFather(now, auto.father));
    if (!same && !auto.out) {
      // Мать набрали или поправили руками — она уже не наша.
      if (latestMother.current.iof.trim() !== auto.iof) { autoMother.current = null; return; }
      auto.out = true;
      motherGone.arm(auto.iof);
      // До всех обновлений этого щелчка: `setFather` при стёртом отце уже
      // поставил в очередь очистку НП и звания (ревьюер 23.12.2026).
      auto.kept = latestMother.current;
      setMother((m) => {
        const ours = m.place === auto.place;
        if (ours) copiedPlace.current = now ? next.place || null : null;
        auto.left = {
          ...m, iof: "", parsed: null, nameSurname: false, docPicked: undefined,
          place: ours ? (now ? next.place : "") : m.place,
          rank: m.rank === auto.rank ? (now ? MOTHER_RANK : "") : m.rank,
          confession: m.confession === auto.confession ? auto.confessionBefore : m.confession,
        };
        return auto.left;
      });
    } else if (same && auto.out) {
      if (latestMother.current.iof.trim()) { autoMother.current = null; return; }
      auto.out = false;
      motherGone.disarm();
      // Поле, которое после ухода матери никто не трогал, — каким было до
      // ухода, вместе с правкой человека; набранное за это время — остаётся.
      setMother((m) => {
        const kept = auto.kept, left = auto.left;
        if (!kept || !left) return m;
        return {
          ...m, iof: auto.iof, parsed: null, nameSurname: kept.nameSurname, docPicked: kept.docPicked,
          place: !m.place || m.place === left.place || m.place === copiedPlace.current ? kept.place : m.place,
          rank: !m.rank || m.rank === left.rank || m.rank === MOTHER_RANK ? kept.rank : m.rank,
          confession: m.confession === left.confession ? kept.confession : m.confession,
        };
      });
    }
  }

  function setFather(next: Person) {
    const prev = father;
    const hadFather = prev.iof.trim().length > 0;
    const hasFather = next.iof.trim().length > 0;
    if (next.place !== prev.place) {
      setMother((m) => {
        if (m.place && m.place !== prev.place) return m;
        copiedPlace.current = next.place || null;
        return { ...m, place: next.place };
      });
    }
    // Отец появился — матери «законная жена его», если звание пусто, и НП
    // отца, если у матери пусто (перенабрали отца после стирания).
    // Отца стёрли — подставленное звание и скопированный НП уходят;
    // набранное руками остаётся. Приоритет № 3 Романа от 23.09.2026.
    if (!hadFather && hasFather) {
      setMother((m) => {
        let out = m.rank ? m : { ...m, rank: MOTHER_RANK };
        if (!out.place && next.place) {
          copiedPlace.current = next.place;
          out = { ...out, place: next.place };
        }
        return out;
      });
    } else if (hadFather && !hasFather) {
      setMother((m) => {
        const copied = copiedPlace.current !== null && m.place === copiedPlace.current;
        if (copied) copiedPlace.current = null;
        return {
          ...m,
          rank: m.rank === MOTHER_RANK ? "" : m.rank,
          place: copied ? "" : m.place,
        };
      });
    }
    if (next.iof !== prev.iof) motherFollowsFather(next);
    setFatherState(next);
  }

  /** Выбрали отца из базы — подставляем его населённый пункт, звание и жену. */
  function pickFather(hint: PersonHint) {
    // Звание — по роли: «крестьянский сын» из брака отцом — «крестьянин»
    // (Роман 14.10.2026). Только в новой записи.
    const rank = editingId === null ? rankForRole(hint.rank, "father") : hint.rank;
    setFatherState((f) => ({
      ...f,
      place: hint.place ?? f.place,
      rank: rank ?? f.rank,
    }));
    if (hint.place) copiedPlace.current = hint.place;
    motherGone.disarm();
    if (autoMother.current) autoMother.current.erased = false; // выбран сам, а не набран заново
    setMother((m) => ({
      ...m,
      place: hint.place ?? m.place,
      rank: m.rank || MOTHER_RANK,
    }));
    // Строка с женой (тёзки с разными жёнами, задача 5) — подставляется
    // она, а не последняя набранная.
    (hint.wife ? Promise.resolve(hint.wife) : invoke<Wife | null>(
      // НП мужа — чтобы не пришла жена его тёзки из другой деревни (Роман 09.10.2026).
      "suggest_spouse", { husband: hint.iof, place: hint.place ?? (latestFather.current.place.trim() || null) },
    ))
      .then((wife) => {
        // Ответ пришёл, а отца в форме уже нет или он другой (запись
        // сохранили сразу после выбора — форма очищена): мать новой записи не
        // трогаем (Денис, Роман 30.11.2026, Бэклог р. 3 п. 45: «после
        // сохранения записи остается заполненными поля матери»).
        if (!wife || latestFather.current.iof.trim() !== hint.iof.trim()) return;
        // Строку «жена …» человек выбрал сам — она заменяет мать и в записи
        // на правке, и поверх набранной (Нинель 27.11.2026: «Упорно
        // подставляет предыдущую»; Роман: «Да, заменять», Бэклог р. 3 п. 40).
        // Жена по памяти и единственная жена (строка без «жена …», lone_wife)
        // — только в пустое поле, как раньше: её человек в строке не видел.
        const chosen = !!hint.wife && !hint.lone_wife;
        // Невеста из брака — с девичьей фамилией; матери — фамилия мужа (п. 46).
        // С 11.12.2026 — и без фамилии, если её нет у мужа (пп. 102–103).
        const named = wifeWithHusbandSurname(wife.iof, hint.iof,
          { wifeIF: !!wife.name_surname, husbandIF: !!hint.name_surname });
        wife = { ...wife, iof: named.iof, name_surname: named.nameSurname };
        const before = autoMother.current; // прошлая жена того же отца
        setMother((m) => {
          const put: Person = {
            ...m,
            iof: chosen ? wife.iof : m.iof || wife.iof,
            // «ИФ» жены — из памяти, если подставили её (Роман 15.10.2026).
            nameSurname: chosen || !m.iof ? !!wife.name_surname : m.nameSurname,
            place: wife.place ?? m.place,
            // Звание — «законная жена его», как у матери из подсказки, а не из
            // прежней записи («крестьянская жена»; Мария 27.12.2026, п. 249).
            rank: editingId === null ? (chosen ? MOTHER_RANK : m.rank || MOTHER_RANK) : wife.rank ?? m.rank,
            // Вероисповедание жены — из памяти, если подставили её (Олег, Роман
            // 02.12.2026, п. 69: католичка у второго ребёнка пары снова
            // становилась «православного»). Замок поля этому не мешает: он
            // защищает от случайного набора, а не от памяти.
            // В записи на правке — только если строку «жена …» выбрали сами.
            confession: (editingId === null ? chosen || !m.iof : chosen) && wife.confession?.trim() ? wife.confession.trim() : m.confession,
            // Пометка из памяти прежней матери новой не принадлежит (п. 115,
            // ревьюер 16.12.2026): стереть её — не значит забыть у новой.
            docPicked: chosen || !m.iof ? undefined : m.docPicked,
          };
          // Подставленная мать уйдёт вместе с этим отцом (п. 215).
          if (editingId === null && (chosen || !m.iof)) {
            autoMother.current = { father: hint.iof.trim(), iof: put.iof.trim(), nameSurname: !!put.nameSurname,
                                   place: put.place, rank: put.rank, confession: put.confession,
                                   confessionBefore: before && !before.out && m.iof.trim() === before.iof && m.confession === before.confession
                                     ? before.confessionBefore : m.confession, out: false };
          }
          return put;
        });
        // Мать подставилась — курсор сразу к первому восприемнику (Роман
        // 25.09.2026). После выбора отца он уходит к первому пустому полю —
        // это ИОФ матери, пока жена ещё не пришла; если он там и остался,
        // переносим. Открывшееся окно сверки матери фокус не отдаёт.
        setTimeout(() => {
          const active = document.activeElement;
          if (active && active === motherIof.current && !document.querySelector(".modal")) {
            god1Iof.current?.focus();
            god1Iof.current?.select();
          }
        }, 0);
      })
      .catch((e) => report("Не удалось найти жену по отцу", e));
  }

  // --- Фамилия отца — матери (Роман 06.10.2026) ---
  // При уходе из ИОФ матери: у неё имя и отчество без фамилии, у отца фамилия
  // есть — дописываем с женским окончанием. У отца без фамилии — ничего.
  // Стёрли дописанное — второй раз не дописываем. Только в новой записи.
  const latestMother = useRef(motherRaw);
  latestMother.current = motherRaw;
  const latestFather = useRef(fatherRaw);
  latestFather.current = fatherRaw;
  const surnameDoneFor = useRef<string | null>(null);
  /** Идущее дописывание: Ctrl+Enter из поля матери и уводит из него фокус, и
   *  сохраняет — сохранение дожидается, чтобы не записать мать без фамилии. */
  const motherLeaving = useRef<Promise<void> | null>(null);
  function motherLeft() {
    const run = appendFathersSurname();
    motherLeaving.current = run;
    void run.finally(() => { if (motherLeaving.current === run) motherLeaving.current = null; });
  }
  async function appendFathersSurname() {
    if (editingId !== null) return;
    const text = latestMother.current.iof.trim();
    const fathers = latestFather.current.parsed?.surname?.trim();
    if (!text || !husbandSurnameUsable(fathers) || surnameDoneFor.current === text) return;
    let p: Parsed;
    try {
      p = await invoke<Parsed>("parse_iof", { text, nameSurname: nameSurnameNow(latestMother.current) });
    } catch (e) {
      report("Не удалось разобрать имя, отчество и фамилию", e);
      return;
    }
    if (latestMother.current.iof.trim() !== text || document.querySelector(".modal")) return;
    if (!needsFathersSurname(p)) return;
    surnameDoneFor.current = text;
    const full = `${text} ${feminineSurname(fathers)}`;
    const asSurname = soleName(p);
    // Фамилию дописала программа — мать всё ещё подставленная (п. 215).
    if (autoMother.current?.iof === text) autoMother.current = { ...autoMother.current, iof: full, nameSurname: asSurname || autoMother.current.nameSurname };
    surnamePin.current = { from: text, to: full, nameSurname: asSurname };
    setMother((m) => (m.iof.trim() === text
      ? { ...m, iof: full, parsed: null, nameSurname: asSurname || m.nameSurname } : m));
  }
  // Дописанную фамилию стирал сам блок матери (Роман 12.10.2026: «выбираю
  // словарное отчество из выпадающего списка… фамилия мужа не подтягивается»).
  // Слово из подсказки оставляет в поле пробел на конце; при уходе пробел
  // обрезается, и поле разбирает имя заново. Ответ того разбора приходит,
  // когда фамилия уже дописана, но блок её ещё не видел — и кладёт в форму
  // прежний текст. Пока форма с фамилией не перерисована, правка блока с
  // прежним текстом фамилию не трогает.
  // Отметку «ИФ», поставленную с фамилией (мать одним именем), правка блока
  // с прежним текстом тоже не снимает (проверяющий 27.10.2026: имя, выбранное
  // из подсказки, получало фамилию отца в отчество).
  const surnamePin = useRef<{ from: string; to: string; nameSurname: boolean } | null>(null);
  // Мать, ушедшая с сохранённой записью, не возвращается запоздавшей правкой
  // блока (п. 45, `staleguard.ts`).
  const motherGone = useRef(staleGuard()).current;
  function setMotherFromBlock(next: Person) {
    if (motherGone.drop(next.iof)) return;
    const pin = surnamePin.current;
    setMother(pin && next.iof.trim() === pin.from
      ? { ...next, iof: pin.to, parsed: null, nameSurname: pin.nameSurname || next.nameSurname } : next);
  }
  useEffect(() => { surnamePin.current = null; }, [motherRaw.iof]);
  /** «Имя отчество» или одно имя (Роман 26.10.2026: «если у матери в записи не
   *  указано отчество, алгоритм автоподстановки фамилии перестает работать»).
   *  Без отчества фамилия встала бы на его место — поэтому матери ставится
   *  отметка «ИФ» (`soleName`): второе слово — фамилия. */
  const needsFathersSurname = (p: Parsed | null) =>
    !!p && p.known_name && !p.name_missing && !p.surname && !p.patr_unknown;
  const soleName = (p: Parsed | null) => !!p && !p.patronymic;

  // --- «Незаконнорожденный» (Роман 06.10.2026) ---
  // Флажок у ребёнка пишет пометку в примечание записи (у ребёнка своего
  // «Прим.» нет); состояние флажка читается из примечания — открытая на
  // правку запись с такой пометкой показывает его отмеченным.
  const ILLEGIT = /^незаконнорожденн(ый|ая)$/i;
  const noteParts = entryNote.split(";").map((s) => s.trim()).filter(Boolean);
  const illegitimate = noteParts.some((s) => ILLEGIT.test(s));
  // Флажок = поле «Прим.» открыто (Роман 21.12.2026, п. 208: «пока есть
  // поле, неважно пустое оно или в нем что-то написано, флажок … должен
  // быть, если флажка … нет, значит и поля нет»). Снятие закрывает поле;
  // своё примечание — после вопроса, чтобы щелчок не стёр набранное.
  async function setIllegitimate(on: boolean) {
    const girl = ((childParsed?.gender as Sex | null | undefined) ?? childSexManual) === "Ж";
    const rest = noteParts.filter((s) => !ILLEGIT.test(s));
    if (on) {
      setEntryNote([...rest, girl ? "незаконнорожденная" : "незаконнорожденный"].join("; "));
      return;
    }
    if (rest.length && !(await ask(`Убрать примечание «${rest.join("; ")}»?`, { yes: "Убрать" }))) return;
    setEntryNote("");
    setNoteShown(false);
  }
  // Поле «Прим.» остаётся, пока форму не очистили, даже если текст стёрли
  // до конца (Нинель, п. 207: стёрла пометку флажка, чтобы написать своё, —
  // и поле пропало). Как у примечания персоны (`noteOpen`, п. 162).
  const [noteShown, setNoteShown] = useState(false);
  useEffect(() => { if (entryNote) setNoteShown(true); }, [entryNote]);

  // Пометка следует за полом ребёнка: флажок поставили до имени, потом
  // набрали «Мария» — в примечании должно стать «незаконнорожденная»
  // (проверяющий 06.10.2026). Запись на правке не трогаем.
  const childSex = (childParsed?.gender as Sex | null | undefined) ?? childSexManual;
  // Полное ИОФ ребёнка — в строке разбора под полем (только показ).
  const fullChild = useFullIof(child, childSex, fatherRaw.iof, nameSurnameNow(fatherRaw));
  // Отца нет, у матери фамилия — ребёнку фамилия матери (Роман 07.12.2026,
  // п. 93; в запись её пишет сохранение — `with_mother_surname`), здесь — показ.
  const motherSurnameOf = !fatherRaw.iof.trim() ? motherRaw.parsed?.surname?.split("(")[0].trim() : null;
  const childWord = child.trim();
  const childByMother = motherSurnameOf && childSex && childWord && !/\s/.test(childWord) && !childWord.includes("*")
    ? `${childParsed?.first_name_modern ?? childWord} ${childSex === "Ж" ? feminineSurname(motherSurnameOf) : masculineSurname(motherSurnameOf)}`
    : null;
  useEffect(() => {
    if (editingId === null && illegitimate && childSex) void setIllegitimate(true);
  }, [childSex]);

  // --- Счёт сам, по полу (Роман 07.10 и 08.10.2026) ---
  // После сохранения — следующий номер того же пола; набрали имя, и пол
  // другой — следующий номер этого пола. Основа — записи года книги из списка
  // «Набрано». Число, набранное руками или кнопками «+/−», до сохранения не
  // трогаем; запись на правке — тоже.
  const countManual = useRef(false);
  function typeCount(v: number | null) {
    countManual.current = true;
    setCount(v);
  }
  useEffect(() => {
    if (editingId !== null || countManual.current) return;
    // Год пуст — 1 при любом поле (Роман 16.10.2026), а не номер прошлого
    // года (проверяющий 08.10.2026).
    setCount(nextCount(saved, childSex ?? null));
  }, [saved, childSex, editingId]);
  // Запись на правке: сменился пол ребёнка — номер из счёта нового пола
  // (Роман 07.12.2026, п. 92), пока номер не трогали руками.
  const editSex = useRef<Sex | null>(null);
  useEffect(() => {
    if (editingId === null || countManual.current || !childSex || childSex === editSex.current) return;
    if (editSex.current !== null) setCount((c) => countOnSexChange(saved, editingId, childSex, c));
    editSex.current = childSex;
  }, [childSex, editingId]);

  // Предохранитель «забытая страница» — по сохранённым записям года.
  const pageGuard = editingId === null ? pageOverflow(saved.map((e) => e.page), page) : null;

  // Звание восприемникам по умолчанию — выключается флажком под ними.
  const [autoRankGod, setAutoRankGod] = useParishFlag(AUTO_RANK_GODPARENT, "звание восприемникам");
  const godRank = editingId === null && autoRankGod ? "godparent" as const : undefined;

  // Сворачиваемые блоки (Роман 03.10.2026): помнятся в приходе, свёрнутый
  // показывает, что в нём стоит, и в обходе клавишами не участвует.
  const [fatherFolded, foldFather] = useFold("birth_father", "Отец");
  const [motherFolded, foldMother] = useFold("birth_mother", "Мать");
  const [godsFolded, foldGods] = useFold("birth_godparents", "Восприемники");
  // Свой «свернуть» у второго восприемника (Алекс, Бэклог р. 3 п. 107;
  // Роман 14.12.2026: «не надо разделять восприемников на разные блоки…
  // добавить второму восприемнику „свернуть“»): в некоторые годы он всегда один.
  const [god2Folded, foldGod2] = useFold("birth_godparent2", "Восприемник 2");
  // И у первого (Роман 14.12.2026, Бэклог р. 3 п. 136: «свернуть каждого
  // независимо друг от друга или обоих»).
  const [god1Folded, foldGod1] = useFold("birth_godparent1", "Восприемник 1");
  // Изначально свёрнуты (Роман 12.11.2026: «как „Свидетели“ в „Смертях“»).
  const [kinFolded, foldKin] = useFold("birth_kin", "Родственники восприемников и родителей", true);
  /** «Чей родств.» → НП этого человека (п. 106). */
  const kinPlaces: Record<string, string> = {
    "отца": father.place, "матери": mother.place,
    "восприемника №1": god1.place, "восприемника №2": god2.place, "восприемника №3": god3.place, "восприемника №4": god4.place,
  };

  /** Для остальных персон выбор из базы заполняет населённый пункт и звание. */
  function pickInto(set: (fn: (p: Person) => Person) => void) {
    return (hint: PersonHint) =>
      set((p) => ({ ...p, place: hint.place ?? p.place, rank: hint.rank ?? p.rank }));
  }

  function payload(role: string, order: number, p: Person, gender?: string): PersonPayload {
    return {
      role_code: role,
      sort_order: order,
      surname: p.parsed?.surname ?? null,
      first_name: p.parsed?.first_name ?? null,
      patronymic: p.parsed?.patronymic ?? null,
      surname_modern: null,
      first_name_modern: p.parsed?.first_name_modern ?? null,
      patronymic_modern: p.parsed?.patronymic_modern ?? null,
      maiden_surname: p.maiden || null,
      gender: gender ?? p.parsed?.gender ?? null,
      rank: p.rank || null,
      confession: p.confession || null,
      place: p.place || null,
      note: p.note || null, doc_dropped: docDropped(p),
      uncertain: null,
    };
  }

  /**
   * Персона с ИОФ, но без разбора — так приходят причт после перезапуска
   * и все персоны при открытии записи на правку: поле в свёрнутом причте
   * не смонтировано и разобрать строку некому. Без разбора payload() уронил
   * бы имена в NULL (проверяющий 22.09.2026: так терялись имена причта
   * с 21.09). Разбираем здесь, той же командой, что и поле.
   */
  async function withParsed(p: Person): Promise<Person> {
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
    const parsed = await invoke<Parsed>("parse_iof", { text: p.iof, nameSurname: nameSurnameNow(p) });
    return { ...p, parsed };
  }

  // Второй Ctrl+Enter, пока первый ждёт базу, записал бы её дважды: `busy`
  // встаёт только перед самой записью (ревьюер 23.12.2026, п. 223).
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
    const months = autoMonths() ? settle(null) : { eventMonth: birthMonth, riteMonth: riteMonth };
    let father = fatherRaw, mother = motherRaw, god1 = god1Raw, god2 = god2Raw,
        god3 = god3Raw, god4 = god4Raw, clergy1 = clergy1Raw, clergy2 = clergy2Raw,
        clergy3 = clergy3Raw;
    let parsedChild = childParsed;
    let childText = child, noteNow = entryNote;
    if (motherLeaving.current) {
      // Фамилия матери дописывается прямо сейчас — берём то, что получилось.
      await motherLeaving.current;
      await new Promise((r) => setTimeout(r, 0));
      mother = latestMother.current;
    }
    // Свёрнутый блок: поля ИОФ на экране нет, и разбор имени никто не
    // обновлял — жена, подставленная по отцу, пришла бы с разбором пустой
    // строки и сохранилась без имени (стенд 09.10.2026). Разбираем заново.
    const stale = (p: Person, folded: boolean) => (folded ? { ...p, parsed: null } : p);
    father = stale(father, fatherFolded);
    mother = stale(mother, motherFolded);
    [god1, god2, god3, god4] = [god1, god2, god3, god4].map((g, i) => stale(g, godsFolded || (i === 0 && god1Folded) || (i === 1 && god2Folded)));
    let ks = [kin1, kin2].map((k) => (kinFolded ? { ...k, parsed: null } : k));
    try {
      ks = await Promise.all(ks.map(withParsed)) as Kin[];
      [father, mother, god1, god2, god3, god4, clergy1, clergy2, clergy3] = await Promise.all(
        [father, mother, god1, god2, god3, god4, clergy1, clergy2, clergy3].map(withParsed));
      // Ctrl+Enter прямо из ИОФ восприемника: ухода из поля не было — НП отца
      // ставим здесь тем же правилом (ревьюер 11.11.2026: итог не должен
      // зависеть от клавиши сохранения).
      {
        const place = father.place.trim();
        const fill = (g: Person, i: number) =>
          editingId === null && !godPicked.current[i] && place && g.iof.trim() && !g.place.trim() ? { ...g, place } : g;
        [god1, god2, god3, god4] = [god1, god2, god3, god4].map(fill);
      }
      // Ребёнок — тем же порядком: при открытии записи разбор обнуляется,
      // а сохранить можно раньше, чем поле ответит (ревьюер 22.09.2026).
      // Ctrl+Enter прямо из ИОФ матери: ухода из поля не было, и фамилию отца
      // ей ещё не дописали — делаем это здесь, тем же правилом (проверяющий
      // 06.10.2026: итог не должен зависеть от того, какой клавишей сохранили).
      // Замена имени матери по словарю могла прийти, пока шёл разбор выше, и
      // дописывание фамилии мужа (onIofResolved → motherLeft) идёт или уже
      // прошло, а здесь мать — прежняя (Ctrl+Enter прямо из поля матери;
      // стенд s86, 23.11.2026). Дождаться его и взять дописанное.
      if (motherLeaving.current) {
        await motherLeaving.current;
        await new Promise((r) => setTimeout(r, 0));
      }
      // Мать — из ссылки, а не прежняя копия: поле могло смениться, пока
      // ждали (ревьюер 23.11.2026); разбор — заново, из текста поля.
      if (latestMother.current.iof.trim() !== mother.iof.trim()) mother = await withParsed(latestMother.current);
      {
        const pin = surnamePin.current;
        if (editingId === null && pin && mother.iof.trim() === pin.from) {
          mother = { ...mother, iof: pin.to, nameSurname: pin.nameSurname || mother.nameSurname,
                     parsed: await invoke<Parsed>("parse_iof", { text: pin.to, nameSurname: pin.nameSurname || !!mother.nameSurname }) };
        }
      }
      const fathers = father.parsed?.surname?.trim();
      if (editingId === null && fathers && husbandSurnameUsable(fathers) && needsFathersSurname(mother.parsed)
          && surnameDoneFor.current !== mother.iof.trim()) {
        const full = `${mother.iof.trim()} ${feminineSurname(fathers)}`;
        surnameDoneFor.current = mother.iof.trim();
        const asSurname = soleName(mother.parsed) || !!mother.nameSurname;
        if (autoMother.current?.iof === mother.iof.trim()) autoMother.current = { ...autoMother.current, iof: full, nameSurname: asSurname };
        mother = { ...mother, iof: full, nameSurname: asSurname,
                   parsed: await invoke<Parsed>("parse_iof", { text: full, nameSurname: asSurname }) };
        setMother(mother);
      }
      const childMask = maskFragment(child);
      if (childMask) {
        childText = childMask.text;
        noteNow = appendNote(noteNow, childMask.note);
        setChild(childText);
        setEntryNote(noteNow);
      }
      const properChild = titleCase(childText);
      if (childText.trim() && (!parsedChild || properChild !== child))
        parsedChild = await invoke<Parsed>("parse_iof", { text: properChild, nameSurname: nameSurnameNow({ iof: properChild, nameSurname: childIF }) });
    } catch (e) {
      report("Не удалось разобрать имена перед сохранением", e);
      return;
    }
    // Имя вне справочника не сохраняется: заказчик 28.08 и 23.09.2026 —
    // «нельзя пропускать несуществующие имена». Окно сверки открывается при
    // уходе из поля; сюда доходит только то, что осталось несверенным.
    const unknown = [
      ["ребёнка", child.trim() ? parsedChild : null],
      ["отца", father.iof.trim() ? father.parsed : null],
      ["матери", mother.iof.trim() ? mother.parsed : null],
      ["восприемника", god1.iof.trim() ? god1.parsed : null],
      ["восприемника", god2.iof.trim() ? god2.parsed : null],
      ["восприемника", god3.iof.trim() ? god3.parsed : null],
      ["восприемника", god4.iof.trim() ? god4.parsed : null],
      ...ks.map((k) => ["родственника", k.iof.trim() ? k.parsed : null]),
      ["причта", clergy1.iof.trim() ? clergy1.parsed : null],
      ["причта", clergy2.iof.trim() ? clergy2.parsed : null],
      ["причта", clergy3.iof.trim() ? clergy3.parsed : null],
      // Без имени (одна фамилия, только звание) сверять нечего: отказ писал
      // «Имя причта «null»» и молча не давал сохранить (Нинель 16.11.2026, п. 164).
    ].find(([, p]) => p && (p as Parsed).first_name && !(p as Parsed).known_name) as [string, Parsed] | undefined;
    if (unknown) {
      warn(`Имя ${unknown[0]} «${unknown[1].first_name}» не сверено со справочником`,
             unknown[0] === "причта"
               ? "нажмите «Изменить» у причта и выйдите из поля ИОФ — откроется окно сверки (ревьюер 23.09.2026: свёрнутый причт поля не показывает)"
               : "выйдите из поля ИОФ — откроется окно сверки; выберите имя из словаря (свёрнутый блок сначала разверните)");
      return;
    }
    // Имя видно в форме, а разбор его потерял (Нинель 23.11.2026, п. 9) —
    // не писать человека «только званием» молча.
    const lost = ([["отца", father], ["матери", mother], ["восприемника", god1], ["восприемника", god2],
                   ["восприемника", god3], ["восприемника", god4], ["причта", clergy1], ["причта", clergy2],
                   ["причта", clergy3], ...ks.map((k) => ["родственника", k])] as [string, Person][]).find(([, p]) => nameLost(p.iof, p.parsed));
    if (lost) {
      warn(`Имя ${lost[0]} «${lost[1].iof.trim()}» не разобрано — запись не сохранена`,
           "чтобы имя не пропало, программа остановилась; нажмите сохранение ещё раз");
      return;
    }
    const sexForSave: Sex | null = (parsedChild?.gender as Sex | null | undefined) ?? childSexManual;
    const persons: PersonPayload[] = [{
      role_code: "child",
      sort_order: 10,
      surname: parsedChild?.surname ?? null,
      first_name: parsedChild?.first_name ?? null,
      patronymic: parsedChild?.patronymic ?? null,
      surname_modern: null,
      first_name_modern: parsedChild?.first_name_modern ?? null,
      patronymic_modern: parsedChild?.patronymic_modern ?? null,
      maiden_surname: null,
      // Пол, выбранный кнопками, тоже уходит в запись: по нему потом
      // отличают девочек при починке данных (migrate.sql, 21.09.2026).
      gender: sexForSave,
      rank: null,
      confession: null,
      place: null,
      note: null,
      uncertain: null,
    }];
    if (father.iof.trim()) persons.push(payload("father", 20, father, "М"));
    if (mother.iof.trim()) persons.push(payload("mother", 30, mother, "Ж"));
    if (god1.iof.trim()) persons.push(payload("godparent1", 40, god1));
    if (god2.iof.trim()) persons.push(payload("godparent2", 50, god2));
    if (god3.iof.trim()) persons.push(payload("godparent3", 60, god3));
    if (god4.iof.trim()) persons.push(payload("godparent4", 70, god4));
    // Родственник восприемника или родителя (задача 7): 72, 74 — до причта.
    ks.forEach((k, i) => { if (kinFilled(k)) persons.push({ ...payload(`kin_godparent${i + 1}`, 72 + 2 * i, k, kinSex(k.kinship)), ...kinExtra(k) }); });
    // Причт пишется в каждую запись: в Excel он стоит в той же строке,
    // и выгрузка в Familio ждёт его там же. Звание без имени (запись, где
    // имя причта потерялось, п. 9) пересохранение на правке не стирает:
    // пометка «причт без имени» остаётся, пока причт не выберут заново. В
    // новую запись звание без имени не пишется (ревьюер 23.11.2026: стёртое
    // в развёрнутом причте имя оставляло звание на все следующие записи).
    if (clergy1.iof.trim() || (editingId !== null && clergy1.rank.trim())) persons.push(payload("clergy1", 100, clergy1, "М"));
    if (clergy2.iof.trim() || (editingId !== null && clergy2.rank.trim())) persons.push(payload("clergy2", 110, clergy2, "М"));
    if (clergy3.iof.trim() || (editingId !== null && clergy3.rank.trim())) persons.push(payload("clergy3", 120, clergy3, "М"));

    // Причт в счёт не идёт: он держится между записями, и по нему нельзя
    // судить, набрал человек запись или нажал «Сохранить» вхолостую.
    const filled = [child, father.iof, mother.iof, god1.iof, god2.iof, god3.iof, god4.iof]
      .some((v) => v.trim().length > 0);
    if (!filled) {
      warn("Запись пустая", "не заполнено ни имя ребёнка, ни родители");
      return;
    }

    // Счёт кладётся в колонку по полу ребёнка. Пол неизвестен и счёт есть —
    // не сохраняем и говорим почему; выбор «мальчик / девочка» стоит под полем
    // ребёнка. До 13.09.2026 здесь молча писалось в мужскую колонку.
    // Год теперь только на форме; у нового дела он пуст, и запись без года
    // молча ушла бы в базу (проверяющий 22.09.2026).
    if (year === null) {
      warn("Не указан год", "год записи стоит в первой строке формы — заполните его один раз, дальше он держится сам");
      root.current?.querySelector<HTMLInputElement>(".row.tight input")?.focus();
      return;
    }
    const wrongYear = ownYearWrong(ownYear, year);
    if (wrongYear) {
      warn("Проверьте год рождения", wrongYear);
      root.current?.querySelector<HTMLInputElement>("[data-own-year-input]")?.focus();
      return;
    }
    // Подставленный месяц убран вместе с открытием года — пустой молча не пишем.
    if (editingId === null && ownYear !== undefined && birthDay !== null && birthMonth === null) {
      warn("Нет месяца рождения", "день и год набраны, а месяц пуст");
      root.current?.querySelectorAll<HTMLInputElement>(".row.wrap input")[1]?.focus();
      return;
    }
    // Ctrl+Enter сразу после имени: разбор пола мог ещё не дойти до поля
    // «Счёт», и в нём стоит номер прежнего пола — считаем здесь тем же
    // правилом, что и эффект. Набранный руками номер остаётся.
    const auto = editingId === null && !countManual.current ? nextCount(saved, sexForSave)
      // Правка: пол сменили и сразу Ctrl+Enter — номер тем же правилом (п. 92).
      : editingId !== null && !countManual.current && sexForSave && editSex.current && sexForSave !== editSex.current
        ? countOnSexChange(saved, editingId, sexForSave, count) : null;
    const columns = splitCount(auto ?? count, sexForSave);
    if (columns === null) {
      // Кнопки выбора пола есть только под набранным именем. Счёт без имени
      // ребёнка — отдельный случай, и молчать тут нельзя (ревьюер 13.09.2026).
      const buttons = root.current?.querySelector<HTMLButtonElement>(".sexpick button");
      if (buttons) {
        setAskSex(true);
        buttons.focus();
      } else {
        warn("Счёт есть, а ребёнка нет",
               "имя ребёнка не набрано — не понять, в мужскую или женскую колонку класть счёт");
      }
      return;
    }

    setBusy(true);
    try {
      const done = await invoke<{ id: number; case_id: number; new_case_year: number | null;
                                  fallback_case: boolean; fallback_year: number | null; year_other: string | null }>("entry_save", {
        // Дело (схема 15): новая запись — дело вкладки, правка — своё или
        // выбранное «изменить».
        arch: editingId !== null ? reqsEdit : mkCase.id,
        entry: {
          scan_file: entryScan.forSave(),
          id: editingId,
          case_id: mkCase.id,
          section: 1,
          page,
          no_male: columns.no_male,
          no_female: columns.no_female,
          event_day: birthDay,
          event_month: months.eventMonth,
          event_year: eventYearOf(year, months.eventMonth, months.riteMonth, riteNextYear, ownYear),
          rite_day: riteDay,
          rite_month: months.riteMonth,
          rite_year: year,
          note: noteNow.trim() || null,
          uncertain: null,
          persons,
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
      if (editingId === null) scanCtx.rowSaved(1);
      // Новая запись — сразу в список: счёт следующей считается по нему, а
      // перечитать список может не удаться (ревьюер 08.10.2026).
      if (editingId === null)
        setSaved((l) => [{ id: done.id, page, no_male: columns.no_male, no_female: columns.no_female,
                           event_day: birthDay, event_month: months.eventMonth, event_year: ownYear ?? null,
                           rite_day: riteDay, rite_month: months.riteMonth, rite_year: year, child: titleCase(childText).trim() || null,
                           father: father.iof.trim() || null, clergy_noname: false }, ...l]);
      if (editingId !== null) restoreAfterEdit();
      else next();
      refresh();
    } catch (e) {
      report(editingId ? "Не удалось сохранить изменения" : "Не удалось сохранить запись", e);
    } finally {
      setBusy(false);
    }
  }

  /** В форме уже что-то набрано — открывать поверх нельзя, потеряется. */
  // Экран «Дело» сохранён с годом — форма встаёт на него; запись, открытую
  // на правку, это не трогает. «Открыть запись» из списка на сверку — сюда же.
  /** Новый год без записей — форма с чистого листа (Роман 16.10.2026): и
   *  сразу, и после правки, прерванной сменой года (проверяющий 19.10.2026). */
  function startFresh(y: number) {
    placedFresh.current = true;
    setPage(null);
    countManual.current = false;
    setCount(1);
    setBirthDay(null);
    setRiteDay(null);
    monthManual.current = false;
    riteMonthManual.current = false;
    monthPending.current = NO_WAIT;
    riteFilled.current = false;
    monthYear.current = y;
    setBirthMonth(1);
    setRiteMonth(1);
    setRiteNextYear(false);
    setOwnYear(undefined);
  }
  useEffect(() => {
    if (!workYear) return;
    // Год сменили в другой форме — эта остаётся, где была (Роман 24.11.2026).
    if (workYear.section !== 1) return;
    // Запись открыта на правку — год у неё свой; новый год дела форма
    // подхватит, когда правка закончится (restoreAfterEdit).
    if (editingId === null) setYear(workYear.year);
    else { yearWhileEditing.current = workYear.year; freshWhileEditing.current = !!workYear.fresh || !!workYear.freshSections?.includes(1); }
    // Год без записей — форма с чистого листа (Роман 16.10.2026): страница
    // пуста, счёт 1, дни пусты, месяцы — январь.
    // Год без записей в этом разделе — с чистого листа; с записями — со
    // страницы последней из них (долг п. 77).
    const freshHere = workYear.fresh || !!workYear.freshSections?.includes(1);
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
    if (!openReq || openReq.section !== 1) return;
    void openEntry(openReq.id);
    // Запрос исполнен — снять: форма, созданная заново при смене дела, не
    // открывала бы эту запись снова (Олег 22.12.2026, п. 210).
    onOpened?.();
  }, [openReq?.n]);

  // Несохранённое — для смены прихода: окно «Приходы» не даст потерять молча.
  useEffect(() => {
    setDirty("Рождения", formDirty() || editingId !== null);
    return () => setDirty("Рождения", false);
  });
  // «Очистить» в окне «Приходы» (Роман 03.11.2026): правка — как «Отменить»,
  // новая запись — как «следующая».
  useEffect(() => {
    setClearer("Рождения", () => { notFromReview(); if (editingId !== null) cancelEdit(); else next(); });
    return () => setClearer("Рождения", null);
  });

  function formDirty(): boolean {
    // Не только ИОФ: день, НП и звание без имени — тоже набранное. «Открыть»
    // запись из поиска посреди набора иначе молча стирало их (проверяющий
    // 09.10.2026). Вероисповедание не в счёт — оно стоит изначально.
    return [child, father.iof, mother.iof, god1.iof, god2.iof, god3.iof, god4.iof, kin1.iof, kin2.iof]
      .some((v) => v.trim().length > 0)
      || birthDay !== null || riteDay !== null || ownYear !== undefined
      || [father, mother, god1, god2, god3, god4, kin1, kin2].some((p) => p.place.trim() !== "" || p.rank.trim() !== "")
      || [kin1, kin2].some((k) => k.kinOf.trim() !== "" || k.kinship.trim() !== "");
  }

  type MentionOut = {
    role_code: string; sort_order: number; surname: string | null; first_name: string | null;
    patronymic: string | null; gender: string | null; rank: string | null;
    confession: string | null; place: string | null; note: string | null;
    kinship?: string | null; kin_of?: string | null;
  };
  type EntryFull = {
  scan_file?: string | null;
  /** Архивное дело записи (схема 15). */
  arch?: number | null;
    id: number; page: string | null; no_male: number | null; no_female: number | null;
    event_day: number | null; event_month: number | null; event_year: number | null;
    rite_day: number | null; rite_month: number | null; rite_year: number | null;
    note: string | null; persons: MentionOut[];
  };

  /**
   * Поднимает сохранённую запись в форму. Разбор ИОФ поля сделают сами —
   * значения приходят строкой, как если бы их набрали.
   */
  async function openEntry(id: number) {
    if (editingId !== null && editingId !== id) {
      warn("Сначала сохраните изменения или нажмите «Отменить»",
             "открыта другая запись — её правки иначе пропадут");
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
      if (editingId === null) {
        beforeEdit.current = { page, count, year, birthMonth, riteMonth };
      }
      const iof = (m: MentionOut) => [m.first_name, m.patronymic, m.surname].filter(Boolean).join(" ");
      const person = (m: MentionOut | undefined, base: Person): Person =>
        m ? { ...base, iof: iof(m), parsed: null, nameSurname: nameSurnameOf(m), place: m.place ?? "", rank: m.rank ?? "",
              confession: m.confession ?? base.confession, note: m.note ?? "" }
          : { ...base };
      const by = (role: string) => e.persons.find((m) => m.role_code === role);
      const ch = by("child");
      // Фамилия матери, которую дописала программа (п. 93), в поле не идёт:
      // поле — имя, и «Христина Петрова» при сохранении разобралась бы как
      // имя с отчеством (ревьюер 07.12.2026). Сохранение допишет её снова —
      // в форме пола ребёнка. Иная фамилия ребёнка остаётся, с отметкой «ИФ».
      const fatherM = by("father");
      const motherBase = (by("mother")?.surname ?? "").split("(")[0].trim();
      const chSurname = (ch?.surname ?? "").trim();
      const byMother = !!ch && !!chSurname && !!motherBase && !ch.patronymic?.trim()
        && !(fatherM?.first_name?.trim() || fatherM?.surname?.trim())
        && [motherBase, masculineSurname(motherBase), feminineSurname(motherBase)].includes(chSurname);
      setChild(ch ? (byMother ? iof({ ...ch, surname: null }) : iof(ch)) : "");
      setChildIF(!!ch && !byMother && nameSurnameOf(ch));
      setChildIFBox(!!ch && !byMother && nameSurnameOf(ch));
      setChildParsed(null);
      setChildSexManual((ch?.gender as Sex | null | undefined) ?? null);
      setAskSex(false);
      setPage(e.page);
      setCount(e.no_male ?? e.no_female ?? null);
      countManual.current = false;
      // Пол при открытии — у человека, колонка номера — только без него: у старых
      // записей они расходятся, и открытие само сменило бы номер (проверяющий 07.12).
      editSex.current = ((ch?.gender as Sex | null | undefined) ?? null) ?? columnSex(e);
      setBirthDay(e.event_day);
      setBirthMonth(e.event_month);
      // Год формы — год книги, то есть год крещения (у записи «в предыдущем
      // году» год рождения на единицу меньше).
      if ((e.rite_year ?? e.event_year) !== null) setYear(e.rite_year ?? e.event_year);
      setRiteDay(e.rite_day);
      setRiteMonth(e.rite_month);
      setRiteNextYear(prevYearOf(e));
      setOwnYear(ownYearOf(e));
      setEntryNote(e.note ?? "");
      setNoteShown(!!e.note);
      setFatherState(person(by("father"), { ...NEW_FATHER }));
      motherGone.disarm();
      autoMother.current = null;
      setMother(person(by("mother"), { ...NEW_MOTHER }));
      copiedPlace.current = null;
      childDocFor.current = {};
      godPicked.current = [false, false, false, false];
      setGod1(person(by("godparent1"), { ...EMPTY_PERSON }));
      setGod2(person(by("godparent2"), { ...EMPTY_PERSON }));
      setGod3(person(by("godparent3"), { ...EMPTY_PERSON }));
      setGod4(person(by("godparent4"), { ...EMPTY_PERSON }));
      setGodCount(by("godparent4") ? 4 : by("godparent3") ? 3 : 2);
      setKin1(kinOf(by("kin_godparent1")));
      setKin2(kinOf(by("kin_godparent2")));
      // У открытой записи свой причт; общий не трогается (clergy.tsx).
      clergyState.open([person(by("clergy1"), { ...EMPTY_PERSON }),
                        person(by("clergy2"), { ...EMPTY_PERSON }),
                        person(by("clergy3"), { ...EMPTY_PERSON })]);
      setEditingId(e.id);
      // После того как запись встала в форму: при ошибке выше «свой» файл
      // остался бы от записи, которая так и не открылась.
      entryScan.opened(e.scan_file ?? null, e.rite_year ?? e.event_year ?? null, e.arch ?? null);
      window.scrollTo({ top: 0 });
      // В день рождения, а не в «Счёт»: счёт теперь вне обхода клавишами.
      dayField.current?.focus();
    } catch (err) {
      report("Не удалось открыть запись", err);
    }
  }

  /** Что за запись — для вопроса «Удалить запись?» (11.11.2026). */
  function deletedWhat(): string {
    const e = saved.find((x) => x.id === editingId);
    if (!e) return "рождение";
    const no = e.no_male ?? ("no_female" in e ? (e as { no_female: number | null }).no_female : null);
    return ["рождение", e.page ? `стр. ${e.page}` : "", no !== null ? `№ ${no}` : "", (e.child) || ""].filter(Boolean).join(", ");
  }

  /** Вернуться туда, где стояли до правки. */
  function restoreAfterEdit() {
    const ended = editingId;
    const b = beforeEdit.current;
    beforeEdit.current = null;
    entryScan.closed();
    setEditingId(null);
    next();
    if (b) {
      setPage(b.page);
      setCount(b.count);
      setYear(yearWhileEditing.current ?? b.year);
      setBirthMonth(b.birthMonth);
      setRiteMonth(b.riteMonth);
    }
    if (b && freshWhileEditing.current && yearWhileEditing.current !== null) startFresh(yearWhileEditing.current);
    freshWhileEditing.current = false;
    yearWhileEditing.current = null;
    clergyState.close();
    // Запись открыта из «Списка на сверку…» — назад к нему (п. 110).
    editEnded(ended);
  }

  /** Отменить правку: форма пустая, запись в базе не тронута. */
  function cancelEdit() {
    // И жёлтый отказ, просивший закончить правку, больше не нужен (п. 210).
    dismissWarn();
    restoreAfterEdit();
  }
  useEscCancel(root, editingId, cancelEdit);

  /**
   * Готовит форму к следующей записи.
   *
   * Счёт ставится сам, по полу (эффект выше). До 08.10.2026 он не менялся:
   * заказчик 24.08.2026 отменил «+1 к прошлому» — счёт раздельный по
   * мальчикам и девочкам, и число приходилось перенабирать. Вариант «по
   * полу» он принял сам и попросил убрать поле из обхода клавишами.
   *
   * Курсор уходит в день рождения — первое поле, которое набирают.
   *
   * Страница, месяц и причт остаются: они меняются реже, чем раз в запись.
   */
  function next() {
    motherGone.arm(latestMother.current.iof);
    nextTurn();
    godPicked.current = [false, false, false, false];
    setRiteNextYear(false);
    // Месяц рождения взрослого следующей записи не годится (п. 262).
    if (ownYear !== undefined) {
      const rite = monthsNow.current.riteMonth;
      setBirthMonth(rite);
      // Уход из дня обряда ниже (фокус — в первое поле) решал бы по дням сохранённой записи.
      monthsNow.current = { eventDay: null, eventMonth: rite, riteDay: null, riteMonth: rite };
    }
    setOwnYear(undefined);
    copiedPlace.current = null;
    autoMother.current = null;
    surnameDoneFor.current = null;
    childDocFor.current = {};
    setChild("");
    setChildIF(false);
    setChildIFBox(false);
    setChildParsed(null);
    setEntryNote("");
    setNoteShown(false);
    setChildSexManual(null);
    setAskSex(false);
    setFatherState({ ...NEW_FATHER });
    setMother({ ...NEW_MOTHER });
    setGod1({ ...EMPTY_PERSON });
    setGod2({ ...EMPTY_PERSON });
    setGod3({ ...EMPTY_PERSON });
    setGod4({ ...EMPTY_PERSON });
    setGodCount(2);
    setKin1({ ...NEW_KIN });
    setKin2({ ...NEW_KIN });
    setBirthDay(null);
    setRiteDay(null);
    countManual.current = false;
    monthManual.current = false;
    riteMonthManual.current = false;
    monthPending.current = NO_WAIT;
    riteFilled.current = false;
    dayField.current?.focus();
    dayField.current?.select();
  }

  /**
   * Ctrl+Enter (на Маке — Cmd+Enter) сохраняет из любого поля.
   *
   * Заказчик 13.09.2026 на вопрос «где приходится браться за мышь»: «чтобы
   * нажать кнопку „сохранить и следующая“». Последнее поле формы было тупиком:
   * Enter из него никуда не вёл. Обычный Enter по-прежнему ведёт по форме.
   */
  function hotkeys(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !busy) {
      e.preventDefault();
      void save();
    }
  }

  // Строки «Набрано» перерисовываются, только когда изменились они сами, а не
  // на каждую букву в форме: на старом компьютере набор отставал тем больше,
  // чем больше набрано (Олег 30.12.2026, п. 279).
  const openLatest = useRef(openEntry);
  openLatest.current = openEntry;
  const savedRows = useMemo(() => shown.map((e) => (
      <tr key={e.id} className={[rowSexClass(e), e.id === editingId ? "editing" : ""].filter(Boolean).join(" ")}>
        <td>
          {/* Номер первым, как в браках и смертях (Роман 28.09.2026);
              с колонкой — единственное место, где видно, что счёт лёг
              по полу ребёнка (инцидент 13.09.2026). */}
          {e.no_male !== null ? `№ м. ${e.no_male}` : e.no_female !== null ? `№ ж. ${e.no_female}` : "без №"}
          {" · "}{dayMonth(e.event_day, e.event_month)}{ownYearOf(e) !== undefined && `.${ownYearOf(e)}`} · {e.child || "без имени"}
          {/* Отец в строке: правка отца иначе в списке не видна (Роман 23.09.2026). */}
          {e.father && <span className="sub"> · отец {e.father}</span>}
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
    <div onKeyDown={hotkeys} ref={root} className="birth formroot" data-form-name="Рождения">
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
          <b>Правка записи</b> — сохранённая запись открыта в форме. «Сохранить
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
          {/* Вне обхода клавишами: счёт ставится сам, по полу ребёнка (Роман
              08.10.2026). Мышью и кнопками «+/−» поправить можно. */}
          <NumberField
            label="Счёт"
            note={isThrough(saved) ? "сквозной" : null}
            noteTitle={THROUGH_TITLE}
            value={count}
            onChange={typeCount}
            min={1}
            inputRef={countField}
            noTab
          />
        </div>
        {entryScan.pageHint(page)}
        {/* Даты рождения и крещения — одной строкой, если ширины хватает
            (27.09.2026: минус строка высоты); узко — переносятся. */}
        <div className="row wrap">
          <NumberField label="Рожд., день" value={birthDay} onChange={typeBirthDay} min={1} max={31} inputRef={dayField} />
          <OwnYearLink value={ownYear} title="Другой год рождения — если он написан в книге" onChange={changeOwnYear} />
          {/* Месяцы ставятся сами и стоят вне обхода клавишами, как «Счёт» (Роман
              12.10.2026). Пустой месяц — у первой записи книги — в обходе
              остаётся: иначе до него только мышью. */}
          <NumberField label="месяц" value={birthMonth} onChange={changeBirthMonth} min={1} max={12}
                       noTab={birthMonth !== null} auto={monthAuto().event} />
          <OwnYearField label="Год рожд." value={ownYear} bookYear={year} onChange={changeOwnYear} />
          <NumberField label="Крещ., день" onLeave={leaveDay} value={riteDay} onChange={typeRiteDay} min={1} max={31} />
          <NumberField label="месяц" value={riteMonth} onChange={typeRiteMonth} min={1} max={12}
                       noTab={riteMonth !== null} auto={monthAuto().rite} />
        </div>
        {ownYear === undefined && <NextYear eventMonth={birthMonth} riteMonth={riteMonth} year={year} rite="крещение"
                  checked={riteNextYear} onChange={setRiteNextYear} />}
        <div className="childline">
        <IofField
          label="Ребёнок"
          singleWord
          nameSurname={nameSurnameNow({ iof: child, nameSurname: childIF })}
          onNameSurname={childIFBox ? setChildIF : undefined}
          modernOverride={fullChild ?? childByMother}
          value={child}
          onChange={(text, parsed) => {
            setChild(text);
            setChildParsed(parsed);
            setEntryNote((n) => staleDocNotes(n, text, childDocFor.current));
          }}
          placeholder="имя"
          onResolved={(text, note) => {
            markDocNotes(text, note, childDocFor.current);
            setChild(text);
            setChildParsed(null);
            setEntryNote((n) => appendNote(n, note));
          }}
        />
        <label className="unknownbox" title="Ставит пометку «незаконнорожденный» в примечание записи">
          {/* Вне обхода клавишами, как «личность не установлена» у умершего. */}
          {/* Отмечен и при открытом пустом «Прим.» (п. 208, Роман 21.12.2026:
              стёрли примечание — поле осталось, а флажок снимался,
              «нелогично»). Своё примечание без пометки — флажок снят, щелчок
              её ставит (ревьюер 21.12.2026). */}
          <input type="checkbox" checked={noteShown || !!entryNote} tabIndex={-1} data-illegitimate
                 onChange={(e) => void setIllegitimate(e.target.checked)}
                 onKeyDown={(e) => {
                   if (e.key !== "Enter") return;
                   e.preventDefault();
                   const first = root.current?.querySelector<HTMLInputElement>(".childline input[data-field]");
                   if (first) focusNextField(first);
                 }} />
          незаконнорожд./прим.
        </label>
        </div>
        {(entryNote || noteShown) && (
          <div className="field">
            <label>Прим.</label>
            <div className="fieldbody">
              <input data-field value={entryNote} onChange={(e) => setEntryNote(e.target.value)}
                     autoComplete="off" spellCheck={false}
                     onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); focusNextField(e.currentTarget, e.shiftKey ? -1 : 1); } }} />
            </div>
          </div>
        )}
        {/* Запасной выбор пола (п. 120, Роман 14.12.2026): пока имя не сверено,
            пол спросит окно сверки — кнопки здесь закрыло бы оно. Остаются для
            сверенного имени без пола (прежнее решение) и «имени нет». */}
        {child.trim() && childParsed && !childParsed.gender && (childParsed.known_name || childParsed.name_missing) && (
          <div className="field">
            <label>Пол</label>
            <div className={"fieldbody sexpick" + (askSex ? " ask" : "")}>
              <button
                type="button"
                className={childSexManual === "М" ? "on" : ""}
                onClick={() => { setChildSexManual("М"); setAskSex(false); }}
              >
                мальчик
              </button>
              <button
                type="button"
                className={childSexManual === "Ж" ? "on" : ""}
                onClick={() => { setChildSexManual("Ж"); setAskSex(false); }}
              >
                девочка
              </button>
              <span className="fieldhint">
                {askSex
                  ? "Не сохранено: выберите, мальчик это или девочка, — от пола зависит колонка счёта"
                  : "имени нет в словаре — от пола зависит колонка счёта"}
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Отец | мать и восприемники парами — на широкой форме (27.09.2026). */}
      <div className="cols">
      {fatherFolded && (
        <FoldLine block="birth_father" title="Отец" summary={foldSummary([father])} onOpen={() => foldFather(false)} />
      )}
      <PersonBlock hidden={fatherFolded}
        title="Отец"
        person={father}
        onChange={setFather}
        rankKind="rank"
        placeDefaults={placeDefaults}
        onPlaceRenamed={renamePlace}
        withConfession
        confessionLabel="Вероисп."
        gender="М"
        defaultRank={editingId === null ? "father" : undefined}
        onPickPerson={pickFather}
        withWives
        titleAfter={<FoldLink block="birth_father" onFold={() => foldFather(true)} />}
      />
      {motherFolded && (
        <FoldLine block="birth_mother" title="Мать" summary={foldSummary([mother])} onOpen={() => foldMother(false)} />
      )}
      <PersonBlock hidden={motherFolded}
        title="Мать"
        person={mother}
        onChange={setMotherFromBlock}
        inputRef={motherIof}
        rankKind="rank"
        placeDefaults={placeDefaults}
        onPlaceRenamed={renamePlace}
        withConfession
        confessionLabel="Вероисп."
        gender="Ж"
        enterToEmpty
        keepWifeRank
        onIofLeave={motherLeft}
        onIofResolved={motherLeft}
        onPickPerson={(hint) => {
          // Мать из подсказки — «законная жена его», а не звание из её
          // прежней записи («крестьянская жена»; Роман 16.11.2026). Только в
          // новой записи и при отце: без отца это звание стирали (23.09).
          const wife = editingId === null && !!latestFather.current.iof.trim();
          pickInto(setMother)(wife ? { ...hint, rank: MOTHER_RANK } : hint);
        }}
        titleAfter={<FoldLink block="birth_mother" onFold={() => foldMother(true)} />}
      />
      </div>
      {godsFolded && (
        <FoldLine block="birth_godparents" title="Восприемники"
                  summary={foldSummary([god1, god2, god3, god4])} onOpen={() => foldGods(false)} />
      )}
      <div className="cols" hidden={godsFolded}>
      {god1Folded && (
        <FoldLine block="birth_godparent1" title="Восприемник 1" summary={foldSummary([god1])} onOpen={() => foldGod1(false)} />
      )}
      <PersonBlock hidden={god1Folded}
        title="Восприемник 1"
        titleAfter={<FoldLink block="birth_godparent1" onFold={() => foldGod1(true)} />}
        person={god1}
        onChange={godChange(0, setGod1)}
        inputRef={god1Iof}
        rankKind="rank"
        placeDefaults={placeDefaults}
        onPlaceRenamed={renamePlace}
        onPickPerson={godPick(0, setGod1)} onIofLeave={godPlaceFromFather(0, setGod1)}
          defaultRank={godRank}
      />
      {god2Folded && (
        <FoldLine block="birth_godparent2" title="Восприемник 2" summary={foldSummary([god2])} onOpen={() => foldGod2(false)} />
      )}
      <PersonBlock hidden={god2Folded}
        title="Восприемник 2"
        titleAfter={<FoldLink block="birth_godparent2" onFold={() => foldGod2(true)} />}
        person={god2}
        onChange={godChange(1, setGod2)}
        rankKind="rank"
        placeDefaults={placeDefaults}
        onPlaceRenamed={renamePlace}
        onPickPerson={godPick(1, setGod2)} onIofLeave={godPlaceFromFather(1, setGod2)}
          defaultRank={godRank}
      />
      {godCount >= 3 && (
        <PersonBlock
          title="Восприемник 3"
          person={god3}
          onChange={godChange(2, setGod3)}
          rankKind="rank"
        placeDefaults={placeDefaults}
        onPlaceRenamed={renamePlace}
          onPickPerson={godPick(2, setGod3)} onIofLeave={godPlaceFromFather(2, setGod3)}
          defaultRank={godRank}
        />
      )}
      {godCount >= 4 && (
        <PersonBlock
          title="Восприемник 4"
          person={god4}
          onChange={godChange(3, setGod4)}
          rankKind="rank"
        placeDefaults={placeDefaults}
        onPlaceRenamed={renamePlace}
          onPickPerson={godPick(3, setGod4)} onIofLeave={godPlaceFromFather(3, setGod4)}
          defaultRank={godRank}
        />
      )}
      </div>
      <div className="addrow" hidden={godsFolded}>
        {/* Выключатель подстановки звания восприемникам (Роман 07.10.2026):
            помнится в приходе; вне обхода клавишами. */}
        <label className="unknownbox autorank"
               title="Включено — восприемнику сразу вписывается самое частое в приходе звание">
          <input type="checkbox" checked={autoRankGod} tabIndex={-1} data-auto-rank
                 onChange={(e) => setAutoRankGod(e.target.checked)} />
          звание само
        </label>
        <FoldLink block="birth_godparents" onFold={() => foldGods(true)} />
        {godCount < 4 && (
          <button type="button" className="toggle" onClick={() => setGodCount((n) => n + 1)}>
            Добавить восприемника
          </button>
        )}
      </div>

      {kinFolded && (
        <FoldLine block="birth_kin" title="Родственники восприемников и родителей" summary={foldSummary([kin1, kin2])}
                  onOpen={() => foldKin(false)} />
      )}
      <div className="cols" hidden={kinFolded} data-kin-blocks>
        {([[kin1, setKin1, "Родственник восприемника или родителя № *"], [kin2, setKin2, "Родственник восприемника или родителя № **"]] as const)
          .map(([k, set, title], i) => (
            <PersonBlock key={i} title={title} person={k}
                         onChange={(p) => set((s) => ({ ...s, ...p }))}
                         gender={kinSex(k.kinship)} rankKind="rank"
                         placeDefaults={placeDefaults} onPlaceRenamed={renamePlace}
                         onPickPerson={(hint) => set((p) => ({ ...p, place: hint.place ?? p.place, rank: hint.rank ?? p.rank }))}
                         onIofLeave={() => {
                           // НП — у того, чей он родственник (п. 106): только новая запись.
                           if (editingId !== null || k.place.trim()) return;
                           const place = kinPlace(k.kinOf, kinPlaces);
                           if (!place) return;
                           set((s) => withKinPlace(s, kinPlaces));
                           return place;
                         }}
                         titleAfter={i === 0 ? <FoldLink block="birth_kin" onFold={() => foldKin(true)} /> : undefined}
                         before={<>
                           <Suggest label="Чей родств." kind="kin_of" value={k.kinOf} browse skipFilled only={kinOfBirth(godCount, [god1, god2, god3, god4].flatMap((g, n) => (g.iof.trim() ? [] : [n + 1])))}
                                    onChange={(kinOf) => set((s) => (editingId === null ? withKinPlace({ ...s, kinOf }, kinPlaces) : { ...s, kinOf }))} />
                           <Suggest label="Родство" kind="kinship" value={k.kinship} browse skipFilled
                                    onChange={(kinship) => set((s) => ({ ...s, kinship }))} />
                         </>} />
          ))}
      </div>

      {/* Церковнослужители. В Excel они стоят в той же строке записи —
          колонки 47–55 листа «1»: ИОФ, Звание, Прим., без НП
          и вероисповедания. Заполненный причт сворачивается в строку:
          он меняется раз в дело, а высота нужна каждой записи. */}
      <ClergyBlock
        people={[clergy1, clergy2, clergy3]}
        onChange={(i, p) => clergyState.setAt(i, p)}
        reloadKey={clergyState.savedTimes}
      />

      {/* Кнопка прилипает к низу окна. Заказчик 27.08.2026: «все поля
          не умещаются по высоте экрана и приходится скролить вниз чтобы нажать
          кнопку сохранить и следующая». Прокрутка на каждой записи — это
          и время, и рука на мыши, которой он просил избегать. */}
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
          <h2 className="savedhead"><span>Набрано: {saved.length}{year !== null && <span className="ofyear"> — за {year} год</span>}</span>
            <EntryOrderToggle byBook={byBook} onChange={setByBook} /></h2>
          <CountGaps saved={saved} who={{ М: "Мальчики", Ж: "Девочки" }} onOpen={(id) => { if (id === editingId) return; notFromReview(); void openEntry(id); }} />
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

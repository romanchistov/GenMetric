import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { FormTurn } from "./formturn";
import { FormYear } from "./formyear";
import { isLate } from "./staleguard";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { pickedChild, brideFromWife, feminineSurname, masculineSurname, maskFragment, nameDiff, noNameWord, onlyFeminineOf, showNoName, showNoNameFio, titleCase, typedCase } from "./names";
import { focusNextField, focusNextEmptyField, scrollInList, toScanNo } from "./focus";
import type { Item } from "./Suggest";
import { report } from "./errors";
import NameResolve from "./NameResolve";
import { bookKey, bookWords, bookWordsChanged } from "./bookwords";

export type Parsed = {
  first_name: string | null;
  first_name_modern: string | null;
  patronymic: string | null;
  patronymic_modern: string | null;
  surname: string | null;
  gender: string | null;
  father_name: string | null;
  known_name: boolean;
  /** Имя опознано по соответствию человека («Пискарь» → «Кесарь»). */
  name_alias: string | null;
  patr_alias: string | null;
  /** Второе слово похоже на отчество, но словарю неизвестно. */
  patr_unknown: string | null;
  /** Имя в книге не указано — первым словом стоит «***». */
  name_missing?: boolean;
  /** Фамилии (и её формы другого рода) в приходе ещё не набирали. */
  surname_new?: boolean;
};

/**
 * Пометка написания из книги, которую выбор персоны дописывает в примечание
 * (Евгения, Роман 14.12.2026, п. 115): набранное книжное слово — его,
 * иначе — запомненная у персоны.
 */
export function pickedNote(hint: PersonHint): string {
  return (hint.book_note || hint.doc_note || "").trim();
}

/** Пометка в примечание после сверки: как было написано в документе. */
export function docNote(kind: "name" | "patr", word: string): string {
  return `${kind === "patr" ? "Отчество" : "Имя"} в документе: ${word}`;
}

export type PersonHint = {
  iof: string;
  place: string | null;
  rank: string | null;
  gender: string | null;
  uses: number;
  /** Сохранён как имя и фамилия без отчества — выбор ставит «ИФ» сам (Роман
   *  15.10.2026). У ребёнка из записи о рождении — нет. */
  name_surname?: boolean;
  /** Вероисповедание — последнее набранное (Олег, Роман 02.12.2026, п. 69). */
  confession?: string | null;
  /** Пометки написания из книги, сохранённые у персоны (п. 115). */
  doc_note?: string | null;
  /** Невестой выбрана чья-то жена (п. 259): НП и звание прежней персоны уходят. */
  from_wife?: boolean;
  /** Звание по роли поля: жених, невеста (п. 275). */
  role_rank?: string | null;
  /** Найдена по написанию книги — пометки к заменённым словам (п. 115). */
  book_note?: string | null;
  /** Ребёнок из записи о рождении (подсказка умершего): его родитель, место
   *  родителя и дата рождения — чтобы различать тёзок (Роман 30.09.2026). */
  infant?: { kin: string | null; parent: string | null; place: string | null;
             rank: string | null; born: string | null;
             /** Имя в рождении записано иначе, чем набрано (п. 255). */
             other_name?: boolean;
             /** Фамилия родителя; второе слово имени — фамилия (п. 269). */
             parent_surname?: string | null; name_surname?: boolean;
             /** Родитель сохранён именем и фамилией — ему «ИФ». */
             parent_name_surname?: boolean };
  /** Год смерти: в живых ролях такие — в конце списка с «†» (Роман 16.10.2026:
   *  «это повод остановиться и разобраться»). */
  died?: number | null;
  /** Жена этой строки: у отца с разными жёнами строка на каждую (задача 5,
   *  Роман 25.11.2026). Выбор подставляет её в мать. */
  wife?: Wife;
  /** Жена единственная — подставляется, но не подписывается (долг п. 25). */
  lone_wife?: boolean;
};

/** Жена из памяти пар — как `records::Wife` и ответ `suggest_spouse`. */
export type Wife = { iof: string; place: string | null; rank: string | null; name_surname?: boolean; confession?: string | null };

type InfantHint = {
  iof: string; gender: string | null; kin: string | null; parent: string | null;
  place: string | null; rank: string | null; born: string | null;
  other_name?: boolean; parent_surname?: string | null; name_surname?: boolean; parent_name_surname?: boolean;
};

/**
 * Поле ИОФ.
 *
 * Показывает два вида подсказок сразу, и порядок здесь принципиален.
 *
 * СВЕРХУ — персоны, уже занесённые в базу, вместе с населённым пунктом
 * и званием. Заказчик 17.08.2026: «я хочу чтобы во всех полях ИОФ индексатор
 * предугадывал уже занесённого в базу человека, а не отдельно имя, отчество
 * и фамилию». Выбор такой строки заполняет три поля разом, а для отца ещё
 * и данные жены. На его работе по одному приходу 36% вводимых строк ИОФ
 * уже встречались раньше.
 *
 * НИЖЕ — пословные подсказки по словарю: имя, потом отчество, потом фамилия.
 * Они нужны для людей, которых в базе ещё нет, а таких большинство при первом
 * проходе по приходу.
 *
 * Разбор набранного на части идёт всегда: и для новых, и для выбранных.
 */

type Props = {
  /** Умерший: в подсказке первыми младенцы из записей о рождении
   *  (Роман 28.09.2026). */
  preferInfant?: boolean;
  /** Полное ИОФ ребёнка или умершего младенца — в строке разбора вместо
   *  современного написания (Роман 19.10.2026: «Федор Андреевич Голяков М»). */
  modernOverride?: string | null;
  /** Умершему предлагать детей из записей о рождении прихода отдельными
   *  строками, каждого со своим родителем (Роман 30.09.2026). По всему
   *  приходу, а не по делу года: умерший в январе родился в прошлом году. */
  infantRows?: boolean;
  /** Год на форме смертей: дети, родившиеся не позже него (и не раньше чем
   *  за 7 лет) — после импорта в приходе рождения за много лет. */
  infantYear?: number | null;
  /** НП умершего, если уже набран: только дети этой деревни (Роман 03.10.2026:
   *  19 «Евдокий» на весь приход). */
  infantPlace?: string | null;
  /** Встанет ли в форму мать выбранного ребёнка (или уже стоит): тогда его
   *  фамилию по ней допишет сохранение (п. 269). */
  motherInForm?: (child: NonNullable<PersonHint["infant"]>) => boolean;
  label: string;
  value: string;
  onChange: (text: string, parsed: Parsed | null) => void;
  onPickPerson?: (hint: PersonHint) => void;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLInputElement>;
  /** Пол персоны, известный из её роли: отец всегда М, мать всегда Ж.
   *  Нужен, чтобы не предлагать мужчине женское отчество. Для ребёнка
   *  и восприемников роль пола не задаёт — тогда берём из разбора имени. */
  gender?: "М" | "Ж";
  /** Пол в `gender` угадан по имени в этом же поле, а не задан ролью: пока
   *  набирается первое слово, подсказка имён его не слушает (Роман
   *  20.10.2026: «Мари» разбиралось мужским, и «Мария» пропадала). */
  genderGuessed?: boolean;
  /**
   * Сверка со справочником решена: в поле — имя из словаря, в примечание —
   * «Имя в документе: …». Родитель дописывает примечание персоне (или записи
   * у ребёнка). Без обработчика поле просто меняет текст.
   */
  onResolved?: (iof: string, note: string) => void;
  /** Поле из одного слова (имя ребёнка): выбор из списка сразу ведёт в
   *  следующее поле, без пробела и второго Enter (Роман 06.10.2026). */
  singleWord?: boolean;
  /** Enter ведёт к первому ПУСТОМУ полю — у матери НП, звание и
   *  вероисповедание уже подставлены (Роман 06.10.2026). */
  enterToEmpty?: boolean;
  /** Настоящий уход из поля (не потеря фокуса окном). */
  onLeave?: () => void;
  /** Без отметки «такой фамилии ещё не было» — причт: его фамилии в память
   *  фамилий прихода не идут. */
  noSurnameMark?: boolean;
  /** Поле матери: персону со званием «законная жена его» подсказывать как
   *  есть. В остальных полях звание жены показывается по званию мужа —
   *  «крестьянская жена» (Роман 06.10.2026). */
  keepWifeRank?: boolean;
  /** Поле невесты в новой записи: выбрана чья-то жена — без фамилии мужа,
   *  звания и НП, курсор остаётся дописать девичью (п. 259). */
  brideOnly?: boolean;
  /** Жених или невеста новой записи: звание выбранного — по обычаю прихода (п. 275). */
  rankRole?: "groom" | "bride";
  /** Поле «Отец»: тёзки с разными жёнами — строкой на жену (задача 5). */
  withWives?: boolean;
  /** Отметка «ИФ»: второе слово — фамилия (Роман 14.10.2026). Флажок
   *  показывается, когда в поле два слова; без обработчика — не показывается. */
  nameSurname?: boolean;
  /** Что показывает флажок «ИФ», если не то же, что `nameSurname`: отметка,
   *  поставленная до второго слова (п. 204), ещё не действует, но видна. */
  nameSurnameMark?: boolean;
  onNameSurname?: (on: boolean) => void;
  /** Поле ФИО списка (спека 2026-12-16-fio-v-spiske): фамилия первым словом.
   *  Пословная подсказка — фамилия, имя, отчество; люди — «фамилия первой»,
   *  и из строк списков; разбор и сверка — по ИОФ, собранному из ФИО (два
   *  слова — фамилия и имя, одно — только фамилия, без сверки). */
  surnameFirst?: boolean;
};

/** ФИО «фамилия первой» → ИОФ: первое слово — в конец (как `fio_to_iof`). */
export function fioToIof(text: string): string {
  const w = text.trim().split(/\s+/).filter(Boolean);
  return w.length < 2 ? w.join(" ") : [...w.slice(1), w[0]].join(" ");
}
/** ИОФ → ФИО «фамилия первой» (как `records::fio_order`). */
export function iofToFio(text: string): string {
  const w = text.trim().split(/\s+/).filter(Boolean);
  return w.length < 2 ? w.join(" ") : [w[w.length - 1], ...w.slice(0, -1)].join(" ");
}

/** п. 134: имена и отчества, которые на «Ал»…«Алекс» показываются вместе. */
const ALEX: Record<string, string[]> = {
  first_name: ["александр", "алексей", "александра"],
  patronymic: ["александров", "алексеев", "александрова", "алексеева",
               "александрович", "алексеевич", "александровна", "алексеевна"],
};

export default function IofField({
  label, value, onChange, onPickPerson, placeholder, inputRef, gender, genderGuessed, onResolved, preferInfant, modernOverride,
  infantRows,
  infantYear,
  infantPlace,
  motherInForm,
  singleWord, enterToEmpty, onLeave, noSurnameMark, keepWifeRank, brideOnly, rankRole, withWives, nameSurname, nameSurnameMark, onNameSurname,
  surnameFirst,
}: Props) {
  const nameSurnameRef = useRef(!!nameSurname);
  nameSurnameRef.current = !!nameSurname;
  // ФИО списка: разбор — по ИОФ из ФИО; два слова — фамилия и имя («ИФ»).
  // Одно слово — фамилия: разбирать и сверять нечего.
  const fioWords = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
  const parseArgs = (t: string) => surnameFirst
    ? { text: fioToIof(t), nameSurname: fioWords(t) === 2 }
    : { text: t, nameSurname: nameSurnameRef.current };
  const NAME_AT = surnameFirst ? 1 : 0;
  const PATR_AT = surnameFirst ? 2 : 1;
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  // Ушли из поля — можно показать отметку о новой фамилии; пока набирают,
  // недописанная фамилия всегда «новая».
  const [left, setLeft] = useState(false);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const parsedRef = useRef<Parsed | null>(null);
  const [words, setWords] = useState<Item[]>([]);
  /** Слова «как в книге» — серая пометка в подсказке (п. 140). */
  const [book, setBook] = useState<Set<string>>(new Set());
  useEffect(() => { if (words.length) void bookWords().then(setBook); }, [words]);
  const [persons, setPersons] = useState<PersonHint[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  /** Сколько в списке детей-тёзок первой строки (0 — тёзок нет). */
  const [namesakes, setNamesakes] = useState(0);
  const [namesFirstShown, setNamesFirstShown] = useState(false);
  /** НП умершего набран, детей с таким именем в нём нет, а в приходе есть:
   *  сколько их. Пустой список без объяснения читался как «не работает». */
  const [elsewhere, setElsewhere] = useState(0);
  const seq = useRef(0);
  const justPicked = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // onPickPerson приходит из формы новой функцией на каждую перерисовку.
  // Пока он стоял в зависимостях эффекта ниже, эффект срабатывал второй раз
  // уже после того, как флаг justPicked был израсходован, и список подсказок
  // открывался снова сразу после выбора. Заказчик 24.08.2026: «при его выборе
  // списки не прячутся, а должны». Держим в ссылке, а не в зависимостях.
  const onPickPersonRef = useRef(onPickPerson);
  onPickPersonRef.current = onPickPerson;
  const wantPersons = Boolean(onPickPerson);

  const tokens = value.split(/\s+/);
  const wordIndex = tokens.length - 1;
  const currentWord = tokens[wordIndex] ?? "";
  const KINDS = surnameFirst ? ["surname", "first_name", "patronymic"] as const : ["first_name", "patronymic", "surname"] as const;
  // Отмечено «ИФ» — второе слово фамилия, и подсказка — фамилий (Евгения,
  // 16.12.2026, п. 171: «программа же предлагает отчество даже при нажатом
  // чекбоксе "ИФ"», Enter брал отчество).
  const ifSurname = !surnameFirst && !!nameSurname && wordIndex === 1;
  const kind = ifSurname ? "surname" : KINDS[Math.min(wordIndex, 2)];
  const KIND_TITLE = ifSurname ? "фамилия"
    : (surnameFirst ? ["фамилия", "имя", "отчество"] : ["имя", "отчество", "фамилия"])[Math.min(wordIndex, 2)];

  // Разбор на имя, отчество и фамилию — на каждое изменение.
  //
  // Ответ на прежнее значение обязан пропадать. Он несёт с собой то самое
  // прежнее значение и отдаёт его родителю через onChange — при быстром
  // наборе «Мария» ответ на «Мари» приходил после последней буквы и
  // стирал её. Поймано сквозной проверкой на Windows 18.09.2026 (сборка #27):
  // на снимке в поле осталось «Мари». Тот же приём, что у подсказок: счётчик.
  const parseSeq = useRef(0);
  const turn = useContext(FormTurn);
  const formYear = useContext(FormYear);
  const turnRef = useRef(turn);
  turnRef.current = turn;
  useEffect(() => {
    const mine = ++parseSeq.current;
    // Флаг набора читается здесь, до эффекта подсказок, который его снимает.
    const byKeyboard = typed.current;
    if (surnameFirst && fioWords(value) < 2) {
      parsedRef.current = null;
      setParsed(null);
      onChangeRef.current?.(value, null);
      return;
    }
    invoke<Parsed>("parse_iof", parseArgs(value))
      .then((result) => {
        if (mine !== parseSeq.current) return; // поле уже изменилось
        // Форма очищена, а перерисовка или этот эффект ещё не дошли (п. 271).
        if (isLate(turnRef.current) || valueRef.current !== value) return;
        parsedRef.current = result;
        setParsed(result);
        onChangeRef.current?.(value, result);
        // Заполнено не с клавиатуры — жена от мужа, персона из архива,
        // запись на правку: из поля никто не выйдет, и сверка при уходе не
        // сработает (Роман 24.09.2026: «у матери не отрабатывает с
        // отчеством», «у восприемников не отрабатывает имя»). Сверяем сразу.
        // Только видимое поле: причт общий для трёх форм (27.09.2026), и
        // набор в одной форме приходит в скрытые не с клавиатуры — без этой
        // проверки они открывали окна сверки на каждую букву (стенд #36).
        if (!byKeyboard && value.trim() && inputEl.current?.offsetParent != null)
          decide(result, value.trim());
      })
      .catch((e) => {
        parsedRef.current = null;
        setParsed(null);
        report("Не удалось разобрать имя, отчество и фамилию", e);
      });
  }, [value, nameSurname]);

  /**
   * Закрывает список и отменяет всё, что уже улетело за подсказками.
   *
   * Отмена здесь — главное. Запрос подсказок уходит на каждое нажатие, и когда
   * человек выбирает строку, предыдущий запрос ещё в пути. Вернувшись, он
   * открывал список заново — тот самый «при его выборе списки не прячутся»,
   * который заказчик написал дважды, 24 и 27 августа. В первый раз я починил
   * зависимости эффекта, а не это, и поломка осталась.
   *
   * Увеличенный счётчик делает ответ на прежний запрос неактуальным: сравнение
   * mine !== seq.current в обработчике ответа отбросит его.
   */
  function closeSuggestions() {
    seq.current += 1;
    setOpen(false);
    setPersons([]);
    setWords([]);
    setElsewhere(0);
  }

  // Только набор с клавиатуры открывает список: программная подстановка
  // (жена по мужу, причт из списка) — нет. Заказчик 15.09.2026, см. Suggest.tsx.
  const typed = useRef(false);
  // Слово выбрано из подсказки (имя, отчество) — список не закрывается, а
  // сразу показывает персон с этим началом (Роман 12.11.2026, п. 145:
  // «Евдокия Иванова Козлова» находилась, только когда начнёшь фамилию).
  // Заранее строка не выбрана: Enter, как раньше, ведёт дальше по форме, а
  // Ctrl+Enter сохраняет запись.
  const afterWord = useRef(false);
  const [softList, setSoftList] = useState(false);

  // Подсказки: персоны по всей строке и слова по текущему слову.
  useEffect(() => {
    // Флаг снимается сразу, на любом пути — см. Suggest.tsx (ревьюер 18.09.2026).
    const byKeyboard = typed.current;
    typed.current = false;
    const wordPicked = afterWord.current;
    afterWord.current = false;
    setSoftList(wordPicked);
    if (justPicked.current) {
      justPicked.current = false;
      closeSuggestions();
      return;
    }
    const query = value.trim();
    if (query.length < 1) {
      closeSuggestions();
      return;
    }
    // Не с клавиатуры — список не трогаем: ни открывать, ни закрывать.
    // Закрывать нельзя: у восприемника пол приходит после разбора имени
    // и перезапускает эффект — открытый по набору список пропадал бы.
    if (!byKeyboard) return;
    const mine = ++seq.current;
    // Первое слово (имя) ещё набирается — пол, угаданный по нему же, не в
    // счёт: «Мари» разобралось мужским, и в подсказке остались Мариав,
    // Мариан, Марий, Марин без «Марии» (Роман 20.10.2026). Пол роли (мать,
    // отец) — в счёт всегда.
    const typingFirst = value.trimStart().split(/\s+/).length <= (surnameFirst ? 2 : 1);
    const askedGender = typingFirst
      ? (genderGuessed ? null : gender ?? null)
      : gender ?? parsedRef.current?.gender ?? null;

    Promise.all([
      wantPersons
        ? invoke<PersonHint[]>("suggest_person", {
            // 10 и пункт из поля НП — первыми (Роман 30.11.2026, п. 60: из 58
            // Георгиев шесть самых частых были из других пунктов).
            prefix: query, limit: 10, place: infantPlace?.trim() || null,
            gender: askedGender,
            // Дети идут своими строками (infantRows) — тогда в общем списке
            // их поднимать незачем.
            preferInfant: (preferInfant ?? false) && !infantRows,
            keepWifeRank: keepWifeRank ?? false,
            wives: withWives ?? false,
            // Умерших — в конец списка, кроме поля «Умерший».
            living: !(preferInfant ?? false),
            surnameFirst: surnameFirst ?? false,
            // Чаще набранные в книгах этих лет — выше (п. 273).
            year: formYear, role: rankRole ?? null,
          })
        : Promise.resolve([] as PersonHint[]),
      wantPersons && infantRows
        ? invoke<InfantHint[]>("suggest_infant", {
            // 30 — чтобы при десятках тёзок за год нужный не выпал из списка
            // (список прокручивается); порядок — от недавно родившихся.
            prefix: query, limit: 30, year: infantYear ?? null,
            place: infantPlace?.trim() || null,
            gender: askedGender,
          })
        : Promise.resolve([] as InfantHint[]),
      currentWord.length > 0
        ? invoke<Item[]>("suggest", {
            kind, prefix: currentWord, limit: 6,
            // Пол роли важнее пола, угаданного по имени: «Никита» словарь
            // знает и как мужское, и как основу женских вариантов.
            gender: askedGender,
          })
        : Promise.resolve([] as Item[]),
    ])
      .then(([knownPersons, infants, dictWords]) => {
        if (mine !== seq.current) return;
        // ФИО списка: фамилии людей из подсказки — и словом (Роман
        // 18.12.2026, п. 194: «плохо что предлагает только персону, а
        // фамилию не предлагает»). Фамилии строк списков в частотах нет.
        // «ё» = «е», как в подсказке людей (ревьюер 18.12.2026: «Ел» — «Ёлкин»).
        const low = (t: string) => t.toLowerCase().replace(/ё/g, "е");
        const typedLow = low(currentWord.trim());
        const fromPeople: Item[] = kind === "surname" && surnameFirst && typedLow
          ? knownPersons.map((p) => p.iof.trim().split(/\s+/).pop() ?? "")
              .filter((w) => low(w).startsWith(typedLow))
              .map((w) => ({ value: w, tier: 1, count: 1 }))
          : [];
        const foundWords = [...dictWords, ...fromPeople]
          .filter((w, i, all) => all.findIndex((x) => x.value.toLowerCase() === w.value.toLowerCase()) === i);
        // Дети — первыми, каждый своей строкой; из общего списка персон то же
        // имя убирается: «Мария» одной строкой на всех Марий ни к чему.
        const kids: PersonHint[] = infants.map((k) => ({
          iof: k.iof, place: null, rank: null, gender: k.gender, uses: 0,
          infant: { kin: k.kin, parent: k.parent, place: k.place, rank: k.rank, born: k.born, other_name: k.other_name,
                    parent_surname: k.parent_surname, name_surname: !!k.name_surname,
                    parent_name_surname: !!k.parent_name_surname },
        }));
        // «Персона» из одного имени без места и звания — ребёнок из записей о
        // рождении в памяти персон: рядом со словарным «Николай» это лишняя
        // строка-двойник (после импорта их тысячи). Не показываем.
        // ФИО списка: строки — «фамилия первой», так и ставятся в поле.
        const whole = knownPersons.filter((p) => /\s/.test(p.iof.trim()) || p.place || p.rank)
          .map((p) => surnameFirst ? { ...p, iof: iofToFio(p.iof) } : p);
        const foundPersons = [...kids, ...whole.filter((p) => !kids.some((k) => k.iof === p.iof))];
        setPersons(foundPersons);
        // Тёзки: первая строка — ребёнок, у которого в деле есть полный тёзка.
        // Тогда заранее не выбрана ни одна строка: привычное «имя, Enter»
        // иначе молча подставило бы отца случайной из Марий (ревьюер,
        // 01.10.2026; та же осторожность, что у birth_father с #38).
        const twins = kids.length > 1 && kids.filter((k) => k.iof === kids[0].iof).length > 1;
        setNamesakes(twins ? kids.filter((k) => k.iof === kids[0].iof).length : 0);
        // Словарные имена идут первыми — первая строка не ребёнок, выбирать её
        // заранее безопасно; дети ниже, к ним — стрелкой.
        // Единый порядок во всех полях ИОФ (Роман 06.10.2026): на первом и
        // втором слове сверху слова словаря, ниже персоны — как у умершего.
        // С третьего слова (фамилия) персоны сверху: их к этому месту одна-две.
        const early = value.trimStart().split(/\s+/).length <= 2;
        // Персоны есть — словарь сворачивается в одну строку, самую частую из
        // подходящих: длинный список имён «отодвигал» персон вниз, и до них
        // было несколько нажатий стрелки (Роман 07.10.2026). Персон нет —
        // словарь целиком. «Ещё имена…» не нужна: «проще добрать буквами»
        // (08.10.2026) — с каждой буквой строка подбирается заново.
        // Женщине фамилия — в женском роде (Роман 09.10.2026: у невесты
        // «Щербаков» из списка «так и остается в мужском роде»). Фильтр в
        // запросе прячет мужскую форму, только когда женская уже известна;
        // остальное склоняем здесь тем же правилом, что фамилию матери.
        const sexed = kind === "surname" && askedGender === "Ж"
          ? foundWords.map((w) => ({ ...w, value: feminineSurname(w.value) }))
              .filter((w, i, all) => all.findIndex((x) => x.value === w.value) === i)
          : kind === "surname" && askedGender === "М"
            // Мужчине не подставлять женскую форму набранной им фамилии:
            // «Курынин» целиком, в приходе известна только «Курынина» — она
            // стояла первой строкой, и Enter возвращал «а» (Роман 12.10.2026).
            // Строка, которая отличается от набранного лишь женским
            // окончанием, убирается; пока слово не дописано («Курын»), она
            // видна — фамилию без пары лучше показать, чем промолчать.
            // С 30.11.2026 (п. 47) — и в мужской форме: известна только
            // «…ова» — мужчине предлагается «…ов», как женщине — «…ова».
            // Женская строка остаётся второй (ревьюер: «Калина», «Дубина» —
            // и мужские фамилии), а набранная целиком — не трогается.
            ? foundWords.filter((w) => !onlyFeminineOf(w.value, currentWord))
                .flatMap((w) => {
                  const m = masculineSurname(w.value);
                  return m === w.value || currentWord.trim().length >= w.value.length ? [w] : [{ ...w, value: m }, w];
                })
                .filter((w, i, all) => all.findIndex((x) => x.value === w.value) === i)
            : kind === "surname" && surnameFirst
              // ФИО списка, пол строки ещё не известен (фамилию набирают
              // первой): обе формы — «Аверин» и «Аверина» (Олег 17.12.2026,
              // п. 182: «Пол меняется все время, а там только мужская»).
              ? foundWords.flatMap((w) => {
                  const f = feminineSurname(w.value), m = masculineSurname(w.value);
                  return [w, ...[m, f].filter((v) => v !== w.value).map((v) => ({ ...w, value: v }))];
                }).filter((w, i, all) => all.findIndex((x) => x.value === w.value) === i)
              : foundWords;
        // Набранное слово само есть в списке — оно первым: «Александр» в
        // записи о смерти уступал первую строку частой «Александре», и выбрать
        // мужское имя было нечем (Роман 20.10.2026). В свёрнутом виде тогда —
        // оно и самое частое из остальных. Набрано две буквы и меньше —
        // только слово из записей (приход, база, связанное в сверке — ярусы
        // 1–3) или когда из записей в списке ничего нет: словарное «Ив», ни
        // разу не встречавшееся, вставало над частым «Иван», и Enter
        // подставлял его (Роман 03.11.2026). Три буквы — так же: «Мар» и
        // «Ива» есть в словаре, но в приходе их нет, и они вставали над
        // частыми «Марией» и «Иваном» (Роман 12.11.2026, п. 143). С четырёх
        // букв — как раньше: «Марк» + Enter не должен давать «Маркел»
        // (ревьюер 03.11.2026; грабля «подсказка шире набранного»).
        const typedNorm = currentWord.toLowerCase().replace(/ъ$/, "");
        const used = (w: Item) => w.tier < 4;
        const exactFound = sexed.findIndex((w) => w.value.toLowerCase().replace(/ъ$/, "") === typedNorm);
        const exactAt = exactFound >= 0 && (typedNorm.length > 3 || used(sexed[exactFound]) || !sexed.some(used)) ? exactFound : -1;
        // Не поднятое словарное слово в свёрнутом виде не показывается: «Ив»
        // второй строкой под «Иваном» Роман назвал фантомным — «алгоритм
        // должен… выдавать только одно релевантное имя» (06.11.2026, п. 128).
        // Вторая строка — только у поднятого набранного слова: под ним самое
        // частое из остальных («Александр» и «Александра»).
        const ordered = exactAt > 0 ? [sexed[exactAt], ...sexed.filter((_, i) => i !== exactAt)] : sexed;
        // Исключение для одной группы (Роман 11.11.2026, п. 134: «жёсткое
        // исключение», «глобальную логику… менять не нужно»): на «Ал»…«Алекс»
        // — сразу и Александр, и Алексей (пол неизвестен — и Александра), в
        // отчествах — их пары. Порядок — по частоте, как у остальных строк.
        const alexPins = ALEX[kind];
        const alex = alexPins && typedNorm.length >= 2 && "алекс".startsWith(typedNorm)
          ? ordered.filter((w) => alexPins.includes(w.value.toLowerCase().replace(/ъ$/, "")))
          : [];
        // Свёрнутый вид ФИО списка — фамилия вместе со своей парой формы
        // (п. 182): иначе женская строка отрезалась, как только находились
        // люди.
        const top = ordered.slice(0, exactAt > 0 ? 2 : 1);
        // Пара ищется по всему списку: поднятое набранное слово разводит
        // пары, стоявшие рядом (ревьюер 17.12.2026).
        const forms = top.length > 0 ? [feminineSurname(top[0].value), masculineSurname(top[0].value)] : [];
        const pair = ordered.find((w) => !top.includes(w) && forms.includes(w.value));
        if (kind === "surname" && surnameFirst && top.length > 0 && pair) top.push(pair);
        const shownWords = early && foundPersons.length > 0
          ? (alex.length > 1 ? alex : top)
          : ordered;
        setWords(shownWords);
        const namesFirst = early && shownWords.length > 0;
        setNamesFirstShown(early);
        // Маска «*** Иванов Кулаев»: того, кого набирают, в памяти нет (имени
        // нет — в память не идёт), в списке только другие люди. Заранее не
        // выбрана ни одна строка: привычный Enter иначе подставил бы самого
        // частого из них (ревьюер 15.10.2026). Выбор — стрелкой или мышью.
        // В поле ФИО списка имя — второе слово (п. 170).
        const words = value.trim().split(/\s+/);
        const first = (surnameFirst ? words[1] : words[0]) ?? "";
        // ФИО «Кулаев ***» — уже маска (Rust строит её на двух словах):
        // строка заранее не выбрана, Enter не подставит самого частого
        // Кулаева (ревьюер 16.12.2026).
        const masked = (surnameFirst ? words.length >= 2 : /\s/.test(value.trim()))
          && (first.includes("*") || noNameWord(first));
        // Умерший первой строкой (живых с таким ИОФ нет) — тоже не выбран
        // заранее: Enter не подставит его молча (спека 2026-10-15-semya-celikom).
        const deadFirst = !preferInfant && !!foundPersons[0] && !foundPersons[0].infant && !!foundPersons[0].died;
        // «Иоанн» из рождений на набранное «Иван» — тоже: Enter не подставит
        // отца молча (Олег 28.12.2026, п. 255).
        const otherFirst = !!kids[0]?.infant?.other_name;
        setActive((twins || masked || deadFirst || otherFirst || wordPicked) && !namesFirst ? -1 : 0);
        setOpen(foundPersons.length + shownWords.length > 0);
        setElsewhere(0);
        // НП умершего отсеял всех детей — узнать, есть ли они в приходе
        // вообще: опечатка в НП («Букарина») иначе выглядит как «ребёнка нет».
        const placeTyped = infantPlace?.trim();
        if (wantPersons && infantRows && placeTyped && infants.length === 0) {
          invoke<InfantHint[]>("suggest_infant", {
            // Пол — тот же, с каким спрашивали список выше: разбор имени за
            // это время мог прийти, и счёт разошёлся бы со списком.
            prefix: query, limit: 30, year: infantYear ?? null, place: null, gender: askedGender,
          })
            .then((all) => {
              if (mine !== seq.current || all.length === 0) return;
              setElsewhere(all.length);
              setOpen(true);
            })
            .catch((e) => { if (mine === seq.current) report("Не удалось получить подсказки к ИОФ", e); });
        }
      })
      .catch((e) => {
        if (mine !== seq.current) return;
        setPersons([]);
        setWords([]);
        setOpen(false);
        setElsewhere(0);
        report("Не удалось получить подсказки к ИОФ", e);
      });
    // Пола в зависимостях намеренно нет. Разбор имени приходит асинхронно,
    // и если бы его результат перезапускал этот эффект, список открывался бы
    // заново уже после того, как justPicked израсходован — ровно та поломка,
    // которую здесь и чиним. Поэтому пол читается по месту, из ссылки.
  }, [value, kind, currentWord, wantPersons, gender]);

  const total = persons.length + words.length;
  // Умерший, первое слово: сначала имена словаря, под ними дети и персоны
  // (Роман 05.10.2026: «точно так же, как … при наборе родившегося»).
  // Порядок — из состояния, выставленного вместе со списком: считать его в
  // рендере по текущему тексту нельзя — после пробела строки перевернулись бы
  // под прежним выбором, и Enter подставил бы ребёнка-тёзку (ревьюер 05.10.2026).
  const wordsFirst = namesFirstShown;
  const pOff = wordsFirst ? words.length : 0;
  const wOff = wordsFirst ? 0 : persons.length;

  const inputEl = useRef<HTMLInputElement | null>(null);

  // --- Сверка со справочником при уходе из поля (заказчик 23.09.2026) ---
  //
  // Не при наборе: пока слово не дописано, оно почти всегда «неизвестно».
  // И не при сохранении: Ctrl+Enter упёрся бы в окно посреди потока. Уход
  // из поля — Enter, Tab, стрелка, клик мимо — момент, когда слово готово.
  const [resolve, setResolve] = useState<{ word: string; kind: "name" | "patr"; sexless?: boolean } | null>(null);
  /** Пол, заданный ролью (не угаданный по имени в этом же поле). */
  const roleSex = !genderGuessed ? gender ?? null : null;
  const valueRef = useRef(value);
  valueRef.current = value;
  // После «Исправить набор» (Esc) окно не открывается снова, пока текст
  // не изменится: иначе из поля не выйти.
  const skipCheck = useRef(false);
  useEffect(() => { skipCheck.current = false; }, [value]);
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;

  /** Одно окно на всё приложение: второе поверх первого залипает без
   *  клавиатуры (проверяющий 23.09.2026 — окно имени забирало фокус, поле
   *  НП под ним получало blur и открывало карточку). */
  function modalOpen(): boolean {
    return document.querySelector(".modal") !== null;
  }

  /** Подставить слова из словаря и дописать пометки в примечание.
   *  Замены — списком: имя и отчество могут прийти в один уход из поля. */
  function applyWords(changes: { index: number; word: string; kind: "name" | "patr" }[]) {
    const toks = valueRef.current.trim().split(/\s+/);
    const notes: string[] = [];
    for (const c of changes) {
      notes.push(docNote(c.kind, toks[c.index]));
      toks[c.index] = c.word;
    }
    // Слово только что выбрано из подсказки, человек набирает дальше: пробел
    // после слова остаётся, иначе следующее слово слипалось с заменённым —
    // «ВуколовБаженов» (Роман 09.10.2026). При уходе из поля хвост не нужен.
    const typingOn = document.activeElement === inputEl.current && /\s$/.test(valueRef.current);
    const text = toks.join(" ") + (typingOn ? " " : "");
    justPicked.current = true;
    if (onResolvedRef.current) onResolvedRef.current(text, notes.join("; "));
    else onChangeRef.current(text, null);
  }

  async function checkOnLeave(related: EventTarget | null = document.body) {
    // Потеря фокуса окном программы (клик в просмотрщик скана) — не уход
    // из поля: человек вернётся и допишет слово (проверяющий 23.09.2026).
    // Признак — фокус ушёл «в никуда» и окно не активно; по одному
    // hasFocus() нельзя: на раннере e2e окно может быть не в фокусе,
    // а Tab всё равно ведёт в следующее поле (ревьюер 23.09.2026).
    if (related === null && !document.hasFocus()) return;
    if (skipCheck.current || modalOpen()) return;
    const text = valueRef.current.trim();
    if (!text || (surnameFirst && fioWords(text) < 2)) return;
    let p: Parsed;
    try {
      p = await invoke<Parsed>("parse_iof", parseArgs(text));
    } catch {
      return; // ошибка разбора уже показана эффектом выше
    }
    if (valueRef.current.trim() !== text) return; // пока ждали, набрали другое
    // Пока ждали, человек мог уйти на другую вкладку: окно скрытой формы
    // теперь (portal) всплыло бы поверх чужой (ревьюер #37).
    if (inputEl.current?.offsetParent == null) return;
    decide(p, text);
  }

  /** Что делать с разобранным: алиас — подставить, неизвестное — окно. */
  function decide(p: Parsed, text: string) {
    if (modalOpen() || valueRef.current.trim() !== text) return;
    // Обрывок имени со звёздочками со справочником не сверяется: он уходит в
    // «***» и примечание (Роман 16.10.2026). Enter при открытом списке
    // приходил сюда с прежним текстом и открывал окно (проверяющий 16.10.2026).
    if (maskFragment(text, surnameFirst)) return;
    const toks = text.split(/\s+/);
    if (surnameFirst && toks.length < 2) return;
    if (!p.known_name) {
      setResolve({ word: toks[NAME_AT], kind: "name" });
      return;
    }
    const changes: { index: number; word: string; kind: "name" | "patr" }[] = [];
    if (p.name_alias) changes.push({ index: NAME_AT, word: p.name_alias, kind: "name" });
    if (p.patr_alias) changes.push({ index: PATR_AT, word: p.patr_alias, kind: "patr" });
    if (changes.length) applyWords(changes);
    // У причта — та же сверка, что у всех (Роман 27.09.2026: «у
    // церковнослужителей надо сделать такую же проверку ИОФ»); исключение
    // #35 «два слова у причта — имя и фамилия» снято. «Это не отчество»
    // запоминает фамилию один раз.
    if (p.patr_unknown) {
      // Имя уже подставлено (если было чем), отчество — следующим окном:
      // «Такой же принцип и с отчеством» (Роман 23.09.2026).
      // Имя пола не дало («***», имя «как в книге» без пола) — пол
      // спрашивает окно отчества (ревьюер 14.12.2026, п. 120).
      setResolve({ word: toks[PATR_AT], kind: "patr", sexless: !p.gender });
    }
  }

  function afterResolve() {
    // Окно снимается сразу, до перехода фокуса: вызов идёт после await, вне
    // события React, и без flushSync таймер мог сработать при ещё открытом
    // окне — focus.ts тогда не ведёт никуда, фокус терялся (ревьюер #37).
    flushSync(() => setResolve(null));
    const el = inputEl.current;
    // Фокус — в следующее поле, и ещё одна сверка того же значения: после
    // имени могло остаться несверенное отчество. Оба — после перерисовки.
    // И правило ухода из поля (фамилия отца — матери): при уходе оно
    // отступило перед окном, а после выбора в окне его никто не звал — фамилия
    // появлялась только после возврата в поле (Роман 09.10.2026).
    if (el) setTimeout(() => {
      focusNextField(el);
      void checkOnLeave().then(() => { if (!modalOpen()) onLeaveRef.current?.(); });
    }, 0);
  }

  async function resolvePick(target: string) {
    if (!resolve) return;
    try {
      await invoke("alias_save", { kind: resolve.kind, form: resolve.word, target, gender: null });
    } catch (e) {
      report(`Не удалось запомнить соответствие «${resolve.word}» → «${target}»`, e);
      return;
    }
    applyWords([{ index: resolve.kind === "patr" ? PATR_AT : NAME_AT, word: target, kind: resolve.kind }]);
    afterResolve();
  }

  /** Разобрать то же значение заново — после записи соответствия текст не
   *  менялся, и эффект разбора сам не сработает. */
  function reparseAfterAlias() {
    const mine = ++parseSeq.current;
    if (surnameFirst && fioWords(valueRef.current) < 2) return;
    invoke<Parsed>("parse_iof", parseArgs(valueRef.current))
      .then((result) => {
        if (mine !== parseSeq.current) return;
        parsedRef.current = result;
        setParsed(result);
        onChangeRef.current?.(valueRef.current, result);
      })
      .catch((e) => report("Не удалось разобрать имя, отчество и фамилию", e));
  }

  /** «Оставить как в книге» (п. 116): соответствие написания самому себе —
   *  поле не меняется, пометки нет; дальше — как после выбора (отчество
   *  сверится следующим окном). Пол имени — заданный ролью, не угаданный. */
  async function resolveKeep(asked: "М" | "Ж" | null, target: string | null) {
    if (!resolve) return;
    // Пол имени: задан ролью — её, иначе — выбранный в окне (п. 120).
    // Отчество пола не несёт.
    // Отчеству — только выбранный в окне, не пол роли (ревьюер 14.12.2026).
    const sex = resolve.kind === "name" ? roleSex ?? asked : resolve.sexless ? asked : null;
    try {
      // Отнесено к словарному (п. 140) — цель словарная, в записи — книга.
      await invoke("alias_save", { kind: resolve.kind, form: resolve.word, target: target ?? resolve.word, gender: sex, book: true });
      bookWordsChanged();
    } catch (e) {
      report(`Не удалось запомнить «${resolve.word}» как в книге`, e);
      return;
    }
    reparseAfterAlias();
    afterResolve();
  }

  /** «Это не отчество»: запомнить, поле не меняется, фокус дальше. */
  async function resolveNotPatr() {
    if (!resolve) return;
    try {
      await invoke("alias_save", { kind: "patr", form: resolve.word, target: null, gender: null });
    } catch (e) {
      report(`Не удалось запомнить «${resolve.word}» как не отчество`, e);
      return;
    }
    reparseAfterAlias();
    flushSync(() => setResolve(null));
    const el = inputEl.current;
    if (el) setTimeout(() => focusNextField(el), 0);
  }

  function resolveCancel() {
    skipCheck.current = true;
    setResolve(null);
    const el = inputEl.current;
    // Курсор в конец, не выделение: первая же буква иначе стирала бы всё.
    if (el) setTimeout(() => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 0);
  }

  /**
   * Выбор целой персоны заполняет ИОФ, НП и звание разом — значит и фокус
   * должен уйти дальше сразу, без второго Enter (заказчик 13.09.2026).
   * Пословная подсказка (pickWord) фокус не трогает: после имени набирается
   * отчество в том же поле.
   */
  function pickPerson(hint: PersonHint) {
    justPicked.current = true;
    closeSuggestions();
    // «Персона» из одного имени без места и звания — это ребёнок из записей о
    // рождении, попавший в память персон; после импорта их тысячи. Выбор такой
    // строки — выбор имени: пробел, фокус остаётся, дописываются отчество и
    // фамилия (Роман 05.10.2026: «фокус автоматически перепрыгивает»).
    if (!hint.infant && !/\s/.test(hint.iof.trim()) && !hint.place && !hint.rank) {
      onChange(hint.iof.trim() + " ", parsed);
      return;
    }
    const given = brideOnly ? brideFromWife(hint) : null;
    if (given !== null) {
      onChange(given + " ", parsed);
      onPickPersonRef.current?.({ ...hint, iof: given, place: "", rank: "", name_surname: false, from_wife: true });
      return;
    }
    // Ребёнок записан в рождении иначе («Иоанн»), а набрано «Иван» — имя
    // остаётся набранным, как в книге о смерти; отец — из рождения (п. 255).
    const [typedName] = value.trim().split(/\s+/);
    const whole = hint.infant?.other_name && typedName
      ? [titleCase(typedName), ...hint.iof.trim().split(/\s+/).slice(1)].join(" ") : hint.iof;
    // Ребёнок без отца: фамилия матери — не отчество (п. 269).
    const child = hint.infant ? pickedChild(whole, hint.infant, motherInForm?.(hint.infant) ?? false) : null;
    const iof = child?.iof ?? whole;
    onChange(iof, parsed);
    onPickPersonRef.current?.({ ...hint, iof, ...(child ? { name_surname: child.name_surname } : {}) });
    // Поля заполнятся после того, как React применит состояние, — поэтому
    // к первому пустому идём следующим тиком, а не сразу.
    const el = inputEl.current;
    if (el) setTimeout(() => focusNextEmptyField(el), 0);
  }

  function pickWord(item: Item) {
    closeSuggestions();
    const head = tokens.slice(0, wordIndex);
    if (singleWord) {
      justPicked.current = true;
      // Имя ребёнка — одно слово: выбрали — и дальше, в ИОФ отца.
      onChange([...head, item.value].join(" "), parsed);
      const el = inputEl.current;
      if (el) setTimeout(() => focusNextField(el), 0);
      return;
    }
    // Пробел сразу после подстановки: следующее слово набирается без пауз.
    // Список — снова, уже с персонами (п. 145): как после набора с клавиатуры.
    typed.current = true;
    afterWord.current = true;
    onChange([...head, item.value].join(" ") + " ", parsed);
  }

  /** Enter без списка: дальше по форме; у матери — к первому пустому полю. */
  function enterOn(el: HTMLInputElement, back: boolean) {
    if (!back && enterToEmpty) focusNextEmptyField(el);
    else focusNextField(el, back ? -1 : 1);
  }

  function pickActive() {
    if (active >= pOff && active < pOff + persons.length) pickPerson(persons[active - pOff]);
    else pickWord(words[active - wOff]);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const listOpen = open && total > 0;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (listOpen) setActive((i) => (i + 1) % total);
      else focusNextField(e.currentTarget);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (listOpen) setActive((i) => (i < 0 ? total - 1 : (i - 1 + total) % total));
      else focusNextField(e.currentTarget, -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (listOpen && active >= 0) {
        // Ctrl+Enter при открытом списке — только подставить, см. Suggest.tsx.
        if (e.ctrlKey || e.metaKey) e.stopPropagation();
        pickActive();
      } else if (listOpen) {
        // Ни одна строка не выбрана (тёзки): Enter — как без списка, дальше
        // по форме; набранное остаётся как есть. Ctrl+Enter запись при этом
        // не сохраняет — список ещё открыт (то же правило, что выше).
        // После выбора слова список лишь показывает персон (п. 145) — там
        // Ctrl+Enter сохраняет, как без списка.
        if ((e.ctrlKey || e.metaKey) && softList) { closeSuggestions(); return; }
        if (e.ctrlKey || e.metaKey) { e.stopPropagation(); return; }
        closeSuggestions();
        enterOn(e.currentTarget, e.shiftKey);
      } else enterOn(e.currentTarget, e.shiftKey); // Shift+Enter — назад
    } else if (e.key === "Escape") {
      closeSuggestions();
    }
  }

  // Современное написание — целиком, «Василий Васильевич Промтов», а не
  // одно изменившееся отчество (заказчик 22.09.2026). С 08.10.2026 — всегда,
  // и когда совпадает с набранным (Роман 06.10.2026: «Показывать строку
  // всегда» — у «Александра Федоровна Фотеичева» он её не увидел и счёл
  // поломкой). Строка под полем у разобранного имени есть и так — с полом.
  const shown = !!parsed && parsed.known_name && value.trim() !== "";
  // У «***» (имени в книге нет) звёздочки в современное написание не идут.
  const modernIof = modernOverride && value.trim() ? modernOverride : shown
    ? [parsed.name_missing ? null : parsed.first_name_modern ?? parsed.first_name,
       parsed.patronymic_modern ?? parsed.patronymic,
       parsed.surname].filter(Boolean).join(" ")
    : "";
  // Поле ФИО — и строка под ним фамилией вперёд (проверяющий 16.12.2026).
  const modern = surnameFirst && modernIof ? iofToFio(modernIof) : modernIof;

  // Флажок «ИФ» (Роман 14.10.2026, вместе со вторым тестировщиком): «если мы
  // ставим в него галочку, программа жестко фиксирует, что введенные данные —
  // это именно имя и фамилия». С 21.12.2026 (п. 204, Нинель, Роман: «чекбокс
  // ИФ был доступен всегда, даже при пустом поле ИОФ») виден всегда — в
  // колонке подписи, слева от неё: высоты не прибавляет и не прыгает при
  // наборе. Щелчок курсор из поля не уводит.
  const nameSurnameBox = onNameSurname ? (
    <label className="tag namesurname" data-name-surname
           title="Имя и фамилия: второе слово — фамилия, а не отчество"
           onMouseDown={(e) => e.preventDefault()}>
      <input type="checkbox" tabIndex={-1} checked={!!(nameSurnameMark ?? nameSurname)}
             onChange={(e) => {
               // Отметили, пока набирают второе слово, — подсказка сразу
               // фамилий (п. 171): список перечитывается как после набора.
               // Только когда вид подсказки и правда меняется (второе слово
               // набирается) — иначе эффект не перезапустится и флаг набора
               // остался бы поднятым (ревьюер 17.12.2026).
               if (document.activeElement === inputEl.current && !surnameFirst && wordIndex === 1) typed.current = true;
               onNameSurname(e.target.checked);
             }} />
      ИФ
    </label>
  ) : null;

  // Второе слово принято за фамилию (отчества нет): раньше программа об этом
  // молчала — «Никанор Орнатский» у поручителя (Роман 06.10.2026). Окна тут
  // не нужно, но понять, как она поняла слово, человек должен.
  const surnameOnly = !!parsed?.surname && !parsed.patronymic && !parsed.patr_unknown
    && value.trim().split(/\s+/).length >= 2;
  const surnameNew = left && !noSurnameMark && !!parsed?.surname && !!parsed.surname_new;

  /** Жёны других строк того же мужа — отличие в имени выделяется (п. 229). */
  const otherWives = (p: PersonHint) => persons.filter((x) => x !== p && x.iof === p.iof && x.place === p.place && x.wife)
    .map((x) => x.wife!.iof);
  const personRows = persons.map((p, i) => (
              <li
                key={`p${i}`}
                // Список идёт за стрелками (Роман 28.09.2026: «выбирает
                // элементы вслепую») — как у Suggest и окна сверки.
                ref={pOff + i === active ? scrollInList : undefined}
                className={pOff + i === active ? "active person" : "person"}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickPerson(p);
                }}
              >
                <span className="val">
                  {p.iof}
                  {p.infant ? (
                    <span className="sub wrap">
                      {[p.infant.parent && `${p.infant.kin ?? "родитель"} ${p.infant.parent}`,
                        p.infant.place, p.infant.born && `род. ${p.infant.born}`].filter(Boolean).join(" · ")}
                    </span>
                  ) : (p.place || p.rank || (p.wife && !p.lone_wife)) && (
                    <span className={p.wife && !p.lone_wife && otherWives(p).length > 0 ? "sub wrap" : "sub"} data-wife={p.wife && !p.lone_wife ? p.wife.iof : undefined}>
                      {[[p.rank, p.place].filter(Boolean).join(", "),
                        p.wife && !p.lone_wife && "жена "].filter(Boolean).join(" · ")}
                      {p.wife && !p.lone_wife && nameDiff(p.wife.iof, otherWives(p)).map((w, j) => (
                        <Fragment key={j}>{j > 0 && " "}{w.diff ? <b data-wife-diff>{w.word}</b> : w.word}</Fragment>
                      ))}
                    </span>
                  )}
                  {!p.infant && p.died ? <span className="died" data-died> † {p.died}</span> : null}
                </span>
                <span className="tier t1">{p.infant ? "младенец" : "персона"}</span>
              </li>
            ));
  const wordRows = words.map((w, i) => (
              <li
                key={`w${i}`}
                ref={wOff + i === active ? scrollInList : undefined}
                className={wOff + i === active ? "active" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickWord(w);
                }}
              >
                <span className="val">{w.value}</span>
                {(wordIndex === NAME_AT || (wordIndex === PATR_AT && !ifSurname)) && book.has(bookKey(wordIndex === NAME_AT ? "name" : "patr", w.value))
                  ? <span className="tier t4" data-book-word>как в книге</span>
                  : <span className={`tier t${w.tier}`}>{KIND_TITLE}</span>}
              </li>
            ));

  return (
    <div className="field">
      <label>{label}</label>
      <div className="fieldbody">
        <input
          ref={(el) => {
            inputEl.current = el;
            if (inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
          }}
          data-field
          value={value}
          placeholder={placeholder ?? (surnameFirst ? "фамилия, имя, отчество" : "имя, отчество, фамилия")}
          title="Имени в книге нет — поставьте *** вместо него"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            typed.current = true;
            setLeft(false);
            // Заглавные буквы — сразу, при наборе (Роман 05.10.2026); общий
            // приём с полем НП — typedCase в names.ts.
            onChange(typedCase(e, titleCase), parsed);
          }}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            closeSuggestions();
            if (toScanNo(e.relatedTarget)) return;
            // «иван иванов» → «Иван Иванов» (Роман 03.10.2026). До сверки:
            // она читает текст из valueRef.
            // Только при настоящем уходе из поля: окно программы потеряло
            // фокус (клик в скан) — человек вернётся и допишет слово; правка
            // текста здесь запустила бы сверку недописанного (ревьюер 03.10.2026).
            // И заглушка вместо имени («—», «?») — сразу как сохранится: «***».
            // Пробел на конце — след выбора слова из подсказки с заменой
            // (applyWords оставляет его, чтобы следующее слово не слиплось);
            // при уходе из поля он не нужен.
            // Только при переходе в другое поле видимой формы: Ctrl+F прячет
            // форму и потом возвращает курсор в это же поле — без пробела
            // следующее слово слиплось бы с набранным (ревьюер 10.10.2026).
            const moved = e.relatedTarget !== null && e.currentTarget.offsetParent !== null;
            // Поле ФИО: первое слово — фамилия, имя — второе; правила «имени
            // нет» и обрывка с «*» — те же, по месту слова в ФИО (Роман
            // 16.12.2026, п. 170: «весь функционал со звёздочками… как из МК»).
            const cased = (surnameFirst ? showNoNameFio : showNoName)(titleCase(e.currentTarget.value));
            const proper = moved ? cased.replace(/\s+$/, "") : cased;
            // Обрывок имени со звёздочками — «***», обрывок в примечание (Роман
            // 16.10.2026). Только при настоящем уходе: недописанное не трогаем.
            const masked = moved && onResolved ? maskFragment(proper, surnameFirst) : null;
            if (masked) {
              valueRef.current = masked.text;
              onResolved!(masked.text, masked.note);
            } else if (proper !== e.currentTarget.value && (e.relatedTarget !== null || document.hasFocus())) {
              valueRef.current = proper;
              onChange(proper, null);
            }
            void checkOnLeave(e.relatedTarget);
            if (e.relatedTarget !== null || document.hasFocus()) {
              setLeft(true);
              onLeaveRef.current?.();
            }
          }}
        />
        {resolve && (
          <NameResolve
            word={resolve.word}
            kind={resolve.kind}
            gender={gender}
            onPick={(v) => void resolvePick(v)}
            onCancel={resolveCancel}
            onNotPatr={() => void resolveNotPatr()}
            onKeep={(sex, target) => void resolveKeep(sex, target)}
            askSex={!roleSex && (resolve.kind === "name" || !!resolve.sexless)}
          />
        )}
        {/* Что программа поняла: современное написание и пол. Строка появляется
            только когда есть что сказать, чтобы не занимать высоту зря. */}
        {(modern || parsed?.gender || parsed?.name_missing || surnameOnly || surnameNew) && (
          <div className="parsedline">
            {parsed?.name_missing && <span className="tag">имя в книге не указано</span>}
            {modern && <span className="modern">{modern}</span>}
            {parsed?.gender && <span className="tag">{parsed.gender}</span>}
            {parsed?.father_name && <span className="tag">отец: {parsed.father_name}</span>}
            {surnameOnly && <span className="tag" data-surname-only>без отчества, фамилия: {parsed?.surname}</span>}
            {surnameNew && <span className="tag warn" data-surname-new>такой фамилии в приходе ещё не было</span>}
            {value.trim() && !parsed?.known_name && (
              <span className="tag warn">имени нет в словаре</span>
            )}
          </div>
        )}
        {open && (total > 0 || elsewhere > 0) && (
          <ul className="suggest">
            {elsewhere > 0 && (
              <li className="empty" data-infant-elsewhere onMouseDown={(e) => e.preventDefault()}>
                в «{infantPlace?.trim()}» детей с таким именем нет, в приходе есть: {elsewhere}
                {elsewhere >= 30 ? " или больше" : ""} — проверьте НП умершего или сотрите его
              </li>
            )}
            {namesakes > 1 && active < 0 && (
              <li className="empty" onMouseDown={(e) => e.preventDefault()}>
                в деле {namesakes} детей с этим именем — выберите стрелкой ↓
              </li>
            )}
            {wordsFirst ? <>{wordRows}{personRows}</> : <>{personRows}{wordRows}</>}
          </ul>
        )}
      </div>
      {/* После поля, не перед ним: первое поле ввода строки — ИОФ (сквозная
          проверка и сценарии берут его так; сборка 21.12.2026 упала). */}
      {nameSurnameBox}
    </div>
  );
}

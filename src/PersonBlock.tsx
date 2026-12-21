import { useContext, useEffect, useRef, useState } from "react";
import { FormNew, FormYear } from "./formyear";
import { invoke } from "@tauri-apps/api/core";
import Suggest from "./Suggest";
import IofField, { pickedNote, type Parsed, type PersonHint } from "./IofField";
import PlaceCard, { lastPlace, type LastPlace, type LastPlaceReply, type PlaceInfo, type Similar } from "./PlaceCard";
import { focusNextField } from "./focus";
import { report } from "./errors";
import { appendNote, placeCase } from "./names";
import { placeTypes } from "./placetypes";
import { CONFESSION_LOCK, useParishFlag } from "./flags";

/**
 * Блок одной персоны в записи.
 *
 * ПОРЯДОК ПОЛЕЙ ВЗЯТ ИЗ ФОРМЫ ВВОДА EXCEL, лист «МК Ввод», раздел 1:
 * ИОФ, НП, Звание, Вероисповедание, Прим. Это ключевое требование заказчика —
 * работа не будет принята, если порядок отличается.
 *
 * Порядок не произволен и с точки зрения работы: ИОФ идёт первым потому, что
 * выбор уже занесённой персоны заполняет и населённый пункт, и звание.
 * Заказчик 17.08.2026: «как только ты выбираешь при вводе ИОФ существующую
 * персону, то и НП, и его звание, и все данные его жены тут же должны быть
 * заполнены автоматически».
 */

export type Person = {
  iof: string;
  parsed: Parsed | null;
  place: string;
  rank: string;
  confession: string;
  note: string;
  maiden: string;
  /** Отметка «ИФ» (Роман 14.10.2026): в поле имя и фамилия, второе слово —
   *  не отчество. Действует только при двух словах (`nameSurnameNow`). */
  nameSurname?: boolean;
  /** Пометка написания из книги, дописанная выбором из подсказки (п. 115). */
  docPicked?: string;
};

/**
 * Пометку, дописанную выбором персоны, стёрли руками (п. 115, Роман: «пока
 * пользователь не удалит или не исправит примечание руками») — сохранение
 * забудет её и в памяти персоны (`doc_dropped`).
 */
export const docDropped = (p: Person): boolean => {
  if (!p.docPicked) return false;
  const parts = p.note.split(";").map((s) => s.trim());
  return p.docPicked.split(";").map((s) => s.trim()).some((part) => part && !parts.includes(part));
};

/** Тот же человек в поле: поле не пустое и первое слово (имя) не сменилось.
 *  Иначе отметка «ИФ» прежнего человека снимается — её не видно, когда в поле
 *  снова два слова, а она бы сработала (ревьюер и проверяющий 14.10.2026). */
export const sameHuman = (was: string, now: string): boolean => {
  const first = (t: string) => t.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  // «ИФ» виден и у пустого поля (п. 204, Роман 21.12.2026): отметили до
  // набора или посреди имени — набор и стирание того же слова человека не
  // меняют. Другое имя (выбор из подсказки) и пустое поле — меняют.
  const a = first(was), b = first(now);
  return now.trim() !== "" && (a === "" || a.startsWith(b) || b.startsWith(a));
};

/** Отметка «ИФ» действует, только когда в поле ровно два слова. */
export const nameSurnameNow = (p: { iof: string; nameSurname?: boolean }): boolean =>
  !!p.nameSurname && p.iof.trim().split(/\s+/).length === 2;

/** Запись поднята на правку: два слова, второе сохранено фамилией, отчества
 *  нет — это и есть «ИФ». */
export const nameSurnameOf = (m: { first_name?: string | null; patronymic?: string | null; surname?: string | null }): boolean =>
  !!m.first_name?.trim() && !m.patronymic?.trim() && !!m.surname?.trim() && !/\s/.test(m.surname.trim());

export const EMPTY_PERSON: Person = {
  iof: "", parsed: null, place: "", rank: "", confession: "", note: "", maiden: "",
};

type Props = {
  title: string;
  person: Person;
  onChange: (p: Person) => void;
  /**
   * Перечень званий. Для причта он свой и от пола не зависит. Для остальных
   * персон выбирается по полу: «rank» означает «взять мужской или женский
   * по тому, кто перед нами».
   */
  rankKind: "rank" | "rank_clergy";
  /** Вероисповедание есть у родителей, у восприемников его в Excel нет. */
  withConfession?: boolean;
  /** Девичья фамилия — только у матери. */
  withMaiden?: boolean;
  /** Выбор персоны из базы: заполняет НП и звание, для отца ещё и мать. */
  onPickPerson?: (hint: PersonHint) => void;
  inputRef?: React.RefObject<HTMLInputElement>;
  /** Пол, заданный ролью: отец — М, мать — Ж. У восприемников роль пола
   *  не задаёт, там он определяется по имени. Нужен, чтобы отцу не предлагали
   *  женское отчество (пункт 6 отчёта от 24.08.2026). */
  gender?: "М" | "Ж";
  /** Пол в `gender` угадан по имени (умерший), а не задан ролью. */
  genderGuessed?: boolean;
  /**
   * Причт: только ИОФ, звание и примечание — как в Excel, где у
   * церковнослужителей нет ни населённого пункта, ни вероисповедания.
   *
   * Заодно блок рисуется без своей рамки, чтобы три причта уместились в одну
   * секцию. Высота — самый дефицитный ресурс формы: заказчик подтвердил, что
   * запись помещается на 85%, и терять это ради трёх рамок нельзя.
   */
  compact?: boolean;
  /** Губерния и уезд дела — по умолчанию в карточку нового НП. */
  placeDefaults?: { guberniya: string; uyezd: string };
  /** Пункт переименован в карточке — форма меняет старое название у всех
   *  персон записи, иначе при сохранении старое название завело бы дубль. */
  onPlaceRenamed?: (oldName: string, newName: string) => void;
  /** Рядом с заголовком — сторона поручителя («по жениху» ⇄ «по невесте»):
   *  отдельная строка «Прим.» у четырёх поручителей стоила бы четыре строки
   *  высоты (проверяющий 25.09.2026: форма браков 1908 px). */
  titleExtra?: React.ReactNode;
  /** Справа в строке заголовка, после «+ примечание» — «убрать» у
   *  пятого и шестого поручителя. */
  titleAfter?: React.ReactNode;
  /** Без «+ примечание»: примечание открывает флажок формы (умерший —
   *  «незаконнорожд./прим.», Роман 16.11.2026). */
  noNoteLink?: boolean;
  /** Открыто ли поле «Прим.» — флажку формы (п. 208, Роман 21.12.2026:
   *  флажок отмечен, пока поле открыто). */
  onNoteShown?: (open: boolean) => void;
  /** Новое число — закрыть пустое «Прим.» (флажок сняли). */
  noteClose?: number;
  /** Звание поменяла программа (снято правило младенца) — подсветить (п. 132). */
  rankAuto?: boolean;
  /** Поля роли перед ИОФ — родство у родственника в браке (как в Excel). */
  before?: React.ReactNode;
  /** Полное ИОФ умершего младенца — в строке разбора поля ИОФ (Роман
   *  19.10.2026, спека 2026-10-19-oshibki-svyazej-i-dovodka, Ж2.2). */
  modernOverride?: string | null;
  /** Поля роли после вероисповедания — «каким браком» и «лет» у жениха
   *  и невесты (лист «2» Excel, 25.09.2026). Стоят в одной строке с
   *  вероисповеданием, когда ширины хватает. */
  extra?: React.ReactNode;
  /** Без поля НП — родственник в браке (в Excel у него НП нет). */
  noPlace?: boolean;
  /** Умерший: младенцы первыми в подсказке ИОФ (Роман 28.09.2026). */
  preferInfant?: boolean;
  /** Подпись поля вероисповедания; в строке с «Брак» и «Лет» — короткая. */
  confessionLabel?: string;
  /** Умерший: дети из записей о рождении прихода — отдельными строками
   *  подсказки ИОФ, каждый с родителем (Роман 30.09.2026). */
  infantRows?: boolean;
  /** Год формы смертей — окно лет для этих строк. */
  infantYear?: number | null;
  /** НП для отбора этих строк по деревне; не задан — НП самой персоны. */
  infantPlace?: string | null;
  /** Без поля ИОФ — умерший, чья личность не установлена (Роман 30.09.2026). */
  noIof?: boolean;
  /** Звание по умолчанию — самое частое в приходе у этой роли и пола (Роман
   *  06.10.2026, вариант А). Не задано — не подставлять: мать, невеста,
   *  умерший и любая запись, открытая на правку. Родственникам жениха и
   *  невесты — с 09.10.2026 («relative»). */
  defaultRank?: "father" | "groom" | "bride" | "godparent" | "witness" | "relative" | "deceased";
  /** Enter в ИОФ ведёт к первому пустому полю (мать в рождениях). */
  enterToEmpty?: boolean;
  /** Уход из поля ИОФ. Вернул название пункта — форма подставляет его в
   *  пустой НП (восприемник — НП отца): подставленное выделяется, когда
   *  курсор в поле НП, — набор затирает его, Tab оставляет (п. 147). */
  onIofLeave?: () => string | void;
  /** ИОФ заменено словом из словаря (запомненное написание или выбор в окне
   *  сверки) уже после ухода из поля: правила «после ухода» формы (фамилия
   *  мужа матери) иначе видели прежний текст и выходили (Роман 20.11.2026,
   *  п. 8). Зовётся, только если курсор уже не в этом поле. */
  onIofResolved?: () => void;
  /** Мать: «законная жена его» в подсказке персон — как есть. */
  keepWifeRank?: boolean;
  /** Отец: тёзки с разными жёнами — строкой на жену (задача 5). */
  withWives?: boolean;
  /** Блок свёрнут (Fold.tsx): он остаётся в окне, но не на экране — его
   *  состояние (тронутое руками звание, пометки сверки) переживает
   *  сворачивание, а обход клавишами скрытые поля пропускает сам. */
  hidden?: boolean;
};

/** Поле вероисповедания с замком (Роман 03.10.2026, задача 5). Отдельным
 *  компонентом: настройку читают только блоки, где это поле есть. Замок один
 *  на приход — закрыли у отца, закрыто у всех. */
function ConfessionField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [locked, setLocked] = useParishFlag(CONFESSION_LOCK, "замок вероисповедания");
  return (
    <Suggest label={label} kind="confession" value={value} onChange={onChange}
             lock={{ on: locked, toggle: () => setLocked(!locked) }} />
  );
}

/** Самое частое звание роли и пола; ответ держится минуту — частоты меняются
 *  медленно, а спрашивают его на каждой записи у нескольких персон. */
const rankCache = new Map<string, { at: number; value: Promise<string | null> }>();
function rankDefault(role: string, gender: string, year: number | null): Promise<string | null> {
  const key = `${role}|${gender}|${year ?? ""}`;
  const hit = rankCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = invoke<string | null>("rank_default", { role, gender, year });
  rankCache.set(key, { at: Date.now(), value });
  // Ошибку и «ещё нет таких записей» не держим: первая же сохранённая запись
  // должна дать звание следующей.
  // Саму ошибку покажет тот, кто спрашивал (report в эффекте блока).
  value.then((v) => { if (v === null) rankCache.delete(key); }, () => { rankCache.delete(key); });
  return value;
}

/** Событие окна: пункт переименован в карточке; слушают обе формы. */
export const PLACE_RENAMED = "genmetric:place-renamed";

/** Подписка формы на переименование пункта где угодно в программе. */
export function usePlaceRenamed(apply: (oldName: string, newName: string) => void) {
  const ref = useRef(apply);
  ref.current = apply;
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ oldName: string; newName: string }>).detail;
      ref.current(d.oldName, d.newName);
    };
    window.addEventListener(PLACE_RENAMED, on);
    return () => window.removeEventListener(PLACE_RENAMED, on);
  }, []);
}

// Правило — в names.ts (там его проверяет test_names.mjs).
export { appendNote } from "./names";

const DOC_PREFIX = { name: "Имя в документе:", patr: "Отчество в документе:" } as const;

/** Какую пометку сверки и к какому слову поля она относится. */
export type DocFor = { name?: { word: string; note: string }; patr?: { word: string; note: string } };

/** Убрать из примечания ровно одну пометку. */
function removePart(note: string, part: string): string {
  return note.split(";").map((s) => s.trim()).filter((s) => s && s !== part).join("; ");
}

/**
 * Пометка сверки держится, пока в поле стоит то слово, ради которого она
 * написана. Сменили человека («Кесарь …» → «Иван …») — пометка «Имя в
 * документе: Пискарь» ему не принадлежит и уходит (техдолг 23.09.2026).
 * Недописанное слово — префикс прежнего — пометку не трогает.
 *
 * Трогается только та самая пометка, что дописана в этом блоке, и только
 * пока она есть в примечании: при открытии другой записи память о прежней
 * пометке сбрасывается, чужое примечание не правится (проверяющий
 * 24.09.2026 — первая версия стирала пометку записи, открытой на правку).
 */
export function staleDocNotes(note: string, iof: string, docFor: DocFor): string {
  const toks = iof.trim().split(/\s+/);
  let out = note;
  (["name", "patr"] as const).forEach((kind, i) => {
    const want = docFor[kind];
    if (!want) return;
    const parts = out.split(";").map((s) => s.trim());
    if (!parts.includes(want.note)) {
      delete docFor[kind];
      return;
    }
    const have = toks[i] ?? "";
    if (have !== want.word && !want.word.startsWith(have)) {
      out = removePart(out, want.note);
      delete docFor[kind];
    }
  });
  return out;
}

/** Запомнить, к каким словам поля относятся только что дописанные пометки. */
export function markDocNotes(iof: string, note: string, docFor: DocFor) {
  const toks = iof.trim().split(/\s+/);
  for (const part of note.split(";").map((s) => s.trim())) {
    // «Имя в документе не читаемо: кея» (обрывок со звёздочками) — тоже
    // пометка к имени: набрали настоящее имя — уходит.
    if (part.startsWith(DOC_PREFIX.name) || part.startsWith("Имя в документе не читаемо:")) docFor.name = { word: toks[0], note: part };
    if (part.startsWith(DOC_PREFIX.patr)) docFor.patr = { word: toks[1], note: part };
  }
}

export default function PersonBlock({
  title, person, onChange, rankKind, withConfession, withMaiden, onPickPerson,
  inputRef, gender, genderGuessed, compact, placeDefaults, onPlaceRenamed, before, modernOverride, extra, titleExtra, noPlace, titleAfter, noNoteLink, rankAuto,
  onNoteShown, noteClose, confessionLabel, preferInfant, noIof, infantRows, infantYear, infantPlace,
  defaultRank, enterToEmpty, onIofLeave, onIofResolved, keepWifeRank, withWives, hidden,
}: Props) {
  const latest = useRef(person);
  latest.current = person;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  /** Отдать форме новое состояние блока. Оно же сразу становится «последним
   *  известным»: две правки подряд до перерисовки (ответ разбора имени и
   *  подстановка звания) иначе брали бы за основу одно и то же старое
   *  состояние, и вторая затирала первую (стенд 06.10.2026). */
  function push(next: Person) {
    latest.current = next;
    onChangeRef.current(next);
  }
  const set = (patch: Partial<Person>) => push({ ...latest.current, ...patch });
  // Слова поля, к которым относятся пометки сверки в примечании.
  const docFor = useRef<DocFor>({});
  const Frame = compact ? "div" : "section";

  // Карточка населённого пункта при первом вводе — по уходу из поля НП.
  // После «Исправить название» (Esc) не открывается снова, пока название
  // не изменится.
  const [placeCard, setPlaceCard] = useState<{ name: string; similar: Similar[]; existing?: PlaceInfo;
                                                lastVolost?: string; last?: LastPlace; twin?: boolean } | null>(null);
  const placeSkip = useRef(false);
  useEffect(() => { placeSkip.current = false; }, [person.place]);
  const placeRef = useRef<HTMLInputElement | null>(null);
  const placeNow = useRef(person.place);
  placeNow.current = person.place;
  // НП, подставленный формой при уходе из ИОФ (восприемник — НП отца), —
  // выделен, пока курсор в поле НП (Роман 12.11.2026, п. 147).
  const placeToSelect = useRef<string | null>(null);
  // НП по фамилии (задача 6, Роман 26.10.2026): человек набран с нуля —
  // не выбран из подсказки, — в новой записи, НП пуст: при уходе из ИОФ в НП
  // встаёт пункт, где эта фамилия чаще всего, выделенный, чтобы сразу
  // поправить («фокус не должен перескакивать поле НП»).
  const isNewEntry = useContext(FormNew);
  const pickedFromHint = useRef(false);
  // Форма очистилась после сохранения (ИОФ пуст не через поле) — следующий
  // человек снова «с нуля» (проверяющий 27.11.2026).
  useEffect(() => { if (!person.iof.trim()) pickedFromHint.current = false; }, [person.iof]);
  function placeBySurname() {
    if (!isNewEntry || noPlace || compact || pickedFromHint.current || placeNow.current.trim()) return;
    const iof = latest.current.iof;
    if (!iof.trim()) return;
    // Разбор — заново, по тексту на момент ухода: при выборе слова из
    // подсказки поле при уходе обрезает пробел и сбрасывает разбор, а при
    // быстром Tab разбор отстаёт на букву (ревьюер 27.11.2026, грабли «оба
    // пути»: слово набрано целиком и выбрано из подсказки).
    invoke<Parsed>("parse_iof", { text: iof.trim(), nameSurname: nameSurnameNow(latest.current) })
      .then((parsed) => {
        const surname = parsed?.surname?.trim();
        return surname && latest.current.iof === iof ? invoke<string | null>("place_by_surname", { surname }) : null;
      })
      .then((place) => {
        const now = latest.current;
        if (!place || now.iof !== iof || now.place.trim() || pickedFromHint.current) return;
        placeToSelect.current = place;
        push({ ...now, place });
        // Курсор уже в НП — выделяем, как только значение встанет.
        setTimeout(() => {
          const el = placeRef.current;
          if (el && document.activeElement === el && el.value === place) el.select();
        }, 0);
      })
      .catch((e) => report("Не удалось подобрать НП по фамилии", e));
  }
  useEffect(() => {
    const want = placeToSelect.current;
    if (want === null || person.place !== want) return;
    placeToSelect.current = null;
    const el = placeRef.current;
    if (el && document.activeElement === el && el.value === want) el.select();
  }, [person.place]);

  async function checkPlace(name: string, related: EventTarget | null, typed: boolean) {
    const text = name.trim();
    // Не при потере фокуса окном и не поверх другого окна — см. IofField.
    if ((related === null && !document.hasFocus()) || document.querySelector(".modal")) return;
    if (!text || placeSkip.current || placeCard) return;
    try {
      const r = await invoke<{ known: boolean; canonical?: string | null; similar: Similar[] } & LastPlaceReply>("place_check", { name: text });
      // Известный пункт набран по-своему («заборье (нежитино)») — в поле
      // встаёт написание справочника: иначе в память персон легло бы
      // набранное, и подсказка разошлась бы с пунктом. Только набранное в
      // этот заход в поле: проход по старой записи её не меняет.
      if (r.known && typed && r.canonical && r.canonical !== text && placeNow.current.trim() === text)
        set({ place: r.canonical });
      // Пока ждали ответ, поле могло измениться — карточка на прежнее не нужна.
      if (r.known || placeNow.current.trim() !== text || document.querySelector(".modal")) return;
      // Форма уже скрыта (ушли на другую вкладку) — карточку не показывать.
      if (placeRef.current?.offsetParent == null) return;
      setPlaceCard({ name: text, similar: r.similar, lastVolost: r.last_volost, last: lastPlace(r) });
    } catch (e) {
      report(`Не удалось проверить населённый пункт «${text}»`, e);
    }
  }

  /** «Карточка» у поля НП: известный пункт — на правку, иначе обычный путь. */
  async function openPlaceCard() {
    const text = person.place.trim();
    if (!text || document.querySelector(".modal")) return;
    try {
      const existing = await invoke<PlaceInfo | null>("place_get", { name: text });
      if (existing) {
        setPlaceCard({ name: existing.name, similar: [], existing });
        return;
      }
      const r = await invoke<{ known: boolean; similar: Similar[] } & LastPlaceReply>("place_check", { name: text });
      setPlaceCard({ name: text, similar: r.similar, lastVolost: r.last_volost, last: lastPlace(r) });
    } catch (e) {
      report(`Не удалось открыть карточку «${text}»`, e);
    }
  }

  function placeDone(name: string) {
    setPlaceCard(null);
    set({ place: name });
    const el = placeRef.current;
    if (el) setTimeout(() => focusNextField(el), 0);
  }

  function placeCancel() {
    placeSkip.current = true;
    setPlaceCard(null);
    const el = placeRef.current;
    if (el) setTimeout(() => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 0);
  }

  /**
   * Пол персоны. У отца и матери его задаёт роль, у ребёнка и восприемников —
   * только набранное имя.
   *
   * От него зависят две вещи сразу: какие отчества предлагать и какой перечень
   * званий открывать. Заказчик 27.08.2026: «при вводе женщины восприемника
   * предлагает мужские звание, чего не должно быть». Раньше пол доходил только
   * до отчеств, да и то у родителей, а перечень званий у восприемников был
   * жёстко мужским.
   */
  const [noteOpen, setNoteOpen] = useState(false);
  // Новая запись — примечание снова свёрнуто (проверяющий 22.09.2026).
  const noteInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Стирают примечание в самом поле — не сворачивать (умерший без имени, флажок
    // «незаконнорожд./прим.» и своё примечание вместо пометки, п. 162).
    if (!person.iof && !person.note && document.activeElement !== noteInput.current) setNoteOpen(false);
    // Появилось примечание — поле остаётся, даже если текст стёрли до конца:
    // иначе стёртая пометка флажка уносила поле посреди набора своего.
    else if (person.note) setNoteOpen(true);
  }, [person.iof, person.note]);
  const noteVisible = noteOpen || !!person.note;
  useEffect(() => { onNoteShown?.(noteVisible); }, [noteVisible]);
  useEffect(() => {
    if (noteClose && !latest.current.note) setNoteOpen(false);
  }, [noteClose]);
  const sex = gender ?? (person.parsed?.gender as "М" | "Ж" | undefined) ?? undefined;
  // Год формы — звания записей ± 1 год первыми (задача 12).
  const formYear = useContext(FormYear);
  const ranks = rankKind === "rank_clergy"
    ? "rank_clergy"
    : sex === "Ж" ? "rank_f" : "rank_m";

  // --- Звание по умолчанию ---
  // Появилось имя, а звание пусто — вписываем самое частое у этой роли и
  // пола. Стёрли или набрали своё — больше не трогаем, пока блок не очистят.
  // Сменился пол (восприемник «Иван» → «Мария») — подставленное меняется.
  // Сменился год формы (задача 12) — подставленное тоже меняется: звание
  // считается по записям ± 1 год (проверяющий 27.11.2026).
  const autoRank = useRef<{ rank: string; sex: string; year: number | null } | null>(null);
  const rankTouched = useRef(false);
  const hasIof = person.iof.trim() !== "";
  useEffect(() => {
    if (!defaultRank) {
      autoRank.current = null;
      return;
    }
    const now = latest.current;
    if (!hasIof) {
      rankTouched.current = false;
      const was = autoRank.current;
      autoRank.current = null;
      if (was && now.rank === was.rank) push({ ...now, rank: "" });
      return;
    }
    const ours = autoRank.current;
    const replaceable = !now.rank || (ours !== null && now.rank === ours.rank && (ours.sex !== sex || ours.year !== formYear));
    if (!sex || rankTouched.current || !replaceable) return;
    let alive = true;
    rankDefault(defaultRank, sex, formYear)
      .then((rank) => {
        const p = latest.current;
        const mine = autoRank.current;
        if (!alive || !p.iof.trim() || rankTouched.current) return;
        if (p.rank && !(mine && p.rank === mine.rank)) return;
        if (!rank) {
          // Для этого пола частого звания ещё нет — чужое не оставляем.
          if (mine && p.rank === mine.rank) push({ ...p, rank: "" });
          autoRank.current = null;
          return;
        }
        autoRank.current = { rank, sex, year: formYear };
        if (p.rank !== rank) push({ ...p, rank });
      })
      .catch((e) => report("Не удалось узнать самое частое звание", e));
    return () => { alive = false; };
  }, [defaultRank, hasIof, sex, formYear]);

  /** Простое поле без подсказок: Enter и стрелки ведут по форме дальше.
   *  Без этого блок персоны заканчивался тупиком — «Прим.» никуда не вело,
   *  и приходилось браться за мышь. */
  function plainKeys(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      // Shift+Enter — назад: заказчик 15.09.2026 возвращался в пропущенное
      // поле мышью. Стрелка вверх делала это и раньше, но её не нашли.
      focusNextField(e.currentTarget, e.shiftKey && e.key === "Enter" ? -1 : 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusNextField(e.currentTarget, -1);
    }
  }

  /** Ссылка «+ примечание»: в заголовке, а у персон без заголовка (причт) —
   *  отдельной строкой. Пока примечание открыто или заполнено — не нужна. */
  function noteLink(inHead: boolean) {
    if (noteOpen || person.note || noNoteLink) return null;
    return (
      <button type="button" className={inHead ? "linkish noteadd" : "linkish"} tabIndex={inHead ? -1 : undefined}
              onClick={() => setNoteOpen(true)}>
        + примечание
      </button>
    );
  }

  const iofField = (
    <IofField
        label="ИОФ"
        value={person.iof}
        onChange={(iof, parsed) => { if (!iof.trim() || !sameHuman(latest.current.iof, iof)) pickedFromHint.current = false; set({ iof, parsed, note: staleDocNotes(person.note, iof, docFor.current),
                                         nameSurname: sameHuman(latest.current.iof, iof) && latest.current.nameSurname,
                                         docPicked: sameHuman(latest.current.iof, iof) ? latest.current.docPicked : undefined }); }}
        onResolved={(iof, note) => {
          markDocNotes(iof, note, docFor.current);
          set({ iof, parsed: null, note: appendNote(person.note, note) });
          // После перерисовки — форма читает новый текст из своей ссылки.
          if (onIofResolved) setTimeout(() => { if (!inputRef?.current || document.activeElement !== inputRef.current) onIofResolved(); }, 0);
        }}
        onPickPerson={(hint) => {
          // Отметка — того, кого выбрали: сохранённого именем и фамилией
          // программа помнит (Роман 15.10.2026: «сама автоматически
          // проставлять флажок „ИФ“»); у прежнего человека она своя.
          if (!!latest.current.nameSurname !== !!hint.name_surname) set({ nameSurname: !!hint.name_surname });
          // Вероисповедание — как у человека набрано последний раз (Олег,
          // Роман 02.12.2026, п. 69: католичка снова становилась
          // «православного»). Только где поле есть. Замок поля — защита от
          // случайного набора (только чтение, вне Tab), а не от памяти: он
          // изначально закрыт, и с ним починка не дошла бы до человека.
          const conf = (hint.confession ?? "").trim();
          // Только в новой записи: запись на правке автоподстановками не
          // меняется (ревьюер 02.12.2026 — поле заперто, замену не заметить).
          if (withConfession && isNewEntry && conf && conf !== latest.current.confession) set({ confession: conf });
          // Написание из книги (п. 115): пометка — в примечание персоны.
          const book = pickedNote(hint);
          if (book) markDocNotes(hint.iof, book, docFor.current);
          set({ note: book ? appendNote(latest.current.note, book) : latest.current.note, docPicked: book || undefined });
          pickedFromHint.current = true;
          onPickPerson?.(hint);
        }}
        nameSurname={nameSurnameNow(person)}
        nameSurnameMark={!!person.nameSurname && person.iof.trim().split(/\s+/).filter(Boolean).length <= 2}
        onNameSurname={(on) => set({ nameSurname: on, parsed: null })}
        inputRef={inputRef}
        gender={sex}
        genderGuessed={genderGuessed || (!gender && !!sex)}
        preferInfant={preferInfant}
        modernOverride={modernOverride}
        enterToEmpty={enterToEmpty}
        onLeave={() => {
          const filled = onIofLeave?.();
          if (typeof filled === "string" && filled && !placeNow.current.trim()) placeToSelect.current = filled;
          // Форма подставила свой НП (восприемник — НП отца) — по фамилии не ищем.
          if (typeof filled === "string" && filled) return;
          placeBySurname();
        }}
        noSurnameMark={compact}
        keepWifeRank={keepWifeRank}
        withWives={withWives}
        infantRows={infantRows}
        infantYear={infantYear}
        infantPlace={infantPlace === undefined ? person.place : infantPlace}
      />
  );

  return (
    <Frame className={compact ? "person flat" : "person"} hidden={hidden}>
      {/* «+ примечание» — в строке заголовка, а не отдельной строкой под
          персоной: минус строка высоты у каждой персоны (Роман 27.09.2026:
          «сэкономить место за счёт дизайна»). */}
      {/* Ссылка — рядом с заголовком, но не внутри него: текст заголовка
          остаётся «Отец», по нему его находят e2e и стенды (ревьюер 27.09). */}
      {title && (
        <div className="personhead">
          {compact ? <h3>{title}{titleExtra}</h3> : <h2>{title}{titleExtra}</h2>}
          {noteLink(true)}
          {titleAfter}
        </div>
      )}
      {before}
      {!compact && !noIof && iofField}
      {/* НП и звание — парой в одну строку, когда блок шире 28em (styles.css,
          @container person). У причта (compact) пара — ИОФ | Звание: раскрытый
          причт был высоким (проверяющий 27.09.2026). */}
      <div className={!compact && !noPlace ? "pair npair" : "pair"}>
      {compact && iofField}
      {!compact && !noPlace && (
        <Suggest
          ref={placeRef}
          label="НП"
          kind="place"
          value={person.place}
          onChange={(place) => set({ place })}
          // Заглавная буква, кроме названий с типа пункта (Роман 07.10.2026).
          fix={(text, final) => placeCase(text, placeTypes(), final)}
          onLeave={(v, related, typed) => void checkPlace(v, related, typed)}
          action={{ label: "карточка", onClick: () => void openPlaceCard() }}
        />
      )}
      {placeCard && (
        <PlaceCard
          // Карточка тёзки — новое окно со своим состоянием полей.
          key={placeCard.twin ? "twin" : "card"}
          name={placeCard.name}
          similar={placeCard.similar}
          existing={placeCard.existing}
          twin={placeCard.twin}
          onTwin={placeCard.existing
            ? () => setPlaceCard({ name: placeCard.existing!.clean || placeCard.existing!.name, similar: [],
                                   lastVolost: placeCard.existing!.volost ?? "", twin: true })
            : undefined}
          lastVolost={placeCard.lastVolost}
          last={placeCard.last}
          defaults={placeDefaults ?? { guberniya: "", uyezd: "" }}
          onPick={placeDone}
          onSaved={(saved) => {
            const old = placeCard.existing?.name;
            if (old && old !== saved) {
              onPlaceRenamed?.(old, saved);
              // И во все формы разом: рождения и браки живут рядом, и
              // недонабранная запись в другой форме со старым названием
              // при сохранении завела бы пункт заново (проверяющий 25.09.2026).
              window.dispatchEvent(new CustomEvent(PLACE_RENAMED, { detail: { oldName: old, newName: saved } }));
            }
            placeDone(saved);
          }}
          onMerged={(kept, dropped) => {
            // Ушедший пункт мог стоять в любой открытой форме — как при
            // переименовании, все формы получают оставшийся.
            onPlaceRenamed?.(dropped, kept);
            window.dispatchEvent(new CustomEvent(PLACE_RENAMED, { detail: { oldName: dropped, newName: kept } }));
            placeDone(kept);
          }}
          onCancel={placeCancel}
        />
      )}
      <Suggest
        label="Звание"
        kind={ranks}
        value={person.rank}
        auto={rankAuto}
        year={formYear}
        onChange={(rank) => {
          // Звание тронуто руками — подстановка по умолчанию больше не вмешивается.
          if (rank !== latest.current.rank) rankTouched.current = true;
          set({ rank });
        }}
      />
      </div>
      {(withConfession || extra) && (
        <div className={withConfession && extra ? "pair trio" : "pair"}>
          {withConfession && (
            <ConfessionField
              label={confessionLabel ?? "Вероисповедания"}
              value={person.confession}
              onChange={(confession) => set({ confession })}
            />
          )}
          {extra}
        </div>
      )}
      {/* «Прим.» свёрнуто, пока пусто: заказчик 22.09.2026 — «строку спрятать,
          чтобы если требуется ввести примечание, строку можно было развернуть
          кнопкой/значком». Пустая строка у каждой персоны — минус высота. */}
      {(noteOpen || person.note) ? (
        <div className="field">
          <label>Прим.</label>
          <div className="fieldbody">
            <input
              data-field
              ref={noteInput}
              autoFocus={noteOpen && !person.note}
              value={person.note}
              onChange={(e) => set({ note: e.target.value })}
              onKeyDown={plainKeys}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      ) : (!title && <div className="noterow">{noteLink(false)}</div>)}
      {withMaiden && (
        <div className="field">
          <label>Девичья фамилия</label>
          <div className="fieldbody">
            <input
              data-field
              value={person.maiden}
              onChange={(e) => set({ maiden: e.target.value })}
              onKeyDown={plainKeys}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      )}
    </Frame>
  );
}

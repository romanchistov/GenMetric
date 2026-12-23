import { useCallback, useEffect, useRef, useState } from "react";
import { FIND_KEY } from "./keys";
import { invoke } from "@tauri-apps/api/core";
import ErrorBar from "./ErrorBar";
import FontScale from "./FontScale";
import OneColumn, { useOneColumn } from "./OneColumn";
import CaseHeader, { type Case } from "./CaseHeader";
import { notFromReview, REVIEW_BACK } from "./reviewback";
import { type ArchRow, CaseLine, isList, startYear, tabKey } from "./cases";
import BirthForm from "./BirthForm";
import MarriageForm from "./MarriageForm";
import DeathForm from "./DeathForm";
import { ClergyProvider } from "./clergy";
import { dismissWarn, report, warn } from "./errors";
import { fioToIof } from "./IofField";
import { dirtyForms } from "./dirty";
import { listenNewEntry } from "./newentry";
import { FIELDS } from "./focus";
import ArchiveBlock from "./ArchiveBlock";
import AliasesBlock from "./AliasesBlock";
import PlacesBlock from "./PlacesBlock";
import CleanupBlock from "./CleanupBlock";
import FindReplaceBlock from "./FindReplaceBlock";
import WivesBlock from "./WivesBlock";
import { ScanCaseBlock, ScanProvider, ScanShell } from "./scan";
import SearchScreen, { type SearchRequest } from "./SearchScreen";
import { ListForm } from "./lists";

/** Вид документа вкладок (п. 100): «list» — список, иначе метрики. */
const DOC_KIND_KEY = "tab_doc_kind";

type Startup = {
  error: string | null;
  db_path: string;
  log_path: string;
  parish_id: number;
  parish_name: string;
  warning: string | null;
};

type LookupSize = { kind: string; title: string; count: number };

type DbInfo = {
  names: number;
  name_forms: number;
  lookups: number;
  places: number;
  roles: number;
  db_path: string;
  app_version: string;
  schema_version: number;
  seed_stamp: string;
  repaired_entries: number;
  unknown_sex_entries: number;
  clergy_noname_entries: number;
};

/**
 * Экран проверки сборки.
 *
 * Это ещё не рабочая форма ввода — она появится на следующем этапе.
 * Здесь проверяется то, что дальше ломать нельзя: форма окна, доступ
 * к базе справочников и поиск по кириллице с ранжированием подсказок.
 */
export default function App() {
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [oneColumn, toggleOneColumn] = useOneColumn();
  const [startup, setStartup] = useState<Startup | null>(null);
  // Открытый приход переименовали в окне «Приходы» — название на «Деле» сразу.
  useEffect(() => {
    const on = (e: Event) => setStartup((s) => (s ? { ...s, parish_name: (e as CustomEvent<string>).detail } : s));
    window.addEventListener("parish-renamed", on);
    return () => window.removeEventListener("parish-renamed", on);
  }, []);
  const [lookups, setLookups] = useState<LookupSize[]>([]);
  // Архивные дела прихода (схема 15) и дело каждой вкладки (спека п. 12–13):
  // у «Рождений», «Браков» и «Смертей» своё, помнится настройкой прихода.
  const [archs, setArchs] = useState<ArchRow[] | null>(null);
  // Раздел 4 — вкладка «Список» (схема 18): её дела — списки, у вкладок
  // метрик — метрические книги.
  const [tabArch, setTabArch] = useState<Partial<Record<1 | 2 | 3 | 4, number>>>({});
  useEffect(() => {
    if (!archs) return;
    let alive = true;
    void (async () => {
      const next: Partial<Record<1 | 2 | 3 | 4, number>> = {};
      for (const s of [1, 2, 3, 4] as const) {
        const mine = archs.filter((r) => isList(r.case) === (s === 4));
        const known = (id: number | null | undefined) => id != null && mine.some((r) => r.case.id === id);
        if (known(tabArch[s])) { next[s] = tabArch[s]; continue; }
        try {
          const saved = await invoke<string | null>("get_setting", { key: tabKey(s) });
          const id = saved ? Number(saved) : null;
          if (known(id)) { next[s] = id!; continue; }
          const def = await invoke<number | null>("arch_default", { section: s });
          if (known(def)) next[s] = def!;
          // Последнее заведённое: список идёт по годам (п. 86), не по заведению.
          else if (mine.length) next[s] = Math.max(...mine.map((a) => a.case.id));
        } catch (e) {
          report("Не удалось прочитать дело вкладки", e);
        }
      }
      if (alive && [1, 2, 3, 4].some((s) => next[s as 1] !== tabArch[s as 1])) setTabArch(next);
    })();
    return () => { alive = false; };
  }, [archs]);
  // Год, выбранный в списке «Дело:» (п. 118): форма открывается заново на
  // этом годе; n — чтобы повторный выбор того же года тоже её поставил.
  const [tabYear, setTabYear] = useState<Partial<Record<1 | 2 | 3, { year: number; n: number }>>>({});
  function chooseArch(section: 1 | 2 | 3 | 4, id: number, year?: number) {
    if (section !== 4) {
      const s = section;
      setTabYear((p) => ({ ...p, [s]: year === undefined ? undefined : { year, n: (p[s]?.n ?? 0) + 1 } }));
      // Смена года руками в прежнем деле новой форме не указ: иначе форма
      // нового дела вставала на год, набранный в старом (п. 118, стенд s138).
      setWorkYear((w) => (w?.section === s ? null : w));
    }
    setTabArch((p) => ({ ...p, [section]: id }));
    void invoke("set_setting", { key: tabKey(section), value: String(id) })
      .catch((e) => report("Не удалось запомнить дело вкладки", e));
  }
  /** Дело вкладки для формы: реквизиты дела, год — с которого начинать. */
  function caseFor(section: 1 | 2 | 3): Case | null {
    const row = archs?.find((r) => r.case.id === tabArch[section]);
    if (!row) return null;
    const c = row.case;
    return { id: c.id, archive: c.archive, fond: c.fond, opis: c.opis, delo: c.delo, church: c.church,
             village: c.village, uyezd: c.uyezd, guberniya: c.guberniya,
             year: tabYear[section]?.year ?? startYear(row, section), indexer: null,
             pickedYear: tabYear[section]?.year ?? null };
  }
  const mkRows = archs?.filter((r) => !isList(r.case)) ?? [];
  const listRows = archs?.filter((r) => isList(r.case)) ?? [];
  const hasCases = mkRows.length > 0;
  const hasLists = listRows.length > 0;
  // Вкладки — по виду дела (Роман 11.12.2026, Бэклог р. 3 п. 100: «четвёртая
  // вкладка не годится»): открыт список — «Дела | Список», метрическая
  // книга — «Дела | Рождения | Браки | Смерти». Вид — у прихода
  // (`tab_doc_kind`); приход только с одним видом — этот вид.
  const [storedKind, setStoredKind] = useState<"mk" | "list">("mk");
  useEffect(() => {
    if (!startup || startup.error) return;
    invoke<string | null>("get_setting", { key: DOC_KIND_KEY })
      .then((v) => setStoredKind(v === "list" ? "list" : "mk"))
      .catch((e) => report("Не удалось прочитать вид документа", e));
  }, [startup]);
  const docKind: "mk" | "list" = !hasLists ? "mk" : !hasCases ? "list" : storedKind;
  function chooseKind(k: "mk" | "list") {
    if (k === storedKind) return;
    setStoredKind(k);
    void invoke("set_setting", { key: DOC_KIND_KEY, value: k })
      .catch((e) => report("Не удалось запомнить вид документа", e));
  }
  /** Куда встаёт дело вида `list`: раздел формы. */
  function targetSection(list: boolean): 1 | 2 | 3 | 4 {
    if (list) return 4;
    // Последняя из трёх форм МК, и когда до этого был открыт список (проверяющий 14.12.2026).
    return lastMk.current ?? 1;
  }
  /** Формы с несохранённым, которые смена дела раздела `s` (и вида) пересоздала
   *  бы или спрятала вместе с вкладкой (ревьюер 11.12.2026: «Открыть» молча
   *  стирало набранное — строка «Дело:» в том же случае отказывает). */
  function busyFor(s: 1 | 2 | 3 | 4, id: number): string[] {
    const word = ["", "Рождения", "Браки", "Смерти", "Список"];
    const dirty = dirtyForms();
    const hit = new Set<string>();
    if (tabArch[s] !== id && dirty.includes(word[s])) hit.add(word[s]);
    const toKind = s === 4 ? "list" : "mk";
    if (toKind !== docKind) {
      for (const f of toKind === "list" ? ["Рождения", "Браки", "Смерти"] : ["Список"]) if (dirty.includes(f)) hit.add(f);
    }
    return [...hit];
  }
  /** «Открыть» у дела на «Делах»: вкладки его вида, форма — на нём. */
  function openCase(id: number, list: boolean): boolean {
    const s = targetSection(list);
    const busy = busyFor(s, id);
    if (busy.length) {
      warn(`Несохранённое: ${busy.map((f) => `«${f}»`).join(", ")}`,
           "сохраните или очистите набранное (или закончите правку открытой записи) — и откройте дело снова");
      return false;
    }
    // Прежний отказ («Несохранённое…») устарел — дело открывается (п. 210).
    dismissWarn();
    // Это дело у формы уже открыто и в ней несохранённое — форму не трогать:
    // `chooseArch` сбрасывает выбранный год, форма создалась бы заново, и
    // набранное пропало бы молча (проверяющий 22.12.2026).
    const keep = tabArch[s] === id && dirtyForms().includes(["", "Рождения", "Браки", "Смерти", "Список"][s]);
    if (!keep) chooseArch(s, id);
    chooseKind(list ? "list" : "mk");
    setScreen(s === 4 ? "list" : s === 1 ? "births" : s === 2 ? "marriages" : "deaths");
    return true;
  }
  // Дело — на год книги (02.10.2026): запись другого года уводит работу в
  // дело этого года, и экран «Дело» перечитывается.
  const [caseReload, setCaseReload] = useState(0);
  // Правка записи из «Списка на сверку…» кончилась — на «Дела», окно сверки
  // откроет CaseHeader (п. 110).
  useEffect(() => {
    const back = () => setScreen("case");
    window.addEventListener(REVIEW_BACK, back);
    return () => window.removeEventListener(REVIEW_BACK, back);
  }, []);
  // «Сохранить дело» с годом — формы встают на него (спека 2026-10-03, п. 1.2);
  // «Открыть запись» из списка на сверку — запись в форме своего раздела.
  // n — счётчик: то же значение второй раз тоже должно сработать.
  const [workYear, setWorkYear] = useState<{ year: number; n: number; fresh?: boolean; freshSections?: number[]; section: 1 | 2 | 3 } | null>(null);
  const [openReq, setOpenReq] = useState<{ section: number; id: number; n: number } | null>(null);
  /** Форма взяла запрос «Открыть запись» — он исполняется один раз (п. 210):
   *  иначе форма другого дела открывала бы ту же запись снова, и «Открыть» у
   *  дел отказывало бы «Несохранённым» до смены прихода. */
  const entryOpened = useCallback(() => setOpenReq(null), []);
  // Строка списка из «Поиска» (этап 2а): форма «Список» откроет её, когда
  // прочитает строки своего дела.
  const [listOpen, setListOpen] = useState<{ id: number; n: number } | null>(null);
  function openEntry(section: number, id: number, arch?: number | null) {
    // Из сверки CaseHeader отметит запись после этого вызова (п. 110).
    notFromReview();
    if (section === 4) {
      if (arch != null && openCase(arch, true)) setListOpen({ id, n: Date.now() });
      return;
    }
    chooseKind("mk");
    setScreen(section === 1 ? "births" : section === 2 ? "marriages" : "deaths");
    setOpenReq((prev) => ({ section, id, n: (prev?.n ?? 0) + 1 }));
  }
  /** Год сменили на форме (спека 2026-10-19-oshibki-svyazej-i-dovodka, Ж2.7):
   *  новый год — его дело, форма встаёт на него с чистого листа; возврат с
   *  только что заведённого года на год с записями — форма возвращается.
   *  С 24.11.2026 — только форма, где сменили год (`section`), остальные
   *  стоят, где были. Ответ — новый ли это год. */
  /** Последний переход формы на новый год без записей: откуда и куда.
   *  Вернулись «−» с него на прежний год — форма возвращается со страницы
   *  последней записи года (проверяющий 20.10.2026). У каждой формы свой
   *  (с 25.11.2026, Бэклог р. 3 п. 22). */
  const lastMove = useRef<Record<number, { from: number; to: number } | null>>({});
  /** Роман 24.11.2026 (Бэклог р. 3 п. 15): «Нажатие + или -, изменение года в
   *  любом разделе не должно влиять на остальные разделы, в остальных разделах
   *  все должно остаться на том месте, где закончил пользователь». Поэтому
   *  смена года идёт только в форму, где год сменили (`section`); прежнее
   *  правило «все формы встают на новый год» (19.10.2026) снято. */
  async function newYear(year: number, from: number | null, section: 1 | 2 | 3): Promise<boolean> {
    try {
      const r = await invoke<{ case: Case | null; fresh: boolean; typo: boolean; sections: number[] }>("case_open_year",
                                                                                                         { year, arch: tabArch[section] ?? null });
      if (!r.case) {
        // Год без записей, но не следующий за набранным, — похоже на опечатку:
        // дело не заводится, формы не трогаются. Молча — нельзя: у Романа
        // 20.10.2026 смена года «ничего не сделала», и он не знал почему.
        if (r.typo) warn(`Год ${year} — похоже на опечатку`,
          `в ${year - 1} году нет ни одной записи — похоже на опечатку. Если год верный, просто набирайте: дело года появится с первой записью.`);
        return false;
      }
      const move = lastMove.current[section];
      const back = move?.to === from && move?.from === year;
      // Год с записями: формы идут за ним, только если это возврат с только
      // что начатого года или следующий год формы (в другом разделе он уже
      // начат — рождения 1902 набраны, смерти 1902 начинаются). Иначе — как
      // раньше: форма просто стоит на этом году.
      if (!r.fresh && !back && !(from !== null && year === from + 1)) return false;
      // Окно уже на этом годе (пустое дело, заведённое до перезапуска), а
      // форма — на прежнем: форма всё равно встаёт на него (Роман 20.10.2026).
      const freshSections = [1, 2, 3].filter((k) => (r.sections?.[k - 1] ?? 0) === 0);
      setWorkYear((prev) => ({ year, fresh: r.fresh, freshSections, section, n: (prev?.n ?? 0) + 1 }));
      lastMove.current[section] = r.fresh && from !== null ? { from, to: year } : null;
      // Окно выбора папки — только году совсем без записей: у начатого года
      // папка уже выбрана, а возврат не повод её спрашивать.
      return r.fresh;
    } catch (e) {
      report(`Не удалось открыть дело ${year} года`, e);
      return false;
    }
  }
  function entrySaved(caseId: number) {
    // Дело без года с первой записью получает её год — экран «Дело» должен
    // это узнать, иначе сохранит прежний пустой год (ревьюер 02.10.2026).
    // Список «Дела прихода» (число записей) — перечитать (задача 16).
    void caseId;
    setCaseReload((n) => n + 1);
  }
  type Screen = "case" | "births" | "marriages" | "deaths" | "list" | "about" | "search";
  const [screen, setScreen] = useState<Screen>("case");
  // Вкладка для скана (задача 3): у «Рождений», «Браков» и «Смертей» —
  // свой лист; на «Деле», «ⓘ» и «Поиске» скан остаётся на прежней вкладке.
  // Вне форм — вкладка открытого вида документа: у списка — «Список», у
  // метрической книги — последняя из трёх. Иначе после «Создать» нового
  // дела-списка и после перезапуска на списке «Дела» показывали скан
  // метрической книги (Роман и Олег 14.12.2026, Бэклог р. 3 пп. 121–122).
  const lastFormSection = useRef<number | null>(null);
  const lastMk = useRef<1 | 2 | 3 | null>(null);
  const formSection = screen === "births" ? 1 : screen === "marriages" ? 2 : screen === "deaths" ? 3 : screen === "list" ? 4
    : docKind === "list" ? 4 : lastMk.current;
  if (formSection !== null && formSection <= 3) lastMk.current = formSection as 1 | 2 | 3;
  lastFormSection.current = formSection;
  // У вкладки «Дела» — свой лист (раздел 0) в папке дела, где работали
  // последним: листание там не трогает лист формы, а без своего места
  // показан титул (Олег 03.12.2026, Бэклог р. 3 п. 72).
  const scanSection = screen === "case" ? 0 : formSection;
  // Год для скана — год формы этой вкладки, а не общий год окна (Роман
  // 24.11.2026, Бэклог р. 3 п. 16): смерти 1904 и рождения 1905 — у каждой
  // свои папка и лист; общий год давал обеим одну папку, выбор папки на одной
  // вкладке затирал папку чужого года, а запись сохранялась без скана.
  const [formYears, setFormYears] = useState<Partial<Record<1 | 2 | 3, number>>>({});
  const formYear = useCallback((section: 1 | 2 | 3, year: number) =>
    setFormYears((p) => (p[section] === year ? p : { ...p, [section]: year })), []);
  const scanYear = (formSection !== null ? formYears[formSection as 1 | 2 | 3] : undefined) ?? null;

  // --- Экран «Поиск» (Роман 03.10 и 09.10.2026) ---
  // Открывается кнопкой на «Деле» и Ctrl+F из любого места. Из блока персоны
  // формы — сразу с её ИОФ и НП: «в момент ввода часто возникает потребность
  // что-то быстро проверить… не прерывая и не теряя текущий набор». Формы не
  // размонтируются, поэтому набранное остаётся; Esc возвращает в то же поле.
  const [searchReq, setSearchReq] = useState<SearchRequest | null>(null);
  const cameFrom = useRef<{ screen: Screen; el: HTMLElement | null }>({ screen: "case", el: null });
  const screenRef = useRef<Screen>(screen);
  screenRef.current = screen;
  function openSearch(from?: HTMLElement | null) {
    // У «Списка» блока персоны нет: человек — вся строка, ФИО — фамилией
    // вперёд, НП — над строкой (Олег 22.12.2026, п. 211).
    const list = from?.closest<HTMLElement>("[data-list-form]");
    const block = list ? null : from?.closest<HTMLElement>(".formroot .person");
    const value = (label: string) => Array.from(block?.querySelectorAll<HTMLElement>(".field") ?? [])
      .find((f) => f.querySelector("label")?.textContent?.trim() === label)?.querySelector("input")?.value ?? "";
    if (screenRef.current !== "search") cameFrom.current = { screen: screenRef.current, el: from ?? null };
    const input = (at: string) => list?.querySelector<HTMLInputElement>(`${at} input:not([type=checkbox])`)?.value ?? "";
    setSearchReq((prev) => ({ iof: list ? fioToIof(input('[data-list-value="fio"]')) : value("ИОФ"),
                              place: list ? input(".listhead .field") : value("НП"), clergy: !!block?.closest(".clergyslot, [data-confessor]"),
                              n: (prev?.n ?? 0) + 1 }));
    setScreen("search");
  }
  function closeSearch() {
    const { screen: back, el } = cameFrom.current;
    setScreen(back);
    // Курсор — в то же поле, откуда ушли: набор продолжается с того же места.
    setTimeout(() => { if (el && el.isConnected && el.offsetParent !== null) el.focus(); }, 0);
  }
  // Ctrl+N (⌘N) — новая запись в видимой форме (п. 112, `src/newentry.ts`).
  useEffect(() => listenNewEntry(), []);
  // Ctrl+Enter (⌘+Enter на Mac) — сохранить запись, и когда курсор не в
  // поле формы: после щелчка по скану, по пустому месту, по кнопке (Роман
  // 12.11.2026, п. 141: на Mac «шорткат просто не перехватывается»). Формы
  // ловят сочетание сами и гасят его (preventDefault), окно с вопросом — тоже
  // (stopPropagation); сюда доходит только то, что не поймал никто.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey)) return;
      if (e.key !== "Enter" && e.code !== "Enter" && e.code !== "NumpadEnter") return;
      if (document.querySelector(".modal")) return;
      const form = Array.from(document.querySelectorAll<HTMLElement>(".formroot")).find((f) => f.offsetParent !== null);
      const button = form?.querySelector<HTMLButtonElement>("button[data-save]");
      if (!button || button.disabled) return;
      e.preventDefault();
      button.click();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // По коду клавиши, а не по букве: в русской раскладке это «а».
      // Клавиша без кода (так её шлёт драйвер сквозной проверки) — по номеру:
      // у физической F он 70 в любой раскладке.
      const isF = e.code === "KeyF" || (!e.code && e.keyCode === 70);
      if (!isF || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // Свой поиск вместо поиска по странице, который есть у окна программы.
      e.preventDefault();
      // Открыто окно с вопросом: сначала ответ в нём. Окно коротко мигает
      // рамкой — иначе клавиша молча не делала ничего (проверяющий 09.10.2026).
      const modal = document.querySelector<HTMLElement>(".modal");
      if (modal) {
        modal.classList.remove("nudge");
        void modal.offsetWidth; // перезапуск мигания при повторном нажатии
        modal.classList.add("nudge");
        window.setTimeout(() => modal.classList.remove("nudge"), 700);
        return;
      }
      openSearch(document.activeElement as HTMLElement | null);
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, []);

  useEffect(() => {
    invoke<Startup>("startup_state")
      .then((state) => {
        setStartup(state);
        if (state.error) return; // база не открылась, остальное бессмысленно
        // Приход открыт, но не всё гладко (справочники не сверены с общими,
        // открыт не тот приход, что в прошлый раз) — сказать, работа идёт.
        if (state.warning) report("Приход открыт с оговоркой", state.warning);
        invoke<DbInfo>("db_info")
          .then(setInfo)
          .catch((e) => report("Не удалось прочитать сведения о базе", e));
        invoke<LookupSize[]>("lookup_summary")
          .then(setLookups)
          .catch((e) => report("Не удалось прочитать состав справочников", e));
      })
      .catch((e) => report("Программа не смогла сообщить своё состояние", e));
  }, []);


  // Автопрокрутка к полю в фокусе (Роман 27.09.2026: «при перемещении
  // фокуса на скрытое поле страница должна автоматически прокручиваться так,
  // чтобы активное поле становилось полностью видимым»). Браузер сам
  // прокручивает только к полю вне окна, а поле под прилипшей кнопкой
  // «Сохранить» считает видимым — отсюда scroll-margin в styles.css.
  useEffect(() => {
    // Окно снова стало активным (Алекс и Андрей, Бэклог р. 3 п. 108): WebView
    // сам возвращает фокус последнему полю, и прокрутка к нему уводила из-под
    // мыши кнопку «Открыть» в «Набрано» между нажатием и отпусканием — первый
    // щелчок попадал в поле формы. Возврат фокуса окну страницу не двигает.
    let away = false;
    const leave = () => { away = true; };
    // Фокус вернулся не в поле — отметка не ждёт следующего перехода клавишами.
    const returned = () => { window.setTimeout(() => { away = false; }, 200); };
    const on = (e: FocusEvent) => {
      if (away) { away = false; return; }
      const el = e.target as HTMLElement | null;
      // Только поля ввода. Кнопка получает фокус на нажатии мыши, и прокрутка
      // между нажатием и отпусканием уводила её из-под курсора — щелчок
      // терялся: «Сохранить изменения» не срабатывала (e2e #36, шаг 7).
      if (!el || !el.matches("input, textarea, select") || !el.closest(".formroot")
          || el.closest(".modal, .savebar")) return;
      el.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("blur", leave);
    window.addEventListener("focus", returned);
    document.addEventListener("focusin", on);
    // Кнопка «Сохранить» — продолжение полей формы (Enter на последнем поле
    // ведёт на неё, focus.ts): Shift+Enter и ↑ на ней — назад, к последнему
    // полю, а не нажатие (проверяющий #37: Shift+Enter сохранял запись).
    const back = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest(".savebar") || !((e.key === "Enter" && e.shiftKey) || e.key === "ArrowUp")) return;
      const fields = Array.from(el.closest(".formroot")?.querySelectorAll<HTMLInputElement>(FIELDS) ?? [])
        .filter((f) => !f.disabled && f.offsetParent !== null);
      const last = fields[fields.length - 1];
      if (!last) return;
      e.preventDefault();
      e.stopPropagation();
      last.focus();
      if (typeof last.select === "function") last.select();
    };
    document.addEventListener("keydown", back, true);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", returned);
      document.removeEventListener("focusin", on);
      document.removeEventListener("keydown", back, true);
    };
  }, []);

  // База не открылась — показываем объяснение вместо формы: работать всё
  // равно нельзя, а человек должен понимать, что произошло и что делать.
  if (startup?.error) {
    return (
      <div className="app">
        <header>
          <h1>GenMetric</h1>
          <p className="sub">Индексатор метрических книг</p>
        </header>
        <section className="fatal">
          <h2>База не открылась</h2>
          <p>
            Программа запустилась, но не смогла открыть файл со справочниками
            и вашими записями. Работать в таком виде нельзя.
          </p>
          <p className="hint">Что произошло:</p>
          <pre className="errorbar-detail">{startup.error}</pre>
          <p className="hint">Что можно сделать:</p>
          <p>
            Рядом с базой лежат резервные копии — файлы, в имени которых есть
            «до-обновления». Закройте программу, переименуйте самый свежий из
            них в <b>genmetric.sqlite</b>, заменив испорченный файл, и запустите
            программу снова.
          </p>
          <p>
            Если это не помогло — удалите <b>genmetric.sqlite</b> совсем.
            Программа создаст его заново из поставки. Набранные записи при этом
            пропадут, поэтому сначала сохраните копию файла куда-нибудь ещё.
          </p>
          <p className="hint">Где лежат файлы:</p>
          <p className="path mono">{startup.db_path}</p>
          <p className="hint">Журнал ошибок:</p>
          <p className="path mono">{startup.log_path}</p>
          <p>Пришлите текст выше Роману Чистову — по нему видно причину.</p>
        </section>
      </div>
    );
  }

  return (
    <ScanProvider year={scanYear} section={scanSection}
                  arch={formSection !== null ? tabArch[formSection as 1 | 2 | 3 | 4] ?? null : null}
                  ready={!!startup && !startup.error}>
    <ScanShell>
    <div className={screen === "search" ? "app wide" : "app"}>
      <ErrorBar />
      {/* Заголовок, вкладки и размер шрифта — одной строкой. Высота — самый
          дефицитный ресурс: заказчику нужна вся запись на экране без прокрутки,
          пока справа открыт скан. Название программы человек и так знает. */}
      <header className="topbar">
        {/* Надписи «GenMetric» здесь нет: название и так в заголовке окна, а в
            узком окне кнопки вкладок не помещались (Роман 28.09.2026). Версия —
            во всплывающей подписи «ⓘ». */}
        <nav className="tabs">
          <button className={screen === "case" ? "on" : ""} onClick={() => setScreen("case")}>
            Дела
          </button>
          {docKind === "mk" && (<>
          <button
            className={screen === "births" ? "on" : ""}
            onClick={() => setScreen("births")}
            disabled={!hasCases}
            title={hasCases ? "" : "Сначала создайте дело на вкладке «Дела»"}
          >
            Рождения
          </button>
          <button
            className={screen === "marriages" ? "on" : ""}
            onClick={() => setScreen("marriages")}
            disabled={!hasCases}
            title={hasCases ? "" : "Сначала создайте дело на вкладке «Дела»"}
          >
            Браки
          </button>
          <button
            className={screen === "deaths" ? "on" : ""}
            onClick={() => setScreen("deaths")}
            disabled={!hasCases}
            title={hasCases ? "" : "Сначала создайте дело на вкладке «Дела»"}
          >
            Смерти
          </button>
          </>)}
          {/* Вкладка «Список» — вместо вкладок метрик, когда открыт список. */}
          {docKind === "list" && (
            <button className={screen === "list" ? "on" : ""} onClick={() => setScreen("list")} data-tab-list>
              Список
            </button>
          )}
        </nav>
        {/* «О программе» — маленькой кнопкой справа: с «Смертями» вкладок
            стало пять, и место нужно им (Роман 27.09.2026, Mike: «ⓘ»). */}
        <button className={screen === "about" ? "info on" : "info"} onClick={() => setScreen("about")}
                title={info ? `О программе · GenMetric ${info.app_version}` : "О программе"} aria-label="О программе">
          ⓘ
        </button>
        <FontScale />
      </header>

      {/* Форма рождений не размонтируется при переключении вкладок, а прячется
          стилем. Иначе набранное пропадает: заказчик 27.08.2026 — «после
          переключения на вкладку „дело“ или „о программе“ все поля во вкладке
          „Рождения“ становятся пустыми». Это была потеря работы, а не
          неудобство. */}
      <div hidden={screen !== "case"}>
        <CaseHeader reload={caseReload} parishName={startup?.parish_name ?? ""}
                    // Текущие реквизиты (задача 16): год окна — свой, его
                    // реквизиты не меняют; первое чтение даёт год последней работы.
                    onCases={setArchs}
                    onCreated={(id, list) => {
                      // Новое дело — вкладке, где работали последней (спека п. 5);
                      // форма с несохранённым не пересоздаётся и не прячется.
                      const s = targetSection(list);
                      const busy = busyFor(s, id);
                      if (busy.length) {
                        return `В ${busy.map((f) => `«${f}»`).join(", ")} есть несохранённое — вкладки не переключены. Сохраните или очистите набранное и нажмите «Открыть» у этого дела.`;
                      }
                      chooseKind(list ? "list" : "mk");
                      if (list) {
                        chooseArch(4, id);
                        return "Набор — на вкладке «Список».";
                      }
                      chooseArch(s, id);
                      return `Вкладка «${["", "Рождения", "Браки", "Смерти"][s]}» встала на него; на других вкладках его можно выбрать в строке «Дело:» над формой.`;
                    }}
                    onOpenEntry={openEntry}
                    onOpenCase={openCase}
                    // Открытое дело — подсвечено (Роман 18.12.2026, п. 197: «надо
                    // подсвечивать какое дело в данный момент открыто»): у списка —
                    // дело «Списка», у метрики — вкладки, где работали последней.
                    openId={docKind === "list" ? tabArch[4] ?? null : tabArch[lastMk.current ?? 1] ?? null}
                    viewBlock={<>
                      {/* Кнопка поиска — здесь, а не в верхней строке окна: она
                          занята целиком (Роман 09.10.2026, ответ 4Б). */}
                      <div className="findblock">
                        <button type="button" className="toggle" data-find-person onClick={() => openSearch(null)}>
                          Найти персону <span className="kbd">{FIND_KEY}</span>
                        </button>
                        <p className="hint">
                          Все записи прихода, где встречается человек: дети, браки, смерть, у кого был восприемником
                          и поручителем. {FIND_KEY} из блока персоны при наборе ищет сразу её.
                        </p>
                      </div>
                      <ScanCaseBlock caseTitle={archs?.find((r) => r.case.id === tabArch[(formSection ?? 1) as 1 | 2 | 3 | 4])?.shown ?? null} />
                      <OneColumn on={oneColumn} onToggle={toggleOneColumn} />
                    </>} />
      </div>
      <div hidden={screen !== "search"}>
        <SearchScreen active={screen === "search"} request={searchReq} onBack={closeSearch}
                      onOpenEntry={(section, id, arch) => {
                        // Форма раздела занята — отказ здесь же, не уходя с
                        // поиска: иначе человек оказывался на форме без курсора
                        // и без поиска (проверяющий 09.10.2026). Сама форма
                        // проверяет то же ещё раз.
                        const form = ["", "Рождения", "Браки", "Смерти", "Список"][section];
                        if (dirtyForms().includes(form)) {
                          warn(`В форме «${form}» есть несохранённое`,
                               "сохраните или очистите набранное (или закончите правку открытой записи) — и откройте запись из поиска снова");
                          return;
                        }
                        openEntry(section, id, arch);
                      }}
                      backTitle={cameFrom.current.screen === "case" || cameFrom.current.screen === "about" ? "Закрыть (Esc)" : "К набору (Esc)"} />
      </div>
      {/* Причт общий для всех разделов (27.09.2026) — clergy.tsx. Формы
          браков и смертей (25.09, 27.09) так же не размонтируются. */}
      {hasCases && archs && (
        <ClergyProvider>
          {/* Над каждой формой — её дело (спека п. 12); смена дела — форма
              заново, как при смене года (key). */}
          <div hidden={screen !== "births"}>
            {/* Дело вкладки ещё не прочитано (только что создано) — форма
                появится, когда список дел его покажет. */}
            {caseFor(1) && <CaseLine section={1} rows={mkRows} value={tabArch[1]!} year={formYears[1] ?? null} onChange={(id, y) => chooseArch(1, id, y)} />}
            {caseFor(1) && <BirthForm key={`b${tabArch[1]}-${tabYear[1]?.n ?? 0}`} mkCase={caseFor(1)!} onSaved={entrySaved} workYear={workYear} openReq={openReq} onOpened={entryOpened} onNewYear={(y, f) => newYear(y, f, 1)} onYear={formYear} />}
          </div>
          <div hidden={screen !== "marriages"}>
            {/* Дело вкладки ещё не прочитано (только что создано) — форма
                появится, когда список дел его покажет. */}
            {caseFor(2) && <CaseLine section={2} rows={mkRows} value={tabArch[2]!} year={formYears[2] ?? null} onChange={(id, y) => chooseArch(2, id, y)} />}
            {caseFor(2) && <MarriageForm key={`m${tabArch[2]}-${tabYear[2]?.n ?? 0}`} mkCase={caseFor(2)!} onSaved={entrySaved} workYear={workYear} openReq={openReq} onOpened={entryOpened} onNewYear={(y, f) => newYear(y, f, 2)} onYear={formYear} />}
          </div>
          <div hidden={screen !== "deaths"}>
            {/* Дело вкладки ещё не прочитано (только что создано) — форма
                появится, когда список дел его покажет. */}
            {caseFor(3) && <CaseLine section={3} rows={mkRows} value={tabArch[3]!} year={formYears[3] ?? null} onChange={(id, y) => chooseArch(3, id, y)} />}
            {caseFor(3) && <DeathForm key={`d${tabArch[3]}-${tabYear[3]?.n ?? 0}`} visible={screen === "deaths"} mkCase={caseFor(3)!} onSaved={entrySaved} workYear={workYear} openReq={openReq} onOpened={entryOpened} onNewYear={(y, f) => newYear(y, f, 3)} onYear={formYear} />}
          </div>
        </ClergyProvider>
      )}
      {hasLists && tabArch[4] != null && listRows.some((r) => r.case.id === tabArch[4]) && (
        <div hidden={screen !== "list"}>
          <CaseLine section={4} rows={listRows} value={tabArch[4]} onChange={(id) => chooseArch(4, id)} />
          <ListForm key={`l${tabArch[4]}`} arch={tabArch[4]} visible={screen === "list"} onSaved={() => setCaseReload((n) => n + 1)} openRow={listOpen} onRowOpened={() => setListOpen(null)} />
        </div>
      )}
      {screen === "about" && info && (
        <section>
          {/* Файл прихода — первым и понятной строкой: его помощник присылает
              для слияния приходов (Роман 11.11.2026, п. 138). */}
          <h2>Файл вашего прихода</h2>
          <p className="hint" data-parish-file>
            Здесь лежит открытый приход. Помощнику для слияния: «Приходы» → выбрать свой приход → «Сохранить копию…» —
            копия сохранится, например, на Рабочий стол; пришлите её.
          </p>
          <p className="path mono">{info.db_path}</p>
          <div className="row">
            <button type="button" className="toggle" data-parish-file-show
                    onClick={() => void invoke("reveal_path", { path: info.db_path })
                      .catch((e) => report("Не удалось показать файл прихода", e))}>
              Показать в папке
            </button>
          </div>
          {info.repaired_entries > 0 && (
            <p className="hint">
              При обновлении исправлено записей: {info.repaired_entries} — номер девочек,
              набранных до 13 сентября 2026, перенесён из мужской колонки в женскую.
              Копия базы до исправления лежит рядом с базой (файл «до-обновления»).
            </p>
          )}
          {info.unknown_sex_entries > 0 && (
            <p className="hint">
              Записей, где пол ребёнка не определён, а номер стоит в мужской колонке:{" "}
              {info.unknown_sex_entries}. Их программа не трогала — угадывать нельзя.
              В списке «Набрано» у них «№ м.»; если это девочки, скажите — поправим.
            </p>
          )}
          {info.clergy_noname_entries > 0 && (
            <p className="hint">
              Записей, где у церковнослужителя осталось только звание без имени:{" "}
              {info.clergy_noname_entries}. Так писала сборка 21–22 сентября после
              перезапуска. Откройте эти записи из списка «Набрано» и выберите причт
              из списка заново — имена восстановятся.
            </p>
          )}

          {/* Очистка неиспользуемых значений (Роман 20.10.2026: «можно скрыть
              куда-то в настройки»). */}
          <CleanupBlock />
          {/* Найти и заменить значение в записях (Роман 12.11.2026: «головая боль»). */}
          <FindReplaceBlock onOpenEntry={openEntry} />
          {/* Запомненные написания имён и отчеств (задача 15, Роман 20.11.2026). */}
          <AliasesBlock />
          {/* Справочник населённых пунктов (задача 9, Роман 11.11.2026). */}
          <PlacesBlock />
          {/* Фамилии жён по мужьям (Роман 12.10.2026, спека 2026-10-20-familii-zhyon). */}
          <WivesBlock onOpenEntry={openEntry} />


          {/* Сведения для разработчика — свёрнуты (Роман 11.11.2026: «нужны
              разработчику для отладки, но абсолютно бесполезны для конечного
              пользователя»). Архив подсказок из Excel — тоже здесь: загружается
              один раз. */}
          <details className="devinfo" data-devinfo>
            <summary>Для разработчика: что внутри сборки, архив подсказок из Excel, справочники</summary>
            <h2>Что внутри сборки</h2>
            <p className="hint">
              Если эти числа не изменились после установки новой версии — значит
              обновление до базы не доехало, и об этом надо сказать.
            </p>
            <table className="facts">
              <tbody>
                <tr>
                  <td>Имён в словаре</td>
                  <td>{info.names.toLocaleString("ru-RU")}</td>
                </tr>
                <tr>
                  <td>Значений в перечнях</td>
                  <td>{info.lookups.toLocaleString("ru-RU")}</td>
                </tr>
                <tr>
                  <td>Написаний имён и отчеств</td>
                  <td>{info.name_forms.toLocaleString("ru-RU")}</td>
                </tr>
                {/* Справочник населённых пунктов пришёл в поставке впервые.
                    Если он не появился — обновление не доехало, и увидеть это
                    надо здесь, а не гадать над молчащим полем НП. */}
                <tr>
                  <td>Населённых пунктов</td>
                  <td>{info.places.toLocaleString("ru-RU")}</td>
                </tr>
                <tr>
                  <td>Ролей персон</td>
                  <td>{info.roles}</td>
                </tr>
                <tr>
                  <td>Версия базы</td>
                  <td>{info.schema_version}</td>
                </tr>
                <tr>
                  <td>Отпечаток справочников</td>
                  <td>{info.seed_stamp}</td>
                </tr>
              </tbody>
            </table>
            <p className="hint">
              Шрифт интерфейса — Inter, © The Inter Project Authors, лицензия SIL Open Font
              License 1.1 (текст лицензии — файл Inter-OFL.txt в папке программы).
              Просмотрщик сканов — OpenSeadragon, © OpenSeadragon contributors, лицензия BSD 3-Clause
              (файл OpenSeadragon-LICENSE.txt там же).
            </p>
            {/* Архив подсказок — здесь, а не на «Деле»: при наборе не нужен
                (Роман 05.10.2026). */}
            <ArchiveBlock />
            {lookups.length > 0 && (
              <>
                <h2 className="sub-h2">Что в справочниках</h2>
                <p className="hint">
                  Если звания, которым вы пользуетесь, здесь не хватает —
                  скажите, каких именно.
                </p>
                <table className="facts">
                  <tbody>
                    {lookups.map((l) => (
                      <tr key={l.kind}>
                        <td>{l.title}</td>
                        <td>{l.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </details>
        </section>
      )}

      {/* На экране набора подвал не нужен: каждая строка высоты — это строка
          записи, которую человек должен видеть, не прокручивая. */}
      {(screen === "case" || screen === "about") && (
        <footer>
          Записи сохраняются в базу на вашем компьютере. Выгрузка в Familio
          и Excel — на вкладке «Дела», файлы ложатся в «Документы/GenMetric».
        </footer>
      )}
    </div>
    </ScanShell>
    </ScanProvider>
  );
}
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { NEXT_SHEET_KEY, PAN_KEY, PREV_SHEET_KEY, ZOOM_KEY, sheetStep, zoomStep, ROW_KEY, rowStep } from "./keys";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { report, warn } from "./errors";
import ErrorBar from "./ErrorBar";
import { focusNextField } from "./focus";
import { fullPath, pageForSheet, panStep, pdfPage, sheetLabel, viaRust, zoomFactor } from "./page";
import { listen, send, type ScanAct, type ScanRow, type ScanSync, type ScanView } from "./scanlink";
import { RowOverlay, liveRow } from "./RowFrame";
import { closeSheets, defaultFrame, keepSheet, placeFor, readRow, type RowFrame, type RowPlace } from "./scanrow";
import { ask } from "./ask";

/**
 * Сканы рядом с формой (спека 2026-10-10-skany-ryadom-s-formoj).
 *
 * Роман 03.10.2026: «встроенный просмотрщик сканов рядом с формой и ссылка на
 * скан у записи». 05.10.2026: «Формат файлов: JPG. Сканы одного дела лежат в
 * одной папке. Одно фото (один файл) — это всегда один разворот книги», имена
 * произвольные. Поэтому листает человек, а программа помнит: какой разворот
 * открыт и с какого набрана запись.
 *
 * Здесь — состояние (папка дела, файлы, открытый разворот) и сам блок скана.
 * Увеличение, перетаскивание, поворот и листание с сохранением места даёт
 * OpenSeadragon (BSD-3-Clause; решение Mike 10.10.2026 — «чтобы не писать
 * вьюер самому»). Наше — папка, раскладка, связь с записью и то, что мышь в
 * скане не отбирает курсор у формы.
 */

/** Папка дела от Rust (`ScanState`). Лист — файл картинки или страница PDF
 *  («имя.pdf#12», спринт 2 от 03.11.2026). `kind` — вид листов, когда в
 *  папке есть и картинки, и PDF (иначе null); `other` — листы другого вида;
 *  `bad` — листы, которые программа показать не может, и почему. */
type ScanFiles = { dir: string | null; files: string[]; sep: string; missing: string | null; open: string | null;
                   kind: SheetKind | null; other: string[]; bad: Record<string, string>;
                   /** Вложенные папки папки дела и показанная (схема 15, п. 20). */
                   subs?: string[]; sub?: string;
                   /** Мягкая проверка смены папки дела: вопрос (п. 22). */
                   confirm?: string | null };
export type SheetKind = "images" | "pdf";

/** Адрес листа для окна: JPG и PNG — с диска (протокол `asset`), страницы
 *  PDF и TIFF — от Rust (протокол `scan`, `scanserve.rs`). */
export function sheetUrl(dir: string | null, sep: string, name: string): string {
  const path = `${dir ?? ""}${sep}${name}`;
  return viaRust(name) ? convertFileSrc(path, "scan") : convertFileSrc(path);
}

/** Текст — в буфер обмена. Сначала обычный способ окна; не вышло (старый
 *  WebView, нет разрешения) — через скрытое поле и «копировать». */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch { /* ниже — запасной способ */ }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const done = document.execCommand("copy");
  area.remove();
  if (!done) throw new Error("буфер обмена недоступен");
}

type Scan = {
  /** Скан показан: блоком рядом с формой или отдельным окном. */
  on: boolean;
  setOn: (on: boolean) => void;
  /** Скан — отдельным окном (спека 2026-10-27-skan-oknom-i-dela), а не блоком. */
  detached: boolean;
  /** Показать скан блоком рядом с формой или отдельным окном. */
  showIn: (mode: "block" | "window") => void;
  /** Год дела, чья папка открыта. */
  year: number | null;
  dir: string | null;
  files: string[];
  /** Листов другого вида (в папке и картинки, и PDF), иначе 0. */
  otherCount: number;
  /** В папке и картинки, и PDF — какой вид показан; null — вид один. */
  kind: SheetKind | null;
  /** Показать картинки или листы PDF (выбор помнится по году дела). */
  setKind: (kind: SheetKind) => void;
  /** Вложенные папки папки дела со сканами, показанная ("" — сама папка
   *  дела) и выбор другой (схема 15, спека 2026-12-01-dela-arhivnye, п. 20). */
  subs?: string[];
  sub?: string;
  setSub?: (sub: string) => void;
  /** Листы, которые программа показать не может, и почему. */
  bad: Record<string, string>;
  /** Папка выбрана, но не читается, — что сказать человеку. */
  missing: string | null;
  index: number;
  /** Имя открытого файла; null — показывать нечего. */
  file: string | null;
  /** Адрес открытого файла для окна. */
  url: (name: string) => string;
  /** Полный путь к файлу листа (`fullPath`); папки нет — null. */
  path: (name: string) => string | null;
  /** Листание человеком. */
  step: (by: 1 | -1) => void;
  /** Переход к развороту по порядковому номеру с нуля (Роман 12.10.2026:
   *  «нажимать на стрелку 52 раза — не вариант»). `typed` — номер набран
   *  человеком в поле кадра: страница формы идёт за ним, как за листанием
   *  (долг п. 29, Роман 26.11.2026). */
  goTo: (index: number, typed?: boolean) => void;
  /**
   * Показать разворот записи по ссылке «скан». Место набора запоминается —
   * к нему возвращает кнопка «к набору». Год — год книги записи: папка у
   * каждого дела своя, и одноимённый файл чужого дела показывать нельзя.
   */
  show: (name: string, year: number | null, arch?: number | null) => "ok" | "нет файла" | "другое дело" | "сказано";
  /** Системное окно выбора папки. */
  pickDir: () => void;
  /** Новый год: открыть выбор папки, если у этого года её нет. */
  askDir: (year: number, from?: number | null) => void;
  /** Файл для новой записи года `year`: открытый разворот, если блок включён и папка — этого дела. */
  current: (year: number | null) => string | null;
  /** Запись открыта на правку: показать её разворот, запомнив место набора.
   *  `arch` — дело записи: запись другого дела (из «Поиска», списка на
   *  сверку) показывается из папки своего дела, как запись другого года. */
  peek: (name: string | null, year: number | null, arch?: number | null) => void;
  /** Вернуться к развороту, на котором шёл набор. */
  back: () => void;
  /** Показан не тот разворот, на котором шёл набор: запись на правке или ссылка «скан». */
  away: "edit" | "link" | null;
  /** Показан скан записи другого года — из папки её года (задача 10); место
   *  набора отложено до «к набору» или конца правки. */
  visiting: number | null;
  /** Подпись показа вместо «скан N года»: лист из другой вложенной папки
   *  своего дела (п. 70) или папка, выбранная в окне дела (п. 71). */
  visitLabel?: string | null;
  /** Окно «Новое дело» / «Исправить»: показать выбранную папку, ещё не
   *  сохраняя (п. 71); null — показ кончился, вернуть место набора. */
  preview: (dir: string | null, label?: string) => void;
  /** Подписаться на перелистывание человеком на один файл (Alt+PageDown,
   *  Alt+PageUp, «←» и «→») — по нему форма сдвигает страницу (Роман
   *  14.10.2026). Номер, набранный в поле кадра, — столько шагов, на
   *  сколько кадров переход (п. 29); ссылка «скан» и показ записи на правке
   *  не считаются. Возвращает отписку. */
  onTurn: (fn: (by: 1 | -1, info: TurnInfo) => void) => () => void;
  /** При перелистывании — то же место листа (true) или верх листа (false). */
  keepPlace: boolean;
  setKeepPlace: (on: boolean) => void;
  /** «Фокусирование» (Олег, Роман; спека 2026-12-25-fokusirovanie). */
  row: ScanRow;
  setRowOn: (on: boolean) => void;
  setRowFrame: (f: RowFrame) => void;
  /** `slot` — чьё место (дело и раздел), `touched` — рамку на листе ставил человек или сохранение; `before` —
   *  строка, запись которой сейчас сохранена. */
  setRowPlace: (slot: string, p: RowPlace, n: number, touched: boolean, before?: RowPlace) => void;
  /** Сохранена новая запись или строка — следующая строка скана в рамку.
   *  `section` — чья форма: ответ базы мог прийти уже на другой вкладке. */
  rowSaved: (section: number) => void;
  /** Скан слева от формы (Роман 21.12.2026), общая настройка `ui_scan_left`. */
  scanLeft: boolean;
  setScanLeft: (on: boolean) => void;
  /** Ширина колонки формы при включённом блоке, px. */
  formWidth: number;
  setFormWidth: (px: number, save: boolean) => void;
};

/** Вложенная папка листа внутри папки дела («1858/IMG_1.jpg» → «1858»). */
function subOf(name: string): string {
  const file = name.split("#")[0];
  const k = file.lastIndexOf("/");
  return k < 0 ? "" : file.slice(0, k);
}

/** Лист записи лежит в другой вложенной папке того же дела, чем показанная
 *  (п. 70, Олег 03.12.2026: «Скана нет в папке» вместо листа). */
function inOtherSub(s: ScanFiles, name: string): boolean {
  const sub = subOf(name);
  return sub !== (s.sub ?? "") && (sub === "" || (s.subs ?? []).includes(sub));
}

const EMPTY: ScanFiles = { dir: null, files: [], sep: "/", missing: null, open: null, kind: null, other: [], bad: {} };
const ScanContext = createContext<Scan | null>(null);

export function useScan(): Scan {
  const scan = useContext(ScanContext);
  if (!scan) throw new Error("useScan вне ScanProvider");
  return scan;
}

export const FORM_WIDTH = 470;
const FORM_MIN = 380;
/** Сколько ждёт просьба выбрать папку нового года (`askDir`): чтение папки
 *  идёт за сменой года сразу; позже окно выбора выскочило бы невпопад. */
const ASK_DIR_MS = 15000;

/** `section` — видимая вкладка (1 рождения, 2 браки, 3 смерти): у каждой
 *  вкладки свой лист в папке года (задача 3, Роман 24.11.2026). */
export function ScanProvider({ year, section, arch, ready, children }: { year: number | null; section: number | null;
  /** Архивное дело вкладки (схема 15): папка и места скана — у дела. */
  arch: number | null; ready: boolean; children: React.ReactNode }) {
  const archRef = useRef(arch);
  archRef.current = arch;
  const [on, setOnState] = useState(false);
  const [state, setState] = useState<ScanFiles>(EMPTY);
  const [index, setIndex] = useState(0);
  const [formWidth, setFormWidthState] = useState(FORM_WIDTH);
  const [keepPlace, setKeepPlaceState] = useState(false);
  const [scanLeft, setScanLeftState] = useState(false);
  // Рамка строки: включена — общая настройка; сама рамка и строка в ней — у
  // дела и раздела вкладки (у метрик и списков высота разная).
  const [rowOn, setRowOnState] = useState(false);
  const [rowFrame, setRowFrameState] = useState<RowFrame>(() => defaultFrame(false));
  const [rowRestore, setRowRestore] = useState<ScanRow["restore"]>({ n: 0, file: null, place: null, owed: 0 });
  /** Сохранённые, пока показан чужой лист или скан скрыт, — у каждого дела и
   *  раздела свои: сдвиги «Смертей» уезжали в «Рождения» (проверяющий
   *  23.12.2026). Списываются, когда рамка ответила на просьбу. */
  const rowOwed = useRef(new Map<string, number>());
  /** С листа ушли листанием, а сохранённое ещё не сдвинуло строку: сдвиги ждут
   *  этот лист вместе с его строкой (п. 222). */
  const rowLeft = useRef(new Map<string, { place: RowPlace; owed: number }>());
  const rowAcked = useRef(-1);
  /** Какое дело было на вкладке раздела — для ответа базы, пришедшего после
   *  ухода на другую вкладку. */
  const rowArch = useRef(new Map<number, number>());
  /** Запись открыта на правку на том же листе (`away` при этом нет). */
  const [rowHeld, setRowHeld] = useState(false);
  const rowPlace = useRef<RowPlace | null>(null);
  /** Строки листов дела и раздела и первая запись последнего начатого листа.
   *  Здесь, а не в блоке скана: скан скрыли и показали — блок новый, и строка
   *  прежнего листа терялась (Роман 25.12.2026, п. 233). */
  const rowSheets = useRef(new Map<string, RowPlace>());
  const rowFirst = useRef<RowPlace | null>(null);
  /** Масштаб и поворот, с которыми набирали последними, — новому листу. */
  const rowView = useRef<RowPlace | null>(null);
  const rowPending = useRef<{ arch: number; section: number; value: string; timer: number } | null>(null);
  const turnListeners = useRef(new Set<(by: 1 | -1, info: TurnInfo) => void>());
  /** Разворот, на котором шёл набор, пока показан другой: запись на правке
   *  или ссылка «скан». */
  const held = useRef<number | null>(null);
  /** Пока показан лист другого вида (запись на листе PDF при виде
   *  «картинки» и наоборот), списки видов поменяны местами; «к набору»
   *  меняет их обратно. */
  const heldFlipped = useRef(false);
  const [away, setAway] = useState<"edit" | "link" | null>(null);
  const yearRef = useRef(year);
  yearRef.current = year;
  const sectionRef = useRef(section);
  sectionRef.current = section;
  /** Раздел, чьё место сейчас показано: запоминание листа — под него, а не под
   *  вкладку, на которую только что перешли (её место ещё читается). */
  const loadedSection = useRef<number | null>(null);
  /** Дело, чьё место показано (схема 15): запоминание — под него. Дело
   *  вкладки (`archRef`) при быстрой смене вкладки уже новое, а место — ещё
   *  прежней: лист «Смертей» записывался под дело «Рождений» (стенд s91,
   *  02.12.2026). */
  const loadedArch = useRef<number | null>(null);
  /** Год, с которого перешли на новый (`askDir`): его папка — новому году. */
  const askFrom = useRef<number | null>(null);
  const [reloadDir, setReloadDir] = useState(0);
  /** Показанный файл и показ записи — для перечитывания при смене вкладки:
   *  показ записи на правке не должен пропасть (ревьюер 24.11.2026). */
  /** Лист записи, показанный `peek`, — имя сразу, до перерисовки: ответ на
   *  перечитывание приходит раньше, чем окно успевает его показать (стенд s90). */
  const peeked = useRef<string | null>(null);
  /** Место вкладки ещё читается: листание в это время страницу формы не
   *  двигает (лист — ещё прежней вкладки). */
  const loading = useRef(false);
  /** Чтение места какой вкладки идёт (`loadSeq`): более позднее чтение
   *  (выбор папки, вида листов) его отменило — уже не ждём, даже если оно
   *  кончилось ошибкой и `loading` не сброшен. */
  const loadingSeq = useRef(0);
  /** Запоминание, которое ждёт своих 0,6 с: смена вкладки делает его сразу. */
  const pendingRemember = useRef<{ year: number | null; section: number | null; file: string; arch: number | null } | null>(null);
  /** Задача 10: показан скан записи другого года — место набора (папка и лист
   *  вкладки) отложено здесь; смена вкладки кладёт сюда место новой вкладки. */
  const visitBase = useRef<{ state: ScanFiles; index: number } | null>(null);
  const visitSeq = useRef(0);
  const [visiting, setVisiting] = useState<number | null>(null);
  const [visitLabel, setVisitLabel] = useState<string | null>(null);
  /** Отложенное место сменилось (смена вкладки во время показа) — форма
   *  должна перечитать `current()`: иначе новая запись получала лист прежней
   *  вкладки (ревьюер 24.11.2026). */
  const [baseTick, setBaseTick] = useState(0);
  /** Показанное сейчас — для отложенного места: ответ приходит позже перерисовки. */
  const stateNow = useRef<ScanFiles>(EMPTY);
  const atNow = useRef(0);

  const apply = useCallback((next: ScanFiles, keepVisit = false) => {
    loading.current = false;
    // Своя папка вкладки показана (выбор папки, вида листов, перечитывание) —
    // показ чужого года кончился. Чтение места при смене вкладки ждущий
    // показ не отменяет (`keepVisit`): запись другого года, открытая из
    // «Поиска», меняет вкладку, и ответ места приходит позже просьбы показать
    // её лист (ревьюер 24.11.2026).
    visitBase.current = null;
    if (!keepVisit) visitSeq.current++;
    setVisiting(null);
    setVisitLabel(null);
    stateNow.current = next;
    atNow.current = Math.max(0, next.open ? next.files.indexOf(next.open) : 0);
    held.current = null;
    heldFlipped.current = false;
    setAway(null);
    setState(next);
    setIndex(Math.max(0, next.open ? next.files.indexOf(next.open) : 0));
  }, []);

  // Вид окна — общий для приходов: показан ли скан, блоком или окном, и
  // ширина колонки формы.
  useEffect(() => {
    if (!ready) return;
    // Оба значения сразу: иначе окно на миг расширилось бы под блок, который
    // тут же уходит в отдельное окно.
    // Сторона скана — тем же чтением, что и показ блока: блок не мелькает
    // справа перед тем, как встать слева (ревьюер 21.12.2026).
    Promise.all([invoke<string | null>("get_setting", { key: "ui_scan_on" }),
                 invoke<string | null>("get_setting", { key: "ui_scan_detached" }),
                 invoke<string | null>("get_setting", { key: "ui_scan_left" })])
      // Изначально включён блоком (Роман 19.10.2026: «основной режим работы
      // для большинства пользователей с одним монитором»); выключенный руками
      // — «0» — остаётся выключенным. Окном — если так и вышли (Роман 20.10).
      .then(([v, d, l]) => { setScanLeftState(l === "1"); setDetachedState(d === "1"); if (v !== "0") setOnState(true); })
      .catch((e) => report("Не удалось прочитать, показан ли скан", e));
    invoke<string | null>("get_setting", { key: "ui_scan_keep_place" })
      .then((v) => { if (v === "1") setKeepPlaceState(true); })
      .catch((e) => report("Не удалось прочитать, как вести скан при перелистывании", e));
    invoke<string | null>("get_setting", { key: "ui_scan_row" })
      .then((v) => { if (v === "1") setRowOnState(true); })
      .catch((e) => report("Не удалось прочитать, включено ли фокусирование", e));
    invoke<string | null>("get_setting", { key: "ui_scan_form_width" })
      .then((v) => { const n = Number(v); if (Number.isFinite(n) && n >= FORM_MIN) setFormWidthState(n); })
      .catch((e) => report("Не удалось прочитать ширину колонки формы", e));
  }, [ready]);

  // Папка — у дела: сменился год дела — читаем его папку.
  const loadSeq = useRef(0);
  /** Год, для которого спросить папку, если её нет (`askDir`), и год, чья
   *  папка уже прочитана. */
  const askFor = useRef<number | null>(null);
  /** Когда и для какого дела попросили папку (`askDir`): просьба живёт
   *  недолго и только для своего дела — Нинель после смены прихода видела
   *  окно выбора папки, которого не просила (Бэклог р. 3 п. 159). */
  const askAt = useRef(0);
  const askArch = useRef<number | null>(null);
  // Папку дела сменили в окне «Новое дело» / «Исправить» (схема 15) — перечитать.
  useEffect(() => {
    const on = () => setReloadDir((n) => n + 1);
    window.addEventListener("scan-reload", on);
    return () => window.removeEventListener("scan-reload", on);
  }, []);
  const loadedYear = useRef<number | null | undefined>(undefined);
  const pickRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!ready) return;
    const mine = ++loadSeq.current;
    // Лист прежней вкладки, перелистнутый только что, — запомнить сейчас,
    // не дожидаясь 0,6 с (ревьюер 24.11.2026).
    const pend = pendingRemember.current;
    if (pend) {
      pendingRemember.current = null;
      remembered.current = `${pend.arch}|${pend.year}|${pend.section}|${pend.file}`;
      invoke("scan_remember", { year: pend.year, file: pend.file, section: pend.section, arch: pend.arch })
        .catch((e) => report("Открытый скан не запомнен", e));
    }
    loading.current = true;
    loadingSeq.current = mine;
    invoke<ScanFiles>("scan_state", { year, section, arch })
      .then((s) => {
        if (mine !== loadSeq.current) return;
        loading.current = false;
        if (visitBase.current) {
          // Показан скан записи другого года (задача 10) — он остаётся, а
          // место новой вкладки становится местом возврата.
          visitBase.current = { state: s, index: Math.max(0, s.open ? s.files.indexOf(s.open) : 0) };
          setBaseTick((n) => n + 1);
        } else {
        // Показ записи на правке (peek) в той же папке переживает смену
        // вкладки: открыли запись из «Поиска» — вкладка сменилась, а лист
        // записи остаётся; «к набору» вернёт на место этой вкладки.
        const keep = s.dir === dirRef.current ? peeked.current : null;
        apply(s, true);
        peeked.current = null;
        if (keep) {
          const i = s.files.indexOf(keep);
          if (i >= 0) {
            held.current = Math.max(0, s.open ? s.files.indexOf(s.open) : 0);
            peeked.current = keep;
            setAway("edit");
            setIndex(i);
          }
        }
        }
        loadedYear.current = year;
        loadedSection.current = section;
        loadedArch.current = arch;
        // Просьба выбрать папку — только для своего года; прочитана папка
        // другого года — просьба устарела и позже окно не выскочит
        // (ревьюер 19.10.2026).
        if (askFor.current !== null) {
          if (askFor.current === year && !s.dir && arch === askArch.current
              && performance.now() - askAt.current < ASK_DIR_MS) {
            // Новый год без своей папки — папка и место прежнего (задача 3,
            // Роман 03.11 и 24.11.2026); у прежнего нет — окно выбора.
            const from = askFrom.current;
            const to = year;
            if (from !== null && to !== null) {
              invoke<boolean>("scan_inherit", { from, to, arch: archRef.current })
                .then((given) => {
                  if (!given) { pickRef.current(); return; }
                  warn(`Сканы ${to} года — из той же папки, что у ${from}`,
                       "другая папка — кнопка «папка…» в блоке скана");
                  setReloadDir((n) => n + 1);
                })
                .catch((e) => report("Папка сканов нового года не передана", e));
            } else pickRef.current();
          }
          askFor.current = null;
          askFrom.current = null;
        }
      })
      .catch((e) => { loading.current = false; report("Не удалось прочитать папку сканов", e); });
  }, [year, section, arch, ready, apply, reloadDir]);

  // Окно: блок включён — узкое окно расширяется, выключен — возвращается.
  // Скан отдельным окном — блока нет, окно программы как без скана.
  const [detached, setDetachedState] = useState(false);
  const block = on && !detached;
  const windowSeq = useRef(false);
  useEffect(() => {
    if (!ready || (!block && !windowSeq.current)) return;
    windowSeq.current = true;
    invoke("scan_window", { on: block }).catch((e) => report("Не удалось изменить ширину окна", e));
  }, [block, ready]);

  const setOn = useCallback((value: boolean) => {
    setOnState(value);
    invoke("set_setting", { key: "ui_scan_on", value: value ? "1" : "0" })
      .catch((e) => report("Вид окна изменён, но не сохранён", e));
  }, []);

  const showIn = useCallback((mode: "block" | "window") => {
    const value = mode === "window";
    setDetachedState(value);
    invoke("set_setting", { key: "ui_scan_detached", value: value ? "1" : "0" })
      .catch((e) => report("Вид скана изменён, но не сохранён", e));
    setOn(true);
  }, [setOn]);

  // Окно скана открывает и закрывает Rust; закрытое крестиком (Rust шлёт
  // `scan-closed`) прячет скан, а не возвращает его в блок (Роман 19.10.2026).
  const windowOpen = useRef(false);
  const closedByHand = useRef(false);
  useEffect(() => {
    if (!ready) return;
    const want = on && detached;
    if (want === windowOpen.current) return;
    windowOpen.current = want;
    if (!want) {
      remoteView.loaded = null;
      document.body.dataset.scanRemote = "";
      if (closedByHand.current) { closedByHand.current = false; return; }
    }
    invoke("scan_detach", { open: want })
      .catch((e) => report(want ? "Не удалось открыть окно скана" : "Не удалось закрыть окно скана", e));
  }, [on, detached, ready]);
  useEffect(() => listen("scan-closed", () => {
    if (windowOpen.current) closedByHand.current = true;
    setOn(false);
  }), [setOn]);
  // Что видно в окне скана: для Alt+стрелок из формы.
  useEffect(() => listen<ScanView>("scan-view", (v) => {
    remoteView.loaded = v.loaded;
    remoteView.fits = v.fits;
    document.body.dataset.scanRemote = v.loaded ?? "";
  }), []);

  const dirRef = useRef(state.dir);
  dirRef.current = state.dir;
  /** Папка выбрана: показать её и включить блок. */
  const chosen = useCallback((s: ScanFiles) => {
    apply(s);
    setOn(true);
    if (!s.missing && s.files.length === 0) warn("В папке нет сканов", "программа показывает файлы .jpg, .jpeg, .png, .tif и .pdf — в самой папке или во вложенных");
  }, [apply, setOn]);

  /** Показано место года и раздела, для которых его спросили: выбор папки
   *  или вида листов мог отменить чтение места новой вкладки, и лист новой
   *  папки иначе запоминался бы под прежние год и раздел (ревьюер 24.11.2026,
   *  Бэклог р. 3 п. 19). */
  const loadedFor = useCallback((year: number | null, section: number | null, arch: number | null) => {
    loadedYear.current = year;
    loadedSection.current = section;
    loadedArch.current = arch;
  }, []);

  const pickDir = useCallback(() => {
    const mine = ++loadSeq.current;
    const year = yearRef.current, section = sectionRef.current, arch = archRef.current;
    // Системное окно роботу стенда и сквозной проверки недоступно — им путь
    // даёт подмена `window.__pickScanDir`; дальше всё настоящее.
    const hook = (window as unknown as { __pickScanDir?: () => string | null }).__pickScanDir;
    const asked = hook
      ? Promise.resolve(hook()).then((path) => (path ? invoke<ScanFiles>("scan_set_dir", { year, path, section, arch }) : null))
      : invoke<ScanFiles | null>("scan_pick_dir", { year, section, arch });
    // Выбор отменил чтение места вкладки, а папку не сменили (отмена, отказ,
    // ошибка) — место перечитать: иначе «Стр.» не шла бы за сканом до
    // следующего чтения (ревьюер 03.12.2026, Бэклог р. 3 п. 83).
    const wasLoading = loading.current;
    const reread = () => { if (wasLoading && mine === loadSeq.current) setReloadDir((n) => n + 1); };
    asked
      .then(async (s) => {
        // Мягкая проверка (спека п. 22): в новой папке нашлась только часть
        // сканов записей дела — спросить; согласие — сменить всё равно.
        if (s?.confirm) {
          if (!s.dir || !await ask(`${s.confirm}\n\nСменить папку дела всё равно?`, { yes: "Сменить папку" })) { reread(); return; }
          s = await invoke<ScanFiles>("scan_set_dir", { year, path: s.dir, section, arch, force: true });
        }
        if (s && mine === loadSeq.current) { loadedFor(year, section, arch); chosen(s); }
        else if (!s) reread();
      })
      .catch((e) => {
        reread();
        // Отказ мягкой проверки — не поломка, а объяснение: жёлтой полосой
        // (красная «Это не ваша ошибка» — e2e 01.12.2026).
        const text = String(e).replace(/^Error: /, "");
        if (text.includes("Папка не изменена")) warn("Папка сканов дела не изменена", text);
        else report("Не удалось открыть папку сканов", e);
      });
  }, [chosen, loadedFor]);

  pickRef.current = pickDir;
  /** Новый год на форме (Роман 19.10.2026): «программа должна автоматически
   *  вызывать окно выбора папки со сканами» — если у года папки нет. Папка
   *  года читается после смены дела; спрашиваем, когда она прочитана. */
  const askDir = useCallback((forYear: number, fromYear?: number | null) => {
    askFrom.current = fromYear ?? null;
    askFor.current = forYear;
    askAt.current = performance.now();
    askArch.current = archRef.current;
    if (loadedYear.current === forYear) {
      // Папка года уже прочитана — перечитать: решение (передать папку или
      // спросить) принимается в одном месте, при чтении.
      if (!dirRef.current) setReloadDir((n) => n + 1);
      else { askFor.current = null; askFrom.current = null; }
    }
  }, []);

  // Перетаскивание папки или файла-скана на окно программы. Событие даёт
  // само окно программы; в браузере стенда его нет — там и не подписываемся.
  // Чужой файл (не скан) Rust не принимает: на окно бросают и другое.
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;
  const loadedForRef = useRef(loadedFor);
  loadedForRef.current = loadedFor;
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let off: (() => void) | undefined;
    let gone = false;
    const dropped = (path: string) => {
      const mine = ++loadSeq.current;
      const year = yearRef.current, section = sectionRef.current, arch = archRef.current;
      invoke<ScanFiles>("scan_set_dir", { year, path, dropped: true, section, arch })
        .then(async (s) => {
          // Тот же вопрос, что у кнопки «папка…» (ревьюер 28.12.2026).
          if (s.confirm) {
            if (!await ask(`${s.confirm}\n\nСменить папку дела всё равно?`, { yes: "Сменить папку" })) { setReloadDir((n) => n + 1); return; }
            s = await invoke<ScanFiles>("scan_set_dir", { year, path, dropped: true, section, arch, force: true });
          }
          if (mine !== loadSeq.current) return;
          // Ничего не изменилось и открывать нечего — бросили не скан.
          if (s.dir === dirRef.current && !s.open && s.dir !== path) return;
          loadedForRef.current(year, section, arch);
          chosenRef.current(s);
        })
        .catch((e) => report("Не удалось открыть перетащенную папку сканов", e));
    };
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type === "drop" && e.payload.paths[0]) dropped(e.payload.paths[0]);
      }))
      .then((unlisten) => { if (gone) unlisten(); else off = unlisten; })
      .catch((e) => report("Перетаскивание папки сканов на окно не работает — выберите папку кнопкой", e));
    return () => { gone = true; off?.(); };
  }, []);

  const count = state.files.length;
  const at = Math.min(index, Math.max(0, count - 1));
  const file = count > 0 && !state.missing ? state.files[at] : null;
  stateNow.current = state;
  atNow.current = at;

  /** Задача 10 (замечание 8): скан записи другого года — из папки её года,
   *  только посмотреть. Место набора откладывается (`visitBase`), листание
   *  его не трогает, «к набору» и конец правки его возвращают. */
  /** Показ чужого года кончился — вернуть отложенное место набора. */
  const endVisit = useCallback((): { state: ScanFiles; index: number } | null => {
    const base = visitBase.current;
    visitSeq.current++;
    if (!base) return null;
    visitBase.current = null;
    held.current = null;
    heldFlipped.current = false;
    peeked.current = null;
    stateNow.current = base.state;
    atNow.current = base.index;
    setVisiting(null);
    setVisitLabel(null);
    setAway(null);
    setState(base.state);
    setIndex(base.index);
    return base;
  }, []);
  /** Во время показа чужого года — лист записи СВОЕГО года: показ кончается,
   *  лист берётся из отложенной папки вкладки (ревьюер 24.11.2026: иначе
   *  свой лист шёл с подписью «скан N года» и новая запись была без скана). */
  const fromBase = useCallback((name: string, mode: "edit" | "link"): boolean => {
    const base = endVisit();
    if (!base) return false;
    const i = base.state.files.indexOf(name);
    const j = i < 0 ? base.state.other.indexOf(name) : -1;
    if (i < 0 && j < 0) return false;
    held.current = base.index;
    if (j >= 0) {
      heldFlipped.current = true;
      setState({ ...base.state, files: base.state.other, other: base.state.files, kind: base.state.kind === "pdf" ? "images" : "pdf" });
    }
    if (mode === "edit") peeked.current = i >= 0 ? name : null;
    setAway(mode);
    setIndex(i >= 0 ? i : j);
    return true;
  }, [endVisit]);

  const visit = useCallback((name: string, y: number, mode: "edit" | "link", arch?: number | null, sub = false) => {
    const mine = ++visitSeq.current;
    // Лист записи — первым: по нему Rust выбирает вложенную папку (п. 70).
    invoke<ScanFiles>("scan_state", { year: y, section: null, peek: true, arch: arch ?? archRef.current, open: name })
      .then((s) => {
        if (mine !== visitSeq.current) return;
        // Запись на правке, а её листа не показать — чужой лист прежнего
        // показа не остаётся (проверяющий 24.11.2026).
        if (!s.dir) {
          if (mode === "edit") endVisit();
          if (mode === "link") warn("Папка сканов дела записи не выбрана",
            `у записи — «${sheetLabel(name)}»; папку дела выбирают на вкладке «Дела»: «Исправить» → «Папка сканов…»`);
          return;
        }
        let shown = s;
        let i = s.files.indexOf(name);
        if (i < 0) {
          const j = s.other.indexOf(name);
          if (j >= 0) { shown = { ...s, files: s.other, other: s.files, kind: s.kind === "pdf" ? "images" : "pdf" }; i = j; }
        }
        if (i < 0) {
          if (mode === "edit") endVisit();
          if (mode === "link") warn("Скана нет в папке", `в папке «${s.dir}» (${y} год) нет «${sheetLabel(name)}»`);
          return;
        }
        if (!visitBase.current) {
          // Шёл показ записи своего года — место набора то, что он отложил.
          let base = stateNow.current;
          let index = atNow.current;
          if (held.current !== null) {
            index = held.current;
            if (heldFlipped.current) base = { ...base, files: base.other, other: base.files, kind: base.kind === "pdf" ? "images" : "pdf" };
          }
          visitBase.current = { state: base, index };
        }
        // held — место набора: запоминание листа молчит, пока он отложен.
        held.current = visitBase.current.index;
        heldFlipped.current = false;
        peeked.current = null;
        setState(shown);
        setIndex(i);
        setAway(mode);
        setVisiting(y);
        setVisitLabel(sub ? `скан из «${subOf(name) || "папки дела"}»` : null);
      })
      .catch((e) => report("Не удалось прочитать папку сканов года записи", e));
  }, [endVisit]);

  /** Папка из окна «Новое дело» / «Исправить» (п. 71, Роман и Олег 03.12.2026:
   *  реквизиты вписывают, глядя на скан) — показ, как запись другого года:
   *  место набора отложено, листание не запоминается; null — вернуть. */
  const preview = useCallback((dir: string | null, label = "выбранная папка") => {
    if (dir === null) { endVisit(); return; }
    const mine = ++visitSeq.current;
    invoke<ScanFiles>("scan_preview_dir", { path: dir })
      .then((s) => {
        if (mine !== visitSeq.current) return;
        if (!visitBase.current) {
          let base = stateNow.current;
          let index = atNow.current;
          if (held.current !== null) {
            index = held.current;
            if (heldFlipped.current) base = { ...base, files: base.other, other: base.files, kind: base.kind === "pdf" ? "images" : "pdf" };
          }
          visitBase.current = { state: base, index };
        }
        held.current = visitBase.current.index;
        heldFlipped.current = false;
        peeked.current = null;
        setOnState(true);
        setState(s);
        setIndex(0);
        setAway("link");
        setVisiting(yearRef.current ?? 0);
        setVisitLabel(label);
        // Пустую папку показывает сам блок скана («В папке нет сканов: …»);
        // жёлтой полосы нет — она ложилась под окно дела и всплывала после
        // «Отмены», когда папку уже не брали (Роман 17.12.2026, п. 176).
      })
      .catch((e) => report("Не удалось показать папку сканов", e));
  }, [endVisit]);

  // Рамка строки: своя у дела и раздела.
  const flushRow = useCallback(() => {
    const w = rowPending.current;
    rowPending.current = null;
    if (!w) return;
    window.clearTimeout(w.timer);
    invoke("scan_row_remember", { arch: w.arch, section: w.section, value: w.value })
      .catch((e) => report("Место строки на скане не запомнено", e));
  }, []);
  const rowFrameRef = useRef(rowFrame);
  const rememberRow = useCallback(() => {
    // Только своему делу: вкладку сменили, а её рамка ещё читается — ничьё.
    if (!rowSlot.current) return;
    const { arch, section } = rowSlot.current;
    if (rowPending.current) window.clearTimeout(rowPending.current.timer);
    rowPending.current = { arch, section, value: JSON.stringify({ frame: rowFrameRef.current, place: rowPlace.current,
                                                                   first: rowFirst.current, sheets: [...rowSheets.current.values()] }),
                           timer: window.setTimeout(flushRow, 600) };
  }, [flushRow]);
  const rowSeq = useRef(0);
  const rowSlot = useRef<{ arch: number; section: number } | null>(null);
  const slotKey = () => (rowSlot.current ? `${rowSlot.current.arch}_${rowSlot.current.section}` : "");
  const rowHiddenRef = useRef(true);
  /** `fresh` — рамку только что включили: она ложится на то, что видно. */
  const restoreRow = useCallback((fresh = false) => {
    // Место вкладки ещё читается — лист на экране прежний; прочитают — позовут.
    // Показан чужой лист — позовут, когда вернутся к набору.
    if (!rowSlot.current || (loading.current && loadingSeq.current === loadSeq.current)) return;
    if (rowHiddenRef.current) return;
    const s = stateNow.current, name = s.missing ? null : s.files[atNow.current] ?? null;
    if (name === null) return;
    // Лист набора сменился (листанием, другой папкой или видом листов): сдвиги
    // за сохранённое без рамки ждут своего листа вместе с его строкой (п. 222).
    const key = slotKey(), was = rowPlace.current;
    if (was && was.file !== name) {
      const left = rowOwed.current.get(key) ?? 0, back = rowLeft.current.get(`${key}|${name}`);
      if (left > 0) rowLeft.current.set(`${key}|${was.file}`, { place: was, owed: left });
      rowLeft.current.delete(`${key}|${name}`);
      rowPlace.current = back?.place ?? null;
      if (back) rowOwed.current.set(key, back.owed); else rowOwed.current.delete(key);
    }
    const place = fresh ? null : placeFor(name, rowPlace.current, rowSheets.current, rowFirst.current, rowView.current);
    setRowRestore((r) => ({ n: r.n + 1, file: name, place, owed: rowOwed.current.get(key) ?? 0 }));
  }, []);
  useEffect(() => {
    const mine = ++rowSeq.current;
    rowSlot.current = null;
    if (!ready || arch === null || !section) return;
    invoke<string | null>("get_setting", { key: `scan_row_case_${arch}_${section}` })
      .then((v) => {
        if (mine !== rowSeq.current) return;
        const got = readRow(v);
        rowSlot.current = { arch, section };
        rowArch.current.set(section, arch);
        rowPlace.current = got.place;
        rowView.current = got.place;
        rowFirst.current = got.first;
        rowSheets.current = new Map(got.sheets.map((p) => [p.file, p]));
        // Строка сборки 24.12: листов она ещё не помнила.
        if (got.place && !rowSheets.current.has(got.place.file)) keepSheet(rowSheets.current, { ...got.place, done: true });
        rowFrameRef.current = got.frame ?? defaultFrame(section === 4);
        setRowFrameState(rowFrameRef.current);
        setRowHeld(false);
        restoreRow();
      })
      .catch((e) => report("Не удалось прочитать место строки на скане", e));
    return flushRow;
  }, [ready, arch, section, flushRow, restoreRow]);
  // Чужой лист или правка кончились, блок стал окном и обратно, лист
  // сменился — в рамке строка этого листа.
  const rowHidden = away !== null || visiting !== null || rowHeld || arch === null || !section;
  rowHiddenRef.current = rowHidden;
  // Рамка появляется вместе с просьбой вернуть строку, а не раньше: иначе
  // чужой лист, ещё не сменившийся, принимался за перелистнутый, и «то же
  // место» ставило первую запись вместо текущей (ревьюер 23.12.2026).
  const [rowReady, setRowReady] = useState(false);
  useEffect(() => {
    if (!rowHidden) restoreRow();
    setRowReady(!rowHidden);
  }, [rowHidden, detached, on, file, state, restoreRow]);
  const rowOnRef = useRef(rowOn);
  rowOnRef.current = rowOn;
  const row = useMemo<ScanRow>(() => ({ on: rowOn, hidden: rowHidden || !rowReady, slot: `${arch}_${section}`, frame: rowFrame, restore: rowRestore }), [arch, section, rowOn, rowHidden, rowReady, rowFrame, rowRestore]);

  // Окну скана — всё, что показать, при каждой перемене.
  const sync: ScanSync = { on, year, visiting, dir: state.dir, sep: state.sep, files: state.files, missing: state.missing,
                           index: at, away, keepPlace, kind: state.kind, bad: state.bad, row };
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    if (on && detached) send("scan", "scan-sync", syncRef.current);
  }, [on, detached, year, state, at, away, keepPlace, visiting, row]);

  // Открытый разворот запоминается — кроме показа записи на правке.
  const remembered = useRef<string | null>(null);
  useEffect(() => {
    // Год и раздел — те, чьё место показано (`loadedYear`, `loadedSection`),
    // а не вкладки, на которую только что перешли: с 24.11.2026 вкладки
    // бывают на разных годах, и смена вкладки меняет год (ревьюер: лист,
    // перелистнутый за миг до перехода на вкладку другого года, терялся или
    // записывался под чужой год). Поэтому и зависимость — только от листа:
    // смена года не отменяет ожидание, его сразу выполняет чтение места.
    const sect = loadedSection.current;
    const year = loadedYear.current ?? null;
    // Ключ «уже запомнено» — с делом (ревьюер 02.12.2026): у другого дела того
    // же года и раздела лист с тем же именем — свой, его тоже надо запомнить.
    const arch = loadedArch.current;
    if (!file || held.current !== null || remembered.current === `${arch}|${year}|${sect}|${file}`) {
      // Открыли запись, пока ждали, — ожидание отменено, запоминать нечего.
      if (held.current !== null) pendingRemember.current = null;
      return;
    }
    // Отметка «запомнено» — только когда запись ушла: отменённое ожидание
    // (пролистали дальше, открыли запись) не должно считаться сделанным.
    pendingRemember.current = { year, section: sect, file, arch };
    const timer = window.setTimeout(() => {
      pendingRemember.current = null;
      remembered.current = `${arch}|${year}|${sect}|${file}`;
      invoke("scan_remember", { year, file, section: sect, arch }).catch((e) => report("Открытый скан не запомнен", e));
    }, 600);
    // Лист сменился раньше 0,6 с — его ожидание отменено (ревьюер 24.11.2026:
    // вперёд и сразу назад — запоминался лист, с которого ушли).
    return () => { window.clearTimeout(timer); pendingRemember.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- год — loadedYear, см. выше
  }, [file]);

  const scan = useMemo<Scan>(() => {
    const go = (i: number) => setIndex(Math.min(Math.max(0, count - 1), Math.max(0, i)));
    // Пока читается место новой вкладки, на экране ещё лист прежней: листать
    // его незачем — пришедшее место перебило бы листание, а лист запомнился бы
    // под прежнюю вкладку (сборка 03.12.2026, Бэклог р. 3 п. 82).
    const placeLoading = () => loading.current && loadingSeq.current === loadSeq.current;
    /** Поменять местами виды листов: показать другой. */
    const flip = () => setState((s) => ({ ...s, files: s.other, other: s.files,
                                          kind: s.kind === "pdf" ? "images" : "pdf" }));
    const leave = (kind: "edit" | "link", i: number, other = false) => {
      if (held.current === null) held.current = at;
      if (other) { flip(); heldFlipped.current = !heldFlipped.current; }
      setAway(kind);
      setIndex(i);
    };
    /** Стали работать на показанном по ссылке листе — место набора теперь
     *  тут; показан другой вид листов — он и запоминается. */
    const settle = () => {
      held.current = null;
      peeked.current = null;
      setAway(null);
      if (heldFlipped.current && state.kind) {
        heldFlipped.current = false;
        invoke("scan_remember_kind", { year, kind: state.kind, arch: archRef.current })
          .catch((e) => report("Вид сканов не запомнен", e));
      }
    };
    return {
      on, setOn, detached, showIn, year, dir: state.dir, files: state.files, otherCount: state.other.length,
      missing: state.missing, index: at, file, away, visiting, visitLabel, preview,
      url: (name) => sheetUrl(state.dir, state.sep, name),
      path: (name) => (state.dir ? fullPath(state.dir, state.sep, name) : null),
      step: (by) => {
        if (placeLoading()) return;
        // Листают после ссылки «скан» — значит, работают уже здесь: место
        // набора теперь тут. При правке записи место набора ждёт её конца.
        const wasAway = away !== null;
        // Скан другого года — только посмотреть: место набора не переезжает.
        if (away === "link" && !visitBase.current) settle();
        const to = Math.min(Math.max(0, count - 1), Math.max(0, at + by));
        go(to);
        // Страница формы идёт за сканом, только если скан и правда сменился
        // и показан разворот набора, а не чужой записи.
        if (to !== at && !wasAway && !placeLoading()) {
          turnListeners.current.forEach((fn) => fn(by, { from: at, to, files: state.files, typed: false }));
        }
      },
      onTurn: (fn) => {
        turnListeners.current.add(fn);
        return () => { turnListeners.current.delete(fn); };
      },
      keepPlace,
      setKeepPlace: (value) => {
        setKeepPlaceState(value);
        invoke("set_setting", { key: "ui_scan_keep_place", value: value ? "1" : "0" })
          .catch((e) => report("Как вести скан при перелистывании — изменено, но не сохранено", e));
      },
      row,
      setRowOn: (value) => {
        // Включили — рамка ложится на то, что видно сейчас.
        if (value) {
          // Место первой записи листа остаётся: включили посреди листа — оно
          // не станет серединой (ревьюер 25.12.2026).
          rowPlace.current = null; rowLeft.current.clear();
          restoreRow(true);
        }
        setRowOnState(value);
        invoke("set_setting", { key: "ui_scan_row", value: value ? "1" : "0" })
          .catch((e) => report("Фокусирование переключено, но это не сохранено", e));
      },
      setRowFrame: (f) => {
        rowFrameRef.current = f;
        setRowFrameState(f);
        rememberRow();
      },
      setRowPlace: (slot, p, n, touched, before) => {
        // Ответ окна скана о вкладке, с которой уже ушли.
        if (slot !== slotKey()) return;
        // Ответ на прежнюю просьбу: лист уже другой, но строка того листа —
        // верная, её запоминаем.
        if (n === rowRestore.n) {
          if (rowAcked.current !== n) {
            rowAcked.current = n;
            const left = (rowOwed.current.get(slotKey()) ?? 0) - rowRestore.owed;
            if (rowRestore.owed > 0) rowOwed.current.set(slotKey(), Math.max(0, left));
          }
          rowPlace.current = p;
          rowView.current = p;
        }
        // Первая запись нового листа — где встать рамке на следующем. Вернулись
        // на начатый и дописали — место прежнее.
        if (before && !rowSheets.current.get(before.file)?.done) rowFirst.current = before;
        if (before) closeSheets(rowSheets.current, before.file);
        if (touched || rowSheets.current.has(p.file)) keepSheet(rowSheets.current, before ? { ...p, done: true } : p);
        rememberRow();
      },
      rowSaved: (section) => {
        if (!rowOnRef.current) return;
        const away = section !== sectionRef.current || !rowSlot.current;
        const key = away ? `${rowArch.current.get(section)}_${section}` : slotKey();
        if (away || !on || rowHidden) rowOwed.current.set(key, (rowOwed.current.get(key) ?? 0) + 1);
        else if (detached) send("scan", "scan-row", { saved: true });
        else liveRow.saved?.();
      },
      scanLeft,
      setScanLeft: (value) => {
        setScanLeftState(value);
        invoke("set_setting", { key: "ui_scan_left", value: value ? "1" : "0" })
          .catch((e) => report("Сторона скана изменена, но не сохранена", e));
      },
      goTo: (i, typed) => {
        if (placeLoading()) return;
        const wasAway = away !== null;
        if (away === "link" && !visitBase.current) settle();
        // Номер из окна скана посчитан по его списку — обрезаем по своему
        // (ревьюер 26.11.2026: иначе «Стр.» ушла бы дальше кадра).
        const to = Math.min(Math.max(0, count - 1), Math.max(0, i));
        go(to);
        // Номер набран руками — страница формы идёт за ним, как если бы до
        // кадра долистали стрелками (п. 29): по шагу на кадр.
        if (typed && to !== at && !wasAway && !placeLoading()) {
          const by: 1 | -1 = to > at ? 1 : -1;
          turnListeners.current.forEach((fn) => fn(by, { from: at, to, files: state.files, typed: true }));
        }
      },
      show: (name, entryYear, entryArch) => {
        // Запись другого года — её папка, если выбрана (задача 10); запись
        // другого дела (досье «Поиска», схема 15) — папка её дела.
        const otherCase = entryArch != null && archRef.current != null && entryArch !== archRef.current;
        if (entryYear !== year || otherCase) {
          if (entryYear === null || (year === null && !otherCase)) return "другое дело";
          visit(name, entryYear, away === "edit" ? "edit" : "link", otherCase ? entryArch : null);
          return "ok";
        }
        if (visitBase.current) {
          // Папка — вкладки, а не показанного чужого года: ScanLink видит
          // состояние прошлой перерисовки (ревьюер 24.11.2026, Бэклог р. 3 п. 20).
          const dir = visitBase.current.state.dir;
          if (fromBase(name, away === "edit" ? "edit" : "link")) return "ok";
          if (year !== null && inOtherSub(stateNow.current, name)) {
            visit(name, year, away === "edit" ? "edit" : "link", null, true);
            return "ok";
          }
          warn("Скана нет в папке", dir ? `в папке «${dir}» нет «${sheetLabel(name)}»` : `папка сканов этого дела не выбрана; у записи — «${sheetLabel(name)}»`);
          return "сказано";
        }
        const i = state.files.indexOf(name);
        if (i >= 0) {
          if (i !== at) leave(away ?? "link", i);
          return "ok";
        }
        // Лист другого вида (запись на странице PDF, а показаны картинки) —
        // показывается всё равно (спека 2026-10-20-tiff-i-pdf).
        const j = state.other.indexOf(name);
        if (j < 0) {
          // Лист в другой вложенной папке дела — показать оттуда (п. 70).
          if (year !== null && inOtherSub(state, name)) { visit(name, year, away === "edit" ? "edit" : "link", null, true); return "ok"; }
          return "нет файла";
        }
        leave(away ?? "link", j, true);
        return "ok";
      },
      pickDir, askDir,
      // У дела ещё нет года (новое дело) — папка его же: первая запись года получает файл.
      // Пока показан чужой год — лист отложенного места набора: новая запись
      // получает тот же лист, что вернёт «к набору» (ревьюер 24.11.2026: иначе
      // Ctrl+Enter во время показа сохранял запись без скана).
      current: (formYear) => {
        if (!on || (year !== null && formYear !== year)) return null;
        const base = visitBase.current;
        if (!base) return file;
        return base.state.missing ? null : base.state.files[Math.min(base.index, Math.max(0, base.state.files.length - 1))] ?? null;
      },
      peek: (name, entryYear, entryArch) => {
        setRowHeld(true);
        if (!name) return;
        // Запись другого дела — папка её дела (схема 15): папка вкладки чужая,
        // а лист с тем же именем в ней — чужой лист.
        const otherCase = entryArch != null && archRef.current != null && entryArch !== archRef.current;
        if (entryYear !== year || otherCase) {
          if (entryYear !== null) visit(name, entryYear, "edit", otherCase ? entryArch : null);
          else endVisit();
          return;
        }
        if (visitBase.current) { fromBase(name, "edit"); return; }
        // Лист записи — запомнить для перечитывания при смене вкладки, только
        // если он показан (найден в папке); иначе прежняя отметка снимается.
        const i = state.files.indexOf(name);
        if (i < 0) {
          const j = state.other.indexOf(name);
          peeked.current = null;
          if (j >= 0) leave("edit", j, true);
          else if (year !== null && inOtherSub(state, name)) visit(name, year, "edit", null, true);
          return;
        }
        peeked.current = name;
        if (i === at && held.current === null) return;
        leave("edit", i);
      },
      back: () => {
        setRowHeld(false);
        peeked.current = null;
        if (endVisit()) return;
        setAway(null);
        if (held.current === null) return;
        const to = held.current;
        held.current = null;
        if (heldFlipped.current) { heldFlipped.current = false; flip(); }
        setIndex(to);
      },
      kind: state.kind,
      bad: state.bad,
      subs: state.subs ?? [],
      sub: state.sub ?? "",
      setSub: (sub) => {
        const mine = ++loadSeq.current;
        const section = sectionRef.current, arch = archRef.current;
        invoke<ScanFiles>("scan_set_sub", { year, section, arch, sub })
          .then((s) => { if (mine === loadSeq.current) { loadedFor(year, section, arch); apply(s); } })
          .catch((e) => report("Не удалось открыть папку", e));
      },
      setKind: (kind) => {
        const mine = ++loadSeq.current;
        const section = sectionRef.current, arch = archRef.current;
        invoke<ScanFiles>("scan_set_kind", { year, kind, section, arch })
          .then((s) => { if (mine === loadSeq.current) { loadedFor(year, section, arch); apply(s); } })
          .catch((e) => report("Не удалось переключить вид сканов", e));
      },
      formWidth,
      setFormWidth: (px, save) => {
        const width = Math.round(Math.max(FORM_MIN, px));
        setFormWidthState(width);
        if (save) invoke("set_setting", { key: "ui_scan_form_width", value: String(width) })
          .catch((e) => report("Ширина колонки формы не сохранена", e));
      },
    };
  }, [on, setOn, detached, showIn, year, state, at, file, count, pickDir, askDir, formWidth, away, keepPlace, scanLeft, row, rowHeld, rowHidden, rowRestore, restoreRow, rememberRow, apply, visit, visiting, visitLabel, preview, endVisit, fromBase, baseTick, loadedFor]);

  // Действия человека в окне скана — те же, что кнопками блока.
  const scanRef = useRef(scan);
  scanRef.current = scan;
  useEffect(() => listen<ScanAct>("scan-act", (a) => {
    const s = scanRef.current;
    switch (a.kind) {
      case "ready": send("scan", "scan-sync", syncRef.current); break;
      case "step": s.step(a.by); break;
      case "goto": s.goTo(a.index, a.typed); break;
      case "keep": s.setKeepPlace(a.on); break;
      case "sheets": s.setKind(a.value); break;
      case "pick": s.pickDir(); break;
      case "back": s.back(); break;
      case "hide": s.setOn(false); break;
      case "rowon": s.setRowOn(a.on); break;
      case "rowframe": s.setRowFrame(a.frame); break;
      case "rowplace": s.setRowPlace(a.slot, a.place, a.n, a.touched, a.before); break;
      case "type": typeFromScan(a.text, a.at); break;
      case "key": typeFromScan({ kind: "key", key: a.key, ctrl: a.ctrl, meta: a.meta, shift: a.shift }, a.at); break;
    }
  }), []);

  // Пока очередь букв из окна скана не пуста, нажатия в самом окне программы
  // встают в ту же очередь: окно уже наверху, а буква из окна скана ещё не
  // вставлена — иначе «вИ» вместо «Ив» (ревьюер 28.10.2026).
  useEffect(() => {
    if (!detached) return;
    const on = (e: KeyboardEvent) => {
      if (!e.isTrusted || typingPending === 0 || e.altKey) return;
      const item = keyItem(e);
      if (!item) return;
      e.preventDefault();
      e.stopPropagation();
      typeFromScan(item, pressedAt(e));
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, [detached]);

  return <ScanContext.Provider value={scan}>{children}</ScanContext.Provider>;
}

/** Что видно в окне скана (его сообщение `scan-view`). */
const remoteView: ScanView = { loaded: null, fits: true };

/**
 * Набранное в окне скана — в поле формы, где стоял курсор (Роман 19.10.2026,
 * ответ 1.4: «курсор сам возвращается в форму… и буквы идут туда»). Окно
 * программы встаёт наверх; нажатия идут очередью — ни одно не теряется и не
 * задваивается. Вставка — `insertText`: поле получает обычное событие ввода.
 *
 * Порядок — по времени нажатия, а не прихода (п. 99, ревьюер 28.10.2026):
 * буква из окна скана, дошедшая позже буквы, набранной уже в окне программы,
 * встаёт перед ней. Время у обоих окон общее (`performance.timeOrigin` — часы
 * машины); очередь ждёт опоздавших `LATE` мс.
 */
const LATE = 30;
type Typed = string | Extract<ScanAct, { kind: "key" }>;
const queue: { item: Typed; at: number }[] = [];
let typingPending = 0;
let typingRuns = false;

/** Время нажатия по общим часам машины. */
export function pressedAt(e: KeyboardEvent): number {
  return performance.timeOrigin + e.timeStamp;
}

/** Нажатие, которое окно скана отдаёт форме: буква, Backspace — текстом;
 *  Enter, Tab, Esc (и с Ctrl, Cmd, Shift) — клавишей. Остальное — нет. */
function keyItem(e: KeyboardEvent): Typed | null {
  if (e.key === "Enter" || e.key === "Tab" || e.key === "Escape") {
    return { kind: "key", key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey };
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  return e.key.length === 1 ? e.key : e.key === "Backspace" ? "\b" : null;
}

function typeFromScan(item: Typed, pressed?: number) {
  const now = performance.timeOrigin + performance.now();
  // Время из другого окна, ушедшее больше чем на секунду, — часы разошлись:
  // такое нажатие ставим по приходу.
  const at = pressed !== undefined && Math.abs(pressed - now) < 1000 ? pressed : now;
  typingPending += 1;
  queue.push({ item, at });
  queue.sort((x, y) => x.at - y.at);
  if (!typingRuns) void runTyping();
}

async function runTyping() {
  typingRuns = true;
  while (queue.length) {
    // Не дольше LATE: разошедшиеся часы окон (сон машины, окно скана создано
    // позже) не должны остановить набор (ревьюер 02.11.2026).
    const wait = Math.min(LATE, queue[0].at + LATE - (performance.timeOrigin + performance.now()));
    if (wait > 0) await new Promise((done) => window.setTimeout(done, wait));
    const next = queue.shift();
    if (!next) break;
    // Сбой одной вставки — вслух, и очередь идёт дальше.
    try { await typeOne(next.item); } catch (e) { report("Буква из окна скана не набрана", e); }
    finally { typingPending -= 1; }
  }
  typingRuns = false;
}

async function typeOne(item: Typed) {
  if (!document.hasFocus()) {
    await invoke("scan_focus_main").catch((e) => report("Окно программы не встало наверх", e));
    await new Promise<void>((done) => {
      if (document.hasFocus()) { done(); return; }
      const timer = window.setTimeout(done, 400);
      window.addEventListener("focus", () => { window.clearTimeout(timer); done(); }, { once: true });
    });
  }
  const el = document.activeElement;
  if (typeof item !== "string") {
    // Клавиша — тем же обработчикам, что слушают её в поле: Enter и
    // Ctrl+Enter (сохранить), Esc. Tab, которого никто не перехватил, —
    // к следующему полю, как своим ходом.
    const target = el instanceof HTMLElement && el !== document.body ? el : document.body;
    const ev = new KeyboardEvent("keydown", { key: item.key, code: item.key, ctrlKey: item.ctrl, metaKey: item.meta,
                                              shiftKey: item.shift, bubbles: true, cancelable: true });
    const free = target.dispatchEvent(ev);
    if (free && item.key === "Tab" && target !== document.body) focusNextField(target, item.shift ? -1 : 1);
    return;
  }
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.readOnly || el.disabled) {
    // Курсор не в текстовом поле (перечень, кнопка, нигде) — буква не
    // пропадает молча (проверяющий 28.10.2026).
    warn("Буква из окна скана не набрана", "Курсор формы стоит не в поле для текста — щёлкните в нужное поле.");
    return;
  }
  el.focus();
  for (const ch of item) {
    if (ch === "\b") document.execCommand("delete");
    else document.execCommand("insertText", false, ch);
  }
}

/**
 * Скан записи в форме: что записать при сохранении и что показать при правке.
 *
 * Новая запись получает открытый разворот — если папка в блоке от дела её
 * года. Запись на правке свой файл не меняет и чужой не получает, пока человек
 * не нажал «привязать»: он открыл её поправить букву, а в блоке — сегодняшний
 * разворот; молчаливая привязка тысяч прежних записей к чужим листам хуже
 * записи без скана (ревьюер и проверяющий 10.10.2026).
 */
/** Куда перешёл скан (задача 20): с какого кадра на какой, список файлов,
 *  номер набран руками или листали. */
export type TurnInfo = { from: number; to: number; files: string[]; typed: boolean };

/** Связь «файл → страница» по набранным записям формы (задача 20). */
export type PagePlace = { known: Map<string, string>; set: (page: string) => void };

export function useEntryScan(editing: boolean, year: number | null,
                             turn?: (by: 1 | -1) => void, root?: React.RefObject<HTMLElement>, place?: PagePlace) {
  const scan = useScan();
  const [own, setOwn] = useState<string | null>(null);
  const [rebind, setRebind] = useState(false);
  const open = scan.current(year);
  // Страница сама при перелистывании (Роман 14.10.2026): только новая
  // запись, только видимая форма (три формы живут в окне одновременно),
  // только когда открыта папка дела года этой формы.
  const now = useRef({ editing, open, turn, place, visitLink: false, back: scan.back });
  // Показан скан другого года по ссылке, а в новой записи начали набор —
  // работа вернулась к набору: скан тоже (иначе запись легла бы без скана —
  // проверяющий и ревьюер 24.11.2026).
  now.current = { editing, open, turn, place, visitLink: scan.visiting !== null && scan.away === "link", back: scan.back };
  const subscribe = scan.onTurn;
  // Перешли на эту вкладку — страница не идёт за сканом, пока в форме не
  // начат набор (Роман 19.10.2026: «понадобилось пролистать несколько листов
  // сканов… номера страниц в форме тоже начали автоматически
  // пролистываться»). Первое нажатие клавиши в форме снимает заморозку.
  const frozen = useRef(false);
  /** «Стр.» новой записи правили руками. Сохранили запись (набранные файлы
   *  перечитаны), открыли правку, вернулись — снова по набранным. */
  const pageByHand = useRef(false);
  const knownNow = place?.known;
  useEffect(() => { pageByHand.current = false; }, [knownNow, editing]);
  // Заморозку видно у поля «Стр.» (долг п. 76, ревьюер 19.10.2026: «на
  // экране не видна») — стилем по атрибутам формы, без состояния React:
  // перерисовка формы на каждое нажатие ломала смену года (стенд s64,
  // 21.10.2026). data-scan-follow — страница шла бы за сканом: новая запись
  // и открыта папка года формы.
  useEffect(() => {
    root?.current?.setAttribute("data-scan-follow", !editing && open ? "1" : "0");
  }, [root, editing, open]);
  useEffect(() => {
    const el = root?.current;
    if (!el) return;
    // Состояние — и в атрибуте формы: по нему его видят стенд и разбор.
    const freeze = (v: boolean) => { frozen.current = v; el.setAttribute("data-scan-frozen", v ? "1" : "0"); };
    // С 24.11.2026 (задача 3) смена вкладки скан не «замораживает»: у вкладки
    // свой лист (scan_last_<год>_<раздел>), листание идёт по её месту, и
    // страница может идти за ним сразу (Роман: «да»).
    // Набор — буква, цифра, удаление; листание (Alt+PageDown) и переходы
    // (Tab, стрелки) заморозку не снимают.
    const toTyping = () => { if (!now.current.editing && now.current.visitLink) now.current.back(); };
    const typed = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete") { freeze(false); toTyping(); }
    };
    // Ввод без нажатия клавиши (вставка, системные методы ввода) и выбор из
    // подсказки мышью — тоже набор.
    const input = () => { freeze(false); toTyping(); };
    const picked = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(".suggest")) freeze(false);
      // Кнопки «−/+» у «Стр.» — правка руками; щелчок в само поле — нет
      // (проверяющий 17.12.2026: курсор, поставленный мышью, отключал шаг
      // по набранным файлам).
      if (t?.closest?.(".pagefield button")) pageByHand.current = true;
    };
    // «Стр.» поправили руками (набор, «+/−», Alt+стрелки) — дальше листание
    // шагает от неё, а не от набранных файлов (Роман 17.12.2026, п. 177:
    // вписал «11об-12», перелистнул — встало «5об» от прошлой строки).
    // Набор и вставка — input; Alt+стрелки шагают без input. Tab и Enter,
    // проходящие через поле, правкой не считаются.
    const pageKey = (e: Event) => {
      if (!(e.target as HTMLElement | null)?.closest?.("[data-page-input]")) return;
      if (e instanceof KeyboardEvent && !(e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) return;
      pageByHand.current = true;
    };
    el.addEventListener("keydown", pageKey, true);
    el.addEventListener("input", pageKey, true);
    el.addEventListener("mousedown", picked, true);
    el.addEventListener("keydown", typed, true);
    el.addEventListener("input", input, true);
    return () => {
      el.removeEventListener("keydown", typed, true); el.removeEventListener("input", input, true); el.removeEventListener("mousedown", picked, true);
      el.removeEventListener("keydown", pageKey, true); el.removeEventListener("input", pageKey, true);
    };
  }, [root]);
  useEffect(() => subscribe((by, info) => {
    const { editing: busy, open: file, turn: fn, place: known } = now.current;
    if (busy || !file || !fn || frozen.current) return;
    if (root?.current && root.current.offsetParent === null) return;
    // Задача 20 (Олег 27.11.2026): страница — по набранным файлам (свой или
    // ближайший перед ним), а не сдвигом от того, что стоит в «Стр.»; до
    // набранных (титул) — не трогать; ничего не набрано — шаг на шаг.
    want.current = null; // листают сами — скан больше не выравниваем
    const page = known && !pageByHand.current ? pageForSheet(info.files, info.to, known.known) : "step";
    if (page === "keep") return;
    if (page !== "step") { known!.set(page); return; }
    for (let k = info.typed ? Math.abs(info.to - info.from) : 1; k > 0; k--) fn(by);
  }), [subscribe]);
  // Форма продолжила с последней записи — скан на её файл (задача 20: после
  // перезапуска страница была от записи, а скан — с последнего просмотра).
  const want = useRef<string | null>(null);
  const wantAt = useRef(0);
  const [wantTick, setWantTick] = useState(0);
  useEffect(() => {
    const name = want.current;
    if (!name) return;
    // Правка, показ по ссылке — уже не «продолжить с места».
    if (editing || scan.away !== null) { want.current = null; return; }
    if (scan.year !== year || !scan.files.length) return;
    // Срок — с загрузки папки, а не с вызова: большой PDF читается дольше
    // (ревьюер 27.11.2026).
    if (wantAt.current === 0) wantAt.current = Date.now();
    // Скан общий у трёх форм — двигает его только видимая (скрытая форма
    // «Смертей» при запуске увела бы скан «Рождений» — стенд s90).
    if (root?.current && root.current.offsetParent === null) return;
    // Держим несколько секунд: запоздавшее чтение места вкладки (смена
    // вкладки, загрузка папки) ложится после перехода и вернуло бы скан на
    // последний просмотренный (стенд s112).
    if (Date.now() - wantAt.current > 4000) { want.current = null; return; }
    const i = scan.files.indexOf(name);
    if (i < 0) { want.current = null; return; }
    if (scan.files[scan.index] !== name) scan.goTo(i, false);
  }, [wantTick, scan.files, scan.year, year, editing, scan.index, scan.goTo, scan.away]);
  const bind = (
    <button type="button" className="linkish" data-scan-rebind onMouseDown={(e) => e.preventDefault()}
            onClick={() => setRebind(true)}>привязать к открытому</button>
  );
  const expected = !editing && open && place ? place.known.get(open) ?? null : null;
  return {
    /** Скан — на файл последней записи, с которой форма продолжила (задача 20). */
    align(file: string | null | undefined) {
      if (!file) return;
      want.current = file;
      wantAt.current = 0;
      setWantTick((t) => t + 1);
    },
    /** Под «Стр.»: на открытом файле записи с другой страницей (задача 20). */
    pageHint(page: string | null): React.ReactNode {
      if (!expected || (page ?? "").trim() === expected) return null;
      return (
        <div className="scanpagehint" data-scan-page-hint={expected}>
          на этом листе в записях — стр. {expected}{" "}
          <button type="button" className="linkish" onMouseDown={(e) => e.preventDefault()}
                  onClick={() => place?.set(expected)}>поставить {expected}</button>
        </div>
      );
    },
    /** Запись поднята в форму; `entryYear` — год её книги, `entryArch` — её дело. */
    opened(file: string | null, entryYear: number | null, entryArch?: number | null) {
      setOwn(file);
      setRebind(false);
      scan.peek(file, entryYear, entryArch);
    },
    /** Правка сохранена или отменена. */
    closed() {
      setOwn(null);
      setRebind(false);
      scan.back();
    },
    forSave(): string | null {
      if (!editing) return open;
      return rebind && open ? open : own;
    },
    /** Строка в полосе правки: у записи нет разворота или он не тот, что открыт. */
    bar: !editing || !scan.on || !open || own === open ? null
      : rebind ? <span className="scanbind" data-scan-bind="rebound"> · скан: запишется {sheetLabel(open)}</span>
      : own === null ? <span className="scanbind" data-scan-bind="none"> · у записи нет скана: {bind}</span>
      : <span className="scanbind" data-scan-bind="other"> · скан записи: {sheetLabel(own)} {bind}</span>,
  };
}

/** Ссылка в строке списка «Набрано» и в досье: показать разворот записи. */
export function ScanLink({ file, year, arch }: { file: string | null | undefined; year: number | null; arch?: number | null }) {
  const scan = useScan();
  if (!file) return null;
  return (
    <button type="button" className="linkish scanlink" data-scan-link={file} title={`Показать скан: ${sheetLabel(file)}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const got = scan.show(file, year, arch);
              if (got === "ok") { if (!scan.on) scan.setOn(true); return; }
              if (got === "сказано") return;
              if (got === "другое дело") warn("Скан — в папке другого дела",
                `запись из дела ${year ?? "без года"} года, а открыта папка ${scan.year ?? "без года"} года; у записи — «${sheetLabel(file)}». Поставьте год записи в форме её раздела`);
              else warn("Скана нет в папке", scan.dir ? `в папке «${scan.dir}» нет «${sheetLabel(file)}»` : `папка сканов этого дела не выбрана; у записи — «${sheetLabel(file)}»`);
            }}>
      скан
    </button>
  );
}

type Viewer = import("openseadragon").Viewer;
type Osd = typeof import("openseadragon");

/** Пустой белый лист (PNG 1×1) — вместо страницы, которую показать нельзя. */
const BLANK = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==";

/** Safari до 16.4 (macOS 12 и старше) не знает
 *  `OffscreenCanvasRenderingContext2D`, а OpenSeadragon 6 проверяет им каждый
 *  лист (`instanceof`) — показ падал на любом скане (Мария, macOS 12.1,
 *  10.12.2026). Пустой класс: проверка отвечает «нет», как и должна. */
function oldWebKit() {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.OffscreenCanvasRenderingContext2D === "undefined") g.OffscreenCanvasRenderingContext2D = class {};
}

/** Просмотрщик открытого блока — для клавиш, которые слушает всё окно. */
const live: { viewer: Viewer | null; osd: Osd | null } = { viewer: null, osd: null };

/** Сдвинуть вид на долю видимой части: `dx`, `dy` — в долях ширины и высоты
 *  блока. `now` — без анимации: повторы удержанной клавиши идут ровно. */
function panView(dx: number, dy: number, now = false) {
  const { viewer: v, osd } = live;
  if (!v || !osd) return;
  const size = v.viewport.getContainerSize();
  v.viewport.panBy(v.viewport.deltaPointsFromPixels(new osd.Point(size.x * dx, size.y * dy)), now);
  v.viewport.applyConstraints(now);
}

/** Крупнее или мельче вокруг середины блока (п. 50). */
function zoomView(factor: number, now = false) {
  const { viewer: v } = live;
  if (!v) return;
  // С рамкой строки — вокруг неё: строка остаётся в рамке.
  if (!liveRow.zoom?.(factor, now)) v.viewport.zoomBy(factor, undefined, now);
  v.viewport.applyConstraints(now);
}

/** Лист виден по ширине целиком — двигать вбок нечего (долг п. 58): тогда
 *  Alt+← и Alt+→ остаются полю («±1» в числовом, переход по словам на Mac). */
function fitsWidth(): boolean {
  const { viewer: v, osd } = live;
  const item = v?.world.getItemAt(0);
  if (!v || !osd || !item) return true;
  const b = item.getBounds(true);
  const xs = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
    .map(([x, y]) => v.viewport.viewportToViewerElementCoordinates(new osd.Point(x, y)).x);
  return Math.max(...xs) - Math.min(...xs) <= v.viewport.getContainerSize().x + 1;
}

/**
 * Вид — к верхнему краю листа, масштаб и место по горизонтали прежние (Роман
 * 12.10.2026: «дойдя до последней записи, я оказываюсь в самом низу… при
 * смене слайда масштаб должен сохраняться, но фокус просмотра должен
 * автоматически сбрасываться на самый верх новой страницы»). Считаем в
 * точках блока: так верно и для повёрнутого листа. Лист виден целиком по
 * высоте — двигать нечего.
 */
function toTop(v: Viewer, osd: Osd) {
  const item = v.world.getItemAt(0);
  if (!item) return;
  const b = item.getBounds(true);
  const ys = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
    .map(([x, y]) => v.viewport.viewportToViewerElementCoordinates(new osd.Point(x, y)).y);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  if (bottom - top <= v.viewport.getContainerSize().y) return;
  v.viewport.panBy(v.viewport.deltaPointsFromPixels(new osd.Point(0, top)), true);
}

/** По ширине блока; с рамкой строки — та же строка остаётся в ней. */
function fitWidth(v: Viewer) {
  const size = v.world.getItemAt(0)?.getBounds(true);
  const turned = v.viewport.getRotation() % 180 !== 0;
  const wide = size ? 1 / (turned ? size.height : size.width) : 0;
  if (!wide || !liveRow.zoom?.(wide / v.viewport.getZoom(false), true)) { v.viewport.fitHorizontally(); return; }
  // Лист — посередине блока, высота строки прежняя.
  const c = v.viewport.getCenter(false), b = size!;
  if (turned) c.y = b.y + b.height / 2; else c.x = b.x + b.width / 2;
  v.viewport.panTo(c, true);
}

/** Блок скана: справа от формы или во всё окно скана (`windowed`). */
export function ScanPane({ windowed = false, onView }: { windowed?: boolean; onView?: (v: ScanView) => void } = {}) {
  const scan = useScan();
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const box = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const filesKey = `${scan.dir}|${scan.files.join("|")}`;
  const want = useRef(scan.index);
  want.current = scan.index;
  const keepRef = useRef(scan.keepPlace);
  // С фокусированием место на новом листе решает оно (кнопки тогда нет).
  keepRef.current = scan.keepPlace && !scan.row.on;

  // Просмотрщик создаётся, когда есть что показывать, и пересоздаётся при
  // смене папки: набор разворотов у него задаётся целиком.
  useEffect(() => {
    if (!box.current || scan.files.length === 0 || scan.missing) return;
    let gone = false;
    const el = box.current;
    setProblem(null);
    oldWebKit();
    import("openseadragon").then(({ default: OpenSeadragon }) => {
      if (gone) return;
      const v = OpenSeadragon({
        element: el,
        // Один разворот за раз; на следующем — то же место, масштаб и поворот.
        sequenceMode: true,
        preserveViewport: true,
        initialPage: want.current,
        // Лист, который программа показать не может, — пустая картинка:
        // просмотрщик листает дальше, объяснение — над ним.
        tileSources: scan.files.map((name) => ({ type: "image", url: scan.bad[name] !== undefined ? BLANK : scan.url(name), buildPyramid: false })) as never,
        // Картинка идёт через протокол программы — с разрешением CORS, без
        // него режим WebGL её не возьмёт; canvas — запасной.
        crossOriginPolicy: "Anonymous",
        drawer: ["webgl", "canvas"],
        // Кнопки — свои, над сканом: встроенным нужны картинки из пакета.
        showNavigationControl: false,
        showSequenceControl: false,
        // Клавиатура остаётся форме.
        keyboardNavEnabled: false,
        tabIndex: -1,
        gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true, scrollToZoom: true },
        maxZoomPixelRatio: 4,
        visibilityRatio: 0.3,
        animationTime: 0.25,
        zoomPerScroll: 1.25,
      });
      viewer.current = v;
      live.viewer = v;
      live.osd = OpenSeadragon;
      let opened = 0;
      // Просмотрщик на щелчке забирает фокус себе (canvas.focus() в его
      // коде), а уход курсора из поля формы — это сверка недописанного имени
      // и окно поверх набора. Курсор остаётся форме: клавиатурой просмотрщик
      // у нас не управляется.
      v.canvas.focus = () => undefined;
      // Место и масштаб — в атрибуты блока: их читают сценарии проверки.
      v.addHandler("animation-finish", () => {
        const pane = el.closest<HTMLElement>(".scanpane");
        if (!pane) return;
        const c = v.viewport.getCenter(true);
        pane.dataset.scanView = `${v.viewport.getZoom(true).toFixed(3)} ${c.x.toFixed(3)} ${c.y.toFixed(3)} ${v.viewport.getRotation()}`;
        onViewRef.current?.({ loaded: scan.files[v.currentPage()] ?? null, fits: fitsWidth() });
      });
      v.addHandler("open", () => {
        setProblem(null);
        setLoaded(scan.files[v.currentPage()] ?? null);
        // Первый разворот открывается целиком; следующие — с верха листа.
        if (opened++ > 0 && !keepRef.current) toTop(v, OpenSeadragon);
        onViewRef.current?.({ loaded: scan.files[v.currentPage()] ?? null, fits: fitsWidth() });
      });
      v.addHandler("open-failed", () => {
        onViewRef.current?.({ loaded: null, fits: true });
        setLoaded(null);
        const name = scan.files[want.current] ?? "";
        setProblem(pdfPage(name)
          ? `«${sheetLabel(name)}» не открылся: файла нет на месте или он изменился — выберите папку заново.`
          : `Файл «${name}» не открылся: его нет на месте или это не картинка JPG, PNG или TIFF.`);
      });
    }).catch((e) => { if (!gone) { setProblem("Просмотрщик не запустился."); report("Не удалось запустить просмотрщик сканов", e); } });
    return () => {
      gone = true;
      if (live.viewer === viewer.current) live.viewer = null;
      viewer.current?.destroy();
      viewer.current = null;
      setLoaded(null);
    };
  }, [filesKey, scan.missing]);

  // Листание.
  useEffect(() => {
    const v = viewer.current;
    if (v && v.currentPage() !== scan.index) v.goToPage(scan.index);
  }, [scan.index, filesKey]);

  const view = (act: (v: Viewer) => void) => () => { if (viewer.current) act(viewer.current); };
  // Кнопки блока курсор у формы не забирают.
  const keep = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() };
  const count = scan.files.length;
  const empty = !scan.dir ? "Папка со сканами этого дела не выбрана."
    : scan.missing ? `Папка сканов не открылась: ${scan.missing}`
    : count === 0 ? "В папке нет сканов: файлов .jpg, .jpeg, .png, .tif или .pdf." : null;
  // Страница PDF без одной картинки JPEG (Роман 20.10: у его PDF такого нет —
  // это защита).
  const badWhy = scan.file !== null ? scan.bad[scan.file] : undefined;
  const shownProblem = badWhy !== undefined
    ? `${sheetLabel(scan.file ?? "")}: ${badWhy} — эту страницу программа показать не может.`
    : problem;

  // Меню имени файла (задача 18, Олег 26.11.2026): «Показать в папке» и
  // «Открыть во внешней программе». Закрывается выбором, щелчком мимо, Esc;
  // курсор из поля формы не уходит. Esc — на перехвате окна: дальше он не
  // идёт (не закрывает экран и не трогает поле).
  const [fileMenu, setFileMenu] = useState(false);
  // Меню — под подписью: её край в полосе панели (меню вне подписи, иначе
  // обрезалось бы вместе с длинным именем).
  const [fileMenuLeft, setFileMenuLeft] = useState(0);
  const fileShown = count > 0 && !scan.missing && scan.file !== null && scan.dir !== null;
  useEffect(() => { setFileMenu(false); }, [scan.file, scan.dir]);
  useEffect(() => {
    if (!fileMenu) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setFileMenu(false);
    };
    const away = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest?.("[data-scan-file-menu], [data-scan-file-items]")) setFileMenu(false);
    };
    window.addEventListener("keydown", esc, true);
    window.addEventListener("mousedown", away, true);
    return () => { window.removeEventListener("keydown", esc, true); window.removeEventListener("mousedown", away, true); };
  }, [fileMenu]);
  // «Скопировать полный путь» — синхронно в щелчке: на Mac буфер обмена
  // доступен только из самого нажатия, ответа Rust ждать нельзя.
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);
  function copyPath() {
    setFileMenu(false);
    const path = scan.file ? scan.path(scan.file) : null;
    if (!path) return;
    copyText(path).then(() => setCopied(true)).catch((e) => report("Путь к скану не скопирован", e));
  }
  function fileAct(command: "scan_reveal" | "scan_open_external") {
    setFileMenu(false);
    if (!scan.dir || !scan.file) return;
    invoke(command, { dir: scan.dir, name: scan.file })
      .catch((e) => report(command === "scan_reveal" ? "Папка скана не открылась" : "Файл скана не открылся", e));
  }

  // Номер разворота — поле: набрали, Enter — открыт. Курсор после этого
  // возвращается в поле формы, из которого пришли.
  const [typedNo, setTypedNo] = useState<string | null>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  /** Поле формы, из которого щёлкнули в список вложенных папок (п. 90). */
  const subFrom = useRef<HTMLElement | null>(null);
  function leaveSub() {
    const back = subFrom.current;
    subFrom.current = null;
    if (back && back.isConnected) back.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }
  function leaveNo(apply: boolean) {
    const n = Number(typedNo);
    if (apply && typedNo && Number.isInteger(n) && n >= 1) scan.goTo(Math.min(count, n) - 1, true);
    setTypedNo(null);
    const back = cameFrom.current;
    cameFrom.current = null;
    if (back && back.isConnected) back.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }

  return (
    <aside className="scanpane" data-scan data-scan-file={scan.file ?? ""} data-scan-count={count} data-scan-away={scan.away ?? ""}
           data-scan-loaded={loaded ?? ""} data-scan-problem={shownProblem ?? ""} data-scan-kind={scan.kind ?? ""}
           // Нажатие мыши в блоке не уводит курсор из поля формы: набор
           // продолжается в том же поле (спека, п. 2.3). Перетаскивание и
           // колесо у просмотрщика — на событиях указателя, им это не мешает.
           // Поле номера разворота — исключение: в него щёлкают, чтобы набрать.
           // Список вложенных папок — тоже: без нажатия он не раскрывается
           // (Роман 07.12.2026, п. 90); выбор возвращает курсор в поле.
           onMouseDownCapture={(e) => { if (!(e.target as HTMLElement).closest("[data-scan-no], [data-scan-sub]")) e.preventDefault(); }}>
      <div className="scanbar">
        <button type="button" className="toggle small" data-scan-prev disabled={count === 0 || scan.index === 0} {...keep}
                onClick={() => scan.step(-1)} title={`Предыдущий разворот (${PREV_SHEET_KEY})`}>←</button>
        <button type="button" className="toggle small" data-scan-next disabled={count === 0 || scan.index >= count - 1} {...keep}
                onClick={() => scan.step(1)} title={`Следующий разворот (${NEXT_SHEET_KEY})`}>→</button>
        <span className="scanname" title={scan.dir ?? ""}>
          {count > 0 && !scan.missing ? (
            <>
              <input className="scanno" data-scan-no inputMode="numeric" aria-label="Номер разворота" tabIndex={-1}
                     title="Номер разворота: наберите и нажмите Enter"
                     value={typedNo ?? String(scan.index + 1)}
                     onFocus={(e) => { cameFrom.current = e.relatedTarget as HTMLElement | null; setTypedNo(""); }}
                     onChange={(e) => setTypedNo(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))}
                     onBlur={(e) => {
                       // Из поля номера ушли не Enter и не Esc, а щелчком в
                       // другое поле: поле, из которого пришли, своего ухода
                       // ещё не прожило (сверка имени, пробел — долг п. 61).
                       // Проводим курсор через него: правила сработают, как
                       // при обычном переходе из него в новое поле. Кроме
                       // выпадающего списка: открытый щелчком, он бы закрылся
                       // (ревьюер 15.10.2026) — сохранение правила повторит.
                       const back = cameFrom.current, to = e.relatedTarget as HTMLElement | null;
                       if (back && back.isConnected && to && to !== back && to.matches?.("input, textarea")) {
                         setTimeout(() => { back.focus(); to.focus(); }, 0);
                       }
                       if (typedNo !== null) { setTypedNo(null); cameFrom.current = null; }
                     }}
                     onKeyDown={(e) => {
                       if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); leaveNo(true); }
                       else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); leaveNo(false); }
                     }} />
              <b> из {count}</b> ·{" "}
              {fileShown ? (
                <button type="button" className="scanfile" data-scan-file-menu {...keep} aria-haspopup="menu" aria-expanded={fileMenu}
                        onClick={(e) => { setFileMenuLeft(e.currentTarget.offsetLeft); setFileMenu((v) => !v); }}
                        title="Показать в папке, открыть во внешней программе, скопировать путь">
                  {sheetLabel(scan.file ?? "")}
                </button>
              ) : sheetLabel(scan.file ?? "")}
              {copied && <span className="scancopied" data-scan-copied> · путь скопирован</span>}
            </>
          ) : "скан"}
        </span>
        {fileMenu && fileShown && (
          <div className="scanfilemenu" role="menu" data-scan-file-items style={{ left: fileMenuLeft }}>
            <button type="button" role="menuitem" data-scan-reveal {...keep} onClick={() => fileAct("scan_reveal")}>Показать в папке</button>
            <button type="button" role="menuitem" data-scan-open-external {...keep} onClick={() => fileAct("scan_open_external")}>Открыть во внешней программе</button>
            <button type="button" role="menuitem" data-scan-copy-path {...keep} onClick={copyPath}>Скопировать полный путь</button>
          </div>
        )}
        {scan.kind && !scan.missing && (
          // В папке и картинки, и PDF (Роман 20.10: распаковывает PDF в JPG
          // в ту же папку) — показывается один вид; выбор помнится по году дела.
          <span className="scankind" role="group" aria-label="Что показывать">
            {(["images", "pdf"] as const).map((k) => (
              <button key={k} type="button" className={scan.kind === k ? "toggle small on" : "toggle small"}
                      data-scan-kind-set={k} aria-pressed={scan.kind === k} {...keep}
                      onClick={() => { if (scan.kind !== k) scan.setKind(k); }}
                      title={k === "pdf" ? "Показывать страницы PDF" : "Показывать картинки (JPG, PNG, TIFF)"}>
                {k === "pdf" ? "PDF" : "картинки"}
              </button>
            ))}
          </span>
        )}
        {scan.visiting !== null && (
          // Чей это скан: запись другого года, папка её года (задача 10).
          <span className="scanvisit" data-scan-visiting={scan.visiting}>
            {scan.visitLabel ?? `скан ${scan.visiting} года`}</span>
        )}
        {scan.away === "link" && (
          // Залита цветом и названа целиком (долг п. 27, Олег и Нинель
          // 26.11.2026: «не приметна»); рамка блока — того же цвета.
          <button type="button" className="toggle small scanback" data-scan-back {...keep} onClick={scan.back}
                  title="Вернуться к развороту, на котором шёл набор">↩ вернуться к набору</button>
        )}
        <span className="scantools">
          <button type="button" className="toggle small" data-scan-width disabled={!loaded} {...keep}
                  onClick={view(fitWidth)} title="Разворот по ширине блока"><span className="long">по ширине</span><span className="short" aria-hidden>↔</span></button>
          <button type="button" className="toggle small" data-scan-whole disabled={!loaded} {...keep}
                  onClick={view((v) => v.viewport.goHome())} title="Разворот целиком"><span className="long">целиком</span><span className="short" aria-hidden>▢</span></button>
          <button type="button" className="toggle small" data-scan-rotate disabled={!loaded} {...keep}
                  onClick={view((v) => v.viewport.setRotation((v.viewport.getRotation() + 90) % 360))} title="Повернуть на 90° по часовой стрелке"><span className="long">повернуть</span><span className="short" aria-hidden>⟳</span></button>
          <button type="button" className={scan.row.on ? "toggle small on" : "toggle small"} data-scan-row
                  aria-pressed={scan.row.on} {...keep} onClick={() => scan.setRowOn(!scan.row.on)}
                  title={`${scan.row.on ? "Убрать рамку" : "Рамка вокруг строки, которую набираете"}. Поставьте её мышью на запись; после сохранения она сама перейдёт на следующую. Подправить — ${ROW_KEY}. Высота и наклон — мышью за края рамки`}>
            <span className="long">фокусирование</span><span className="short" aria-hidden>▭</span>
          </button>
          {!scan.row.on && <button type="button" className={scan.keepPlace ? "toggle small on" : "toggle small"} data-scan-keep
                  aria-pressed={scan.keepPlace} {...keep} onClick={() => scan.setKeepPlace(!scan.keepPlace)}
                  title={scan.keepPlace
                    ? "Следующий разворот — на том же месте листа. Нажмите, чтобы открывать с верха листа"
                    : "Следующий разворот — с верха листа. Нажмите, чтобы оставлять то же место листа"}>
            <span className="long">{scan.keepPlace ? "то же место" : "к верху"}</span>
            <span className="short" aria-hidden>{scan.keepPlace ? "⇔" : "⤒"}</span>
          </button>}
          {/* Вложенные папки папки дела (по годам, разделам…) — у вкладки своя. */}
          {(scan.subs?.length ?? 0) > 0 && scan.setSub && (
            <select className="scansub" data-scan-sub value={scan.sub ?? ""} title="Папка внутри папки дела" tabIndex={-1}
                    onFocus={(e) => { subFrom.current = e.relatedTarget as HTMLElement | null; }}
                    onChange={(e) => { scan.setSub?.(e.target.value); leaveSub(); }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" || e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); leaveSub(); }
                    }}
                    onBlur={(e) => {
                      // Ушли щелчком в другое поле — провести курсор через
                      // поле, откуда пришли (его правила ухода), как у номера.
                      const back = subFrom.current, to = e.relatedTarget as HTMLElement | null;
                      subFrom.current = null;
                      if (back && back.isConnected && to && to !== back && to.matches?.("input, textarea")) {
                        setTimeout(() => { back.focus(); to.focus(); }, 0);
                      }
                    }}>
              <option value="">(папка дела)</option>
              {scan.subs!.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          <button type="button" className="toggle small" data-scan-dir {...keep} onClick={scan.pickDir}
                  title={scan.dir ? `Папка: ${scan.dir}` : "Выбрать папку со сканами дела"}><span className="long">папка…</span><span className="short" aria-hidden>📁</span></button>
          {!windowed && (
            // Сторона скана (Роман 21.12.2026): форма справа, скан слева — и обратно.
            <button type="button" className="toggle small" data-scan-side {...keep} onClick={() => scan.setScanLeft(!scan.scanLeft)}
                    title={scan.scanLeft ? "Скан — справа от формы" : "Скан — слева от формы"}>
              <span className="long">{scan.scanLeft ? "направо" : "налево"}</span><span className="short" aria-hidden>⇄</span>
            </button>
          )}
          {!windowed && (
            <button type="button" className="toggle small" data-scan-detach {...keep} onClick={() => scan.showIn("window")}
                    title="Скан отдельным окном — например, на второй монитор; форма займёт всё окно программы">
              <span className="long">окном</span><span className="short" aria-hidden>⧉</span>
            </button>
          )}
          <button type="button" className="toggle small" data-scan-hide {...keep} onClick={() => scan.setOn(false)}
                  title={windowed ? "Спрятать скан (как крестик окна); вернуть — кнопкой на вкладке «Дела»"
                    : "Убрать скан; вернуть — кнопкой на вкладке «Дела»"}><span className="long">скрыть</span><span className="short" aria-hidden>✕</span></button>
          {/* Шпаргалка клавиш — у правого края, вдали от стрелок листания:
              наведение по пути к ним её не открывает (Роман 12.11.2026). */}
          <span className="scankeys" data-scan-keys tabIndex={-1} aria-label="Клавиши скана">
            ⌨
            <span className="scankeyslist" role="tooltip">
              <b>Клавиши скана</b> — из любого поля формы:
              <span>{NEXT_SHEET_KEY} — следующий разворот</span>
              <span>{PREV_SHEET_KEY} — предыдущий разворот</span>
              <span>{PAN_KEY} — двигать лист (удержание — быстрее)</span>
              <span>{ZOOM_KEY} — крупнее и мельче</span>
              <span>{ROW_KEY} — подправить рамку («фокусирование»)</span>
              <span>номер разворота — щёлкните по числу, наберите, Enter</span>
              <span>колесо мыши — крупнее и мельче, перетаскивание — двигать</span>
            </span>
          </span>
        </span>
      </div>
      {empty ? (
        <div className="scanempty" data-scan-empty>
          <p>{empty}</p>
          <button type="button" className="toggle" {...keep} onClick={scan.pickDir}>Выбрать папку…</button>
          <p className="hint">
            Можно и перетащить папку (или любой её файл) мышью на окно программы. Сканы — файлы JPG, PNG или TIFF
            (один файл — один разворот или одна страница) или PDF (каждая страница — отдельный лист); они идут по
            порядку имён. У каждого дела папка своя.
          </p>
        </div>
      ) : (
        <>
          {shownProblem && <p className="scanproblem" data-scan-error>{shownProblem}</p>}
          <div className="scanstage">
            <div className="scanview" ref={box} />
            <RowOverlay viewer={viewer} osd={() => live.osd} row={scan.row} loaded={loaded}
                        onFrame={scan.setRowFrame} onPlace={scan.setRowPlace} />
          </div>
        </>
      )}
    </aside>
  );
}

/** Граница между формой и сканом: тянется мышью, ширина формы запоминается. */
export function ScanSplitter() {
  const scan = useScan();
  return (
    <div className="scansplit" data-scan-split title="Потяните, чтобы изменить ширину формы"
         // Курсор остаётся в поле формы и при перетаскивании границы.
         onMouseDown={(e) => e.preventDefault()}
         onPointerDown={(e) => {
           e.preventDefault();
           const el = e.currentTarget;
           el.setPointerCapture(e.pointerId);
           const startX = e.clientX, startWidth = scan.formWidth;
           const limit = () => Math.max(FORM_MIN, window.innerWidth - 260);
           // Скан слева — форма справа: тянем влево, форма шире.
           const sign = scan.scanLeft ? -1 : 1;
           const width = (ev: PointerEvent) => Math.min(limit(), startWidth + sign * (ev.clientX - startX));
           const move = (ev: PointerEvent) => scan.setFormWidth(width(ev), false);
           const up = (ev: PointerEvent) => {
             el.removeEventListener("pointermove", move);
             el.removeEventListener("pointerup", up);
             el.removeEventListener("pointercancel", up);
             scan.setFormWidth(width(ev), true);
           };
           el.addEventListener("pointermove", move);
           el.addEventListener("pointerup", up);
           el.addEventListener("pointercancel", up);
         }} />
  );
}

/**
 * Окно из двух частей: слева колонка формы, справа скан. Здесь же листание с
 * клавиатуры из любого поля: Alt+PageDown и Alt+PageUp листают, Alt+стрелки
 * двигают лист — набранное не трогают.
 */
export function ScanShell({ children }: { children: React.ReactNode }) {
  const scan = useScan();
  const stepRef = useRef(scan.step);
  stepRef.current = scan.step;
  const onRef = useRef(scan.on);
  onRef.current = scan.on;
  const detachedRef = useRef(scan.detached);
  detachedRef.current = scan.detached;
  const rowShownRef = useRef(false);
  rowShownRef.current = scan.row.on && !scan.row.hidden;
  const scanCountRef = useRef(scan.files.length);
  scanCountRef.current = scan.files.length;
  useEffect(() => {
    // Удержание стрелки: с какого момента и какой клавишей — для разгона.
    const held = { key: "", since: 0 };
    const on = (e: KeyboardEvent) => {
      // Только пока есть что двигать и листать: блок включён, а папки нет —
      // клавиши остаются полям. Скан отдельным окном — лист двигается там
      // (`scan-pan`), видно ли что-то — говорит само окно скана.
      const remote = detachedRef.current;
      // Листать окно скана можно и с битого файла: открыт он или нет,
      // знает окно скана, а файлы — здесь (ревьюер 28.10.2026).
      const sheet = sheetStep(e);
      const paging = sheet !== 0;
      const shown = remote ? (remoteView.loaded || (paging && scanCountRef.current > 0)) : live.viewer;
      if (!onRef.current || !shown) return;
      // ⌘+] и ⌘+[ на Mac (п. 142) — листание, как Alt+PageDown/PageUp.
      if (paging) {
        e.preventDefault();
        e.stopPropagation();
        stepRef.current(sheet);
        return;
      }
      // Ctrl+↑ / Ctrl+↓ — подправить строку в рамке; рамки нет — клавиша полю.
      const line = rowShownRef.current ? rowStep(e) : 0;
      if (line !== 0 && (remote || liveRow.ready?.())) {
        e.preventDefault();
        e.stopPropagation();
        if (remote) send("scan", "scan-row", { by: line / 8, now: e.repeat });
        else liveRow.nudge?.(line / 8, e.repeat);
        return;
      }
      // Alt+плюс / Alt+минус — крупнее и мельче (п. 50); на Mac ⌘+«=» / ⌘+«−» (п. 77).
      const zoom = zoomStep(e);
      if (zoom !== 0) {
        e.preventDefault();
        e.stopPropagation();
        const factor = zoomFactor(zoom, e.repeat);
        if (remote) send("scan", "scan-zoom", { factor, now: e.repeat });
        else zoomView(factor, e.repeat);
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      // Alt+стрелки двигают увеличенный лист (Роман 12.10.2026: «не снимать
      // руки с клавиатуры при чтении документа»). Стрелка — куда идёт
      // взгляд: Alt+↓ показывает то, что ниже. Числовое поле при видимом
      // скане своё Alt+← и Alt+→ («число ±1») уступает.
      const pan = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
      // Alt+↓ в поле с перечнем («Причина», «Родство», архив) открывает
      // перечень — это остаётся полю (ревьюер 13.10.2026).
      if (pan && e.key === "ArrowDown" && (e.target as HTMLElement | null)?.matches?.("[data-browse], select")) return;
      if (pan && pan[0] !== 0 && (remote ? remoteView.fits : fitsWidth())) return;
      if (pan) {
        e.preventDefault();
        e.stopPropagation();
        // Короткое нажатие — заметный шаг, удержание — ползёт и разгоняется
        // (Роман 15.10.2026; panStep в page.ts).
        const repeat = e.repeat && held.key === e.key;
        if (!repeat) { held.key = e.key; held.since = performance.now(); }
        const step = panStep(repeat, performance.now() - held.since);
        if (remote) send("scan", "scan-pan", { dx: pan[0] * step, dy: pan[1] * step, now: repeat });
        else panView(pan[0] * step, pan[1] * step, repeat);
        return;
      }
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, []);
  const block = scan.on && !scan.detached;
  // Окно с вопросом (сверка имени, карточка пункта) при включённом скане
  // занимает только колонку формы: скан рядом остаётся виден и доступен мыши
  // — сверять имя по скану и есть главный случай (проверяющий 10.10.2026).
  // Окна живут в body, поэтому ширина колонки передаётся ему.
  useEffect(() => {
    document.body.classList.toggle("withscan", block);
    document.body.classList.toggle("scanleft", block && scan.scanLeft);
    if (block) document.body.style.setProperty("--formw", `${scan.formWidth}px`);
    else document.body.style.removeProperty("--formw");
    return () => { document.body.classList.remove("withscan", "scanleft"); document.body.style.removeProperty("--formw"); };
  }, [block, scan.formWidth, scan.scanLeft]);
  return (
    <div className={block ? (scan.scanLeft ? "shell withscan scanleft" : "shell withscan") : "shell"}
         style={block ? ({ "--formw": `${scan.formWidth}px` } as React.CSSProperties) : undefined}>
      {/* Колонка программы — контейнер для правил раскладки по ширине. */}
      <div className="appcol">{children}</div>
      {block && <><ScanSplitter /><ScanPane /></>}
    </div>
  );
}

/** Блок на экране «Дело»: включить скан и выбрать папку этого дела. */
export function ScanCaseBlock({ caseTitle }: {
  /** Дело, чья папка выбирается (дело вкладки, где работали последней; схема
   *  15): на кнопке — его название (Олег 30.11.2026: папка 1859 года ушла к
   *  1858 — на «Деле» не было видно, к чему она привяжется). */
  caseTitle?: string | null;
}) {
  const scan = useScan();
  return (
    <div className="findblock scanblock">
      <button type="button" className="toggle" data-scan-toggle
              onClick={() => (scan.on && !scan.detached ? scan.setOn(false) : scan.showIn("block"))}>
        {scan.on && !scan.detached ? "Скрыть скан" : "Показать скан рядом с формой"}
      </button>{" "}
      {/* Отдельным окном — на второй монитор (Роман 19.10.2026: «критически
          важно»); закрытое окно прячет скан, вернуть — этой кнопкой. */}
      <button type="button" className="toggle" data-scan-window
              onClick={() => (scan.on && scan.detached ? scan.setOn(false) : scan.showIn("window"))}>
        {scan.on && scan.detached ? "Спрятать окно скана" : "Скан отдельным окном"}
      </button>{" "}
      <button type="button" className="toggle" data-scan-pick onClick={scan.pickDir}>
        {scan.dir ? "Сменить папку сканов" : "Папка сканов"}{caseTitle ? ` дела «${caseTitle}»…` : " дела…"}
      </button>
      <p className="hint">
        {scan.dir
          ? <>Сканы этого дела: <span className="mono">{scan.dir}</span>{scan.missing ? " — папка сейчас не открывается" : `, ${sheetCount(scan)}`}. </>
          : "Сканы дела — файлы JPG, PNG, TIFF или PDF в одной папке. Папку можно и перетащить мышью на окно программы. "}
        Листать, не уходя из поля: {NEXT_SHEET_KEY} и {PREV_SHEET_KEY}; двигать лист — {PAN_KEY}, крупнее и мельче — {ZOOM_KEY}, подправить рамку «Фокусирования» — {ROW_KEY} (и когда скан в
        отдельном окне). Запись запоминает разворот, с которого набрана.
      </p>
    </div>
  );
}

/**
 * Окно скана (спека 2026-10-27-skan-oknom-i-dela): тот же блок во всё окно.
 * Что показать, решает окно программы (`scan-sync`); кнопки и клавиши здесь
 * шлют ему действия. Буква, набранная здесь, уходит в поле формы.
 */
export function ScanWindow() {
  const [sync, setSync] = useState<ScanSync | null>(null);
  const rowShown = useRef(false);
  rowShown.current = !!sync?.row.on && !sync.row.hidden;
  useEffect(() => {
    document.title = "GenMetric — скан";
    // «Готово» — только когда подписка на ответ уже действует.
    return listen<ScanSync>("scan-sync", setSync, () => send("main", "scan-act", { kind: "ready" } satisfies ScanAct));
  }, []);
  useEffect(() => listen<{ dx: number; dy: number; now: boolean }>("scan-pan", (p) => panView(p.dx, p.dy, p.now)), []);
  useEffect(() => listen<{ by?: number; now?: boolean; saved?: boolean }>("scan-row", (p) => {
    if (p.saved) liveRow.saved?.();
    else liveRow.nudge?.(p.by ?? 0, p.now ?? false);
  }), []);
  useEffect(() => listen<{ factor: number; now: boolean }>("scan-zoom", (p) => zoomView(p.factor, p.now)), []);
  useEffect(() => {
    const act = (a: ScanAct) => send("main", "scan-act", a);
    const held = { key: "", since: 0 };
    const on = (e: KeyboardEvent) => {
      // Номер разворота набирают здесь же.
      if ((e.target as HTMLElement | null)?.matches?.("[data-scan-no]")) return;
      // Enter на кнопке окна скана — нажать её, а не форме (п. 100,
      // ревьюер 28.10.2026). Tab с кнопки по-прежнему уходит в форму.
      // Только кнопки самого скана: пробел остаётся буквой формы, кнопки
      // полосы ошибок в окне скана — не исключение (ревьюер 02.11.2026).
      if (e.key === "Enter" && (e.target as HTMLElement | null)?.closest?.("[data-scan] button")) return;
      const sheet = sheetStep(e);
      if (sheet !== 0) {
        e.preventDefault();
        act({ kind: "step", by: sheet });
        return;
      }
      const line = rowStep(e);
      if (line !== 0 && rowShown.current && liveRow.ready?.()) {
        e.preventDefault();
        liveRow.nudge?.(line / 8, e.repeat);
        return;
      }
      const zoom = zoomStep(e);
      if (zoom !== 0 && live.viewer) {
        e.preventDefault();
        zoomView(zoomFactor(zoom, e.repeat), e.repeat);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const pan = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
        if (pan && live.viewer) {
          e.preventDefault();
          const repeat = e.repeat && held.key === e.key;
          if (!repeat) { held.key = e.key; held.since = performance.now(); }
          const step = panStep(repeat, performance.now() - held.since);
          panView(pan[0] * step, pan[1] * step, repeat);
        }
        return;
      }
      if (e.altKey) return;
      const item = keyItem(e);
      if (item === null) return;
      e.preventDefault();
      const at = pressedAt(e);
      act(typeof item === "string" ? { kind: "type", text: item, at } : { ...item, at });
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, []);
  const scan = useMemo<Scan | null>(() => {
    if (!sync) return null;
    const act = (a: ScanAct) => send("main", "scan-act", a);
    const count = sync.files.length;
    const index = Math.min(sync.index, Math.max(0, count - 1));
    return {
      on: sync.on, setOn: (v) => { if (!v) act({ kind: "hide" }); }, detached: true, showIn: () => undefined,
      year: sync.year, dir: sync.dir, files: sync.files, otherCount: 0, missing: sync.missing, index,
      file: count > 0 && !sync.missing ? sync.files[index] : null,
      url: (name) => sheetUrl(sync.dir, sync.sep, name),
      path: (name) => (sync.dir ? fullPath(sync.dir, sync.sep, name) : null),
      kind: sync.kind, bad: sync.bad, setKind: (k) => act({ kind: "sheets", value: k }),
      step: (by) => act({ kind: "step", by }), goTo: (i, typed) => act({ kind: "goto", index: i, typed }),
      show: () => "ok", pickDir: () => act({ kind: "pick" }), askDir: () => undefined, current: () => null,
      peek: () => undefined, preview: () => undefined, back: () => act({ kind: "back" }), away: sync.away, visiting: sync.visiting ?? null, onTurn: () => () => undefined,
      keepPlace: sync.keepPlace, setKeepPlace: (v) => act({ kind: "keep", on: v }),
      row: sync.row, setRowOn: (v) => act({ kind: "rowon", on: v }), setRowFrame: (f) => act({ kind: "rowframe", frame: f }),
      setRowPlace: (slot, place, n, touched, before) => act({ kind: "rowplace", slot, place, n, touched, before }), rowSaved: () => undefined,
      scanLeft: false, setScanLeft: () => undefined,
      formWidth: FORM_WIDTH, setFormWidth: () => undefined,
    };
  }, [sync]);
  return (
    <div className="scanwin" data-scan-window-page>
      <ErrorBar />
      {scan ? (
        <ScanContext.Provider value={scan}>
          <ScanPane windowed onView={(v) => send("main", "scan-view", v)} />
        </ScanContext.Provider>
      ) : <p className="scanwait">Окно скана ждёт программу…</p>}
    </div>
  );
}

/** Сколько листов в папке. Картинки и PDF вместе — оба счёта и какой вид
 *  показан: «листов: 43» при 43 картинках и 43 листах PDF вводило в
 *  заблуждение (долг п. 112, 03.11.2026). */
function sheetCount(scan: Scan): string {
  if (scan.kind === null) return `листов: ${scan.files.length}`;
  const [images, pdf] = scan.kind === "pdf" ? [scan.otherCount, scan.files.length] : [scan.files.length, scan.otherCount];
  return `картинок: ${images}, листов PDF: ${pdf}; показаны ${scan.kind === "pdf" ? "листы PDF" : "картинки"}`;
}

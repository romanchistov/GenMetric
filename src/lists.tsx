import { useEffect, useMemo, useRef, useState } from "react";
import { EntryOrderToggle, useEntryOrder } from "./entryorder";
import { invoke } from "@tauri-apps/api/core";
import Modal from "./Modal";
import Suggest from "./Suggest";
import { focusNextField } from "./focus";
import { dismissWarn, report, warn } from "./errors";
import { setClearer, setDirty } from "./dirty";
import { SAVE_KEY } from "./keys";
import { capFirst, genderForm, maskFragment, rankListHints, sexWord, showNoNameFio, titleCase, type ListHint } from "./names";
import { editEnded, notFromReview } from "./reviewback";
import { useEntryScan, useScan } from "./scan";
import { ask } from "./ask";
import NumberField from "./NumberField";
import PageField from "./PageField";
import { comparePages, knownPages, turnPage } from "./page";
import { rowSexClass } from "./count";
import { useEscCancel } from "./editesc";
import IofField, { pickedNote } from "./IofField";
import { useFillDown } from "./fill";
import { staleGuard } from "./staleguard";
import LockIcon from "./LockIcon";
import { appendNote } from "./PersonBlock";
import { PlaceField, placeCardFirst, usePlaceRenamed } from "./placefield";

/**
 * Документы-списки (схема 18, спека 2026-12-09-dokumenty-spiski; Роман
 * 09.12.2026: «Структуру необходимо настраивать … перед началом индексации
 * пользователем. Как бы конструктор данных»). Здесь: колонки дела (окно
 * «Колонки…»), шаблоны колонок и форма вкладки «Список». Логика —
 * `src-tauri/core/src/lists.rs`.
 */

export type Column = { id: string; kind: string; title: string; repeat: boolean };

/** Вид колонки → имя по умолчанию. Порядок — как в шаблоне Familio. */
export const KINDS: [string, string][] = [
  ["fio", "ФИО"], ["age", "Возраст"], ["sex", "Пол"], ["estate", "Сословие, звание"],
  ["occupation", "Род занятий"], ["residence", "Место жительства"], ["birthplace", "Место рождения"],
  ["registry", "Место приписки"], ["nationality", "Национальность"], ["language", "Родной язык"],
  ["citizenship", "Гражданство"], ["education", "Образование"], ["kinship", "Родство"],
  ["family_no", "Номер семьи"], ["confession", "Был у исповеди"], ["note", "Примечание"],
  ["text", "Своя колонка: текст"], ["number", "Своя колонка: число"], ["bool", "Своя колонка: да/нет"],
];
const KIND_NAME = Object.fromEntries(KINDS) as Record<string, string>;
/** Виды, которых в деле не больше одной колонки (как `SINGLE` в lists.rs). */
const SINGLE = ["fio", "age", "sex"];
const PLACE_KINDS = ["residence", "birthplace", "registry"];
const SHORT_KINDS = ["age", "sex", "number", "family_no", "bool", "confession"];
const CHECK_KINDS = ["bool", "confession"];
/** Колонки, где значение из прошлой строки идёт в форме пола новой (п. 169):
 *  слова, у которых бывает мужская и женская форма. «Родной язык» («русский»)
 *  и своя текстовая колонка («Московский уезд») рода человека не знают —
 *  их нет (проверяющий 16.12.2026). */
const GENDER_KINDS = ["estate", "occupation", "nationality", "citizenship", "education", "kinship"];
/** Колонки без замка (Олег, п. 183: «у всех полей, кроме ФИО, возраста
 *  нужен замок»). */
const NO_LOCK = ["fio", "age"];
/** Колонки с подсказкой значений (спринт И; `lists::VALUE_KINDS` и своя
 *  текстовая). Примечание — без подсказки (Роман 21.12.2026). */
const VALUE_KINDS = ["estate", "occupation", "nationality", "language", "citizenship", "education", "text"];

/** Замки колонок строки (Олег, Роман 17.12.2026, п. 183) — как замок
 *  вероисповедания: закрытое поле не правится, клавиши его обходят,
 *  значение остаётся в следующей строке. Пол изначально закрыт и ставится
 *  сам по имени; ошибся — открыть замок и исправить. Помнится у дела
 *  (настройка прихода `list_locks_<дело>`). */
function useListLocks(arch: number): [(c: Column) => boolean, (c: Column) => void, boolean] {
  const key = `list_locks_${arch}`;
  const [locks, setLocks] = useState<Record<string, boolean>>({});
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    setReady(false);
    invoke<string | null>("get_setting", { key })
      .then((v) => { if (alive) { try { setLocks(v ? JSON.parse(v) : {}); } catch { setLocks({}); } setReady(true); } })
      .catch((e) => report("Не удалось прочитать замки колонок", e));
    return () => { alive = false; };
  }, [key]);
  const locked = (c: Column) => !NO_LOCK.includes(c.kind) && (locks[c.id] ?? c.kind === "sex");
  const toggle = (c: Column) => {
    // До чтения сохранённых замков щелчок их затёр бы (ревьюер 17.12.2026).
    if (!ready) return;
    const next = { ...locks, [c.id]: !locked(c) };
    setLocks(next);
    invoke("set_setting", { key, value: JSON.stringify(next) })
      .catch((e) => report("Замок изменён, но не сохранён", e));
  };
  return [locked, toggle, ready];
}

/** Шаблон колонок — общая настройка `list_templates` (для всех приходов). */
type Template = { name: string; columns: Omit<Column, "id">[] };
const TEMPLATES_KEY = "list_templates";

/** Шаблоны; испорченная настройка — ошибка, а не пустой перечень: иначе
 *  следующее «Сохранить шаблон» стёрло бы остальные (ревьюер 09.12.2026). */
async function readTemplates(): Promise<Template[]> {
  const raw = await invoke<string | null>("get_setting", { key: TEMPLATES_KEY });
  const t = JSON.parse(raw || "[]");
  if (!Array.isArray(t)) throw new Error("шаблоны колонок испорчены");
  return t;
}

const newId = (n: number) => `c${Date.now().toString(36)}${n}`;

/** Окно «Колонки…»: колонки дела-списка по порядку, как в документе. */
export function ColumnsDialog({ arch, title, onClose }: { arch: number; title: string; onClose: () => void }) {
  const [cols, setCols] = useState<Column[] | null>(null);
  const [used, setUsed] = useState<string[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templatesOk, setTemplatesOk] = useState(true);
  const [saveAs, setSaveAs] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([invoke<{ columns: Column[] }>("list_case", { arch }), invoke<string[]>("list_columns_used", { arch })])
      .then(([c, u]) => { setCols(c.columns); setUsed(u); })
      .catch((e) => report("Не удалось прочитать колонки списка", e));
    readTemplates().then(setTemplates).catch((e) => { setTemplatesOk(false); report("Не удалось прочитать шаблоны колонок", e); });
  }, [arch]);
  if (!cols) return null;
  const set = (i: number, patch: Partial<Column>) => setCols(cols.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= cols.length) return;
    const next = [...cols];
    [next[i], next[j]] = [next[j], next[i]];
    setCols(next);
  };
  async function remove(i: number) {
    const c = cols![i];
    if (used.includes(c.id) && !await ask(`В колонке «${c.title}» уже набраны значения. Убрать колонку?\n\nЗначения не сотрутся: вернёте колонку — вернутся и они, но только до закрытия этого окна.`, { yes: "Убрать колонку" })) return;
    setCols((now) => now!.filter((x) => x.id !== c.id));
  }
  function add(kind: string) {
    if (!kind) return;
    setCols([...cols!, { id: newId(cols!.length), kind, title: KIND_NAME[kind].replace(/^Своя колонка: .*/, ""), repeat: false }]);
  }
  async function fromTemplate(name: string) {
    const t = templates.find((x) => x.name === name);
    if (!t) return;
    // Строки уже набраны — колонки шаблона заменили бы колонки с набранным
    // новыми, и значения пропали бы из формы и выгрузки (ревьюер 09.12.2026).
    if (used.length) {
      warn("В списке уже есть строки", "колонки шаблона берутся только в пустой список; добавьте недостающие колонки по одной");
      return;
    }
    if (cols!.length && !await ask(`Заменить колонки дела колонками шаблона «${name}»?`, { yes: "Заменить" })) return;
    setCols(t.columns.map((c, n) => ({ ...c, id: newId(n) })));
  }
  async function storeTemplate() {
    const name = (saveAs ?? "").trim();
    if (!name) return;
    const next = [...templates.filter((t) => t.name !== name),
                  { name, columns: cols!.map(({ kind, title, repeat }) => ({ kind, title, repeat })) }];
    try {
      await invoke("set_setting", { key: TEMPLATES_KEY, value: JSON.stringify(next) });
      setTemplates(next);
      setSaveAs(null);
    } catch (e) {
      report("Не удалось сохранить шаблон колонок", e);
    }
  }
  async function save() {
    const empty = cols!.find((c) => !c.title.trim());
    if (empty) { warn("У колонки нет названия", "впишите название, как в документе"); return; }
    setBusy(true);
    try {
      await invoke("list_columns_set", { arch, columns: cols!.map((c) => ({ ...c, title: c.title.trim() })) });
      onClose();
    } catch (e) {
      report("Не удалось сохранить колонки", e);
    } finally {
      setBusy(false);
    }
  }
  const taken = (kind: string) => SINGLE.includes(kind) && cols.some((c) => c.kind === kind);
  return (
    <Modal title={`Колонки: ${title}`} kind="list-columns" onClose={onClose}>
      <p className="hint">Колонки — по порядку, как в документе. Номер строки, страница и комментарий есть всегда.</p>
      {templates.length > 0 && (
        <div className="row">
          <select data-list-template value="" onChange={(e) => void fromTemplate(e.target.value)}>
            <option value="">Взять колонки из шаблона…</option>
            {templates.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
          </select>
        </div>
      )}
      <div className="listcols" data-list-columns>
        {cols.map((c, i) => (
          // Одна колонка — одна строка по сетке: номер, стрелки, название (под
          // ним вид), «повторять значение», убрать (Нинель и Роман 10.12.2026:
          // «какие стрелки какое поле передвинут?», Бэклог р. 3 п. 97).
          <div key={c.id} className="listcol" data-list-col={c.kind}>
            <span className="colno">{i + 1}</span>
            <span className="colmove">
              <button type="button" className="linkish" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Выше" title="Выше">↑</button>
              <button type="button" className="linkish" disabled={i === cols.length - 1} onClick={() => move(i, 1)} aria-label="Ниже" title="Ниже">↓</button>
            </span>
            <span className="colname">
              <input value={c.title} data-list-col-title onChange={(e) => set(i, { title: e.target.value })}
                     placeholder={KIND_NAME[c.kind]} autoComplete="off" spellCheck={false} />
              {/* Название — в поле; вид подписью — только если название
                  своё (Нинель 16.12.2026, п. 156: «дважды выводить»). */}
              {c.title.trim() !== KIND_NAME[c.kind] && <span className="fieldhint">{KIND_NAME[c.kind]}</span>}
            </span>
            <label className="fieldhint colrepeat" title="После сохранения строки набранное значение остаётся в поле для следующей строки">
              <input type="checkbox" checked={c.repeat} onChange={(e) => set(i, { repeat: e.target.checked })} /> повторять значение
            </label>
            <button type="button" className="linkish" data-list-col-remove onClick={() => void remove(i)}
                    aria-label="Убрать колонку" title="Убрать колонку">✕</button>
          </div>
        ))}
      </div>
      <div className="row listcolsbar">
        <select data-list-add value="" onChange={(e) => add(e.target.value)}>
          <option value="">Добавить колонку…</option>
          {KINDS.filter(([k]) => !taken(k)).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
        </select>
        {saveAs === null ? (
          <button type="button" className="toggle" disabled={!cols.length || !templatesOk} onClick={() => setSaveAs(title)}>Сохранить как шаблон…</button>
        ) : (
          <span>
            <input value={saveAs} data-list-template-name onChange={(e) => setSaveAs(e.target.value)} autoComplete="off" />{" "}
            <button type="button" className="toggle small" onClick={() => void storeTemplate()}>Сохранить шаблон</button>
          </span>
        )}
      </div>
      <div className="modalbar">
        <button type="button" className="primary" disabled={busy} data-list-columns-save onClick={() => void save()}>
          {busy ? "Сохраняю…" : "Готово"}
        </button>
        <button type="button" className="toggle" onClick={onClose}>Отмена (Esc)</button>
      </div>
    </Modal>
  );
}

type Row = {
  id: number; place: string | null; block: string | null; no: number | null; page: string | null;
  note: string | null; scan_file: string | null; vals: Record<string, string>;
  surname: string | null; first_name: string | null; patronymic: string | null;
  age_years: number | null; birth_year: number | null;
  /** Пол строки: колонка «Пол», без неё — по имени (lists.rs, `row_save`). */
  gender: string | null;
};

/** Порядок «Набрано» и выгрузки — как `book_sorted` в lists.rs: место в
 *  документе (страница), внутри — номер строки (без номера — после), потом
 *  порядок ввода (п. 174, Роман 17.12.2026). */
export function bookSorted<R extends { page: string | null; no: number | null; id: number }>(rows: R[]): R[] {
  const noKey = (r: R) => r.no ?? Number.MAX_SAFE_INTEGER;
  return [...rows].sort((a, b) => comparePages(a.page, b.page) || noKey(a) - noKey(b) || a.id - b.id);
}

const FORM = "Список";
/** Начало строки — первая колонка (обычно ФИО), не «НП»: и после
 *  сохранения, и по Ctrl+N (`newentry.ts`, Олег 17.12.2026, п. 179). */
const START_AT = "[data-list-value] input[data-field]";
/** У строки списка счёта по полу нет — цвет только по полу строки. */
const NO_COUNT = { no_male: null, no_female: null };

/** Форма вкладки «Список»: НП, страница и номер над строкой, поля
 *  колонок, комментарий; «Набрано» снизу. «Блока» нет (Олег и Роман
 *  14.12.2026, п. 133): номер новой строки — от последней набранной. */
export function ListForm({ arch, visible, onSaved, openRow, onRowOpened }: {
  arch: number; visible: boolean; onSaved: () => void; openRow?: { id: number; n: number } | null; onRowOpened?: () => void;
}) {
  const [cols, setCols] = useState<Column[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [place, setPlace] = useState("");
  /** Губерния и уезд дела — в карточку нового пункта (п. 225). */
  const [placeDefaults, setPlaceDefaults] = useState({ guberniya: "", uyezd: "" });
  const [page, setPage] = useState("");
  const [no, setNo] = useState("");
  const [vals, setVals] = useState<Record<string, string>>({});
  const [locked, toggleLock, locksReady] = useListLocks(arch);
  /** Значение переходит в следующую строку: «повторять» или замок (пол —
   *  нет: он у каждой строки свой, по имени). */
  const carries = (c: Column) => c.repeat || (locked(c) && c.kind !== "sex");
  /** Что переходит в новую строку из колонки: «повторять» — значение
   *  последней строки, замок — последнее заполненное (Роман 18.12.2026,
   *  п. 194: «брать последнее заполненное значение»), даже если в прошлой
   *  строке поле пустое. `from` — строки, по которым искать. */
  const carriedValue = (c: Column, v: Record<string, string> | undefined, from: Row[]) => {
    const own = v?.[c.id] ?? "";
    if (own.trim() || c.repeat || !carries(c)) return own;
    const back = [...from].sort((a, b) => b.id - a.id).find((r) => (r.vals[c.id] ?? "").trim());
    return back ? back.vals[c.id] : "";
  };
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // «Комментарий» — ссылкой, как «+ примечание» у персон (Роман 16.12.2026,
  // п. 151): поле видно, когда его открыли или в нём что-то есть.
  const [noteOpen, setNoteOpen] = useState(false);
  // «Набрано» — «по вводу | по книге», как в метрических книгах (п. 147).
  const [byBook, setByBook] = useEntryOrder();
  const root = useRef<HTMLDivElement>(null);
  const scan = useScan();
  // «Набрано» — до низа окна, как в метрических книгах (Роман 16.12.2026,
  // п. 168: «точно также как в МК»).
  const savedList = useRef<HTMLTableElement>(null);
  // «Стр.» идёт за сканом при листании, как в метрических книгах (Роман,
  // Бэклог р. 3 п. 150): только новая строка; страница — по набранным
  // строкам с файлом скана (новые сначала), иначе шаг на шаг.
  const knownSheets = useMemo(() => knownPages([...rows].sort((a, b) => b.id - a.id)), [rows]);
  useEntryScan(editing !== null, null, (by) => setPage((p) => turnPage(p, by) ?? p), root,
               { known: knownSheets, set: (p) => setPage(p) });
  /** Место последней строки подставлено — один раз, при открытии формы:
   *  очищенное руками НП не возвращается (проверяющий 09.12.2026). */
  const placed = useRef(false);
  /** Значения «повторять», с которыми началась новая строка. */
  const started = useRef<Record<string, string>>({});
  /** НП и «Стр.» новой строки, пока открыта другая (Олег 23.12.2026, п. 216):
   *  без этого следующая строка сохранялась на страницу открытой. */
  const placeBefore = useRef<{ place: string; page: string } | null>(null);
  /** Что поставлено формой пола (п. 169): такое значение — ещё не набрано
   *  руками, его можно перевести обратно, если пол сменят снова. */
  const autoForm = useRef<Record<string, string>>({});
  /** ФИО строки, открытой на правку: пол по имени (п. 167) ставится, только
   *  если ФИО поменяли, — открытие строку не меняет. */
  const openedFio = useRef("");
  /** Ответ разбора ФИО, пришедший после «Сохранить и следующая», возвращал
   *  сохранённого человека в новую строку (стенд s157, Ctrl+Enter из поля):
   *  та же защита, что у метрических форм (п. 45, `staleguard.ts`). */
  const fioGone = useRef(staleGuard()).current;
  /** Пол по имени из поля ФИО — когда колонки «Пол» нет (п. 169). */
  const [nameSex, setNameSex] = useState<"М" | "Ж" | null>(null);

  function load() {
    // Колонки и строки — вместе: значения «повторять» последней строки
    // подставляются по колонкам (Олег 14.12.2026, Бэклог р. 3 п. 123: при
    // первом открытии они были пусты).
    Promise.all([invoke<{ columns: Column[]; village: string | null; guberniya?: string | null; uyezd?: string | null }>("list_case", { arch }), invoke<Row[]>("list_rows", { arch })])
      .then(([c, r]) => {
        setCols(c.columns);
        setPlaceDefaults({ guberniya: c.guberniya ?? "", uyezd: c.uyezd ?? "" });
        setRows(r);
        // Начало работы — с места последней строки: НП, страница, «повторять».
        const last = r[r.length - 1];
        if (!placed.current) {
          placed.current = true;
          // Строк ещё нет — НП из села дела (Роман 18.12.2026, п. 196: «НП в
          // списках должен заполнится сам автоматически из окна «Дело»»).
          if (!last) { setPlace((p) => p || (c.village ?? "")); return; }
          setPlace(last.place ?? ""); setPage(last.page ?? "");
          const keep = Object.fromEntries(c.columns.filter(carries).map((x) => [x.id, carriedValue(x, last.vals, r)]).filter(([, v]) => v));
          started.current = keep;
          setVals((v) => ({ ...keep, ...v }));
        }
      })
      .catch((e) => report("Не удалось прочитать список", e));
  }
  useEffect(load, [arch]);
  // Замки прочитаны позже строк — закрытые поля новой строки получают
  // значение последней строки (один раз за дело; набранное не трогается).
  const lockFilled = useRef(false);
  useEffect(() => { lockFilled.current = false; }, [arch]);
  useEffect(() => {
    if (!locksReady || lockFilled.current || !placed.current || editing !== null || cols.length === 0) return;
    lockFilled.current = true;
    const last = rows[rows.length - 1];
    if (!last) return;
    const add = Object.fromEntries(cols.filter((c) => carries(c) && !(vals[c.id] ?? "").trim())
      .map((c) => [c.id, carriedValue(c, last.vals, rows)]).filter(([, v]) => v));
    if (!Object.keys(add).length) return;
    started.current = { ...started.current, ...add };
    setVals((v) => ({ ...v, ...add }));
  });
  // Пункт переименован или объединён где угодно — новое название и в
  // недонабранной строке, и в том, что перейдёт в следующую; строки базы
  // уже исправлены, «Набрано» перечитывается (п. 225).
  usePlaceRenamed((oldName, newName) => {
    const swap = (x: string) => (x.trim() === oldName ? newName : x);
    const inVals = (v: Record<string, string>) => Object.fromEntries(Object.entries(v)
      .map(([id, x]) => [id, PLACE_KINDS.includes(cols.find((c) => c.id === id)?.kind ?? "") ? swap(x) : x]));
    setPlace(swap);
    setVals(inVals);
    started.current = inVals(started.current);
    carried.current = inVals(carried.current);
    if (placeBefore.current) placeBefore.current = { ...placeBefore.current, place: swap(placeBefore.current.place) };
    load();
  });
  // «Колонки…» сохранили на «Делах» — форма перечитывает колонки.
  useEffect(() => {
    const on = () => load();
    window.addEventListener("list-columns", on);
    return () => window.removeEventListener("list-columns", on);
  });

  // Номер новой строки — номер последней набранной + 1 (п. 133).
  useEffect(() => {
    if (editing !== null) return;
    let alive = true;
    invoke<number>("list_next_no", { arch })
      .then((n) => { if (alive) setNo(String(n)); })
      .catch((e) => report("Не удалось посчитать номер строки", e));
    return () => { alive = false; };
    // rows.length, а не rows: перечитывание колонок номер, набранный руками, не сбрасывает.
  }, [arch, editing, rows.length]);

  // Повторённое из прошлой строки — не набор: с ним можно открыть строку.
  // Значение «повторять», набранное руками (не то, что перенесено), — тоже
  // набор: иначе «Открыть» другое дело шло без жёлтой полосы (Нинель
  // 14.12.2026, Бэклог р. 3 п. 124).
  const typed = cols.some((c) => {
    const v = (vals[c.id] ?? "").trim();
    // Перенесённое из прошлой строки — не набор, и после того как замок
    // открыли (ревьюер 17.12.2026, п. 183).
    return v !== "" && v !== (started.current[c.id] ?? "").trim();
  }) || note.trim() !== "";
  /** Значения «повторять» до открытия строки на правку — вернуть после неё. */
  const carried = useRef<Record<string, string>>({});
  const keepOf = (v: Record<string, string>, from: Row[] = rows) =>
    Object.fromEntries(cols.filter(carries).map((c) => [c.id, carriedValue(c, v, from)]).filter(([, x]) => x));
  // Значение из прошлой строки — в форме пола новой (Роман 16.12.2026, п. 169:
  // «Русский-Русская, грамотен-не грамотна должно само переключаться, когда
  // вставляется из прошлой записи, но пол меняется»). Только новая строка и
  // только перешедшее значение: набранное руками не трогается.
  const sexColNow = cols.find((c) => c.kind === "sex");
  const rowSex = sexColNow ? sexWord(vals[sexColNow.id] ?? "") : nameSex;
  useEffect(() => {
    if (editing !== null || !rowSex) return;
    const next: Record<string, string> = {};
    for (const c of cols) {
      const base = started.current[c.id];
      const cur = vals[c.id] ?? "";
      if (!carries(c) || !GENDER_KINDS.includes(c.kind) || !base) continue;
      if (cur !== base && cur !== autoForm.current[c.id]) continue;
      const want = genderForm(base, rowSex);
      if (want !== cur) { next[c.id] = want; autoForm.current[c.id] = want; }
    }
    if (Object.keys(next).length) setVals((p) => ({ ...p, ...next }));
  }, [rowSex, editing, cols, vals]);
  useEffect(() => {
    setDirty(FORM, typed || editing !== null);
    setClearer(FORM, (next) => { notFromReview(); clear(!!next); });
    return () => { setDirty(FORM, false); setClearer(FORM, null); };
  });

  /** Новая строка: значения «повторять» остаются (`keep`), прочее — пусто. */
  function clear(keep: boolean) {
    // Прежний жёлтый отказ («Несохранённое…») больше не нужен (п. 210).
    dismissWarn();
    // Строка, открытая со сверки, — снова список (п. 110).
    editEnded(editing, true);
    autoForm.current = {};
    if (editing !== null) {
      started.current = carried.current;
      setVals(carried.current);
      if (placeBefore.current) { setPlace(placeBefore.current.place); setPage(placeBefore.current.page); }
      placeBefore.current = null;
      setEditing(null);
      scan.back();
    } else {
      const next = keep ? keepOf(vals) : {};
      started.current = next;
      setVals(next);
    }
    setNote("");
    setNoteOpen(false);
  }

  // Вкладка «Список» показана — курсор в первое поле строки (Роман
  // 18.12.2026, п. 192: «курсор не стоит в поле ФИО»; п. 179 ставил его
  // только после очистки). Колонки приходят позже показа — ждём их; правка
  // строки и курсор, уже стоящий в форме, не трогаются.
  const hasCols = cols.length > 0;
  useEffect(() => {
    if (!visible || !hasCols || editing !== null) return;
    const t = setTimeout(() => {
      if (document.querySelector(".modal") || root.current?.contains(document.activeElement)) return;
      root.current?.querySelector<HTMLInputElement>(START_AT)?.focus();
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, hasCols]);

  // Esc = «Отменить» у строки на правке, как у записей (п. 109; Роман 14.12.2026).
  useEscCancel(root, editing, () => clear(true));

  function firstField() {
    setTimeout(() => {
      const f = root.current?.querySelector<HTMLInputElement>(START_AT);
      f?.focus();
      f?.select?.();
    }, 0);
  }

  // Два Ctrl+Enter без паузы — одна строка (ревьюер 24.12.2026).
  const saving = useRef(false);
  async function save() {
    if (busy || saving.current) return;
    saving.current = true;
    try { await saveRow(); } finally { saving.current = false; }
  }
  async function saveRow() {
    // Новый пункт в поле, из которого сохраняют, — сначала его карточка.
    if (await placeCardFirst()) return;
    if (!typed) { warn("Строка пуста", "наберите хотя бы одну колонку"); return; }
    setBusy(true);
    try {
      const n = no.trim() === "" ? null : Number(no);
      if (n !== null && !Number.isInteger(n)) { warn("Номер — не число", "в поле «№» — только цифры"); return; }
      // Блок не пишется: прежний (пробные приходы) правка не стирает (п. 133).
      // Ctrl+Enter прямо из поля ФИО ухода из поля не даёт — правила «имени
      // нет» и обрывка с «*» здесь же, как в метрических формах (п. 170).
      let rowVals = vals, rowNote = note;
      for (const c of cols.filter((c) => c.kind === "fio")) {
        if (!(vals[c.id] ?? "").trim()) continue;
        const text = showNoNameFio(titleCase((vals[c.id] ?? "").trim()));
        const masked = maskFragment(text, true);
        rowVals = { ...rowVals, [c.id]: masked ? masked.text : text };
        if (masked) rowNote = appendNote(rowNote, masked.note);
      }
      const row: Record<string, unknown> = { id: editing, arch, place, block: null, no: n, page, note: rowNote, vals: rowVals };
      // Новая строка — лист, открытый в скане; правка свой лист не меняет.
      if (editing === null) row.scan_file = scan.current(null);
      await invoke<number>("list_row_save", { row });
      if (editing === null) scan.rowSaved(4);
      clear(true);
      const fioCol = cols.find((c) => c.kind === "fio");
      if (fioCol) fioGone.arm(rowVals[fioCol.id] ?? "");
      load();
      onSaved();
      firstField();
    } catch (e) {
      report("Не удалось сохранить строку", e);
    } finally {
      setBusy(false);
    }
  }

  function open(r: Row) {
    if (typed && editing === null) {
      warn("В форме есть несохранённое", "сохраните или очистите набранное — и откройте строку снова");
      return;
    }
    if (editing === null) { carried.current = keepOf(vals); placeBefore.current = { place, page }; }
    setEditing(r.id);
    fioGone.disarm();
    setPlace(r.place ?? ""); setPage(r.page ?? "");
    setNo(r.no === null ? "" : String(r.no));
    setVals(r.vals); setNote(r.note ?? "");
    const fioCol = cols.find((c) => c.kind === "fio");
    openedFio.current = fioCol ? (r.vals[fioCol.id] ?? "").trim() : "";
    scan.peek(r.scan_file ?? null, null, arch);
    firstField();
  }
  // «Открыть» у строки в «Поиске» (этап 2а) и на сверке: строки дела — заново
  // из базы («Взять правку» и «Вернуть» меняют их мимо формы, и сохранение
  // прежних значений отменило бы взятое, проверяющий 24.12.2026); один запрос —
  // одно открытие.
  const opened = useRef(0);
  useEffect(() => {
    if (!openRow || opened.current === openRow.n || cols.length === 0) return;
    opened.current = openRow.n;
    const { id, n } = openRow;
    Promise.all([invoke<{ columns: Column[] }>("list_case", { arch }), invoke<Row[]>("list_rows", { arch })])
      .then(([c, all]) => {
        if (opened.current !== n) return;
        setCols(c.columns);
        setRows(all);
        setFresh({ n, row: all.find((x) => x.id === id) ?? null });
      })
      .catch((e) => report("Не удалось открыть строку", e));
  });
  // Прочитанное — уже в форме: открываем с нынешними, а не прежними полями.
  const [fresh, setFresh] = useState<{ n: number; row: Row | null } | null>(null);
  useEffect(() => {
    if (!fresh) return;
    setFresh(null);
    if (fresh.row) open(fresh.row);
    else warn("Строки уже нет", "её удалили");
    // Запрос исполнен — снять: форма, созданная заново при возврате в это
    // дело, не открывала бы строку второй раз (проверяющий 16.12.2026).
    onRowOpened?.();
  }, [fresh]);

  async function remove() {
    if (editing === null || !await ask("Удалить эту строку списка? Отменить удаление нельзя.", { yes: "Да, удалить", danger: true })) return;
    try {
      await invoke<boolean>("list_row_delete", { id: editing });
      // «Повторять» — из последней набранной оставшейся строки, а не из
      // удалённой (Нинель 10.12.2026, Бэклог р. 3 п. 99; без блока — п. 133).
      const left = rows.filter((x) => x.id !== editing);
      const last = left.reduce<Row | null>((a, x) => (!a || x.id > a.id ? x : a), null);
      carried.current = last ? keepOf(last.vals, left) : {};
      clear(true);
      load();
      onSaved();
      firstField();
    } catch (e) {
      report("Не удалось удалить строку", e);
    }
  }

  function keys(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return;
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      focusNextField(e.currentTarget, e.shiftKey && e.key === "Enter" ? -1 : 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusNextField(e.currentTarget, -1);
    }
  }
  /** Замок закрыли у пустого поля новой строки — в поле сразу последнее
   *  заполненное значение колонки (п. 194: «если сначала заполнить сословие,
   *  а потом поставить замок, то сословие встает» — и без этого тоже). */
  function lockClick(c: Column) {
    const closing = !locked(c);
    toggleLock(c);
    if (!closing || editing !== null || c.kind === "sex" || c.repeat || (vals[c.id] ?? "").trim()) return;
    const back = [...rows].sort((a, b) => b.id - a.id).find((r) => (r.vals[c.id] ?? "").trim());
    if (!back) return;
    const v = back.vals[c.id];
    started.current = { ...started.current, [c.id]: v };
    setVals((p) => ({ ...p, [c.id]: v }));
  }
  // В `.fieldbody` — высота поля как в метрических книгах (Роман 14.12.2026, п. 128).
  const lockButton = (c: Column) => (
    <button type="button" className={locked(c) ? "browse lock on" : "browse lock"} tabIndex={-1}
            data-lock={locked(c) ? "1" : "0"} data-list-lock={c.kind}
            title={locked(c)
              ? "Поле закрыто: не правится, клавиши его обходят. Нажмите, чтобы открыть"
              : "Закрыть поле: значение останется, клавиши будут его обходить"}
            aria-label={locked(c) ? "Открыть поле" : "Закрыть поле"}
            onMouseDown={(e) => { e.preventDefault(); lockClick(c); }}>
      <LockIcon on={locked(c)} />
    </button>
  );
  const plain = (value: string, onChange: (v: string) => void, attrs: Record<string, string> = {}, c?: Column) => {
    const shut = !!c && locked(c);
    return (
      <div className="fieldbody">
        <input data-field value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={keys}
               autoComplete="off" spellCheck={false} {...attrs}
               readOnly={shut} tabIndex={shut ? -1 : undefined} data-skip={shut ? "" : undefined}
               className={[c ? "withbrowse" : "", shut ? "locked" : ""].filter(Boolean).join(" ") || undefined} />
        {c && lockButton(c)}
      </div>
    );
  };

  function field(c: Column) {
    const v = vals[c.id] ?? "";
    const set = (x: string) => setVals((p) => ({ ...p, [c.id]: x }));
    if (PLACE_KINDS.includes(c.kind)) {
      return <PlaceField label={c.title} value={v} set={set} defaults={placeDefaults}
                         lock={{ on: locked(c), toggle: () => lockClick(c) }} />;
    }
    // ФИО — поле ИОФ «фамилия первой»: подсказка людей прихода (и из
    // списков) и сверка имени и отчества (этап 2б, Роман 16.12.2026: «Всех
    // людей прихода»). Выбор человека дописывает пустые НП и пол.
    if (c.kind === "fio") {
      const sexCol = cols.find((x) => x.kind === "sex");
      return (
        <IofField surnameFirst label={c.title} value={v}
                  onChange={(text, parsed) => {
                    if (text.trim() && fioGone.drop(text)) return;
                    set(text);
                    // Пол — по имени, как в метрических книгах (Роман 16.12.2026,
                    // п. 167: «ровно так как это реализовано в МК»): имя решает,
                    // руками — когда имя пола не даёт.
                    const g = parsed?.gender === "Ж" ? "Ж" : parsed?.gender === "М" ? "М" : null;
                    setNameSex(g);
                    if (!sexCol || (editing !== null && text.trim() === openedFio.current)) return;
                    // Пол под замком ставит имя (п. 183): имя пола не даёт —
                    // прежний пол от другого имени не остаётся (проверяющий 17.12.2026);
                    // у строки на правке пол не стирается (ревьюер).
                    if (!g) {
                      if (locked(sexCol) && editing === null) setVals((p) => ((p[sexCol.id] ?? "") === "" ? p : { ...p, [sexCol.id]: "" }));
                      return;
                    }
                    const sex = g === "Ж" ? "ж" : "м";
                    setVals((p) => (sexWord(p[sexCol.id] ?? "") === g ? p : { ...p, [sexCol.id]: sex }));
                  }}
                  onResolved={(text, docNote) => {
                    if (fioGone.drop(text)) return;
                    set(text);
                    if (docNote) { setNote((n) => appendNote(n, docNote)); setNoteOpen(true); }
                  }}
                  onPickPerson={(hint) => {
                    // Написание из книги (п. 115) — в комментарий строки.
                    const book = pickedNote(hint);
                    if (book) { setNote((n) => appendNote(n, book)); setNoteOpen(true); }
                    if (hint.place) setPlace((p) => (p.trim() ? p : hint.place ?? ""));
                    if (sexCol && hint.gender) {
                      const sex = hint.gender === "Ж" ? "ж" : "м";
                      setVals((p) => ((p[sexCol.id] ?? "").trim() ? p : { ...p, [sexCol.id]: sex }));
                    }
                  }} />
      );
    }
    const lock = { on: locked(c), toggle: () => lockClick(c) };
    // Подсказка значений колонки (спринт И, Роман 21.12.2026: «во всех полях
    // кроме числовых … по частоте … у мужчин только мужские варианты»):
    // значения прихода с этим ключом, по полу строки (`rankListHints`).
    if (VALUE_KINDS.includes(c.kind)) {
      const load = (prefix: string, limit: number) =>
        invoke<ListHint[]>("list_value_suggest", { arch, column: c.id, prefix })
          .then((hints) => rankListHints(hints, rowSex, GENDER_KINDS.includes(c.kind), limit, prefix));
      return <Suggest label={c.title} kind={`list:${c.kind}`} value={v} load={load}
                      onChange={c.kind === "occupation" ? (x) => set(capFirst(x)) : set} lock={lock} />;
    }
    if (c.kind === "kinship") return <Suggest label={c.title} kind="kinship" browse value={v} onChange={set} lock={lock} />;
    if (CHECK_KINDS.includes(c.kind)) {
      return (
        <div className="field">
          <label>{c.title}</label>
          <div className="fieldbody checkbody">
            <input type="checkbox" data-field checked={v === "1"} onChange={(e) => set(e.target.checked ? "1" : "")}
                   disabled={locked(c)} data-skip={locked(c) ? "" : undefined}
                   onKeyDown={(e) => { if (e.key === "Enter" && !(e.ctrlKey || e.metaKey)) { e.preventDefault(); focusNextField(e.currentTarget, e.shiftKey ? -1 : 1); } }} />
            {lockButton(c)}
          </div>
        </div>
      );
    }
    return (
      <div className="field">
        <label>{c.title}</label>
        {plain(v, c.kind === "occupation" ? (x) => set(capFirst(x)) : set,
               c.kind === "sex" ? { placeholder: "м/ж" } : {}, NO_LOCK.includes(c.kind) ? undefined : c)}
      </div>
    );
  }

  // По вводу — последняя набранная сверху; по книге — по странице, первые
  // внизу (как «Набрано» метрик, Роман 16.12.2026).
  const sorted = useMemo(() => (byBook ? bookSorted(rows).reverse() : [...rows].sort((a, b) => b.id - a.id)), [rows, byBook]);
  useFillDown(savedList, [rows.length]);
  const who = (r: Row) => {
    const fio = cols.find((c) => c.kind === "fio");
    const first = fio ? r.vals[fio.id] : cols.map((c) => r.vals[c.id]).find((x) => x);
    return first || "—";
  };
  // Строки «Набрано» перерисовываются, только когда изменились они сами, а не
  // на каждую букву в форме: на старом компьютере набор отставал тем больше,
  // чем больше набрано (Олег 30.12.2026, п. 279).
  const openLatest = useRef(open);
  openLatest.current = open;
  const savedRows = useMemo(() => sorted.map((r) => (
      // Цвет по полу, как в метрических книгах (Роман 14.12.2026,
      // п. 173: «нет окраски по полу»).
      <tr key={r.id} className={[rowSexClass(NO_COUNT, r.gender), r.id === editing ? "editing" : ""].filter(Boolean).join(" ")}
          data-list-row={r.id}>
        <td>№ {r.no ?? "—"} · {who(r)}{r.age_years !== null && <span className="sub"> · {r.age_years}</span>}
          {(r.place || r.block) && <span className="sub"> · {[r.place, r.block].filter(Boolean).join(", ")}</span>}</td>
        <td>стр. {r.page || "—"}</td>
        <td><button type="button" className="linkish" onClick={() => { notFromReview(); openLatest.current(r); }}>Открыть</button></td>
      </tr>
  )), [sorted, cols, editing]);
  return (
    <div className="formroot listform" ref={root} data-list-form data-form-name={FORM}
         data-start-at={START_AT}
         onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }}>
      {cols.length === 0 ? (
        <p className="hint" data-list-no-columns>У этого списка ещё нет колонок: на вкладке «Дела» у дела — «Колонки…».</p>
      ) : (<>
        {/* Поля программы — своей рамкой, отдельно от колонок документа:
            иначе непонятно, почему курсор встаёт не в НП (Нинель 10.12.2026,
            Бэклог р. 3 п. 98). */}
        <section className="listplace" data-list-place>
          <p className="placecap">Место в документе</p>
          {/* В столбик, у «Стр.» и «№» — «−» и «+», как в метрических книгах
              (Роман 14.12.2026). */}
          <div className="listhead">
            <PlaceField label="НП" value={place} set={setPlace} defaults={placeDefaults} />
            <PageField label="Стр." value={page || null} onChange={(v) => setPage(v ?? "")} attrs={{ "data-list-page": "" }} />
            <NumberField label="№" value={no.trim() === "" ? null : Number(no)} onChange={(v) => setNo(v === null ? "" : String(v))}
                         min={1} attrs={{ "data-list-no": "" }} />
          </div>
        </section>
        <div className="listfields">
          {cols.map((c) => (
            <div key={c.id} data-list-value={c.kind} className={SHORT_KINDS.includes(c.kind) ? "listshort" : undefined}>{field(c)}</div>
          ))}
        </div>
        {noteOpen || note.trim() !== "" ? (
          <div className="field"><label>Комментарий</label>{plain(note, setNote, { "data-list-note": "" })}</div>
        ) : (
          <button type="button" className="linkish noteadd" data-list-note-add
                  onClick={() => { setNoteOpen(true); setTimeout(() => root.current?.querySelector<HTMLInputElement>("[data-list-note]")?.focus(), 0); }}>
            + комментарий
          </button>
        )}
        <div className={editing !== null ? "savebar editing" : "savebar"}>
          <button className="primary" data-save onClick={() => void save()} disabled={busy} title={SAVE_KEY}>
            {busy ? "Сохраняю…" : editing !== null ? "Сохранить изменения" : "Сохранить и следующая"}
            <span className="kbd">{SAVE_KEY}</span>
          </button>
          {editing !== null && <>
            <button type="button" className="toggle" onClick={() => clear(true)}>Отменить (Esc)</button>
            <button type="button" className="danger" data-list-delete onClick={() => void remove()}>Удалить строку</button>
          </>}
        </div>
      </>)}
      {rows.length > 0 && (
        <section>
          <h2 className="savedhead"><span>Набрано строк: {rows.length}</span>
            <EntryOrderToggle byBook={byBook} onChange={setByBook} /></h2>
          <table className="facts saved" ref={savedList}>
            <tbody>
              {savedRows}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

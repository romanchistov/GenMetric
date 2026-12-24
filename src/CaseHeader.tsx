import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Suggest from "./Suggest";
import { focusNextField } from "./focus";
import { dismissWarn, report, warn } from "./errors";
import { dirtyForms } from "./dirty";
import ExportPanel from "./ExportPanel";
import ParishDialog from "./ParishDialog";
import { takeReviewMark } from "./reviewmark";
import ReviewDialog from "./ReviewDialog";
import Modal from "./Modal";
import PlaceCard, { type PlaceInfo, type Similar } from "./PlaceCard";
import { PLACE_RENAMED, usePlaceRenamed } from "./PersonBlock";
import { placeCase } from "./names";
import { placeTypes } from "./placetypes";
import { type ArchCase, type ArchRow, cipher, isList } from "./cases";
import { ColumnsDialog } from "./lists";
import { useScan } from "./scan";
import { ask } from "./ask";
import { openedFromReview, REVIEW_BACK, type ReviewPlace } from "./reviewback";

/**
 * Вкладка «Дела» (схема 15, спека 2026-12-01-dela-arhivnye, Б; Роман и Олег
 * 30.11–01.12.2026). Дело — архивное дело: шифр, приход, название. Год и
 * раздел — у записи, дело для набора выбирается над каждой формой.
 *
 * Здесь: список дел прихода с годами, «Новое дело», «Исправить» (реквизиты
 * у всех записей дела; шифр, как у другого дела, — вопрос «Объединить?»),
 * «Удалить» пустого. Полей реквизитов на самой вкладке нет — они в окне
 * (Олег: «Они должны появляться только для того, чтобы зарегистрировать
 * дело в БД, один раз внести»).
 */

/** Реквизиты дела года — их по-прежнему получают формы (НП по уезду,
 *  губернии) и выгрузка. */
export type Case = {
  id: number;
  archive: string | null;
  fond: string | null;
  opis: string | null;
  delo: string | null;
  church: string | null;
  village: string | null;
  uyezd: string | null;
  guberniya: string | null;
  year: number | null;
  indexer: string | null;
  /** Год, выбранный в списке «Дело:» (п. 118): форма продолжает с последней
   *  записи этого года, а не последней записи дела. */
  pickedYear?: number | null;
};

const EMPTY: ArchCase = {
  id: 0, archive: null, fond: null, opis: null, delo: null, church: null,
  village: null, uyezd: null, guberniya: null, title: null, title_manual: false, done: false,
  doc_kind: null, list_title: null, list_year: null, volost: null,
};

/** «Новое дело» — с реквизитами последнего заведённого дела прихода (Роман
 *  03.12.2026): обычно меняется только номер дела. Папка сканов и название —
 *  свои у каждого дела, не переносятся. */
function fromLast(rows: ArchRow[]): ArchCase {
  const last = rows.reduce<ArchCase | null>((m, r) => (!m || r.case.id > m.id ? r.case : m), null);
  if (!last) return { ...EMPTY };
  const { archive, fond, opis, delo, church, village, uyezd, guberniya, volost } = last;
  // Вид документа не переносится: по умолчанию — метрическая книга (спека
  // п. 1; ревьюер 09.12.2026).
  return { ...EMPTY, archive, fond, opis, delo, church, village, uyezd, guberniya, volost: volost ?? null };
}

/** «1858 — рождений 112, браков 20, смертей 85». */
function yearLine(y: ArchRow["years"][number]): string {
  const parts = [[y.births, "рождений"], [y.marriages, "браков"], [y.deaths, "смертей"]]
    .filter(([n]) => (n as number) > 0).map(([n, w]) => `${w} ${n}`);
  return `${y.year ?? "без года"} — ${parts.join(", ")}`;
}

export default function CaseHeader({ onCases, onCreated, reload, parishName, onOpenEntry, onOpenCase, openId, viewBlock }: {
  /** Список дел прочитан — окну (строка «Дело:» над формами). */
  onCases: (rows: ArchRow[]) => void;
  /** Новое дело создано — вкладка, с которой пришли (у списка — «Список»), встаёт на него. */
  onCreated: (id: number, list: boolean) => string;
  reload: number; parishName: string;
  /** «Открыть запись» из списка на сверку. */
  onOpenEntry: (section: number, id: number, arch?: number | null) => void;
  /** «Открыть» у дела: вкладки его вида, форма — на нём (п. 100). */
  onOpenCase: (id: number, list: boolean) => void;
  /** Дело, открытое сейчас в формах (п. 197) — его строка подсвечена. */
  openId?: number | null;
  /** Блок «Вид формы» — между делами и выгрузкой. */
  viewBlock?: React.ReactNode;
}) {
  const [review, setReview] = useState(false);
  /** Место списка, куда вернуться после правки записи из него (п. 110). */
  const [reviewPlace, setReviewPlace] = useState<ReviewPlace | null>(null);
  useEffect(() => {
    const back = (e: Event) => { setReviewPlace((e as CustomEvent<ReviewPlace>).detail); setReview(true); };
    window.addEventListener(REVIEW_BACK, back);
    return () => window.removeEventListener(REVIEW_BACK, back);
  }, []);
  // null — ещё не прочитано: кнопка «Список на сверку…» не мигает до ответа.
  const [toReview, setToReview] = useState<number | null>(null);
  const [parishes, setParishes] = useState(false);
  const [rows, setRows] = useState<ArchRow[]>([]);
  const [editing, setEditing] = useState<ArchCase | null>(null);
  const [okText, setOkText] = useState("");
  /** Окно «Колонки…» дела-списка. */
  const [columnsOf, setColumnsOf] = useState<{ id: number; title: string } | null>(null);
  /** Реквизиты для выгрузки (село и кто индексирует по умолчанию). */
  const [exportCase, setExportCase] = useState<Case | null>(null);

  function load() {
    invoke<ArchRow[]>("arch_list")
      .then((r) => { setRows(r); onCases(r); })
      .catch((e) => report("Не удалось прочитать дела прихода", e));
    invoke<Case | null>("case_reqs_get")
      .then(setExportCase)
      .catch((e) => report("Не удалось прочитать реквизиты", e));
    invoke<number>("review_count")
      .then((n) => {
        setToReview(n);
        // Сразу после импорта список открывается сам (Роман 20.10.2026).
        if (takeReviewMark() && n > 0) setReview(true);
      })
      .catch((e) => report("Не удалось прочитать список на сверку", e));
  }
  // Запись сохранена — список дел (годы, число записей, название) перечитать.
  useEffect(() => { load(); }, [reload]);

  /** «Набрано» / «Вернуть в работу» (Олег 02.12.2026). */
  async function markDone(row: ArchRow, done: boolean) {
    try {
      await invoke<boolean>("arch_set_done", { id: row.case.id, done });
      setOkText(done ? `Дело «${row.shown}» — в готовых.` : `Дело «${row.shown}» — снова в работе.`);
      load();
    } catch (e) {
      report("Не удалось отметить дело", e);
    }
  }

  /** Строка дела в списке: название, шифр и место, годы с числом записей. */
  function caseRow(r: ArchRow) {
    return (
      <div key={r.case.id} className="archrow" data-arch={r.case.id} data-arch-done={r.case.done ? "" : undefined}
           data-arch-open={r.case.id === openId ? "" : undefined}>
        <div className="archhead">
          <b data-arch-title>{r.case.done ? "✓ " : ""}{r.shown}</b>
          <span className="archbtns">
            <button type="button" className="linkish" data-case-open={r.case.id}
                    onClick={() => onOpenCase(r.case.id, isList(r.case))}>Открыть</button>
            <button type="button" className="linkish" data-case-fix={r.case.id}
                    onClick={() => { setOkText(""); setEditing({ ...r.case }); }}>Исправить</button>
            {isList(r.case) && (
              <button type="button" className="linkish" data-case-columns={r.case.id}
                      onClick={() => setColumnsOf({ id: r.case.id, title: r.shown })}>Колонки…</button>
            )}
            {r.case.done ? (
              <button type="button" className="linkish" data-case-undone={r.case.id} onClick={() => void markDone(r, false)}>Вернуть в работу</button>
            ) : r.entries > 0 && (
              <button type="button" className="linkish" data-case-mark-done={r.case.id} onClick={() => void markDone(r, true)}>Набрано</button>
            )}
            {r.entries === 0 && (
              <button type="button" className="linkish" data-case-delete={r.case.id} onClick={() => void remove(r)}>Удалить</button>
            )}
          </span>
        </div>
        <div className="fieldhint">
          {[cipher(r.case) || "шифр не заполнен", [r.case.church, r.case.village].filter((v) => (v ?? "").trim()).join(", ")]
            .filter(Boolean).join(" · ")}
        </div>
        {isList(r.case) && r.entries > 0 && <div className="archyear" data-arch-rows>строк {r.entries}</div>}
        {r.years.filter((y) => y.births + y.marriages + y.deaths > 0).map((y) => (
          <div key={y.year ?? "x"} className="archyear" data-arch-year={y.year ?? ""}>{yearLine(y)}</div>
        ))}
      </div>
    );
  }

  async function remove(row: ArchRow) {
    try {
      const done = await invoke<boolean>("arch_delete", { id: row.case.id });
      setOkText(done ? `Дело «${row.shown}» удалено.` : `В деле «${row.shown}» есть записи — оно не удаляется.`);
      load();
    } catch (e) {
      report("Не удалось удалить дело", e);
    }
  }

  return (
    <section>
      {/* Приход — файл; открыт один (спека 2026-10-02, п. 1.4). */}
      <div className="parishrow main">
        <span>Приход: <b>{parishName || rows[0]?.case.village || "без названия"}</b></span>
        <button type="button" className="toggle" onClick={() => setParishes(true)}>Сменить…</button>
        {toReview === 0 && (
          <button type="button" className="toggle" data-review-open onClick={() => setReview(true)}>Список на сверку…</button>
        )}
      </div>
      {parishes && <ParishDialog onClose={() => setParishes(false)} />}
      {toReview !== null && toReview > 0 && (
        <div className="reviewbar" data-review-bar>
          <span>На сверку после импорта: <b>{toReview}</b> — проверьте, пока ошибки импорта не разошлись по базе.</span>
          <button type="button" className="primary" onClick={() => setReview(true)}>Открыть список на сверку</button>
        </div>
      )}
      {review && (
        <ReviewDialog
          place={reviewPlace}
          onClose={() => { setReview(false); setReviewPlace(null); invoke<number>("review_count").then(setToReview)
            .catch((e) => report("Не удалось прочитать список на сверку", e)); }}
          onOpenEntry={(section, id, place, arch) => {
            const form = ["", "Рождения", "Браки", "Смерти", "Список"][section] ?? "";
            if (dirtyForms().includes(form)) return form;
            setReview(false);
            setReviewPlace(null);
            onOpenEntry(section, id, arch);
            openedFromReview(id, place, section === 4);
            return null;
          }}
        />
      )}

      {/* Кнопки — над списком дел (Роман 04.12.2026, п. 88: «блок с кнопками
          … не уходил из видимого поля когда появляется много дел»). */}
      <button type="button" className="primary" data-case-new onClick={() => { setOkText(""); setEditing(fromLast(rows)); }}>
        Новое дело
      </button>
      {okText && <p className="hint" data-case-ok>{okText}</p>}
      {editing && (
        <CaseDialog initial={editing} onClose={() => setEditing(null)} onReload={load}
                    onDone={(id, created, list, shown) => {
                      setEditing(null);
                      dismissWarn();
                      setOkText(created ? `Дело создано. ${onCreated(id, list)}` : "Сохранено: реквизиты изменились у всех записей дела.");
                      load();
                      // Новый список — сразу его колонки.
                      if (created && list) setColumnsOf({ id, title: shown });
                    }} />
      )}
      {columnsOf && (
        <ColumnsDialog arch={columnsOf.id} title={columnsOf.title}
                       onClose={() => { setColumnsOf(null); window.dispatchEvent(new Event("list-columns")); }} />
      )}

      {viewBlock}

      {/* Обе кнопки — всегда (Роман 22.12.2026, п. 212); нечего выгружать —
          неактивна (п. 218). */}
      {rows.length > 0 && (
        <ExportPanel mkCase={exportCase} openId={openId ?? null}
                     mkEmpty={!rows.some((r) => !isList(r.case) && r.entries > 0)}
                     lists={rows.filter((r) => isList(r.case))
                       .map((r) => ({ id: r.case.id, title: r.shown, year: r.case.list_year ?? null, rows: r.entries }))} />
      )}
      <h2 className="caseyear">Дела прихода</h2>
      {rows.length === 0 && (
        <p className="hint" data-case-empty>
          Дел пока нет. Нажмите «Новое дело»: впишите архив, фонд, опись и дело с обложки — и набирайте.
          Годы и разделы (рождения, браки, смерти) у дела любые — их ставит форма.
        </p>
      )}
      {/* Готовые дела — свёрнутой группой ниже (Олег 02.12.2026: «В работе»
          раскрыт, «Готовые» скрыт, можно раскрыть). Готовых нет — список как был. */}
      {rows.some((r) => r.case.done) && rows.some((r) => !r.case.done) && <h3 className="archgroup" data-case-group="work">В работе</h3>}
      <div className="archlist" data-case-list>
        {rows.filter((r) => !r.case.done).map((r) => caseRow(r))}
      </div>
      {rows.some((r) => r.case.done) && (
        <details className="archdone" data-case-done-group>
          <summary><h3 className="archgroup">Готовые ({rows.filter((r) => r.case.done).length})</h3></summary>
          <div className="archlist" data-case-done-list>
            {rows.filter((r) => r.case.done).map((r) => caseRow(r))}
          </div>
        </details>
      )}
    </section>
  );
}

/**
 * Окно «Новое дело» / «Исправить» (спека п. 5–7). Село — с карточкой пункта,
 * как прежде на экране «Дело» (Роман 03.11 и 06.10.2026): неизвестное село
 * при уходе из поля открывает карточку, известное даёт уезд и губернию.
 */
function CaseDialog({ initial, onClose, onDone, onReload }: {
  initial: ArchCase; onClose: () => void; onDone: (id: number, created: boolean, list: boolean, shown: string) => void;
  onReload: () => void;
}) {
  const [c, setC] = useState<ArchCase>(initial);
  /** Название, как оно сохранено: после отказа по папке окно остаётся
   *  открытым с уже сохранёнными реквизитами — второе «Сохранить» считает
   *  «поправлено руками» от них, а не от прежних (п. 162, ревьюер 16.12.2026). */
  const savedTitle = useRef({ title: initial.title ?? null, manual: !!initial.title_manual });
  const [busy, setBusy] = useState(false);
  const [twin, setTwin] = useState<string | null>(null);
  const created = initial.id === 0;
  // Папка сканов дела (сессия 2, спека п. 5, 19, 22): выбранная, прежняя и
  // подсказка — вложенная папка с номером дела в имени.
  const [dir, setDir] = useState<string | null>(null);
  const [dirWas, setDirWas] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<string | null>(null);
  // Отказ мягкой проверки папки — в самом окне, а не полосой под ним
  // (Нинель 16.12.2026, п. 158: «скрыто окошком»).
  const [dirRefused, setDirRefused] = useState<{ text: string; scans: boolean } | null>(null);
  // Выбранная папка — сразу в блоке скана, реквизиты вписываются по ней
  // (Роман и Олег 03.12.2026, Бэклог р. 3 п. 71); окно закрылось — скан
  // возвращается к набору (после «Создать» блок перечитает папку дела).
  const scan = useScan();
  const previewRef = useRef(scan.preview);
  previewRef.current = scan.preview;
  const shownDir = useRef<string | null>(null);
  useEffect(() => {
    if (!dir || dir === dirWas || dir === shownDir.current) return;
    shownDir.current = dir;
    previewRef.current(dir, created ? "папка нового дела" : "новая папка дела");
  }, [dir, dirWas, created]);
  useEffect(() => () => { if (shownDir.current) previewRef.current(null); }, []);
  useEffect(() => {
    if (created) return;
    invoke<string | null>("get_setting", { key: `scan_dir_case_${initial.id}` })
      .then((d) => { setDir(d || null); setDirWas(d || null); })
      .catch((e) => report("Не удалось прочитать папку сканов дела", e));
  }, [created, initial.id]);
  async function pickDir() {
    try {
      // Системное окно роботу стенда и e2e недоступно — путь даёт подмена.
      const hook = (window as unknown as { __pickScanDir?: () => string | null }).__pickScanDir;
      const got = hook ? (() => { const p = hook(); return p ? { path: p, suggest: null } : null; })()
        : await invoke<{ path: string; suggest: string | null } | null>("arch_pick_dir", { delo: c.delo });
      if (!got) return;
      setDir(got.path);
      setDirRefused(null);
      setSuggest(got.suggest && got.suggest !== got.path ? got.suggest : null);
    } catch (e) {
      report("Не удалось выбрать папку сканов", e);
    }
  }
  /** Папка выбрана — дело её получает (с мягкой проверкой). false — не сменили. */
  async function applyDir(id: number): Promise<boolean> {
    if (!dir || dir === dirWas) return true;
    let s = await invoke<{ confirm?: string | null; dir: string | null }>("arch_set_dir", { arch: id, path: dir });
    if (s.confirm) {
      if (!await ask(`${s.confirm}\n\nСменить папку дела всё равно?`, { yes: "Сменить папку" })) return false;
      s = await invoke("arch_set_dir", { arch: id, path: dir, force: true });
    }
    // Блок скана показывает это дело — пусть перечитает папку.
    window.dispatchEvent(new Event("scan-reload"));
    return true;
  }
  usePlaceRenamed((oldName, newName) =>
    setC((prev) => ((prev.village ?? "").trim() === oldName ? { ...prev, village: newName } : prev)));
  const set = (k: keyof ArchCase) => (v: string) => setC((prev) => ({ ...prev, [k]: v === "" ? null : v }));

  function plainKeys(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      focusNextField(e.currentTarget, e.shiftKey && e.key === "Enter" ? -1 : 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusNextField(e.currentTarget, -1);
    }
  }
  // Новое дело с реквизитами прошлого — курсор в номере дела, номер выделен:
  // набирается новый поверх (Роман 03.12.2026).
  const fresh = created && !!(initial.delo ?? "").trim();
  const text = (label: string, k: "fond" | "opis" | "delo") => (
    <div className="field">
      <label>{label}</label>
      <input data-field data-case-field={k} data-autofocus={fresh && k === "delo" ? "" : undefined}
             value={c[k] ?? ""} onChange={(e) => set(k)(e.target.value)}
             onKeyDown={plainKeys} autoComplete="off" spellCheck={false} />
    </div>
  );

  // --- Карточка села (перенесено с прежнего экрана «Дело») ---
  const [villageCard, setVillageCard] = useState<{ name: string; similar: Similar[]; existing?: PlaceInfo;
                                                   defaults: { guberniya: string; uyezd: string } } | null>(null);
  async function openVillageCard() {
    const name = (c.village ?? "").trim();
    if (!name) return;
    const defaults = { guberniya: c.guberniya ?? "", uyezd: c.uyezd ?? "" };
    try {
      const existing = await invoke<PlaceInfo | null>("place_get", { name });
      if (existing) { setVillageCard({ name: existing.name, similar: [], existing, defaults }); return; }
      const r = await invoke<{ known: boolean; similar: Similar[] }>("place_check", { name });
      setVillageCard({ name, similar: r.similar, defaults });
    } catch (e) {
      report(`Не удалось открыть карточку села «${name}»`, e);
    }
  }
  /** Волость, уезд и губерния села из справочника: `card` — из только что
   *  сохранённой карточки или другого выбранного села (заменяют), иначе —
   *  только в пустые поля. */
  async function fillFromVillage(name: string, card: boolean) {
    try {
      const p = await invoke<PlaceInfo | null>("place_get", { name });
      if (!p) return;
      filledFor.current = name;
      setC((prev) => {
        let next = prev;
        for (const k of ["volost", "uyezd", "guberniya"] as const) {
          const v = (p[k] ?? "").trim();
          if (v && (card || !(prev[k] ?? "").trim()) && (prev[k] ?? "") !== v) next = { ...next, [k]: v };
        }
        // Волость — у одного села: у другого села без волости в карточке
        // волость прошлого дела не остаётся (ревьюер 18.12.2026).
        if (card && !(p.volost ?? "").trim() && (prev.volost ?? "").trim()) next = { ...next, volost: null };
        return next;
      });
    } catch (e) {
      report(`Не удалось прочитать карточку села «${name}»`, e);
    }
  }
  const villageNow = useRef("");
  villageNow.current = c.village ?? "";
  /** Село, по которому реквизиты уже стоят: открытое дело — его село. Другое
   *  известное село — волость, уезд и губерния из его карточки, а не от
   *  прошлого дела (Роман 18.12.2026, п. 191: «логично чтобы губерния и уезд
   *  встали верные, из подсказки, а не оставались ранее введенными»). */
  const filledFor = useRef((initial.village ?? "").trim());
  async function leaveVillage(value: string, related: EventTarget | null, typed: boolean) {
    const name = value.trim();
    if (!name || !typed || (related === null && !document.hasFocus()) || villageCard) return;
    try {
      const r = await invoke<{ known: boolean; canonical?: string | null; similar: Similar[] }>("place_check", { name });
      if (villageNow.current.trim() !== name) return;
      if (r.known) {
        const canon = r.canonical || name;
        if (canon !== name) set("village")(canon);
        await fillFromVillage(canon, canon !== filledFor.current);
        return;
      }
      setVillageCard({ name, similar: r.similar, defaults: { guberniya: c.guberniya ?? "", uyezd: c.uyezd ?? "" } });
    } catch (e) {
      report(`Не удалось проверить село «${name}»`, e);
    }
  }

  async function save(merge: boolean) {
    setBusy(true);
    try {
      const title = (c.title ?? "").trim();
      // Название поправлено руками — только если оно не пустое и не то, что
      // составила программа (спека п. 11: стёртое — снова считает программа).
      const manual = title !== "" && (savedTitle.current.manual || title !== (savedTitle.current.title ?? "").trim());
      const done = await invoke<{ id: number; twin: number | null; twin_title: string | null; scan_note: string | null }>("arch_save", {
        case: { ...c, title: title || null, title_manual: manual },
        merge,
      });
      if (done.twin !== null) {
        setTwin(done.twin_title ?? "");
        return;
      }
      // Папка — после реквизитов: двойник по шифру выше ничего не менял
      // (проверяющий 16.12.2026: папка, сменённая до него, оставалась).
      let refused: string | null = null;
      try {
        // «Нет» в вопросе «Сменить папку всё равно?» — папка прежняя, окно
        // закрывается без сообщений: человек сам ответил (Нинель, Роман
        // 17.12.2026, п. 184; прежняя рамка «Вы ответили «Нет»» — п. 161).
        if (await applyDir(done.id)) setDirWas(dir);
      } catch (e) {
        refused = String(e).replace(/^Error: /, "");
      }
      // У дела с записями отказ — в самом окне: окно остаётся открытым, и
      // можно выбрать другую папку (Нинель 16.12.2026, п. 158). Реквизиты уже
      // сохранены — список «Дел» перечитывается.
      if (refused && !created && !merge) {
        savedTitle.current = { title: title || null, manual };
        // Пояснение про сканы — только у отказа мягкой проверки («Папка не
        // изменена»); у прочих отказов (папка над папкой другого дела) — нет
        // (ревьюер 16.12.2026).
        setDirRefused({ text: refused.replace(/\.?\s*Папка не изменена\.?$/, "").replace(/\.$/, ""),
                        scans: /Папка не изменена/.test(refused) });
        onReload();
        return;
      }
      onDone(done.id, created, isList(c), title || [c.village, c.list_year].filter(Boolean).join(" ") || "список");
      // Дело сохранено, папка — нет (мягкая проверка отказала): отказ с
      // объяснением — жёлтой полосой, после onDone (тот гасит прежние полосы).
      if (refused) warn("Папка сканов дела не изменена", refused);
      // Объединили дела с разными папками сканов — сказать, где были сканы.
      else if (done.scan_note) warn("Дела объединены — проверьте папку сканов", done.scan_note);
    } catch (e) {
      report(created ? "Не удалось создать дело" : "Не удалось сохранить дело", e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={created ? "Новое дело" : "Дело"} kind="case-edit" onClose={onClose}>
      <p className="hint">
        {created
          ? "Как на обложке дела. Годы и разделы (рождения, браки, смерти) у дела любые — их ставит форма."
          : "Изменится у всех записей этого дела."}
      </p>
      {/* Папка — первой: скан открывается рядом, реквизиты вписываются по нему
          (Олег 30.11: «а как я их вобью, не открыв картинки?»). */}
      <div className="row casedir">
        <button type="button" className="toggle" data-case-dir onClick={() => void pickDir()}>
          {dir ? "Другая папка сканов…" : "Папка сканов…"}
        </button>
        <span className="fieldhint mono" data-case-dir-path>{dir ?? "можно выбрать и позже"}</span>
      </div>
      {dirRefused && (
        <p className="reviewbusy" data-case-dir-refused>
          Реквизиты сохранены, а папка не сменилась. {dirRefused.text}.{dirRefused.scans
            ? " Программа ищет в новой папке файлы сканов записей этого дела по именам — проверьте, та ли это папка, или выберите другую."
            : " Выберите другую папку."}
        </p>
      )}
      {suggest && (
        <p className="hint" data-case-dir-suggest>
          Похоже, это папка дела: <span className="mono">{suggest}</span>{" "}
          <button type="button" className="linkish" onClick={() => { setDir(suggest); setSuggest(null); }}>Взять</button>
        </p>
      )}
      {/* Вид документа (схема 18): у прежних дел — метрическая книга. Меняется
          только при заведении: строки списка и записи метрик хранятся по-разному. */}
      <div className="field">
        <label>Документ</label>
        {created ? (
          <select data-field data-case-kind value={isList(c) ? "list" : ""}
                  onChange={(e) => setC((prev) => ({ ...prev, doc_kind: e.target.value || null }))}>
            <option value="">Метрическая книга</option>
            <option value="list">Список (перепись, список избирателей…)</option>
          </select>
        ) : <b>{isList(c) ? "Список" : "Метрическая книга"}</b>}
      </div>
      {/* «Наименование» и «Год» — каждое своей строкой, как «Церковь» и
          «Село» (Роман 14.12.2026, п. 131). */}
      {isList(c) && (<>
        <div className="field">
          <label>Наименование</label>
          <div className="fieldbody">
            <input data-field data-case-field="list_title" value={c.list_title ?? ""} onKeyDown={plainKeys}
                   autoComplete="off" spellCheck={false} placeholder="Список избирателей"
                   onChange={(e) => setC((prev) => ({ ...prev, list_title: e.target.value || null }))} />
          </div>
        </div>
        <div className="field">
          <label>Год</label>
          <div className="fieldbody">
            <input data-field data-case-field="list_year" value={c.list_year ?? ""} onKeyDown={plainKeys} inputMode="numeric"
                   autoComplete="off"
                   onChange={(e) => {
                     const y = e.target.value.replace(/\D/g, "").slice(0, 4);
                     setC((prev) => ({ ...prev, list_year: y ? Number(y) : null }));
                   }} />
          </div>
        </div>
      </>)}
      <Suggest label="Архив" kind="archive" browse value={c.archive ?? ""} onChange={set("archive")} />
      <div className="row fod">
        {text("Фонд", "fond")}
        {text("Опись", "opis")}
        {text("Дело", "delo")}
      </div>
      <Suggest label="Церковь" kind="church" value={c.church ?? ""} onChange={set("church")} />
      <Suggest label="Село" kind="place" value={c.village ?? ""} onChange={set("village")}
               fix={(t, final) => placeCase(t, placeTypes(), final)}
               onLeave={(v, related, typed) => void leaveVillage(v, related, typed)}
               action={{ label: "карточка", onClick: () => void openVillageCard() }} />
      {villageCard && (
        <PlaceCard name={villageCard.name} similar={villageCard.similar} existing={villageCard.existing}
                   defaults={villageCard.defaults} defaultType="с." fillBare
                   onPick={(name) => { setVillageCard(null); set("village")(name); void fillFromVillage(name, name !== filledFor.current); }}
                   onSaved={(saved) => { setVillageCard(null); set("village")(saved); void fillFromVillage(saved, true); }}
                   onMerged={(kept, dropped) => {
                     setVillageCard(null);
                     setC((prev) => ((prev.village ?? "").trim() === dropped ? { ...prev, village: kept } : prev));
                     window.dispatchEvent(new CustomEvent(PLACE_RENAMED, { detail: { oldName: dropped, newName: kept } }));
                     void fillFromVillage(kept, false);
                   }}
                   onCancel={() => setVillageCard(null)} />
      )}
      <Suggest label="Волость" kind="volost" browse value={c.volost ?? ""} onChange={set("volost")} />
      <Suggest label="Уезд" kind="uyezd" browse value={c.uyezd ?? ""} onChange={set("uyezd")} />
      <Suggest label="Губерния" kind="guberniya" browse value={c.guberniya ?? ""} onChange={set("guberniya")} />
      <div className="field">
        <label>Название</label>
        <input data-field data-case-field="title" value={c.title ?? ""} onKeyDown={plainKeys} autoComplete="off" spellCheck={false}
               placeholder={isList(c) ? "составит программа: село, год, наименование" : "составит программа: село и годы"}
               onChange={(e) => setC((prev) => ({ ...prev, title: e.target.value }))} />
      </div>
      <p className="hint">Так дело видно над формой. Пустое — программа составит сама и будет обновлять.</p>
      {twin !== null && created ? (
        // Новое дело с шифром существующего — заводить второе такое же
        // незачем, объединять нечего (проверяющий 01.12.2026: кнопка молчала).
        <div className="refused" data-case-twin>
          Такое дело уже есть: «{twin}». Новое не заведено — выберите это дело над формой.{" "}
          <button type="button" className="toggle small" onClick={() => setTwin(null)}>Понятно</button>
        </div>
      ) : twin !== null ? (
        <div className="refused" data-case-twin>
          Такое дело уже есть: «{twin}». Объединить? Записи этого дела перейдут в него, его пустые церковь и село
          возьмутся отсюда; перед этим программа сделает копию прихода.{" "}
          <button type="button" className="toggle small danger" disabled={busy} data-case-merge onClick={() => void save(true)}>Объединить</button>{" "}
          <button type="button" className="toggle small" disabled={busy} onClick={() => setTwin(null)}>Нет</button>
        </div>
      ) : (
        <div className="modalbar">
          <button type="button" className="primary" disabled={busy} data-case-save onClick={() => void save(false)}>
            {busy ? "Сохраняю…" : created ? "Создать" : "Сохранить"}
          </button>
          <button type="button" className="toggle" onClick={onClose}>Отмена (Esc)</button>
        </div>
      )}
    </Modal>
  );
}

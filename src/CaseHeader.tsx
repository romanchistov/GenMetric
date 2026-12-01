import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Suggest from "./Suggest";
import { focusNextField } from "./focus";
import { dismissWarn, report } from "./errors";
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
import { type ArchCase, type ArchRow, cipher } from "./cases";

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
};

const EMPTY: ArchCase = {
  id: 0, archive: null, fond: null, opis: null, delo: null, church: null,
  village: null, uyezd: null, guberniya: null, title: null, title_manual: false,
};

/** «1858 — рождений 112, браков 20, смертей 85». */
function yearLine(y: ArchRow["years"][number]): string {
  const parts = [[y.births, "рождений"], [y.marriages, "браков"], [y.deaths, "смертей"]]
    .filter(([n]) => (n as number) > 0).map(([n, w]) => `${w} ${n}`);
  return `${y.year ?? "без года"} — ${parts.join(", ")}`;
}

export default function CaseHeader({ onCases, onCreated, reload, parishName, onOpenEntry, viewBlock }: {
  /** Список дел прочитан — окну (строка «Дело:» над формами). */
  onCases: (rows: ArchRow[]) => void;
  /** Новое дело создано — вкладка, с которой пришли, встаёт на него. */
  onCreated: (id: number) => string;
  reload: number; parishName: string;
  /** «Открыть запись» из списка на сверку. */
  onOpenEntry: (section: number, id: number) => void;
  /** Блок «Вид формы» — между делами и выгрузкой. */
  viewBlock?: React.ReactNode;
}) {
  const [review, setReview] = useState(false);
  // null — ещё не прочитано: кнопка «Список на сверку…» не мигает до ответа.
  const [toReview, setToReview] = useState<number | null>(null);
  const [parishes, setParishes] = useState(false);
  const [rows, setRows] = useState<ArchRow[]>([]);
  const [editing, setEditing] = useState<ArchCase | null>(null);
  const [okText, setOkText] = useState("");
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
          onClose={() => { setReview(false); invoke<number>("review_count").then(setToReview)
            .catch((e) => report("Не удалось прочитать список на сверку", e)); }}
          onOpenEntry={(section, id) => {
            const form = ["", "Рождения", "Браки", "Смерти"][section] ?? "";
            if (dirtyForms().includes(form)) return form;
            setReview(false);
            onOpenEntry(section, id);
            return null;
          }}
        />
      )}

      <h2 className="caseyear">Дела прихода</h2>
      {rows.length === 0 && (
        <p className="hint" data-case-empty>
          Дел пока нет. Нажмите «Новое дело»: впишите архив, фонд, опись и дело с обложки — и набирайте.
          Годы и разделы (рождения, браки, смерти) у дела любые — их ставит форма.
        </p>
      )}
      <div className="archlist" data-case-list>
        {rows.map((r) => (
          <div key={r.case.id} className="archrow" data-arch={r.case.id}>
            <div className="archhead">
              <b data-arch-title>{r.shown}</b>
              <span className="archbtns">
                <button type="button" className="linkish" data-case-fix={r.case.id}
                        onClick={() => { setOkText(""); setEditing({ ...r.case }); }}>Исправить</button>
                {r.entries === 0 && (
                  <button type="button" className="linkish" data-case-delete={r.case.id} onClick={() => void remove(r)}>Удалить</button>
                )}
              </span>
            </div>
            <div className="fieldhint">
              {[cipher(r.case) || "шифр не заполнен", [r.case.church, r.case.village].filter((v) => (v ?? "").trim()).join(", ")]
                .filter(Boolean).join(" · ")}
            </div>
            {r.years.filter((y) => y.births + y.marriages + y.deaths > 0).map((y) => (
              <div key={y.year ?? "x"} className="archyear" data-arch-year={y.year ?? ""}>{yearLine(y)}</div>
            ))}
          </div>
        ))}
      </div>
      <button type="button" className="primary" data-case-new onClick={() => { setOkText(""); setEditing({ ...EMPTY }); }}>
        Новое дело
      </button>
      {okText && <p className="hint" data-case-ok>{okText}</p>}
      {editing && (
        <CaseDialog initial={editing} onClose={() => setEditing(null)}
                    onDone={(id, created) => {
                      setEditing(null);
                      dismissWarn();
                      setOkText(created ? `Дело создано. ${onCreated(id)}` : "Сохранено: реквизиты изменились у всех записей дела.");
                      load();
                    }} />
      )}

      {viewBlock}

      {rows.length > 0 && exportCase && <ExportPanel mkCase={exportCase} />}
    </section>
  );
}

/**
 * Окно «Новое дело» / «Исправить» (спека п. 5–7). Село — с карточкой пункта,
 * как прежде на экране «Дело» (Роман 03.11 и 06.10.2026): неизвестное село
 * при уходе из поля открывает карточку, известное даёт уезд и губернию.
 */
function CaseDialog({ initial, onClose, onDone }: {
  initial: ArchCase; onClose: () => void; onDone: (id: number, created: boolean) => void;
}) {
  const [c, setC] = useState<ArchCase>(initial);
  const [busy, setBusy] = useState(false);
  const [twin, setTwin] = useState<string | null>(null);
  const created = initial.id === 0;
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
  const text = (label: string, k: "fond" | "opis" | "delo") => (
    <div className="field">
      <label>{label}</label>
      <input data-field data-case-field={k} value={c[k] ?? ""} onChange={(e) => set(k)(e.target.value)}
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
  /** Уезд и губерния села из справочника: `card` — из только что
   *  сохранённой карточки (заменяют), иначе — только в пустые поля. */
  async function fillFromVillage(name: string, card: boolean) {
    try {
      const p = await invoke<PlaceInfo | null>("place_get", { name });
      if (!p) return;
      setC((prev) => {
        let next = prev;
        for (const k of ["uyezd", "guberniya"] as const) {
          const v = (p[k] ?? "").trim();
          if (v && (card || !(prev[k] ?? "").trim()) && (prev[k] ?? "") !== v) next = { ...next, [k]: v };
        }
        return next;
      });
    } catch (e) {
      report(`Не удалось прочитать карточку села «${name}»`, e);
    }
  }
  const villageNow = useRef("");
  villageNow.current = c.village ?? "";
  async function leaveVillage(value: string, related: EventTarget | null, typed: boolean) {
    const name = value.trim();
    if (!name || !typed || (related === null && !document.hasFocus()) || villageCard) return;
    try {
      const r = await invoke<{ known: boolean; canonical?: string | null; similar: Similar[] }>("place_check", { name });
      if (villageNow.current.trim() !== name) return;
      if (r.known) {
        const canon = r.canonical || name;
        if (canon !== name) set("village")(canon);
        await fillFromVillage(canon, false);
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
      const done = await invoke<{ id: number; twin: number | null; twin_title: string | null }>("arch_save", {
        // Название поправлено руками — только если оно не пустое и не то, что
        // составила программа (спека п. 11: стёртое — снова считает программа).
        case: { ...c, title: title || null, title_manual: title !== "" && (initial.title_manual || title !== (initial.title ?? "").trim()) },
        merge,
      });
      if (done.twin !== null) {
        setTwin(done.twin_title ?? "");
        return;
      }
      onDone(done.id, created);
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
                   onPick={(name) => { setVillageCard(null); set("village")(name); void fillFromVillage(name, false); }}
                   onSaved={(saved) => { setVillageCard(null); set("village")(saved); void fillFromVillage(saved, true); }}
                   onMerged={(kept, dropped) => {
                     setVillageCard(null);
                     setC((prev) => ((prev.village ?? "").trim() === dropped ? { ...prev, village: kept } : prev));
                     window.dispatchEvent(new CustomEvent(PLACE_RENAMED, { detail: { oldName: dropped, newName: kept } }));
                     void fillFromVillage(kept, false);
                   }}
                   onCancel={() => setVillageCard(null)} />
      )}
      <Suggest label="Уезд" kind="uyezd" browse value={c.uyezd ?? ""} onChange={set("uyezd")} />
      <Suggest label="Губерния" kind="guberniya" browse value={c.guberniya ?? ""} onChange={set("guberniya")} />
      <div className="field">
        <label>Название</label>
        <input data-field data-case-field="title" value={c.title ?? ""} onKeyDown={plainKeys} autoComplete="off" spellCheck={false}
               placeholder="составит программа: село, годы, разделы"
               onChange={(e) => setC((prev) => ({ ...prev, title: e.target.value }))} />
      </div>
      <p className="hint">Так дело видно над формой. Пустое — программа составит сама и будет обновлять.</p>
      {twin !== null ? (
        <div className="refused" data-case-twin>
          Такое дело уже есть: «{twin}». Объединить? Записи этого дела перейдут в него, перед этим программа сделает
          копию прихода.{" "}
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

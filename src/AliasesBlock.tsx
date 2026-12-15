import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { report, warn } from "./errors";
import NameResolve from "./NameResolve";
import { bookWordsChanged } from "./bookwords";

/**
 * «Запомненные написания имён и отчеств» на «ⓘ О программе» (задача 15,
 * спека 2026-11-26-zapomnennye-napisaniya). Роман 20.11.2026: «как нам
 * править ошибочные связи неправильных имён? Вот я вбил Ивлиева, такого
 * отчества нет, он предложил Иулиева, я выбрал, а сейчас хочу поменять на
 * Иоилева». Соответствие из окна сверки запоминается навсегда, и окно для
 * этого написания больше не открывается — здесь его видно, можно изменить
 * (то же окно сверки) или удалить (программа спросит снова). Набранные
 * записи не меняются: для них — «Найти в записях».
 */

type Alias = { kind: "name" | "patr"; form: string; form_norm: string; target: string | null; gender?: string | null; book?: boolean };

/** Сколько строк показывать списком. */
const SHOWN = 300;

/** Отбор без учёта регистра, «ё» и конечного «ъ» — как сверка со словарём. */
const fold = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/ъ(?=\s|$)/g, "").trim();

/** «Оставить как в книге» (п. 116) — соответствие написания самому себе. */
const asIs = (form: string, target: string | null) => !!target && fold(form) === fold(target);

/** Строка перечня: связь, «как в книге» или прежние решения без цели. */
function aliasText(a: Alias): string {
  if (asIs(a.form, a.target)) return `«${a.form}» — как в книге`;
  if (a.book && a.target) return `«${a.form}» — как в книге, в «Поиске» — «${a.target}»`;
  if (a.target) return `«${a.form}» → «${a.target}»`;
  return `«${a.form}» — ${a.kind === "patr" ? "не отчество" : "новое имя"}`;
}

export default function AliasesBlock() {
  const [all, setAll] = useState<Alias[] | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Alias | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function load() {
    try {
      setAll(await invoke<Alias[]>("alias_list"));
    } catch (e) {
      report("Не удалось прочитать запомненные написания", e);
    }
  }

  useEffect(() => { void load(); }, []);

  async function change(a: Alias, target: string | null, sex?: "М" | "Ж" | null, book?: boolean) {
    setEditing(null);
    try {
      // Пол «нового имени» — прежний (п. 34б): «Изменить» его не теряет.
      // «Как в книге» без пола — пол из окна (п. 120).
      await invoke("alias_save", { kind: a.kind, form: a.form, target, gender: a.gender ?? sex ?? null, book: !!book });
      bookWordsChanged();
      setNote(target && asIs(a.form, target) ? `«${a.form}» остаётся как в книге. Набранные записи не изменились.`
        : book && target ? `«${a.form}» остаётся как в книге, в «Поиске» — «${target}». Набранные записи не изменились.`
        : target ? `«${a.form}» теперь становится «${target}». Набранные записи не изменились.`
        : `«${a.form}» запомнено как не отчество. Набранные записи не изменились.`);
      await load();
    } catch (e) {
      report(`Не удалось запомнить соответствие «${a.form}» → «${target}»`, e);
    }
  }

  /** «Удалить» — со второго нажатия: удаление действует во всех приходах
   *  (ревьюер 26.11.2026: промах мышью терял решение без отмены). */
  const [sure, setSure] = useState<string | null>(null);

  async function remove(a: Alias) {
    const key = `${a.kind}|${a.form_norm}`;
    if (sure !== key) { setSure(key); return; }
    setSure(null);
    try {
      const later = await invoke<string | null>("alias_remove", { kind: a.kind, formNorm: a.form_norm });
      bookWordsChanged();
      if (later) warn("Общий список написаний не обновился", later);
      setNote(`«${a.form}» забыто: при следующем наборе программа снова спросит, ${a.kind === "patr" ? "какому отчеству" : "какому имени"} оно соответствует.`);
      await load();
    } catch (e) {
      report(`Не удалось удалить «${a.form}»`, e);
    }
  }

  const q = fold(query);
  const shown = (all ?? []).filter((a) => !q || fold(a.form).includes(q) || fold(a.target ?? "").includes(q));

  return (
    <div className="cleanupblock" data-aliases>
      <h2 className="sub-h2">Запомненные написания имён и отчеств</h2>
      {/* Свёрнуто, пока не нужно (Олег 30.11.2026, п. 54: «скрыть по
          умолчанию, раскрывать при необходимости (как сделано с делами на
          вкладке "Дело")»). */}
      <details data-aliases-fold onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{open ? "Скрыть" : all ? `Показать: ${all.length}` : "Показать"}</summary>
      <p className="hint">
        Что вы выбрали в окне «Какому имени соответствует…»: программа помнит это и больше не спрашивает.
        «Изменить» — выбрать другое слово, «Удалить» — при следующем наборе программа спросит снова.
        Набранные записи не меняются — для них «Найти в записях» выше.
      </p>
      {all && all.length === 0 && <p className="hint" data-aliases-empty>Запомненных написаний пока нет.</p>}
      {all && all.length > 0 && (
        <>
          <div className="row findrow">
            <input data-aliases-query value={query} placeholder="найти написание" autoComplete="off" spellCheck={false}
                   onChange={(e) => setQuery(e.target.value)} />
            <span className="fieldhint">
              {q ? `найдено ${shown.length} из ${all.length}` : `всего ${all.length}`}
              {shown.length > SHOWN ? `, показаны первые ${SHOWN}` : ""}
            </span>
          </div>
          <table className="facts" data-aliases-list>
            <tbody>
              {shown.slice(0, SHOWN).map((a) => (
                <tr key={`${a.kind}|${a.form_norm}`} data-alias={a.form}>
                  <td>{aliasText(a)}</td>
                  <td className="fieldhint">
                    {a.target ? (a.kind === "patr" ? "отчество" : "имя") : ""}
                    {asIs(a.form, a.target) ? ", без документальной формы" : ""}
                  </td>
                  <td>
                    <button type="button" className="linkish" data-alias-change onClick={() => { setNote(null); setEditing(a); }}>
                      Изменить
                    </button>{" "}
                    <button type="button" className={sure === `${a.kind}|${a.form_norm}` ? "danger" : "linkish"} data-alias-remove
                            onClick={() => void remove(a)}>
                      {sure === `${a.kind}|${a.form_norm}` ? "Да, удалить во всех приходах" : "Удалить"}
                    </button>
                    {sure === `${a.kind}|${a.form_norm}` && (
                      <button type="button" className="linkish" onClick={() => setSure(null)}>Отмена</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      </details>
      {note && <p className="hint" data-aliases-note>{note}</p>}
      {editing && (
        <NameResolve
          word={editing.form}
          kind={editing.kind}
          gender={editing.gender === "М" || editing.gender === "Ж" ? editing.gender : undefined}
          onPick={(v) => void change(editing, v)}
          onCancel={() => setEditing(null)}
          onNotPatr={() => void change(editing, null)}
          onKeep={(sex, target) => void change(editing, target ?? editing.form, sex, true)}
          askSex={editing.kind === "name" && editing.gender !== "М" && editing.gender !== "Ж"}
          cancelLabel="Не менять"
        />
      )}
    </div>
  );
}

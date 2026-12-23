import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Modal from "./Modal";
import { focusNextField } from "./focus";
import { dismissWarn, report, warn } from "./errors";
import type { Case } from "./CaseHeader";
import { stripPlaceType } from "./names";
import { EntryOrderToggle, useEntryOrder } from "./entryorder";

/**
 * Выгрузка (сборка #39, Роман 30.09.2026).
 *
 * В FAMILIO — в образец Familio (db/export/familio_template.xlsx): листы
 * about, location, РОЖДЕНИЕ, БРАК, СМЕРТЬ. Перед выгрузкой окно: «выгрузить
 * весь приход целиком или выбрать конкретные годы» и карточка «Для Familio»,
 * которая «автоматически переносится на вкладку about». Карточка
 * запоминается — в следующий раз заполнять заново не надо.
 *
 * СПИСОК — своим файлом в шаблон Familio для переписей; какой — выбирают в
 * окне, открытый выбран заранее. Кнопки метрик и списка видны всегда, кнопки
 * Excel нет (Роман 22.12.2026, п. 212; команда `export_excel` осталась).
 *
 * Файл кладётся в папку «Документы/GenMetric» — без окна выбора места:
 * так выгрузку проверяет и сквозная проверка на Windows. Рядом с путём —
 * «Показать в папке».
 */

/** year = null — записи без года (год стал обязательным 22.09). */
type YearCount = { year: number | null; births: number; marriages: number; deaths: number };
type Exported = { path: string; births: number; marriages: number; deaths: number; places: number; persons: number };

/** Карточка «Для Familio» — строки листа about образца. */
export type About = {
  title: string;        // B4 Название справочника
  description: string;  // B7 Описание под названием на сайте
  author: string;       // B9 Кем проведена индексация
  profile: string;      // B10 Ссылка на профиль автора на Familio
  telegram: string;     // B11 Никнейм в Telegram
  isNew: boolean;       // B19 новый справочник / обновление начатого ранее
  previous: string;     // B20 Ссылка на загруженный ранее справочник
  /** B29–B31: согласие с тремя документами Familio (шаблон ver.2026-10c). */
  consent: [boolean, boolean, boolean];
};

/** Документы Familio, с которыми человек соглашается (лист about, строки
 *  29–31 шаблона ver.2026-10c; Роман 12.11.2026, п. 148). */
const CONSENT: { text: string; url: string }[] = [
  { text: "Я ознакомлен(а) и согласен(на) с Пользовательским соглашением сайта familio.org", url: "familio.org/terms" },
  { text: "Я ознакомлен(а) и согласен(на) с Политикой конфиденциальности (обработки персональных данных) сайта familio.org",
    url: "familio.org/privacy" },
  { text: "Даю согласие на распространение моих персональных данных, указанных выше (имя, страница на Familio, Telegram), — чтобы на сайте было видно, кто составил справочник",
    url: "familio.org/personal-data" },
];

const ABOUT_KEY = "familio_about";

function yearsText(years: number[]): string {
  if (!years.length) return "";
  const lo = Math.min(...years), hi = Math.max(...years);
  return lo === hi ? String(lo) : `${lo}-${hi}`;
}

/** Название по умолчанию — как у Романа в «Для familio»: «Метрическая книга
 *  Борисоглебское за 1898 год». */
function defaultTitle(village: string, years: number[]): string {
  const y = yearsText(years);
  // Без приставки типа: «Метрическая книга Балахонка», не «д.Балахонка» (долг п. 75).
  const where = village ? ` ${stripPlaceType(village)}` : "";
  if (!y) return `Метрические книги${where}`;
  return years.length > 1 && y.includes("-")
    ? `Метрические книги${where} за ${y} годы`
    : `Метрическая книга${where} за ${y} год`;
}

/** Дело-список — выгружается своим файлом (спринт К). */
export type OpenList = { id: number; title: string; year: number | null; rows: number };

export default function ExportPanel({ mkCase, lists, openId, mkEmpty }: {
  mkCase: Case | null; lists: OpenList[]; openId: number | null; /** В приходе нет ни одной записи метрических книг. */ mkEmpty: boolean;
}) {
  const [years, setYears] = useState<YearCount[]>([]);
  const [open, setOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [busy, setBusy] = useState<"familio" | "list" | null>(null);
  const [done, setDone] = useState<(Exported & { list?: string }) | null>(null);
  const [byBook, setByBook] = useEntryOrder();

  async function loadYears(): Promise<YearCount[]> {
    const ys = await invoke<YearCount[]>("export_years");
    setYears(ys);
    return ys;
  }

  async function openFamilio() {
    try {
      const ys = await loadYears();
      if (!ys.some((y) => y.births + y.marriages + y.deaths > 0)) {
        warn("Выгружать нечего", "в приходе ещё нет ни одной записи метрических книг");
        return;
      }
      dismissWarn();
      setOpen(true);
    } catch (e) {
      report("Не удалось узнать, какие годы набраны", e);
    }
  }

  /** Выгружаются списки, где есть строки; пустой файл Familio ни к чему. */
  const filled = lists.filter((l) => l.rows > 0);
  /** Выгружать нечего — кнопка неактивна и говорит почему (Олег 23.12.2026, п. 218). */
  const mkWhy = mkEmpty ? "Выгружать нечего: в приходе ещё нет ни одной записи метрических книг" : undefined;
  const listWhy = filled.length ? undefined
    : `Выгружать нечего: ${lists.length ? "в списках прихода ещё нет ни одной строки" : "в приходе ещё нет ни одного списка"}`;
  function openLists() {
    if (!filled.length) {
      warn("Выгружать нечего", lists.length ? "в списках прихода ещё нет ни одной строки" : "в приходе ещё нет ни одного списка");
      return;
    }
    dismissWarn();
    setListOpen(true);
  }

  async function exportFamilio(chosen: number[], about: About) {
    setBusy("familio");
    setDone(null);
    try {
      await invoke("set_setting", { key: ABOUT_KEY, value: JSON.stringify(about) })
        .catch((e) => report("Не удалось запомнить карточку «Для Familio»", e));
      // Все годы — «[]», весь приход: так попадают и записи без года
      // (проверяющий #39: по списку годов они пропадали молча).
      const allYears = years.filter((y) => y.year !== null).length === chosen.length;
      const r = await invoke<Exported>("export_familio", {
        years: allYears ? [] : chosen,
        about: {
          title: about.title, years: yearsText(chosen), min_year: chosen.length ? String(Math.min(...chosen)) : "",
          description: about.description, author: about.author, profile: about.profile,
          telegram: about.telegram, is_new: about.isNew, previous: about.previous,
          consent: about.consent.every(Boolean),
        },
      });
      setOpen(false);
      setDone(r);
    } catch (e) {
      report("Выгрузка в Familio не удалась", e);
    } finally {
      setBusy(null);
    }
  }

  async function exportList(l: OpenList, about: ListAbout) {
    setBusy("list");
    setDone(null);
    try {
      // Автор и ссылки — общие с карточкой метрик; название и согласие — нет.
      await invoke<string | null>("get_setting", { key: ABOUT_KEY })
        .then((v) => {
          const saved = v ? (JSON.parse(v) as Partial<About>) : {};
          return invoke("set_setting", { key: ABOUT_KEY, value: JSON.stringify({
            ...saved, author: about.author, profile: about.profile, telegram: about.telegram }) });
        })
        .catch((e) => report("Не удалось запомнить карточку «Для Familio»", e));
      const r = await invoke<Exported>("list_export_familio", { arch: l.id, about: { ...about, consent: about.consent.every(Boolean) } });
      setListOpen(false);
      setDone({ ...r, list: l.title });
    } catch (e) {
      report("Выгрузка списка в Familio не удалась", e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="exportpanel">
      <h2 className="sub-h2">Выгрузка</h2>
      <p className="hint">
        Файл сохраняется в папку «Документы/GenMetric».
      </p>
      {/* Порядок записей в файле — как выбран в «Набрано» (задача 19). */}
      {mkCase && (
        <p className="exportorder" data-export-order={byBook ? "book" : "input"}>
          Порядок записей: <b>{byBook ? "по книге" : "по вводу"}</b>
          <EntryOrderToggle bare byBook={byBook} onChange={setByBook} />
        </p>
      )}
      <div className="exportbuttons">
        {/* «В файл» (Нинель, слова Романа 23.12.2026, п. 219): «в Familio»
            читалось как отправка на сайт. */}
        <button type="button" className="toggle" data-mk-familio title={mkWhy} disabled={busy !== null || mkEmpty}
                onClick={() => void openFamilio()}>
          {busy === "familio" ? "Выгружаю…" : "Выгрузить МК в файл для Familio"}
        </button>
        {/* Каждый список — своим файлом (Роман 21.12.2026: «это разные справочники»). */}
        <button type="button" className="toggle" data-list-familio title={listWhy}
                disabled={busy !== null || !filled.length} onClick={openLists}>
          {busy === "list" ? "Выгружаю…" : "Выгрузить список в файл для Familio"}
        </button>
      </div>
      {/* Итог — отдельным окном: строку под кнопками «легко пропустить, а
          гиперссылка не всегда удобна для нажатия» (Роман 03.10.2026). */}
      {done && (
        <Modal title="Файл для Familio готов" kind="exported" onClose={() => setDone(null)}>
          <p className="exportdone" data-export-path={done.path}>
            {done.list
              ? <>Файл для Familio готов. Список «{done.list}»: строк {done.persons}, населённых пунктов {done.places}.</>
              : <>Файл для Familio готов: рождений {done.births}, браков {done.marriages}, смертей {done.deaths},
                населённых пунктов {done.places}.</>}
          </p>
          <p className="hint">Файл:</p>
          <p className="path mono">{done.path}</p>
          <div className="modalbar">
            <button type="button" className="primary"
                    onClick={() => invoke("reveal_path", { path: done.path })
                      .catch((e) => report("Не удалось открыть папку", e))}>
              Показать в папке
            </button>
            {/* Фокус — на «ОК»: Enter закрывает окно, рука с клавиатуры не уходит. */}
            <button type="button" className="toggle" data-autofocus
                    onClick={() => setDone(null)}>ОК</button>
          </div>
        </Modal>
      )}
      {listOpen && filled.length > 0 && (
        <ListFamilioDialog lists={filled} openId={openId} author={mkCase?.indexer ?? ""} busy={busy === "list"}
                           onClose={() => setListOpen(false)} onExport={(l, a) => void exportList(l, a)} />
      )}
      {open && (
        <FamilioDialog mkCase={mkCase} years={years} busy={busy === "familio"}
                       byBook={byBook} onOrder={setByBook}
                       onClose={() => setOpen(false)} onExport={(ys, a) => void exportFamilio(ys, a)} />
      )}
    </div>
  );
}

function FamilioDialog({ mkCase, years, busy, byBook, onOrder, onClose, onExport }: {
  mkCase: Case | null; years: YearCount[]; busy: boolean;
  /** Порядок записей — и в самом окне (Роман 27.11.2026, Бэклог р. 3 п. 38:
   *  «Не вижу в окне где написано «Порядок записей: по книге»»). */
  byBook: boolean; onOrder: (on: boolean) => void;
  onClose: () => void; onExport: (years: number[], about: About) => void;
}) {
  const dated = years.filter((y): y is YearCount & { year: number } => y.year !== null);
  const undated = years.find((y) => y.year === null);
  const all = dated.map((y) => y.year);
  const [chosen, setChosen] = useState<number[]>(all);
  const village = mkCase?.village ?? "";
  const [about, setAbout] = useState<About>({
    title: defaultTitle(village, all), description: "", author: mkCase?.indexer ?? "",
    profile: "", telegram: "", isNew: true, previous: "", consent: [false, false, false],
  });
  // Отказ без согласия — внутри окна, у флажков: полоса над формой под окном
  // не видна (проверяющий 13.11.2026).
  const [consentAsk, setConsentAsk] = useState(false);
  // Название по годам — пока его не правили руками.
  const [titleTouched, setTitleTouched] = useState(false);

  useEffect(() => {
    invoke<string | null>("get_setting", { key: ABOUT_KEY })
      .then((v) => {
        if (!v) return;
        const saved = JSON.parse(v) as Partial<About>;
        // Название и описание зависят от годов — из памяти не берутся;
        // автор и ссылки — берутся.
        setAbout((a) => ({
          ...a,
          author: saved.author ?? a.author, profile: saved.profile ?? "",
          telegram: saved.telegram ?? "", isNew: saved.isNew ?? true, previous: saved.previous ?? "",
          // Согласие ставит человек каждый раз — из памяти не берётся
          // (Нинель 30.11.2026, Бэклог р. 3 п. 56).
        }));
      })
      .catch((e) => report("Не удалось прочитать карточку «Для Familio»", e));
  }, []);

  useEffect(() => {
    if (!titleTouched) setAbout((a) => ({ ...a, title: defaultTitle(village, chosen) }));
  }, [chosen.join(","), titleTouched]);

  const toggle = (y: number) =>
    setChosen((c) => (c.includes(y) ? c.filter((v) => v !== y) : [...c, y].sort((a, b) => a - b)));
  const whole = chosen.length === all.length;
  const counts = years.filter((y) => (y.year === null ? whole : chosen.includes(y.year)))
    .reduce((s, y) => ({ b: s.b + y.births, m: s.m + y.marriages, d: s.d + y.deaths }), { b: 0, m: 0, d: 0 });

  function keys(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      focusNextField(e.currentTarget, e.shiftKey && e.key === "Enter" ? -1 : 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusNextField(e.currentTarget, -1);
    }
  }

  const field = (label: string, k: "title" | "description" | "author" | "profile" | "telegram" | "previous",
                 hint?: string, touch?: () => void) => (
    <div className="field">
      <label>{label}</label>
      <div className="fieldbody">
        <input data-field value={about[k]} autoComplete="off" spellCheck={false} onKeyDown={keys}
               onChange={(e) => { touch?.(); setAbout((a) => ({ ...a, [k]: e.target.value })); }} />
        {hint && <div className="fieldhint">{hint}</div>}
      </div>
    </div>
  );

  function submit() {
    if (!chosen.length && all.length) {
      warn("Не выбран ни один год", "отметьте годы или нажмите «Весь приход»");
      return;
    }
    if (!about.title.trim()) {
      warn("Нет названия справочника", "оно пойдёт на лист about — без него Familio файл не примет");
      return;
    }
    if (!about.consent.every(Boolean)) {
      setConsentAsk(true);
      document.querySelector("[data-familio-consent]")?.scrollIntoView({ block: "center" });
      return;
    }
    // Прежний отказ («нет согласия») к выгрузке больше не относится.
    dismissWarn();
    onExport(chosen, { ...about, description: about.description.trim() || about.title });
  }

  return (
    <Modal title="Файл МК для Familio" kind="familio" onClose={onClose}>
      <div className="exportyears">
        <span className="exportlabel">Годы:</span>
        {dated.map((y) => (
          <label key={y.year} className="yearbox" title={`рождений ${y.births}, браков ${y.marriages}, смертей ${y.deaths}`}>
            <input type="checkbox" checked={chosen.includes(y.year)} onChange={() => toggle(y.year)} />
            {y.year}
          </label>
        ))}
        {/* Обе кнопки рядом (Роман 07.10.2026: «чтобы не снимать галочки по
            одной»). */}
        {chosen.length !== all.length && (
          <button type="button" className="linkish" data-years-all onClick={() => setChosen(all)}>Весь приход</button>
        )}
        {chosen.length > 0 && (
          <button type="button" className="linkish" data-years-none onClick={() => setChosen([])}>Снять все</button>
        )}
      </div>
      {undated && (
        <p className="hint">
          Записей без года: {undated.births + undated.marriages + undated.deaths} — выгружаются
          только со всем приходом{whole ? "" : ", сейчас не попадут"}.
        </p>
      )}
      <p className="hint">
        Будет выгружено: рождений {counts.b}, браков {counts.m}, смертей {counts.d}.
      </p>
      <p className="exportorder" data-familio-order={byBook ? "book" : "input"}>
        Порядок записей: <b>{byBook ? "по книге" : "по вводу"}</b>
        <EntryOrderToggle bare byBook={byBook} onChange={onOrder} />
      </p>
      <h3>Для Familio</h3>
      {field("Название", "title", "кратко, но информативно", () => setTitleTouched(true))}
      {field("Описание", "description", "под названием на сайте; пусто — как название")}
      {field("Автор", "author", "кем проведена индексация")}
      {field("Профиль", "profile", "ссылка на вашу страницу на familio.org")}
      {field("Telegram", "telegram", "никнейм со знаком @")}
      <div className="field">
        <label>Справочник</label>
        <div className="fieldbody sexpick">
          <button type="button" className={about.isNew ? "on" : ""}
                  onClick={() => setAbout((a) => ({ ...a, isNew: true }))}>новый</button>
          <button type="button" className={!about.isNew ? "on" : ""}
                  onClick={() => setAbout((a) => ({ ...a, isNew: false }))}>обновление начатого ранее</button>
        </div>
      </div>
      {!about.isNew && field("Прежний справочник", "previous", "ссылка на уже загруженный справочник на familio.org")}
      <p className="hint">Отчества — в современном написании; как в книге — в авторском комментарии.</p>
      <h3>Согласие с документами Familio — обязательно</h3>
      <div className="consent" data-familio-consent>
        {CONSENT.map((c, i) => (
          <label key={c.url} className="consentrow">
            <input type="checkbox" data-consent={i} checked={about.consent[i]}
                   onChange={(e) => setAbout((a) => {
                     const next = [...a.consent] as [boolean, boolean, boolean];
                     next[i] = e.target.checked;
                     return { ...a, consent: next };
                   })} />
            {/* Ссылка открывается в браузере, флажок не трогает (п. 56). Адрес
                берёт Rust по номеру — произвольную ссылку окно не откроет. */}
            <span>{c.text}. <a href={`https://${c.url}`} className="mono" data-consent-link={i} tabIndex={-1}
                               onClick={(e) => {
                                 e.preventDefault();
                                 e.stopPropagation();
                                 invoke("open_familio_doc", { which: i }).catch((err) => report("Не удалось открыть страницу Familio", err));
                               }}>{c.url}</a></span>
          </label>
        ))}
      </div>
      {/* «Выгрузить» недоступна, пока не отмечены согласия, и строка под
          флажками говорит почему (Нинель 27.11.2026, Бэклог р. 3 п. 39:
          «кнопка Выгрузить доступна для клика, но ничего не делает»). */}
      {!about.consent.every(Boolean) && (
        <p className={consentAsk ? "reviewbusy" : "hint"} data-consent-missing>
          Отметьте все три согласия — без них Familio файл не примет, и кнопка «Выгрузить» недоступна.
        </p>
      )}
      <div className="modalbar">
        <button type="button" className="primary" disabled={busy || !about.consent.every(Boolean)} onClick={submit}>
          {busy ? "Выгружаю…" : "Выгрузить"}
        </button>
        <button type="button" className="toggle" onClick={onClose}>Отмена (Esc)</button>
      </div>
    </Modal>
  );
}

/** Карточка «Для Familio» списка — строки листа about шаблона переписей. */
type ListAbout = {
  title: string; description: string; author: string; profile: string; telegram: string;
  consent: [boolean, boolean, boolean];
};

/** Окно выгрузки списка (спринт К): как у метрик, без годов и «обновления». */
function ListFamilioDialog({ lists, openId, author, busy, onClose, onExport }: {
  lists: OpenList[]; openId: number | null; author: string; busy: boolean; onClose: () => void;
  onExport: (list: OpenList, about: ListAbout) => void;
}) {
  // Открытый список выбран заранее; открыт другой вид дела — первый.
  const [id, setId] = useState((lists.find((l) => l.id === openId) ?? lists[0]).id);
  const list = lists.find((l) => l.id === id) ?? lists[0];
  /** Другой список — и название справочника его, пока не поправили руками. */
  function choose(next: number) {
    const to = lists.find((l) => l.id === next);
    if (!to) return;
    setAbout((a) => ({ ...a, title: a.title === list.title ? to.title : a.title }));
    setId(next);
  }
  const [about, setAbout] = useState<ListAbout>({
    title: list.title, description: "", author, profile: "", telegram: "", consent: [false, false, false],
  });
  const [consentAsk, setConsentAsk] = useState(false);
  useEffect(() => {
    invoke<string | null>("get_setting", { key: ABOUT_KEY })
      .then((v) => {
        if (!v) return;
        const saved = JSON.parse(v) as Partial<About>;
        setAbout((a) => ({ ...a, author: saved.author ?? a.author, profile: saved.profile ?? "", telegram: saved.telegram ?? "" }));
      })
      .catch((e) => report("Не удалось прочитать карточку «Для Familio»", e));
  }, []);
  function keys(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      focusNextField(e.currentTarget, e.shiftKey && e.key === "Enter" ? -1 : 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusNextField(e.currentTarget, -1);
    }
  }
  const field = (label: string, k: "title" | "description" | "author" | "profile" | "telegram", hint?: string) => (
    <div className="field">
      <label>{label}</label>
      <div className="fieldbody">
        <input data-field value={about[k]} autoComplete="off" spellCheck={false} onKeyDown={keys}
               onChange={(e) => setAbout((a) => ({ ...a, [k]: e.target.value }))} />
        {hint && <div className="fieldhint">{hint}</div>}
      </div>
    </div>
  );
  const agreed = about.consent.every(Boolean);
  function submit() {
    if (!about.title.trim()) {
      warn("Нет названия справочника", "оно пойдёт на лист about — без него Familio файл не примет");
      return;
    }
    if (!agreed) {
      setConsentAsk(true);
      return;
    }
    dismissWarn();
    onExport(list, { ...about, description: about.description.trim() || about.title });
  }
  return (
    <Modal title="Файл списка для Familio" kind="list-familio" onClose={onClose}>
      <p className="hint">
        Отдельным файлом по образцу Familio для переписей. Свои колонки списка — новыми колонками справа.
      </p>
      <div className="field">
        <label>Список</label>
        <div className="fieldbody">
          <select data-field data-list-pick value={id} onChange={(e) => choose(Number(e.target.value))}>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}{l.year && !l.title.includes(String(l.year)) ? `, ${l.year} год` : ""} — строк {l.rows}
              </option>
            ))}
          </select>
        </div>
      </div>
      <h3>Для Familio</h3>
      {field("Название", "title", "кратко, но информативно")}
      {field("Описание", "description", "под названием на сайте; пусто — как название")}
      {field("Автор", "author", "кем проведена индексация")}
      {field("Профиль", "profile", "ссылка на вашу страницу на familio.org")}
      {field("Telegram", "telegram", "никнейм со знаком @")}
      <h3>Согласие с документами Familio — обязательно</h3>
      <div className="consent" data-familio-consent>
        {CONSENT.map((c, i) => (
          <label key={c.url} className="consentrow">
            <input type="checkbox" data-consent={i} checked={about.consent[i]}
                   onChange={(e) => setAbout((a) => {
                     const next = [...a.consent] as [boolean, boolean, boolean];
                     next[i] = e.target.checked;
                     return { ...a, consent: next };
                   })} />
            <span>{c.text}. <a href={`https://${c.url}`} className="mono" data-consent-link={i} tabIndex={-1}
                               onClick={(e) => {
                                 e.preventDefault();
                                 e.stopPropagation();
                                 invoke("open_familio_doc", { which: i }).catch((err) => report("Не удалось открыть страницу Familio", err));
                               }}>{c.url}</a></span>
          </label>
        ))}
      </div>
      {!agreed && (
        <p className={consentAsk ? "reviewbusy" : "hint"} data-consent-missing>
          Отметьте все три согласия — без них Familio файл не примет, и кнопка «Выгрузить» недоступна.
        </p>
      )}
      <div className="modalbar">
        <button type="button" className="primary" disabled={busy || !agreed} onClick={submit}>
          {busy ? "Выгружаю…" : "Выгрузить"}
        </button>
        <button type="button" className="toggle" onClick={onClose}>Отмена (Esc)</button>
      </div>
    </Modal>
  );
}

import { scrollInList } from "./focus";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Modal from "./Modal";
import { report } from "./errors";

/**
 * Окно сверки имени (или отчества) со справочником.
 *
 * Проект заказчика целиком, 23.09.2026: «должно открыться окно, в котором
 * будет написано „Какому имени из базы соответствует имя Пискарь“ и
 * выпадающий список с именами, где на первых местах будут имена, похожие
 * на Пискарь, например Кесарь. Пользователь выбирает имя и нажимает кнопку
 * „Запомнить“ в этом окне. Имя в поле „ИОФ“ меняется на Кесарь, а в
 * примечании автоматически появляется надпись: „Имя в документе: Пискарь“.
 * Такой же принцип и с отчеством».
 *
 * Пока поле поиска пусто — похожие (расстояние Дамерау — Левенштейна,
 * similar_names). Набор в поле — обычный поиск по началу слова, по полу.
 * Кнопки «Новое имя» нет намеренно — Роман 24.09.2026: «у пользователя не
 * должно быть возможности добавить в справочник новое имя, имена должны
 * быть универсализированы под каноничное написание». Esc — назад в поле,
 * поправить набор.
 */
type Props = {
  word: string;
  kind: "name" | "patr";
  gender?: "М" | "Ж";
  onPick: (value: string) => void;
  onCancel: () => void;
  /** «Это не отчество» — запомнить и больше не спрашивать. */
  onNotPatr?: () => void;
  /** «Оставить как в книге» (Бэклог р. 3 п. 116, Роман 14.12.2026): слово
   *  остаётся как написано; окно больше не спросит. `target` — словарное
   *  имя, к которому слово отнесли (п. 140, 15.12.2026), null — ни к какому. */
  onKeep?: (sex: "М" | "Ж" | null, target: string | null) => void;
  /** Пол не задан ролью (ребёнок, умерший, восприемник; Роман 14.12.2026,
   *  п. 120): «Оставить как в книге» сначала спрашивает пол — программа его
   *  не угадывает. */
  askSex?: boolean;
  /** Подпись кнопки отмены: из «Запомненных написаний» набора нет. */
  cancelLabel?: string;
};

/** note — «Фетис — простонародная форма» у документального имени (спека
 *  2026-12-03-dokumentalnye-imena): оно первым среди похожих. */
type Row = { value: string; gender: string | null; note?: string };

export default function NameResolve({ word, kind, gender, onPick, onCancel, onNotPatr, onKeep, askSex, cancelLabel }: Props) {
  const [sexAsked, setSexAsked] = useState(false);
  /** «Отнести к имени» после «Оставить как в книге» (п. 140): пол уже выбран
   *  (или не нужен) — `sex`; undefined — вопроса ещё нет. */
  const [relate, setRelate] = useState<{ sex: "М" | "Ж" | null } | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [similar, setSimilar] = useState<Row[]>([]);
  const [found, setFound] = useState<Row[]>([]);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const what = kind === "patr" ? "отчеству" : "имени";

  useEffect(() => {
    invoke<Row[]>("similar_names", { text: word, kind, gender: gender ?? null, limit: 12 })
      .then((rows) => { setSimilar(rows); setActive(0); })
      .catch((e) => report("Не удалось найти похожие имена", e));
  }, [word, kind, gender]);

  useEffect(() => {
    const q = query.trim();
    // На шаге «отнести» строка заранее не выбрана: Enter по первой
    // похожей запоминал чужое имя («Говно» → «Гонор», п. 142; ревьюер 15.12.2026).
    if (!q) { setFound([]); setActive(relate ? -1 : 0); return; }
    const mine = ++seq.current;
    // Только словарь: обычная подсказка (suggest) мешает словарь с набранным
    // и с архивом Excel, а цель соответствия обязана быть словарным именем.
    invoke<Row[]>("dict_search", { prefix: q, kind, gender: gender ?? null, limit: 12 })
      .then((rows) => {
        if (mine !== seq.current) return;
        setFound(rows);
        setActive(relate ? -1 : 0);
      })
      .catch((e) => report("Не удалось найти имена", e));
  }, [query, kind, gender]);

  const list = query.trim() ? found : similar;
  /** «Оставить как в книге», пол известен — спросить, к какому имени отнести. */
  function keep(sex: "М" | "Ж" | null) {
    if (!onKeep) return;
    // Шаг «отнести» — всегда: похожих нет, а нужное имя находится поиском.
    setRelate({ sex });
    setActive(-1);
  }

  /** Шаг «Отнести к имени» (п. 140): список окна и поиск в нём выбирают,
   *  к какому словарному имени отнести слово, — не заменяют его. */
  const shown = relate ? list.filter((r) => !relate.sex || !r.gender || r.gender === relate.sex) : list;
  function choose(value: string) {
    if (relate && onKeep) onKeep(relate.sex, value);
    else onPick(value);
  }
  /** Esc на шаге «отнести» — назад к выбору, ничего не запомнив. */
  function back() {
    setRelate(undefined);
    setSexAsked(false);
    setQuery("");
    setActive(0);
  }
  function pick() {
    if (shown[active]) choose(shown[active].value);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (shown.length) setActive((i) => (i + 1) % shown.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (shown.length) setActive((i) => (i < 0 ? shown.length - 1 : (i - 1 + shown.length) % shown.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Ctrl+Enter — не выбор: он подставлял первое похожее, а следующий
      // Ctrl+Enter сохранял запись с ним (Роман 24.09.2026).
      if (!e.ctrlKey && !e.metaKey) pick();
    }
  }

  return (
    <Modal title={relate ? `К какому ${what} отнести «${word}»?` : `Какому ${what} из справочника соответствует «${word}»?`}
           kind={`resolve-${kind}`} onClose={relate ? back : onCancel}>
      <p className="hint">
        {relate
          ? `«${word}» останется в записи как в книге. В «Поиске» оно объединится с выбранным ${kind === "patr" ? "отчеством" : "именем"}, а если нажать «Ни к какому» — ни с каким.`
          : kind === "patr"
          ? "Отчества с таким написанием в справочнике нет. Выберите, какое имелось в виду, — в записи останется пометка, как было в документе."
          : "Имени с таким написанием в справочнике нет. Выберите, какое имелось в виду, — в записи останется пометка «Имя в документе», и в следующий раз программа подставит его сама."}
      </p>
      <div className="field">
        <label>Поиск</label>
        <div className="fieldbody">
          <input
            data-field
            value={query}
            placeholder={list.length ? "начните набирать, чтобы искать по началу" : "похожих нет — наберите имя"}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      <ul className="suggest static resolve">
        {shown.length === 0 && <li className="empty">ничего не найдено</li>}
        {shown.map((r, i) => (
          <li
            key={r.value}
            ref={i === active ? scrollInList : undefined}
            className={i === active ? "active" : ""}
            data-resolve-row={r.value}
            onMouseDown={(e) => { e.preventDefault(); setActive(i); choose(r.value); }}
          >
            <span className="val">
              {r.value}
              {r.note && <span className="sub docnote" data-doc-note>{r.note}</span>}
            </span>
            {r.gender && <span className="tier">{r.gender}</span>}
            {!query.trim() && !r.note && <span className="tier t4">похоже</span>}
          </li>
        ))}
      </ul>
      {sexAsked && !relate && onKeep && (
        <div className="field sexline" data-keep-sex>
          <label>Пол</label>
          <div className="fieldbody sexpick ask">
            <button type="button" autoFocus data-keep-sex-m onClick={() => keep("М")}>мужской</button>
            <button type="button" data-keep-sex-f onClick={() => keep("Ж")}>женский</button>
            <span className="fieldhint">«{word}» останется как в книге — выберите пол</span>
          </div>
        </div>
      )}
      <div className="modalbar" data-keep-relate={relate ? "" : undefined}>
        <button type="button" className={relate && !shown.length ? "toggle" : "primary"} disabled={!shown[active]} onClick={pick}>
          {relate ? "Отнести" : "Запомнить"}
        </button>
        {/* Обычная кнопка в ряду, а без похожих — главная: длинную строку над
            кнопками приняли за предупреждение (Надежда 27.12.2026, п. 251). */}
        {relate && onKeep && (
          <button type="button" className={shown.length ? "toggle" : "primary"} data-keep-relate-none
                  onClick={() => onKeep(relate.sex, null)}>
            Ни к какому
          </button>
        )}
        {onKeep && !sexAsked && !relate && (
          <button type="button" className="toggle" data-keep-as-is
                  onClick={() => (askSex ? setSexAsked(true) : keep(null))}>
            Оставить как в книге
          </button>
        )}
        {kind === "patr" && (
          <button type="button" className="toggle" onClick={onNotPatr ?? onCancel}>
            Это не отчество
          </button>
        )}
        <button type="button" className="toggle" onClick={relate ? back : onCancel}>
          {relate ? "Назад" : cancelLabel ?? "Исправить набор"} (Esc)
        </button>
      </div>
    </Modal>
  );
}

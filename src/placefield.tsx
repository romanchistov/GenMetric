import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import PlaceCard, { lastPlace, type LastPlace, type LastPlaceReply, type PlaceInfo, type Similar } from "./PlaceCard";
import Suggest from "./Suggest";
import { focusNextField } from "./focus";
import { report } from "./errors";
import { notPlace, placeCase } from "./names";
import { placeTypes } from "./placetypes";

/** Событие окна: пункт переименован в карточке; слушают все формы. */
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

/** Проверка пункта, начатая уходом из поля; true — открылась карточка. */
let checking: Promise<boolean> | null = null;
let waiting = false;

/**
 * Перед сохранением: Ctrl+Enter прямо из поля с новым пунктом. Ответ о пункте
 * приходил после сохранения, и карточка вставала над следующей записью — её
 * «Сохранить» писало туда чужой пункт (агенты 24.12.2026). true — сначала
 * карточка, не сохранять; повторное нажатие, пока ждём, — тоже не сохранять.
 */
export async function placeCardFirst(): Promise<boolean> {
  if (waiting) return true;
  if (!checking) return false;
  waiting = true;
  try { return await checking; } finally { waiting = false; }
}

type CardOptions = {
  value: string;
  set: (name: string) => void;
  /** Губерния и уезд дела — в карточку нового пункта. */
  defaults?: { guberniya: string; uyezd: string };
  onRenamed?: (oldName: string, newName: string) => void;
};

/**
 * Карточка населённого пункта у поля НП — одна на метрические формы и список
 * (Олег 23.12.2026, п. 225: в списке новый пункт не заводился). Открывается
 * по уходу из поля с неизвестным пунктом и по слову «карточка». После
 * «Исправить название» (Esc) не открывается снова, пока название не изменится.
 */
export function usePlaceCard({ value, set, defaults, onRenamed }: CardOptions): {
  ref: RefObject<HTMLInputElement>;
  check: (name: string, related: EventTarget | null, typed: boolean) => Promise<void>;
  open: () => Promise<void>;
  card: ReactNode;
} {
  const [placeCard, setPlaceCard] = useState<{ name: string; similar: Similar[]; existing?: PlaceInfo;
                                                lastVolost?: string; last?: LastPlace; twin?: boolean } | null>(null);
  const placeSkip = useRef(false);
  useEffect(() => { placeSkip.current = false; }, [value]);
  const placeRef = useRef<HTMLInputElement>(null);
  const placeNow = useRef(value);
  placeNow.current = value;

  async function checkPlace(name: string, related: EventTarget | null, typed: boolean) {
    const before = checking;
    const mine = checkNow(name, related, typed).then(async (opened) => (await before) || opened);
    checking = mine;
    try { await mine; } finally { if (checking === mine) checking = null; }
  }

  async function checkNow(name: string, related: EventTarget | null, typed: boolean): Promise<boolean> {
    const text = name.trim();
    // Не при потере фокуса окном и не поверх другого окна — см. IofField.
    if ((related === null && !document.hasFocus()) || document.querySelector(".modal")) return false;
    if (!text || placeSkip.current || placeCard) return false;
    try {
      const r = await invoke<{ known: boolean; canonical?: string | null; similar: Similar[] } & LastPlaceReply>("place_check", { name: text });
      // Известный пункт набран по-своему («заборье (нежитино)») — в поле
      // встаёт написание справочника: иначе в память персон легло бы
      // набранное, и подсказка разошлась бы с пунктом. Только набранное в
      // этот заход в поле: проход по старой записи её не меняет.
      if (r.known && typed && r.canonical && r.canonical !== text && placeNow.current.trim() === text)
        set(r.canonical);
      // Пока ждали ответ, поле могло измениться — карточка на прежнее не нужна.
      if (r.known || placeNow.current.trim() !== text || document.querySelector(".modal")) return false;
      // Форма уже скрыта (ушли на другую вкладку) — карточку не показывать.
      if (placeRef.current?.offsetParent == null) return false;
      setPlaceCard({ name: text, similar: r.similar, lastVolost: r.last_volost, last: lastPlace(r) });
      return true;
    } catch (e) {
      report(`Не удалось проверить населённый пункт «${text}»`, e);
      return false;
    }
  }

  /** «Карточка» у поля НП: известный пункт — на правку, иначе обычный путь. */
  async function openPlaceCard() {
    const text = value.trim();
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
    set(name);
    const el = placeRef.current;
    if (el) setTimeout(() => focusNextField(el), 0);
  }

  function placeCancel() {
    placeSkip.current = true;
    setPlaceCard(null);
    const el = placeRef.current;
    if (el) setTimeout(() => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 0);
  }

  /** Название сменилось: этой форме и всем остальным разом — рождения и браки
   *  живут рядом, и недонабранная запись в другой форме со старым названием
   *  при сохранении завела бы пункт заново (проверяющий 25.09.2026). */
  function renamed(oldName: string, newName: string) {
    onRenamed?.(oldName, newName);
    window.dispatchEvent(new CustomEvent(PLACE_RENAMED, { detail: { oldName, newName } }));
  }

  const card = placeCard && (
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
      defaults={defaults ?? { guberniya: "", uyezd: "" }}
      onPick={placeDone}
      onSaved={(saved) => {
        const old = placeCard.existing?.name;
        if (old && old !== saved) renamed(old, saved);
        placeDone(saved);
      }}
      onMerged={(kept, dropped) => {
        // Ушедший пункт мог стоять в любой открытой форме — как при
        // переименовании, все формы получают оставшийся.
        renamed(dropped, kept);
        placeDone(kept);
      }}
      onCancel={placeCancel}
    />
  );
  return { ref: placeRef, check: checkPlace, open: openPlaceCard, card };
}

/** Поле населённого пункта с карточкой — для списка; `lock` — замок колонки. */
export function PlaceField({ label, lock, ...options }: CardOptions & {
  label: string; lock?: { on: boolean; toggle: () => void };
}) {
  const { ref, check, open, card } = usePlaceCard({
    ...options,
    // Закрытое поле выбор в карточке не меняет; переименование придёт событием.
    set: lock?.on ? () => {} : options.set,
  });
  return (
    <>
      <Suggest
        ref={ref}
        label={label}
        kind="place"
        value={options.value}
        onChange={options.set}
        // Заглавная буква, кроме названий с типа пункта (Роман 07.10.2026).
        fix={(text, final) => placeCase(text, placeTypes(), final)}
        onLeave={(v, related, typed) => { if (!lock?.on && !notPlace(v)) void check(v, related, typed); }}
        action={{ label: "карточка", onClick: () => void open() }}
        lock={lock}
      />
      {card}
    </>
  );
}

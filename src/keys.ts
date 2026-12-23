/**
 * Клавиши с учётом Mac (Роман 12.11.2026, пп. 141, 142, функция 5).
 *
 * На Mac подсказки — маковскими значками: ⌘ вместо Ctrl, ⌥ вместо Alt.
 * Листать скан Alt+PageDown на Mac нечем (клавиши PageDown нет, Fn+⌥+↓
 * программа не получала) — там листают ⌘+] и ⌘+[ (по коду клавиши: в
 * русской раскладке это «ъ» и «х»).
 */

export const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Сохранить запись. */
export const SAVE_KEY = MAC ? "⌘+Enter" : "Ctrl+Enter";
/** Свой поиск персоны. */
export const FIND_KEY = MAC ? "⌘+F" : "Ctrl+F";
/** Следующий и предыдущий разворот скана. */
export const NEXT_SHEET_KEY = MAC ? "⌘+]" : "Alt+PageDown";
export const PREV_SHEET_KEY = MAC ? "⌘+[" : "Alt+PageUp";
/** Двигать лист скана. */
export const PAN_KEY = MAC ? "⌥+стрелки" : "Alt+стрелки";
/** Крупнее и мельче (п. 50, Олег 30.11.2026). */
export const ZOOM_KEY = MAC ? "⌘+«=» и ⌘+«−»" : "Alt+плюс и Alt+минус";

/** Подправить строку в рамке скана (Олег 23.12.2026). На Mac Ctrl+↑ занят системой. */
export const ROW_KEY = MAC ? "⌘+↑ и ⌘+↓" : "Ctrl+↑ и Ctrl+↓";

/** Рамка строки: 1 — к строке ниже, −1 — выше, 0 — не она. */
export function rowStep(e: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "key">, mac = MAC): -1 | 0 | 1 {
  if (e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return 0;
  return e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
}

/** Масштаб скана с клавиатуры (п. 50, Олег 30.11.2026: «"Alt+[плюс]" и
 *  "Alt+[минус]" на цифровой клаве масштаб больше меньше»): 1 — крупнее,
 *  −1 — мельче, 0 — не масштаб. По коду клавиши: цифровая клавиатура и, на
 *  Windows, «=»/«-» основного ряда (на ноутбуке цифровой нет). На Mac ⌥+«-»
 *  и ⌥+«=» набирают «–» и «≠» — их полю оставляем (ревьюер 01.12.2026). */
export function zoomStep(e: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "code">, mac = MAC): -1 | 0 | 1 {
  // Mac — ⌘+«=» и ⌘+«−» (п. 77, Нинель 03.12.2026: на ноутбуке цифровой
  // клавиатуры нет, ⌥+плюс не работал; сочетание её устроило).
  if (mac && e.metaKey && !e.altKey && !e.ctrlKey) {
    if (e.code === "Equal" || e.code === "NumpadAdd") return 1;
    if (e.code === "Minus" || e.code === "NumpadSubtract") return -1;
    return 0;
  }
  if (!e.altKey || e.ctrlKey || e.metaKey) return 0;
  if (e.code === "NumpadAdd" || (!mac && e.code === "Equal")) return 1;
  if (e.code === "NumpadSubtract" || (!mac && e.code === "Minus")) return -1;
  return 0;
}

/** Листание скана с клавиатуры: 1 — дальше, −1 — назад, 0 — не листание.
 *  Alt+PageDown/PageUp — везде; ⌘+] и ⌘+[ — на Mac (и Ctrl+] / Ctrl+[ —
 *  на случай Mac с клавиатурой Windows). */
export function sheetStep(e: KeyboardEvent): -1 | 0 | 1 {
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (e.key === "PageDown") return 1;
    if (e.key === "PageUp") return -1;
  }
  if (MAC && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
    if (e.code === "BracketRight") return 1;
    if (e.code === "BracketLeft") return -1;
  }
  return 0;
}

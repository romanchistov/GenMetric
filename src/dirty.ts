/**
 * Несохранённое в формах — для смены прихода (спека 2026-10-02, п. 1.4).
 *
 * Смена прихода перечитывает окно целиком, и набранная, но не сохранённая
 * запись пропала бы молча. Формы отмечают здесь, что в них что-то набрано
 * или открыта запись на правку; окно «Приходы» перед сменой спрашивает.
 */
const dirty = new Map<string, boolean>();

export function setDirty(form: string, value: boolean): void {
  dirty.set(form, value);
}

/** Названия форм, где есть несохранённое. */
export function dirtyForms(): string[] {
  return [...dirty].filter(([, v]) => v).map(([k]) => k);
}

/**
 * «Очистить» прямо в отказе окна «Приходы» (Роман 03.11.2026: «добавить
 * кнопку „Очистить“…, которая одним кликом очистит несохраненные поля в форме
 * и сразу разблокирует смену/создание прихода»). Форма отдаёт сюда, как себя
 * очистить: новая запись — как «следующая», правка — как «Отменить» (запись
 * в базе не тронута).
 */
/** `next` — Ctrl+N (п. 112): «как следующая без сохранения» — то, что
 *  форма сама переносит в следующую запись (колонки «повторять» у
 *  «Списка»), остаётся; смена прихода чистит всё (ревьюер 15.12.2026). */
const clearers = new Map<string, (next?: boolean) => void>();

export function setClearer(form: string, clear: ((next?: boolean) => void) | null): void {
  if (clear) clearers.set(form, clear);
  else clearers.delete(form);
}

/** Очищает одну форму (Ctrl+N, п. 112). */
export function clearForm(form: string): void {
  clearers.get(form)?.(true);
}

/** Очищает формы с несохранённым. `next` — как «следующая»: повторяемые поля
 *  и поля под замком остаются (Олег 30.12.2026, п. 278); без него — всё, для
 *  смены прихода. */
export function clearDirtyForms(next = false): void {
  for (const form of dirtyForms()) clearers.get(form)?.(next);
}

/**
 * После правки записи, открытой из «Списка на сверку…», — снова список, на
 * том же месте (Мария, Бэклог р. 3 п. 110, спека
 * 2026-12-15-sverka-snova-spisok). «Сохранить», «Отменить» (и Esc),
 * «Удалить запись» у такой записи возвращают на «Дела» и открывают окно
 * сверки с прежними раскрытыми группами, «сделанными» и прокруткой.
 *
 * Возврата нет, если запись открыли не из сверки (поиск, «Набрано», «Найти
 * и заменить») и если форму очистила сама программа («Очистить» в отказе
 * окна «Приходы»).
 */

/** Где стоял список, когда открыли запись. */
export type ReviewPlace = { showDone: boolean; groups: string[]; scroll: number };

/** Событие окна: правка кончилась — открыть сверку снова. */
export const REVIEW_BACK = "genmetric-review-back";

let waiting: { id: number; place: ReviewPlace } | null = null;

/** Запись `id` открыта из сверки — после её правки вернуться туда. */
export function openedFromReview(id: number, place: ReviewPlace): void {
  waiting = { id, place };
}

/** Запись открыта не из сверки или форму очищает программа — не возвращаться. */
export function notFromReview(): void {
  waiting = null;
}

/** Форма закончила правку записи `id` (сохранила, отменила, удалила). */
export function editEnded(id: number | null): void {
  if (!waiting || id === null || waiting.id !== id) return;
  const place = waiting.place;
  waiting = null;
  window.dispatchEvent(new CustomEvent<ReviewPlace>(REVIEW_BACK, { detail: place }));
}

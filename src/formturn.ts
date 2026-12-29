import { createContext, useCallback, useMemo, useRef, useState } from "react";
import type { Turn } from "./staleguard";

/**
 * Заход формы (Олег 29.12.2026, п. 271): «Сохранить и следующая» и открытие
 * записи меняют в форме всех людей сразу. Ответ разбора имени или звания,
 * ушедший за прежним человеком и вернувшийся до перерисовки, клал его в новую
 * запись — у матери так было 14.12 (`staleguard.ts`), у остальных осталось.
 * Блок персоны и поле ИОФ отбрасывают ответы прежнего захода сами (`isLate`):
 * новому блоку в форме защита достаётся без отдельной строки. Причт общий и
 * переходит в следующую запись — ему захода нет (`ClergyBlock`).
 */
export const FormTurn = createContext<Turn | null>(null);

/** `nextTurn` — первой строкой очистки формы и перед укладкой открытой записи:
 *  тем же ходом, что и смена людей. */
export function useFormTurn(): [Turn, () => void] {
  const now = useRef(0);
  const [shown, setShown] = useState(0);
  const turn = useMemo(() => ({ shown, now }), [shown]);
  const nextTurn = useCallback(() => { now.current += 1; setShown(now.current); }, []);
  return [turn, nextTurn];
}

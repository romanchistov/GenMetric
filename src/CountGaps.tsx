/**
 * «Счёт не сходится» под заголовком «Набрано» (Данила 28.12.2026, п. 258):
 * «Мальчики: нет № 57, дважды № 58». Всё сходится — строки нет. Только
 * подсказка: ошибка бывает и в самой книге. Правила — `countGaps`.
 */
import { useMemo, useRef } from "react";
import { countGaps, type Counted, type Sex } from "./count";

export default function CountGaps({ saved, who, onOpen }: {
  saved: (Counted & { id: number; book?: number })[];
  /** Слова рядов; нет — ряд один (браки). */
  who?: Record<Sex, string>;
  onOpen: (id: number) => void;
}) {
  const rows = useMemo(() => countGaps(saved, !who), [saved]);
  /** Повторный номер открывает свои записи по очереди. */
  const turn = useRef<Record<string, number>>({});
  if (rows.length === 0) return null;
  return (
    <p className="countgaps" data-count-gaps>
      {rows.map((r) => (
        <span key={r.who ?? "все"}>
          {r.who && who ? who[r.who] : "Счёт"}:{" "}
          {r.gaps.map((g, i) => (
            <span key={g.text}>
              {i > 0 && ", "}
              <button type="button" className="linkish"
                      title={g.open.length > 1 ? "Открыть записи с этим номером — по очереди" : "Открыть запись перед пропуском"}
                      onClick={() => {
                        const key = `${r.who}|${g.text}`, n = turn.current[key] ?? 0;
                        turn.current[key] = n + 1;
                        onOpen(g.open[n % g.open.length]);
                      }}>{g.text}</button>
            </span>
          ))}
          {r.more > 0 && ` и ещё ${r.more}`}
        </span>
      ))}
    </p>
  );
}

import { useEffect, useState } from "react";
import Modal from "./Modal";
import { report } from "./errors";

/**
 * Вопрос «да / нет» своим окном вместо `window.confirm` (Бэклог р. 3 п. 94,
 * Нинель 10.12.2026). В окне Tauri на macOS `window.confirm` идёт через
 * плагин dialog, а разрешений `dialog:*` у страницы нет и быть не должно
 * (окно выбора папки открывает Rust) — вопрос падал «Непредвиденной
 * ошибкой» «plugin:dialog|confirm not allowed by ACL». На Windows WebView2
 * показывает свой вопрос, поэтому там поломки не было видно.
 *
 * `ask(...)` возвращает обещание: да — true, отмена, Esc, щелчок мимо —
 * false. Курсор в окне — на «Отмена»: привычный Enter ничего не делает
 * необратимого. Окно рисует `AskHost` — он стоит в корне каждого окна
 * программы (`Root.tsx`). `window.confirm` в `src/` запрещён проверкой
 * инцидента.
 */
type Question = { text: string; yes: string; danger: boolean; done: (v: boolean) => void; back: Element | null; box: Element | null };

let show: ((q: Question) => void) | null = null;

export function ask(text: string, opts: { yes?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((done) => {
    if (!show) {
      // Окно без AskHost: молчаливое «нет» выглядело бы как кнопка, которая
      // ничего не делает (ревьюер 11.12.2026).
      report("Не удалось задать вопрос", new Error("нет окна вопроса (AskHost)"));
      done(false);
      return;
    }
    const back = document.activeElement;
    show({ text, yes: opts.yes ?? "Да", danger: opts.danger ?? false, done, back, box: back?.closest(".modal") ?? null });
  });
}

export function AskHost() {
  const [q, setQ] = useState<Question | null>(null);
  useEffect(() => {
    show = (next) => setQ((prev) => { prev?.done(false); return next; });
    return () => { show = null; };
  }, []);
  if (!q) return null;
  // Курсор — туда, где был до вопроса, как у `window.confirm` (ревьюер
  // 11.12.2026: иначе Esc не закрывал окно «Колонки…» под вопросом).
  const answer = (v: boolean) => {
    setQ(null);
    // Кнопки уже нет («Убрать колонку» убрала свою строку) — в окно под
    // вопросом, иначе Esc его не закроет (ревьюер 11.12.2026).
    setTimeout(() => {
      const to = [q.back, q.box].find((el) => el instanceof HTMLElement && el.isConnected);
      (to as HTMLElement | undefined)?.focus();
    }, 0);
    q.done(v);
  };
  return (
    <Modal title="Вопрос" kind="ask" onClose={() => answer(false)}>
      {q.text.split("\n\n").map((p, i) => <p key={i}>{p}</p>)}
      <div className="modalbar">
        <button type="button" className={q.danger ? "danger" : "primary"} data-ask-yes onClick={() => answer(true)}>{q.yes}</button>
        <button type="button" className="toggle" data-autofocus data-ask-no onClick={() => answer(false)}>Отмена (Esc)</button>
      </div>
    </Modal>
  );
}

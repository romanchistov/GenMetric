import { useEffect, useRef, type RefObject } from "react";
import { ask } from "./ask";

/**
 * Esc = «Отменить» у записи на правке (Андрей, Бэклог р. 3 п. 109, Роман
 * 14.12.2026). Esc по-прежнему сначала закрывает то, что открыто: окно,
 * список подсказки, меню имени файла скана, номер кадра. Только если
 * закрывать нечего, он отменяет правку; правку уже меняли — сначала вопрос.
 *
 * «Меняли» — по снимку полей формы в момент открытия записи: все поля трёх
 * форм разом, без перечня (новое поле формы учтётся само).
 */
export function formSnapshot(root: HTMLElement | null): string {
  if (!root) return "";
  return Array.from(root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea"))
    .filter((el) => !el.closest(".modal"))
    .map((el) => (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? String(el.checked) : el.value))
    .join("\u0001");
}

/** Открыто ли что-то, что Esc закрывает сам. Слушаем на перехвате — список
 *  подсказки ещё на экране (как «Поиск», SearchScreen.tsx). */
function escTaken(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (t?.closest?.("[data-scan-no], [data-scan-sub]")) return true;
  return !!document.querySelector(".modal, [data-scan-file-items]")
    || Array.from(document.querySelectorAll<HTMLElement>("ul.suggest:not(.static)")).some((u) => u.offsetParent !== null && u.querySelector("li"));
}

export function useEscCancel(root: RefObject<HTMLElement | null>, editingId: number | null, cancel: () => void): void {
  const snap = useRef<string | null>(null);
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    snap.current = null;
    if (editingId === null) return;
    // Поля записи встают в той же перерисовке, что и номер правки; снимок —
    // после неё (и после запоздавших подстановок разбора).
    const t = window.setTimeout(() => { snap.current = formSnapshot(root.current); }, 400);
    return () => window.clearTimeout(t);
  }, [editingId, root]);
  useEffect(() => {
    if (editingId === null) return;
    let asking = false;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || asking || e.defaultPrevented) return;
      const el = root.current;
      // Три формы живут в окне сразу — только видимая.
      if (!el || el.offsetParent === null || escTaken(e)) return;
      e.preventDefault();
      // Снимка ещё нет (Esc в первые доли секунды) — меняли ли, неизвестно:
      // спросить, а не отменить молча (сборка ветки 14.12.2026).
      const changed = snap.current === null || snap.current !== formSnapshot(el);
      if (!changed) { cancelRef.current(); return; }
      asking = true;
      void ask("Отменить правку? Изменения в записи не сохранятся.", { yes: "Отменить правку" })
        .then((yes) => { asking = false; if (yes) cancelRef.current(); });
    };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, [editingId, root]);
}

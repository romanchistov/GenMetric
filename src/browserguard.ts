/**
 * Окно программы — не браузер (Олег 27.11.2026, Бэклог р. 3 п. 42): правая
 * кнопка в любом месте давала меню WebView «Назад», «Обновить», «Сохранить
 * как», «Печать»; «Обновить» перезагружало окно посреди набора — скан
 * оставался на одном кадре, «Стр.» вставала по последней записи, а
 * несохранённое пропадало.
 *
 * Вне полей ввода меню правой кнопки нет; в полях — системное меню правки.
 * Клавиши браузера (F5, Ctrl+R, Ctrl+P, Ctrl+S, «Назад» мыши и клавиатуры)
 * окно не перезагружают и не печатают. Alt+стрелки у программы свои (скан):
 * здесь им только запрещено «Назад/Вперёд» браузера — уже после того, как
 * программа их обработала.
 */
const editable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  // Флажки и кнопки — не поле ввода: меню браузера на них не нужно (ревьюер 27.11.2026).
  if (el.tagName === "INPUT") return !["checkbox", "radio", "button", "submit", "range", "file"].includes((el as HTMLInputElement).type);
  return el.isContentEditable || el.tagName === "TEXTAREA";
};

export function guardBrowser(): () => void {
  const menu = (e: MouseEvent) => { if (!editable(e.target)) e.preventDefault(); };
  const keys = (e: KeyboardEvent) => {
    // AltGr на Windows приходит как Ctrl+Alt — это ввод символа, не клавиша браузера.
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (e.key === "F5" || e.key === "BrowserRefresh" || e.key === "BrowserBack" || e.key === "BrowserForward"
        || (mod && ["KeyR", "KeyP", "KeyS", "KeyN"].includes(e.code))) {
      e.preventDefault();
    }
  };
  // После обработчиков программы: Alt+← и Alt+→ двигают скан, а «Назад»
  // браузера им не нужно.
  const back = (e: KeyboardEvent) => {
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) e.preventDefault();
  };
  // Боковые кнопки мыши «Назад» и «Вперёд».
  const side = (e: MouseEvent) => { if (e.button === 3 || e.button === 4) e.preventDefault(); };
  window.addEventListener("contextmenu", menu, true);
  window.addEventListener("keydown", keys, true);
  window.addEventListener("keydown", back);
  window.addEventListener("mouseup", side, true);
  window.addEventListener("auxclick", side, true);
  return () => {
    window.removeEventListener("contextmenu", menu, true);
    window.removeEventListener("keydown", keys, true);
    window.removeEventListener("keydown", back);
    window.removeEventListener("mouseup", side, true);
    window.removeEventListener("auxclick", side, true);
  };
}

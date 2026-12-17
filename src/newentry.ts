/**
 * Ctrl+N (⌘N на Mac) — новая запись в видимой форме (Данила, Бэклог р. 3
 * п. 112; Роман 14.12.2026: «удачную клавишу… привычна для windows и для
 * mac»). Набрано что-то или открыта правка — сначала вопрос; очистка — тем
 * же путём, что «Очистить» в окне «Приходы» (`dirty.ts`): новая запись —
 * как «следующая» без сохранения, правка — как «Отменить».
 */
import { ask } from "./ask";
import { clearForm, dirtyForms } from "./dirty";
import { FIELDS } from "./focus";

/** Ctrl+N / ⌘N по коду клавиши: в русской раскладке это «т». Клавиша без
 *  кода (драйвер сквозной проверки) — по номеру: у физической N он 78. */
export function isNewEntryKey(e: Pick<KeyboardEvent, "code" | "keyCode" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): boolean {
  const isN = e.code === "KeyN" || (!e.code && e.keyCode === 78);
  return isN && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
}

/** Поле, с которого начинается новая запись: своё у формы (`data-start-at`
 *  — селектор; у «Списка» — ФИО, Олег 17.12.2026, п. 179: курсор уходил в
 *  «НП»), иначе первое поле обхода. */
function startField(root: HTMLElement): HTMLElement | undefined {
  const own = root.dataset.startAt ? root.querySelector<HTMLElement>(root.dataset.startAt) : null;
  if (own && own.offsetParent !== null) return own;
  return Array.from(root.querySelectorAll<HTMLInputElement | HTMLSelectElement>(FIELDS))
    .find((f) => f.offsetParent !== null && !f.disabled);
}

function firstField(root: HTMLElement): void {
  startField(root)?.focus();
}

export function listenNewEntry(): () => void {
  let asking = false;
  const on = (e: KeyboardEvent) => {
    if (!isNewEntryKey(e)) return;
    // Новое окно браузера WebView2 не нужно никогда.
    e.preventDefault();
    if (asking || document.querySelector(".modal")) return;
    const root = Array.from(document.querySelectorAll<HTMLElement>(".formroot[data-form-name]")).find((f) => f.offsetParent !== null);
    const name = root?.dataset.formName;
    if (!root || !name) return;
    if (!dirtyForms().includes(name)) {
      firstField(root);
      return;
    }
    asking = true;
    void ask("Начать новую запись? Несохранённое в форме пропадёт.", { yes: "Новая запись" }).then((yes) => {
      asking = false;
      if (!yes) return;
      clearForm(name);
      // Очистка ставит курсор сама; правка, отменённая «Отменить», — не всегда.
      // Форма со своим началом — курсор всегда туда (п. 179).
      window.setTimeout(() => { if (root.dataset.startAt || !root.contains(document.activeElement)) firstField(root); }, 50);
    });
  };
  window.addEventListener("keydown", on);
  return () => window.removeEventListener("keydown", on);
}

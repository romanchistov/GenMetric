import App from "./App";
import { ScanWindow } from "./scan";
import { isScanWindow } from "./scanlink";
import { guardBrowser } from "./browserguard";
import { AskHost } from "./ask";

// Окно — не браузер: без «Обновить», «Печать» и «Назад» (Бэклог р. 3 п. 42).
// Здесь, а не в main.tsx: Root — общий у программы, окна скана и стенда.
guardBrowser();

/** Окно программы или окно скана (спека 2026-10-27-skan-oknom-i-dela): та же
 *  страница, режим — по метке окна. */
export default function Root() {
  // Вопрос «да / нет» своим окном (п. 94): `window.confirm` на Mac падает.
  return <>{isScanWindow ? <ScanWindow /> : <App />}<AskHost /></>;
}

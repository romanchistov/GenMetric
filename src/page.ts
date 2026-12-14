/**
 * Номер страницы метрической книги и шаг «+ / −» по нему.
 *
 * Заказчик 21.09.2026: «в метриках номера часто имеют вид „938об-939“, что
 * означает разворот, на котором 938об это оборот листа, а 939 это следующий
 * лист… при прожатии + или − значение должно меняться на 939об-940 при плюсе
 * и 937об-938 при минусе».
 *
 * Правило: разворот и прочие строки — шаг прибавляет единицу к каждому числу
 * в строке, всё остальное (буквы «об», дефис, пробелы) остаётся как написано:
 * «938об-939» → «939об-940», «938-939об» → «939-940об». Одиночная страница
 * («938», «938об») шагает по полулистам, как перелистывание скана:
 * «8» → «8об» → «9» → «9об» (Роман 03.11.2026: «При нажатии на + одиночное
 * значение 8об меняется сразу на 9об (пропускается шаг лицевой страницы 9)…
 * Если… страница указана двойным форматом 8об-9… Этот механизм сейчас
 * работает идеально — его трогать не нужно!»). Строка без чисел не меняется.
 * Ниже нуля не уходим. Чистая функция — проверяется scripts/test_page.mjs.
 */
export function stepPage(value: string | null, delta: number): string {
  const text = (value ?? "").trim();
  if (text === "") return delta > 0 ? "1" : "";
  if (!/\d/.test(text)) return text;
  const half = halfStep(text, delta);
  if (half !== null) return half;
  return text.replace(/\d+/g, (digits) => String(Math.max(0, Number(digits) + delta)));
}

/** Шаг одиночной страницы по полулистам; не одиночная страница — null. */
function halfStep(text: string, delta: number): string | null {
  const single = /^(\d+)(\s*об\.?)?$/i.exec(text);
  if (!single || delta === 0) return null;
  const n = Number(single[1]);
  const back = single[2] ?? "";
  if (delta > 0) return back ? String(n + 1) : `${n}об`;
  if (back) return String(n);
  return n > 1 ? `${n - 1}об` : text;
}

/**
 * Шаг страницы при перелистывании скана на один файл (Роман 14.10.2026) —
 * тот же, что у кнопки «+»/«−» (с 03.11.2026 и она шагает одиночной страницей
 * по полулистам). Отличие одно: пустое поле не трогаем — страницы ещё нет.
 */
export function turnPage(value: string | null, delta: 1 | -1): string | null {
  const text = (value ?? "").trim();
  if (text === "") return null;
  return stepPage(text, delta) || null;
}

/**
 * Страница файла скана по набранным записям (задача 20, Олег 27.11.2026:
 * «Программа должна помнить файл проиндексированной страницы»). `known` —
 * файл → страница его записей. Ответ:
 * - строка — страница этого файла: своя или от ближайшего набранного файла
 *   перед ним, сдвинутая на столько листов, сколько файлов между ними;
 * - "keep" — перед файлом набранных нет, а после есть (титул, начало книги):
 *   страницу не трогать;
 * - "step" — набранных файлов нет вовсе: шаг на шаг, как раньше.
 */
export function pageForSheet(files: string[], target: number, known: Map<string, string>): string | "keep" | "step" {
  const own = known.get(files[target] ?? "");
  if (own) return own;
  for (let j = target - 1; j >= 0; j--) {
    const anchor = known.get(files[j]);
    if (!anchor) continue;
    let page: string | null = anchor;
    for (let k = j; k < target && page; k++) page = turnPage(page, 1);
    return page ?? "keep";
  }
  return files.some((f) => known.has(f)) ? "keep" : "step";
}

/** Файл → страница по набранным записям; список — новые сначала, у файла
 *  берётся страница последней набранной записи. */
export function knownPages(saved: { page?: string | null; scan_file?: string | null }[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of saved) {
    const file = e.scan_file?.trim(), page = e.page?.trim();
    if (file && page && !map.has(file)) map.set(file, page);
  }
  return map;
}

/** Строка пуста — страницы нет. Пробелы по краям не хранятся. */
export function normalizePage(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

/**
 * Предохранитель «забытая страница» (Роман 07.10.2026): «При потоковом вводе
 * часто увлекаешься и забываешь переключить лист, из-за чего потом приходится
 * массово исправлять нумерацию страниц».
 *
 * `pages` — страницы уже сохранённых записей раздела за год книги, `current`
 * — страница на форме. Возвращает, сколько записей на ней уже есть и сколько
 * их обычно, если набираемая запись стала бы больше 150 % среднего; иначе
 * null. Среднее — по остальным страницам; меньше пяти страниц — молчим:
 * судить не по чему. На его данных (в среднем 3,8 записи на разворот, самое
 * большое 7) порог зря сработал бы на 4 разворотах из 289.
 */
export const PAGE_GUARD_MIN_PAGES = 5;
export function pageOverflow(pages: (string | null)[], current: string | null):
    { onPage: number; usual: number } | null {
  const here = (current ?? "").trim();
  if (here === "") return null;
  const perPage = new Map<string, number>();
  for (const p of pages) {
    const key = (p ?? "").trim();
    if (key !== "") perPage.set(key, (perPage.get(key) ?? 0) + 1);
  }
  const onPage = perPage.get(here) ?? 0;
  perPage.delete(here);
  if (perPage.size < PAGE_GUARD_MIN_PAGES) return null;
  let total = 0;
  for (const n of perPage.values()) total += n;
  const usual = total / perPage.size;
  return onPage + 1 > usual * 1.5 ? { onPage, usual } : null;
}

/**
 * Шаг сдвига скана Alt+стрелкой — доля видимой части блока (Роман 15.10.2026:
 * «нажимаешь стрелку, чтобы чуть-чуть подвинуть текст, а полстроки сразу
 * улетает… зажал стрелку — лист начинает ползти медленно для
 * микро-подстройки, а при долгом удержании скорость плавно нарастает»).
 * Короткое нажатие — 1/20 (было 1/4). Удержание: шаг каждого повтора клавиши
 * растёт с 1/100 до 1/20 за полторы секунды, плавно (по квадрату времени).
 */
export const PAN_TAP = 0.05;
export const PAN_CRAWL = 0.01;
export const PAN_RAMP_MS = 1500;
export function panStep(repeat: boolean, heldMs: number): number {
  if (!repeat) return PAN_TAP;
  const t = Math.min(Math.max(heldMs / PAN_RAMP_MS, 0), 1);
  return PAN_CRAWL + (PAN_TAP - PAN_CRAWL) * t * t;
}

/**
 * Во сколько раз меняется масштаб скана Alt+плюс / Alt+минус (п. 50):
 * нажатие — заметный шаг, повтор удержанной клавиши — мелкий и ровный.
 */
export const ZOOM_TAP = 1.25;
export const ZOOM_CRAWL = 1.05;
export function zoomFactor(dir: -1 | 1, repeat: boolean): number {
  const f = repeat ? ZOOM_CRAWL : ZOOM_TAP;
  return dir > 0 ? f : 1 / f;
}

/**
 * Лист PDF (спринт 2 от 03.11.2026): каждая страница PDF — отдельный лист
 * блока скана, в записи он хранится как «имя.pdf#12» (`scans::split_sheet`
 * в крейте — правишь одно, правь другое). Знак «#» в имени обычного файла
 * номером не считается.
 */
export function pdfPage(name: string): { file: string; page: number } | null {
  const m = /^(.*\.pdf)#(\d+)$/i.exec(name);
  if (!m || m[1].startsWith(".")) return null;
  const page = Number(m[2]);
  return page >= 1 ? { file: m[1], page } : null;
}

/** Имя листа для человека: «имя.pdf · стр. 12»; файл — как есть. */
export function sheetLabel(name: string): string {
  const p = pdfPage(name);
  return p ? `${p.file} · стр. ${p.page}` : name;
}

/** Лист отдаёт Rust (протокол `scan`): страница PDF или TIFF — окно само
 *  их не показывает. JPG и PNG окно берёт с диска. */
export function viaRust(name: string): boolean {
  return pdfPage(name) !== null || /\.tiff?$/i.test(name);
}

/** Полный путь к файлу листа на диске (Олег 02.12.2026: «скопировать полный
 *  путь» — вставить в окно выбора файла другой программы). Лист PDF
 *  («дело.pdf#3») — сам файл PDF; вложенная папка («1858/IMG.jpg») —
 *  разделителем системы. */
export function fullPath(dir: string, sep: string, name: string): string {
  const file = (pdfPage(name)?.file ?? name).split("/").join(sep);
  return dir.endsWith(sep) ? `${dir}${file}` : `${dir}${sep}${file}`;
}

/** Страница как номер листа для порядка: [число, «об»]. У разворота
 *  «5об-6» — первая часть; без числа — null (раньше любой с числом). Копия
 *  `book_order::page_key` в крейте: правишь одно — правь другое. */
export function pageKey(page: string | null | undefined): [number, number] | null {
  const first = (page ?? "").split(/[-–—]/)[0].trim().toLowerCase();
  const m = first.match(/^(\d+)/);
  if (!m) return null;
  return [Number(m[1]), first.slice(m[1].length).trimStart().startsWith("об") ? 1 : 0];
}

/** Сравнение страниц — как `Option<(i64, bool)>` в Rust: без числа первыми. */
export function comparePages(a: string | null | undefined, b: string | null | undefined): number {
  const x = pageKey(a), y = pageKey(b);
  if (x === null || y === null) return x === null ? (y === null ? 0 : -1) : 1;
  return x[0] - y[0] || x[1] - y[1];
}
